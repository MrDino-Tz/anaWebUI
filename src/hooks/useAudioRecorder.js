import { useState, useRef, useCallback, useEffect } from 'react'
import CONFIG from '../config'

function writeString(view, offset, string) {
  for (let i = 0; i < string.length; i++)
    view.setUint8(offset + i, string.charCodeAt(i))
}

function encodeWAV(samples, sampleRate) {
  const buffer = new ArrayBuffer(samples.length * 2)
  const view = new DataView(buffer)
  for (let i = 0; i < samples.length; i++) {
    const s = Math.max(-1, Math.min(1, samples[i]))
    view.setInt16(i * 2, s < 0 ? s * 0x8000 : s * 0x7FFF, true)
  }

  const dataSize = buffer.byteLength
  const headerSize = 44
  const totalSize = headerSize + dataSize
  const wav = new DataView(new ArrayBuffer(totalSize))

  writeString(wav, 0, 'RIFF')
  wav.setUint32(4, totalSize - 8, true)
  writeString(wav, 8, 'WAVE')
  writeString(wav, 12, 'fmt ')
  wav.setUint32(16, 16, true)
  wav.setUint16(20, 1, true)
  wav.setUint16(22, 1, true)
  wav.setUint32(24, sampleRate, true)
  wav.setUint32(28, sampleRate * 2, true)
  wav.setUint16(32, 2, true)
  wav.setUint16(34, 16, true)
  writeString(wav, 36, 'data')
  wav.setUint32(40, dataSize, true)

  new Uint8Array(wav.buffer).set(new Uint8Array(buffer), headerSize)
  return wav.buffer
}

