import React, { Suspense, useEffect, useRef, useState } from 'react'
import { ArrowLeft } from 'lucide-react'
import { Orb } from './ui/orb'
import FaceCanvas from './FaceCanvas'

declare global {
  interface Window {
    SpeechRecognition: any
    webkitSpeechRecognition: any
  }
}

interface Message {
  id: number
  type: 'user' | 'ana'
  text: string
  time: string
}

interface VoiceChatViewProps {
  messages: Message[]
  isProcessing: boolean
  processingElapsedMs?: number
  liveTranscript?: string
  status: string
  isRecording: boolean
  startRecording: () => void
  stopRecording: () => void
  onExitVoiceMode: () => void
  getInputVolume?: () => number
  getOutputVolume?: () => number
}

// If the Orb's WebGL/texture fails to load, fall back to the canvas face
// instead of leaving the panel blank.
class OrbBoundary extends React.Component<{ fallback: React.ReactNode; children: React.ReactNode }, { failed: boolean }> {
  state = { failed: false }
  static getDerivedStateFromError() { return { failed: true } }
  componentDidCatch() { /* fall through to fallback */ }
  render() { return this.state.failed ? this.props.fallback : this.props.children }
}

function formatElapsed(ms: number) {
  const s = ms / 1000
  return s < 60 ? `${s.toFixed(1)}s` : `${Math.floor(s / 60)}:${String(Math.floor(s % 60)).padStart(2, '0')}`
}

export default function VoiceChatView({
  messages,
  isProcessing,
  processingElapsedMs = 0,
  liveTranscript = '',
  status,
  isRecording,
  startRecording,
  stopRecording,
  onExitVoiceMode,
  getInputVolume,
  getOutputVolume,
}: VoiceChatViewProps) {
  const canvasRef = useRef<HTMLCanvasElement>(null)
  const statusLabel = status === 'listening' ? 'Listening…'
    : status === 'processing' ? `Ana is thinking… ${formatElapsed(processingElapsedMs)}`
      : status === 'speaking' ? 'Ana is speaking…'
        : status === 'error' ? 'Something went wrong' : 'Starting…'
  const statusHint = isRecording ? 'Just speak — pause when you finish your turn' : ''

  // Live transcript comes from App's recorder (browser interim captions +
  // backend segment STT) via the liveTranscript prop — one recognizer only.

  const orbState: 'listening' | 'thinking' | 'talking' | null =
    status === 'listening' ? 'listening'
      : status === 'processing' ? 'thinking'
        : status === 'speaking' ? 'talking' : null

  return (
    <div className="flex-1 flex flex-col h-full bg-bg-0">
      {/* Header */}
      <div className="flex items-center gap-3 px-4 py-3 border-b border-bg-200">
        <button
          onClick={onExitVoiceMode}
          className="p-2 text-text-300 hover:text-text-100 hover:bg-bg-100 rounded-lg transition-colors"
        >
          <ArrowLeft className="w-5 h-5" />
        </button>
        <div className="flex items-center gap-2">
          <div className="w-8 h-8 rounded-full bg-bg-200 flex items-center justify-center overflow-hidden">
            <img src={`${import.meta.env.BASE_URL}ana-logo.png`} alt="Ana" className="w-full h-full object-cover" />
          </div>
          <div>
            <div className="text-[14px] font-medium text-text-100">Voice Chat</div>
            <div className="text-[11px] text-text-300">Hands-free conversation</div>
          </div>
        </div>
      </div>

      {/* Orb — voice only: no message list, no record button */}
      <div className="flex-1 flex flex-col items-center justify-center gap-6 px-4">
        <OrbBoundary fallback={<FaceCanvas canvasRef={canvasRef} status={status} isRecording={isRecording} className="w-56 h-56" width={224} height={224} />}>
          <Suspense fallback={<div className="w-56 h-56 rounded-full bg-bg-200 animate-pulse" />}>
            <Orb
              className="w-56 h-56 rounded-full bg-[#0a0f1e] overflow-hidden shadow-[0_0_60px_rgba(56,189,248,0.35)]"
              agentState={orbState}
              colors={["#7dd3fc", "#a78bfa"]}
            />
          </Suspense>
        </OrbBoundary>
        <div className="text-center">
          <div className="text-[15px] text-text-100">{statusLabel}</div>
          <div className="text-[12px] text-text-300 mt-1 h-4">{statusHint}</div>
        </div>
      </div>
    </div>
  )
}
