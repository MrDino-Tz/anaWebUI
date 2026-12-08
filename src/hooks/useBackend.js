import CONFIG from '../config'

function authHeaders(token) {
  return token ? { 'Authorization': `Bearer ${token}` } : {}
}

export async function sendAudioToBackend(blob, history = [], model = '', token = '', username = '', deviceId = '', conversationId = '') {
  const formData = new FormData()
  formData.append('file', blob, 'recording.wav')
  formData.append('persona', CONFIG.persona)
  // Backend voice endpoint reads `lang` ("en"/"sw"); "" = auto-detect.
  formData.append('lang', CONFIG.language === 'auto' ? '' : CONFIG.language)
  formData.append('model', model)
  if (username) formData.append('username', username)
  if (deviceId) formData.append('device_id', deviceId)
  if (conversationId) formData.append('conversation_id', conversationId)
  if (history.length > 0) {
    formData.append('history_json', JSON.stringify(history))
  }

  const headers = authHeaders(token)
  const res = await fetch(`${CONFIG.backendUrl}/api/ana/voice`, {
    method: 'POST',
    headers,
    body: formData,
  })

  if (!res.ok) {
    const err = await res.text()
    throw new Error(`HTTP ${res.status}: ${err}`)
  }

  return res.json()
}

export async function sendTextToBackend(text, conversationId = null, model = '', token = '', username = '', deviceId = '') {
  const body = {
    message: text,
    persona: CONFIG.persona,
    // Backend accepts "en"/"sw" ("" or "auto" = auto-detect) and scopes
    // server-side history by conversation_id when provided.
    language: CONFIG.language === 'auto' ? '' : CONFIG.language,
    model: model,
  }
  if (conversationId) body.conversation_id = conversationId
  if (username) body.username = username
  if (deviceId) body.device_id = deviceId

  const headers = { 'Content-Type': 'application/json', ...authHeaders(token) }
  const res = await fetch(`${CONFIG.backendUrl}/api/ana/chat`, {
    method: 'POST',
    headers,
    body: JSON.stringify(body),
  })

  if (!res.ok) {
    const err = await res.text()
    throw new Error(`HTTP ${res.status}: ${err}`)
  }

  return res.json()
}

export async function sendImageToBackend(file, text = '', model = '', token = '', username = '', deviceId = '') {
  const formData = new FormData()
  formData.append('file', file)
  formData.append('message', text)
  formData.append('persona', CONFIG.persona)
  formData.append('model', model)
  if (username) formData.append('username', username)
  if (deviceId) formData.append('device_id', deviceId)

  const headers = authHeaders(token)
  const res = await fetch(`${CONFIG.backendUrl}/api/ana/vision`, {
    method: 'POST',
    headers,
    body: formData,
  })

  if (!res.ok) {
    const err = await res.text()
    throw new Error(`HTTP ${res.status}: ${err}`)
  }

  return res.json()
}

// Live-segment transcription: POST a short WAV chunk to backend STT
// (ElevenLabs Scribe via /api/stt) and return just the transcript text.
export async function transcribeAudioChunk(blob, token = '', lang = '') {
  try {
    const formData = new FormData()
    formData.append('file', blob, 'segment.wav')
    if (lang) formData.append('lang', lang)
    const res = await fetch(`${CONFIG.backendUrl}/api/stt`, {
      method: 'POST',
      headers: authHeaders(token),
      body: formData,
    })
    if (!res.ok) return ''
    const data = await res.json()
    return data.status === 'success' ? (data.transcript || '') : ''
  } catch {
    return ''
  }
}

// Voice-session opener: Ana greets first (text + audio) when the voice
// panel opens, so the panel behaves like a conversation, not a session.
export async function greetAna({ language = '', persona = CONFIG.persona, username = '', deviceId = '', conversationId = '', token = '' } = {}) {
  const body = { language, persona }
  if (username) body.username = username
  if (deviceId) body.device_id = deviceId
  if (conversationId) body.conversation_id = conversationId
  const res = await fetch(`${CONFIG.backendUrl}/api/ana/greet`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', ...authHeaders(token) },
    body: JSON.stringify(body),
  })
  if (!res.ok) {
    const err = await res.text()
    throw new Error(`HTTP ${res.status}: ${err}`)
  }
  return res.json()
}

export async function fetchPersonas(token = '') {
  try {
    const headers = authHeaders(token)
    const res = await fetch(`${CONFIG.backendUrl}/api/personas`, { headers })
    if (res.ok) return res.json()
    return []
  } catch {
    return []
  }
}

export async function fetchModels(token = '') {
  try {
    const headers = authHeaders(token)
    const res = await fetch(`${CONFIG.backendUrl}/api/models`, { headers })
    if (res.ok) return res.json()
    return []
  } catch {
    return []
  }
}