export function useAudioRecorder(onAudioReady, setStatus, onLiveSegment = null, handsFree = false) {
  const [isRecording, setIsRecording] = useState(false)
  // Live interim captions from the browser's Web Speech API (Chrome/Edge).
  // This is a preview into the input box while speaking; the authoritative
  // transcript still comes from the backend STT when recording stops.
  const [liveTranscript, setLiveTranscript] = useState('')
  const [liveSupported] = useState(() =>
    typeof window !== 'undefined' && !!(window.SpeechRecognition || window.webkitSpeechRecognition))
  const audioContextRef = useRef(null)
  const streamRef = useRef(null)
  const samplesRef = useRef([])
  const sourceRef = useRef(null)
  const processorRef = useRef(null)
  const recognitionRef = useRef(null)
  const finalTranscriptRef = useRef('')
  const webInterimRef = useRef('')
  const recordingRef = useRef(false)
  const liveDisabledRef = useRef(false)
  const inputLevelRef = useRef(0)
  // Hands-free voice activity detection (voice panel conversation loop):
  // auto-stop the turn after ~1s of silence following speech.
  const handsFreeRef = useRef(handsFree)
  handsFreeRef.current = handsFree
  const vadSpokeRef = useRef(false)
  const vadLastSpeechRef = useRef(0)
  const vadStartedAtRef = useRef(0)
  const stopRecordingRef = useRef(null)
  // Backend segment streaming (works in every browser): every ~1.8s the
  // audio recorded since the last send is POSTed to /api/stt and the
  // returned text is appended to the live transcript shown in the input.
  const segmentTimerRef = useRef(null)
  const segmentInFlightRef = useRef(false)
  const sentChunkRef = useRef(0)
  const segmentTranscriptRef = useRef('')

  const displayLive = useCallback(() => {
    const seg = segmentTranscriptRef.current.trim()
    const web = (finalTranscriptRef.current + webInterimRef.current).trim()
    const text = seg || web
    setLiveTranscript(text ? `🎤 ${text}` : '')
  }, [])

  const startLive = useCallback((forceDefaultLang = false) => {
    const SR = typeof window !== 'undefined' && (window.SpeechRecognition || window.webkitSpeechRecognition)
    if (!SR || !recordingRef.current || liveDisabledRef.current) return
    try {
      const rec = new SR()
      rec.continuous = true
      rec.interimResults = true
      rec.maxAlternatives = 1
      const langMap = { sw: 'sw-KE', en: 'en-US' }
      const wantLang = !forceDefaultLang && langMap[CONFIG.language]
      if (wantLang) rec.lang = wantLang

      rec.onresult = (event) => {
        let interim = ''
        for (let i = event.resultIndex; i < event.results.length; i++) {
          const result = event.results[i]
          const text = result[0]?.transcript || ''
          if (result.isFinal) finalTranscriptRef.current += text
          else interim += text
        }
        webInterimRef.current = interim
        displayLive()
      }
      rec.onerror = (event) => {
        if (event.error === 'language-not-supported' && rec.lang) {
          // Retry once with the browser default language.
          startLive(true)
        } else if (event.error === 'not-allowed' || event.error === 'service-not-allowed') {
          liveDisabledRef.current = true
        }
      }
      rec.onend = () => {
        const isCurrent = recognitionRef.current === rec
        if (isCurrent) recognitionRef.current = null
        // Chrome ends recognition after pauses; restart while still recording.
        // (Skipped if an onerror retry already replaced this recognition.)
        if (isCurrent && recordingRef.current && !liveDisabledRef.current) startLive(forceDefaultLang)
      }
      recognitionRef.current = rec
      rec.start()
    } catch {
      // Already running or unavailable — recording to backend still works.
    }
  }, [displayLive])

  useEffect(() => () => {
    if (recognitionRef.current) {
      try { recognitionRef.current.stop() } catch { /* ignore */ }
      recognitionRef.current = null
    }
  }, [])

  const startRecording = useCallback(async () => {
    try {
      const stream = await navigator.mediaDevices.getUserMedia({ audio: true })
      streamRef.current = stream

      const audioContext = new AudioContext()
      audioContextRef.current = audioContext
      const source = audioContext.createMediaStreamSource(stream)
      sourceRef.current = source

      samplesRef.current = []

      const processor = audioContext.createScriptProcessor(4096, 1, 1)
      processorRef.current = processor

      processor.onaudioprocess = (event) => {
        const channel = event.inputBuffer.getChannelData(0)
        samplesRef.current.push(new Float32Array(channel))
        // Mic level for the orb visualizer (smoothed RMS, 0..1).
        let sum = 0
        for (let i = 0; i < channel.length; i++) sum += channel[i] * channel[i]
        const rms = Math.sqrt(sum / Math.max(1, channel.length))
        const level = Math.min(1, rms * 4)
        inputLevelRef.current = inputLevelRef.current * 0.7 + level * 0.3
        if (handsFreeRef.current && recordingRef.current) {
          const now = Date.now()
          if (level > 0.14) {
            vadSpokeRef.current = true
            vadLastSpeechRef.current = now
          }
          const turnedTooLong = vadSpokeRef.current && now - vadStartedAtRef.current > 30000
          const turnFinished = vadSpokeRef.current
            && now - vadStartedAtRef.current > 2500
            && now - vadLastSpeechRef.current > 1000
          if (turnFinished || turnedTooLong) stopRecordingRef.current?.()
        }
      }

      source.connect(processor)
      processor.connect(audioContext.destination)

      setIsRecording(true)
      setStatus('listening')

      // Start live interim captions alongside the WAV recording.
      recordingRef.current = true
      vadSpokeRef.current = false
      vadLastSpeechRef.current = Date.now()
      vadStartedAtRef.current = Date.now()
      liveDisabledRef.current = false
      finalTranscriptRef.current = ''
      webInterimRef.current = ''
      segmentTranscriptRef.current = ''
      sentChunkRef.current = 0
      segmentInFlightRef.current = false
      setLiveTranscript('')
      startLive()

      // Backend segment streaming: every ~1.8s, transcribe the audio chunk
      // recorded since the last send and append it to the live input text.
      if (onLiveSegment) {
        const tick = async () => {
          if (!recordingRef.current || segmentInFlightRef.current) return
          const chunks = samplesRef.current.slice(sentChunkRef.current)
          const total = chunks.reduce((acc, s) => acc + s.length, 0)
          const rate = audioContextRef.current?.sampleRate || 16000
          if (total < rate * 0.6) return
          segmentInFlightRef.current = true
          try {
            const segSamples = new Float32Array(total)
            let offset = 0
            for (const c of chunks) { segSamples.set(c, offset); offset += c.length }
            sentChunkRef.current = samplesRef.current.length
            const blob = new Blob([encodeWAV(segSamples, rate)], { type: 'audio/wav' })
            const lang = CONFIG.language === 'sw' ? 'sw' : CONFIG.language === 'en' ? 'en' : ''
            const text = await onLiveSegment(blob, lang)
            if (text && recordingRef.current) {
              segmentTranscriptRef.current = (segmentTranscriptRef.current + ' ' + text.trim()).trim()
              displayLive()
            }
          } catch {
            // Segment failed (backend busy/offline) — final transcript on
            // stop still covers the whole recording.
          } finally {
            segmentInFlightRef.current = false
          }
        }
        segmentTimerRef.current = setInterval(tick, 1800)
      }
    } catch (err) {
      console.error('Mic error:', err)
      setStatus('error')
    }
  }, [onAudioReady, setStatus, startLive, onLiveSegment, displayLive])

  const getInputVolume = useCallback(() => inputLevelRef.current, [])

  // Stop the mic without sending audio (e.g. when leaving the voice panel
  // mid-turn) — the counterpart to stopRecording's send-on-stop.
  const cancelRecording = useCallback(() => {
    recordingRef.current = false
    if (segmentTimerRef.current) {
      clearInterval(segmentTimerRef.current)
      segmentTimerRef.current = null
    }
    if (recognitionRef.current) {
      try { recognitionRef.current.stop() } catch { /* ignore */ }
      recognitionRef.current = null
    }
    if (processorRef.current) {
      processorRef.current.disconnect()
      processorRef.current = null
    }
    if (sourceRef.current) {
      sourceRef.current.disconnect()
      sourceRef.current = null
    }
    if (audioContextRef.current) {
      audioContextRef.current.close()
      audioContextRef.current = null
    }
    if (streamRef.current) {
      streamRef.current.getTracks().forEach(t => t.stop())
      streamRef.current = null
    }
    samplesRef.current = []
    setIsRecording(false)
    setStatus('idle')
  }, [setStatus])

  const stopRecording = useCallback(() => {
    // Stop live captions first (keep liveTranscript value so the input box
    // can recognise and clear the preview text it inserted).
    recordingRef.current = false
    if (segmentTimerRef.current) {
      clearInterval(segmentTimerRef.current)
      segmentTimerRef.current = null
    }
    if (recognitionRef.current) {
      try { recognitionRef.current.stop() } catch { /* ignore */ }
      recognitionRef.current = null
    }

    const ctx = audioContextRef.current
    const sampleRate = ctx?.sampleRate || 16000

    if (processorRef.current) {
      processorRef.current.disconnect()
      processorRef.current = null
    }
    if (sourceRef.current) {
      sourceRef.current.disconnect()
      sourceRef.current = null
    }
    if (ctx) {
      ctx.close()
      audioContextRef.current = null
    }
    if (streamRef.current) {
      streamRef.current.getTracks().forEach(t => t.stop())
      streamRef.current = null
    }

    setIsRecording(false)

    const allSamples = new Float32Array(
      samplesRef.current.reduce((acc, s) => acc + s.length, 0)
    )
    let offset = 0
    for (const s of samplesRef.current) {
      allSamples.set(s, offset)
      offset += s.length
    }

    const wavBuffer = encodeWAV(allSamples, sampleRate)
    const blob = new Blob([wavBuffer], { type: 'audio/wav' })
    onAudioReady(blob)
    setStatus('idle')
  }, [onAudioReady, setStatus])

  stopRecordingRef.current = stopRecording

  return { isRecording, startRecording, stopRecording, cancelRecording, getInputVolume, liveTranscript, liveSupported }
}
