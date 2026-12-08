import { useState, useCallback, useRef, useEffect } from 'react'
import { useNavigate, Link } from 'react-router-dom'
import ChatFusionDemo from './components/ChatFusionDemo'
import SettingsModal from './components/SettingsModal'
import { useAuth } from './hooks/useAuth'
import { useAudioRecorder } from './hooks/useAudioRecorder'
import { useAudioPlayback } from './hooks/useAudioPlayback'
import { sendAudioToBackend, sendTextToBackend, sendImageToBackend, transcribeAudioChunk, greetAna } from './hooks/useBackend'
import CONFIG from './config'

function storageKey(username) {
  return username ? `ana_conversations_${username}` : 'ana_conversations_anonymous'
}

function loadConversations(username) {
  try {
    const raw = localStorage.getItem(storageKey(username))
    return raw ? JSON.parse(raw) : []
  } catch { return [] }
}

function saveConversations(convs, username) {
  localStorage.setItem(storageKey(username), JSON.stringify(convs))
}

function generateId() {
  return Date.now().toString(36) + Math.random().toString(36).slice(2, 8)
}

export default function App() {
  const navigate = useNavigate()
  const { user, loading, error, login, register, logout, isAuthenticated } = useAuth()
  const usernameRef = useRef(isAuthenticated ? user.username : null)
  const [conversations, setConversations] = useState(() => loadConversations(usernameRef.current))
  const [activeConvId, setActiveConvId] = useState(null)
  const [messages, setMessages] = useState([])
  const [status, setStatus] = useState('idle')
  const [isProcessing, setIsProcessing] = useState(false)
  const [settingsOpen, setSettingsOpen] = useState(false)
  const [selectedModel, setSelectedModel] = useState(() => localStorage.getItem('ana_selected_model') || 'ana-moon-v1')
  // Final backend transcript of a voice recording — shown in the input box
  // (as "🎤 <what you said>") so the user can see/edit it there.
  const [voiceInputText, setVoiceInputText] = useState(null)
  const [voiceActive, setVoiceActive] = useState(false)
  // Voice conversation loop refs (Ana speaks first on panel open, then
  // listen -> respond -> listen again until the panel is closed).
  const voiceActiveRef = useRef(false)
  const playbackEndedRef = useRef(() => {})
  const startRecordingRef = useRef(null)
  const cancelRecordingRef = useRef(null)
  const statusRef = useRef('idle')
  useEffect(() => { statusRef.current = status }, [status])
  const getOutputVolume = useCallback(() =>
    statusRef.current === 'speaking' ? 0.45 + 0.30 * Math.abs(Math.sin(Date.now() / 170)) : 0, [])
  const msgId = useRef(0)

  // Switch conversation namespace when user changes
  useEffect(() => {
    const name = isAuthenticated ? user.username : null
    usernameRef.current = name
    setConversations(loadConversations(name))
    setActiveConvId(null)
    setMessages([])
    msgId.current = 0
  }, [isAuthenticated, user])

  // Load active conversation messages
  useEffect(() => {
    if (activeConvId) {
      const conv = conversations.find(c => c.id === activeConvId)
      if (conv) {
        setMessages(conv.messages || [])
        msgId.current = conv.messages.length
        return
      }
    }
    setMessages([])
    msgId.current = 0
  }, [activeConvId, conversations])

  const persistConv = useCallback((msgs) => {
    if (msgs.length === 0) return
    setConversations(prev => {
      const prefix = user?.username ? `${user.username}: ` : ''
      const rawTitle = msgs.find(m => m.type === 'user' && m.text && m.text !== '🎤 Voice message' && !m.text.startsWith('📷'))?.text || `Chat ${new Date().toLocaleDateString()}`
      const maxLen = 60 - prefix.length
      const title = prefix + rawTitle.slice(0, Math.max(maxLen, 20))
      const existing = prev.findIndex(c => c.id === activeConvId)
      const entry = { id: activeConvId || generateId(), title: title.slice(0, 60), messages: msgs, time: new Date().toISOString() }
      const next = existing >= 0
        ? prev.map((c, i) => i === existing ? entry : c)
        : [entry, ...prev]
      saveConversations(next.slice(0, 50), usernameRef.current)
      if (!activeConvId) setActiveConvId(entry.id)
      return next
    })
  }, [activeConvId, user])

  const addMessage = useCallback((type, text, image = null, attachments = []) => {
    msgId.current += 1
    const newMsg = { id: msgId.current, type, text, image, attachments, time: new Date().toLocaleTimeString() }
    setMessages(prev => {
      const updated = [...prev, newMsg]
      setTimeout(() => persistConv(updated), 0)
      return updated
    })
  }, [persistConv])

  const { playBase64Audio } = useAudioPlayback()

  const messagesToHistory = useCallback((msgs) => {
    return msgs
      .filter(m => m.text && m.text !== '🎤 Voice message' && !m.text.startsWith('⚠'))
      .map(m => ({
        role: m.type === 'user' ? 'user' : 'assistant',
        content: m.text.replace(/^🎤\s*/, '')
      }))
  }, [])

  const onResult = useCallback(async (data) => {
    setIsProcessing(false)
    if (data.status === 'error') {
      setStatus('error')
      addMessage('ana', `⚠ ${data.response || data.message}`)
      setTimeout(() => setStatus('idle'), 3000)
      return
    }

    setStatus('speaking')
    addMessage('ana', data.response)

    setTimeout(() => setStatus('idle'), 2000)
  }, [addMessage])

  const handleAudioSend = useCallback(async (blob) => {
    setStatus('processing')
    setIsProcessing(true)
    try {
      const history = messagesToHistory(messages)
      const token = user?.token
      const data = await sendAudioToBackend(blob, history, selectedModel, token, user?.username, user?.device_id, activeConvId)
      if (data.transcript) {
        addMessage('user', `🎤 ${data.transcript}`)
        setVoiceInputText({ text: `🎤 ${data.transcript}`, seq: Date.now() })
      }
      if (data.audio_base64) {
        playBase64Audio(data.audio_base64, data.mime_type || 'audio/mpeg', () => playbackEndedRef.current())
      } else if (voiceActiveRef.current) {
        startRecordingRef.current?.()
      }
      await onResult(data)
    } catch (err) {
      setIsProcessing(false)
      setStatus('error')
      addMessage('ana', `⚠ Connection error: ${err.message}`)
      setTimeout(() => setStatus('idle'), 3000)
    }
  }, [addMessage, onResult, messages, selectedModel, messagesToHistory, playBase64Audio, user, activeConvId])

  const handleTextSend = useCallback(async (data) => {
    const text = data.message;
    const attachments = data.attachments || [];
    const model = data.model || selectedModel;
    if (!text && attachments.length === 0) return;

    setStatus('processing')
    setIsProcessing(true)

    const imageAtt = attachments.find(a => a.type === 'image' || (a.file && a.file.type && a.file.type.startsWith('image/')));
    const token = user?.token
    const uname = user?.username || ''

    if (imageAtt && imageAtt.file) {
      const storedAttachments = attachments.map(({ name, type, url }) => ({ name, type, url }))
      addMessage('user', text || '📷 Image', null, storedAttachments)
      try {
        const responseData = await sendImageToBackend(imageAtt.file, text || '', model, token, uname, user?.device_id)
        await onResult(responseData)
      } catch (err) {
        setIsProcessing(false)
        setStatus('error')
        addMessage('ana', `⚠ Connection error: ${err.message}`)
        setTimeout(() => setStatus('idle'), 3000)
      }
      return
    }

    const storedAttachments = attachments.map(({ name, type, url }) => ({ name, type, url }))
    addMessage('user', text, null, storedAttachments)
    try {
      const responseData = await sendTextToBackend(text, activeConvId, model, token, uname, user?.device_id)
      await onResult(responseData)
    } catch (err) {
      setIsProcessing(false)
      setStatus('error')
      addMessage('ana', `⚠ Connection error: ${err.message}`)
      setTimeout(() => setStatus('idle'), 3000)
    }
  }, [addMessage, onResult, activeConvId, selectedModel, user])

  const handleModelChange = useCallback((model) => {
    setSelectedModel(model)
    localStorage.setItem('ana_selected_model', model)
  }, [])

  const handleNewChat = useCallback(() => {
    if (messages.length > 0) persistConv(messages)
    setActiveConvId(null)
    setMessages([])
    setStatus('idle')
    msgId.current = 0
  }, [messages, persistConv])

  const handleSelectConversation = useCallback((id) => {
    if (messages.length > 0) persistConv(messages)
    setActiveConvId(id)
    setStatus('idle')
  }, [messages, persistConv])

  const handleDeleteConversation = useCallback((id) => {
    setConversations(prev => {
      const next = prev.filter(c => c.id !== id)
      saveConversations(next, usernameRef.current)
      return next
    })
    if (activeConvId === id) {
      setActiveConvId(null)
      setMessages([])
    }
  }, [activeConvId])

  const handleClearConversations = useCallback(() => {
    setConversations([])
    saveConversations([], usernameRef.current)
    setActiveConvId(null)
    setMessages([])
    msgId.current = 0
  }, [])

  const handleLogout = useCallback(() => {
    logout()
    navigate('/signin', { replace: true })
  }, [logout, navigate])

  // Live segment transcription during recording (backend STT via /api/stt);
  // returned text is appended to the input box in real time by the recorder.
  const handleLiveSegment = useCallback(async (blob, lang = '') => {
    return transcribeAudioChunk(blob, user?.token || '', lang)
  }, [user])

  const { isRecording, startRecording, stopRecording, cancelRecording, getInputVolume, liveTranscript, liveSupported } = useAudioRecorder(
    handleAudioSend, setStatus, handleLiveSegment, voiceActive
  )
  startRecordingRef.current = startRecording
  cancelRecordingRef.current = cancelRecording
  playbackEndedRef.current = () => {
    setStatus('idle')
    if (voiceActiveRef.current) {
      try { startRecordingRef.current?.() } catch { /* mic unavailable */ }
    }
  }

  // Entering the voice panel starts a conversation: Ana greets first,
  // then the mic opens and turns loop until the panel is closed.
  const handleVoiceModeChange = useCallback(async (active) => {
    voiceActiveRef.current = active
    setVoiceActive(active)
    if (!active) {
      cancelRecordingRef.current?.()
      return
    }
    setStatus('processing')
    setIsProcessing(true)
    try {
      const data = await greetAna({
        language: CONFIG.language === 'auto' ? '' : CONFIG.language,
        username: user?.username || '',
        deviceId: user?.device_id || '',
        token: user?.token || '',
      })
      if (data.response) addMessage('ana', data.response)
      setIsProcessing(false)
      if (!voiceActiveRef.current) return
      if (data.audio_base64) {
        setStatus('speaking')
        playBase64Audio(data.audio_base64, data.mime_type || 'audio/mpeg', () => playbackEndedRef.current())
      } else {
        startRecordingRef.current?.()
      }
    } catch (err) {
      console.warn('Voice greeting failed, starting to listen anyway:', err)
      setIsProcessing(false)
      if (voiceActiveRef.current) startRecordingRef.current?.()
    }
  }, [addMessage, playBase64Audio, user])

  return (
    <div className="h-screen w-full overflow-hidden bg-bg-0">
      <ChatFusionDemo 
        messages={messages} 
        onSendMessage={handleTextSend} 
        onNewChat={handleNewChat}
        onSettingsClick={() => setSettingsOpen(true)}
        isProcessing={isProcessing}
        status={status}
        startRecording={startRecording}
        stopRecording={stopRecording}
        isRecording={isRecording}
        liveTranscript={liveTranscript}
        liveCaptionsSupported={liveSupported}
        voiceInputText={voiceInputText}
        onVoiceModeChange={handleVoiceModeChange}
        getInputVolume={getInputVolume}
        getOutputVolume={getOutputVolume}
        selectedModel={selectedModel}
        onModelChange={handleModelChange}
        conversations={conversations}
        onSelectConversation={handleSelectConversation}
        onDeleteConversation={handleDeleteConversation}
        onClearConversations={handleClearConversations}
        user={isAuthenticated ? user : null}
        onLogout={isAuthenticated ? handleLogout : undefined}
      />
      {settingsOpen && <SettingsModal open={settingsOpen} onClose={() => setSettingsOpen(false)} />}
    </div>
  )
}
