import './remote.css'
import { createClock } from './clock'
import { createHold } from './hold'
import { keepAwake } from './keepAwake'
import type { RemoteCommand, RemoteState } from './protocol'
import { isStale } from './watchdog'
import { type LastStatus, type RemoteViewInput, remoteView } from './view'

// Página do celular: liga ao notebook por WebSocket e manda os toques. Mensagens (RemoteBridge.cs / RemoteConnection.cs):
//   celular -> {t:'cmd',cmd,id,at} e {t:'ping',c}
//   notebook -> {t:'pong',c,h}, {t:'state',s}, {t:'page',ok}, {t:'ack',id,result}

const PING_MS = 1000
const ACK_MS = 2000
const NOTICE_MS = 5000
const RENDER_MS = 250
const PANIC_HOLD_MS = 1000
const BACKOFF_MS = [500, 1000, 2000, 4000]

const $ = <T extends HTMLElement>(id: string): T => document.getElementById(id) as T

const key = new URLSearchParams(location.search).get('k') ?? ''
const clock = createClock()

let socket: WebSocket | null = null
let conn: RemoteViewInput['conn'] = 'connecting'
let page = false
let state: RemoteState | null = null
let last: RemoteViewInput['last'] = null
let lastAt = 0
let attempt = 0
/** Toques mandados e se já passaram de 2 s sem resposta; uma resposta tardia ainda corrige o aviso. */
const pending = new Map<string, 'waiting' | 'unconfirmed'>()
const FORGET_MS = 30_000
let lastHeard = 0
let retryTimer: ReturnType<typeof setTimeout> | undefined
let pingTimer: ReturnType<typeof setInterval> | undefined

/** Id aleatório do toque. O notebook guarda as respostas por id, então não pode repetir entre celulares. */
function newId(): string {
  const bytes = new Uint8Array(16)
  crypto.getRandomValues(bytes)
  return Array.from(bytes, (b) => b.toString(16).padStart(2, '0')).join('')
}

function setLast(id: string, status: LastStatus): void {
  last = { id, status }
  lastAt = Date.now()
}

function onMessage(raw: unknown): void {
  if (typeof raw !== 'string') return
  let msg: Record<string, unknown>
  try {
    const parsed: unknown = JSON.parse(raw)
    if (typeof parsed !== 'object' || parsed === null) return
    msg = parsed as Record<string, unknown>
  } catch {
    return
  }
  switch (msg.t) {
    case 'pong':
      if (typeof msg.c === 'number' && typeof msg.h === 'number') clock.sample(msg.c, msg.h, Date.now())
      break
    case 'state':
      if (typeof msg.s === 'object' && msg.s !== null) state = msg.s as RemoteState
      break
    case 'page':
      page = msg.ok === true
      break
    case 'ack':
      if (typeof msg.id === 'string' && typeof msg.result === 'string' && pending.has(msg.id)) {
        pending.delete(msg.id)
        const result = msg.result
        const bad = result === 'late' || result === 'unavailable'
        // Toque antigo que deu certo não apaga o aviso do mais novo; o que falhou sempre avisa.
        if ((bad || last?.id === msg.id) && (bad || result === 'ok' || result === 'refused')) setLast(msg.id, result)
      }
      break
  }
  render()
}

function connect(): void {
  clearTimeout(retryTimer)
  conn = 'connecting'
  const ws = new WebSocket(`ws://${location.host}/ws?k=${encodeURIComponent(key)}`)
  socket = ws
  ws.onopen = () => {
    if (socket !== ws) return
    lastHeard = Date.now()
    conn = 'open'
    attempt = 0
    sendPing()
    clearInterval(pingTimer)
    pingTimer = setInterval(sendPing, PING_MS)
    render()
  }
  ws.onmessage = (e) => {
    if (socket !== ws) return
    lastHeard = Date.now()
    onMessage(e.data)
  }
  ws.onclose = () => drop(ws)
  ws.onerror = () => ws.close()
}

/** A conexão acabou (fechou ou ficou muda): mostra "Sem conexão" e tenta de novo com espera crescente. */
function drop(ws: WebSocket): void {
  if (socket !== ws) return
  socket = null
  clearInterval(pingTimer)
  conn = 'closed'
  page = false
  render()
  retryTimer = setTimeout(connect, BACKOFF_MS[Math.min(attempt++, BACKOFF_MS.length - 1)])
}

/** Socket "aberto" mas sem ouvir o notebook há 3 s: considera morto, fecha e reconecta. */
function checkAlive(): boolean {
  const ws = socket
  if (!ws || conn !== 'open' || !isStale(lastHeard, Date.now())) return true
  ws.close()
  drop(ws)
  return false
}

function sendPing(): void {
  if (!checkAlive()) return
  if (socket?.readyState === WebSocket.OPEN) socket.send(JSON.stringify({ t: 'ping', c: Date.now() }))
}

/** Manda o toque só se o socket está aberto: o celular não guarda toques para depois. */
function sendCommand(cmd: RemoteCommand): void {
  if (socket?.readyState !== WebSocket.OPEN || conn !== 'open') {
    setLast('', 'notSent')
    render()
    return
  }
  const id = newId()
  socket.send(JSON.stringify({ t: 'cmd', cmd, id, at: Date.now() + clock.offset() }))
  setLast(id, 'sent')
  pending.set(id, 'waiting')
  setTimeout(() => {
    if (pending.get(id) === 'waiting') {
      pending.set(id, 'unconfirmed')
      setLast(id, 'unconfirmed')
      render()
    }
  }, ACK_MS)
  setTimeout(() => pending.delete(id), FORGET_MS)
  render()
}

const els = {
  banner: $('banner'),
  playing: $('playing'),
  remaining: $('remaining'),
  wait: $('wait'),
  next: $('next'),
  go: $<HTMLButtonElement>('go'),
  lower: $<HTMLButtonElement>('lower'),
  mic: $<HTMLButtonElement>('mic'),
  panic: $<HTMLButtonElement>('panic'),
  notice: $('notice'),
}

function setText(el: HTMLElement, text: string | null): void {
  el.hidden = text === null
  if (text !== null && el.textContent !== text) el.textContent = text
}

function render(): void {
  if (last && last.status !== 'sent' && Date.now() - lastAt > NOTICE_MS) last = null
  const v = remoteView({ conn, page, state, offset: clock.offset(), now: Date.now(), last })
  setText(els.banner, key ? v.banner : 'Link inválido: leia o QR de novo')
  setText(els.playing, v.playing ?? 'Nada tocando')
  els.playing.hidden = false
  setText(els.remaining, v.remaining)
  setText(els.wait, v.wait)
  setText(els.next, v.next || '—')
  els.next.hidden = false
  els.go.textContent = v.goLabel
  els.go.disabled = !v.goEnabled
  els.lower.textContent = v.lowerLabel
  els.lower.disabled = !v.lowerEnabled
  els.mic.textContent = v.micLabel
  els.mic.classList.toggle('on', v.micOn)
  els.mic.disabled = !v.panicEnabled
  els.panic.disabled = !v.panicEnabled
  if (!v.panicEnabled) hold.up()
  els.notice.textContent = v.notice ?? ''
}

// Pânico: só dispara segurando o tempo todo. O anel enche enquanto segura.
const hold = createHold(PANIC_HOLD_MS, () => {
  sendCommand('panic')
  if (navigator.vibrate) navigator.vibrate(80)
})
let raf = 0
function paintRing(): void {
  const p = hold.progress(performance.now())
  els.panic.style.setProperty('--p', String(p))
  els.panic.classList.toggle('holding', p > 0)
  raf = p > 0 && p < 1 ? requestAnimationFrame(paintRing) : 0
}
function startHold(e: PointerEvent): void {
  e.preventDefault()
  els.panic.setPointerCapture?.(e.pointerId)
  hold.down()
  if (!raf) raf = requestAnimationFrame(paintRing)
}
function endHold(): void {
  hold.up()
  cancelAnimationFrame(raf)
  raf = 0
  paintRing()
}
els.panic.addEventListener('pointerdown', startHold)
els.panic.addEventListener('pointerup', endHold)
els.panic.addEventListener('pointercancel', endHold)
els.panic.addEventListener('lostpointercapture', endHold)

els.go.addEventListener('click', () => sendCommand('go'))
els.lower.addEventListener('click', () => sendCommand('lowerRaise'))
els.mic.addEventListener('click', () => sendCommand('duck'))
// Segurar um botão não abre menu de contexto nem seleciona texto.
document.addEventListener('contextmenu', (e) => e.preventDefault())

keepAwake()
// Ao voltar para a página (tela acesa de novo), não espera a próxima tentativa: reconecta já.
document.addEventListener('visibilitychange', () => {
  if (document.visibilityState !== 'visible' || !key) return
  checkAlive()
  if (!socket) connect()
})
render()
setInterval(render, RENDER_MS)
if (key) connect()
else conn = 'closed'
