import { isPreviewId } from '../audio/decisions'
import type { ChannelInfo, ChannelStatus } from '../audio/types'
import { isVideoCue, PHOTO_FADE_MS, SLIDE_FADE_MS } from '../domain/screen'
import type { Cue } from '../domain/types'
import { contentFor } from './contentFor'
import {
  clearStack,
  EMPTY_STACK,
  pushEntry,
  removeEntry,
  toggleBlank,
  type ScreenEntry,
  type ScreenStack,
} from './screenStack'
import { msToNextSlide, slideIndex } from './slideshow'
import type { ProjectorController } from './types'
import type { ScreenApi, ScreenContent } from './view'

// O controle do que aparece no telão: ouve o motor (vídeo com som e música com imagem presa entram quando
// tocam e saem quando acabam, param ou entram em fade-out), recebe as fotos e sequências do roteiro, mantém a
// pilha (screenStack.ts) e manda o que está à mostra para a janela do telão e para a prévia. Foto que não
// está neste computador conta como ausente: mostra a de baixo. Tudo de fora entra por `ProjectorDeps`.

/** O vídeo em loop sem som de uma imagem presa (um <video muted loop> do controle). */
export interface LoopVideo {
  stream(): MediaStream
  dispose(): void
}

export interface ProjectorDeps {
  subscribeEngine(fn: (snapshot: { channels: readonly ChannelInfo[] }) => void): () => void
  addEndListener(fn: (cueId: string, channelId: string, cut: boolean) => void): () => void
  videoOf(channelId: string): HTMLVideoElement | null
  /** Quanto falta do fade-out do som do canal (s; 0 = nenhum): a imagem sai junto. */
  fadeLeftOf(channelId: string): number
  cueOf(cueId: string): Cue | undefined
  photoUrl(assetId: string): string | null
  releasePhotoUrl(assetId: string): void
  fixedImageId(): string | null
  screen(): ScreenApi | null
  preview(content: ScreenContent): void
  /** A pilha mudou (Tocando agora, botão Telão). */
  publish(entries: readonly ScreenEntry[], blank: boolean): void
  /** Começa o vídeo em loop sem som (`file` na pasta `midia`); `null` = não deu. */
  loopVideo(file: string): LoopVideo | null
  now(): number
  setTimer(fn: () => void, ms: number): unknown
  clearTimer(id: unknown): void
  /** Aviso ao operador (o controle já garante uma vez por vídeo). */
  toastOnce(message: string): void
}

export interface ProjectorControl extends ProjectorController {
  /** A janela do telão abriu de novo (começa preta): mostra o que está à mostra, sem fusão. */
  refresh(): void
  /** Algo de fora mudou (a imagem da tela fixa): mostra se o que está à mostra mudou. */
  update(): void
  dispose(): void
}

/** Canal que já não ocupa o telão. */
const LEAVING: ReadonlySet<ChannelStatus> = new Set<ChannelStatus>(['fading', 'stopping', 'ended', 'error'])
/** Folga depois da fusão antes de soltar o que saiu (URL da foto, captura, vídeo em loop). */
const RELEASE_SLACK_MS = 150

const FIXED = 'fixed:'

/** Identifica o que está à mostra (troca de foto da sequência conta como troca). */
function keyOf(entry: ScreenEntry, now: number): string {
  if (entry.kind !== 'slideshow') return entry.id
  return `${entry.id}#${slideIndex(entry.startedAt, now, entry.assetIds.length, entry.seconds)}`
}

export function createProjectorController(deps: ProjectorDeps): ProjectorControl {
  let stack: ScreenStack = EMPTY_STACK
  /** Canal → id da entrada dele na pilha. */
  const tracked = new Map<string, string>()
  /** Canais que já saíram (ou não têm imagem): não entram de novo. */
  const finished = new Set<string>()
  const toasted = new Set<string>()
  const loops = new Map<string, LoopVideo>()

  // A tela começa preta (a janela nova também): sem imagem fixa, nada a mostrar.
  let shownKey = FIXED
  let shownEntry: ScreenEntry | null = null
  /** O que o conteúdo à mostra segura (solto depois da próxima fusão). */
  let held: Array<() => void> = []
  /** Solturas marcadas para depois da fusão (o `dispose` faz todas na hora). */
  const pending = new Map<unknown, () => void>()
  let slideTimer: unknown = null

  const later = (ms: number, fn: () => void): void => {
    const id = deps.setTimer(() => {
      pending.delete(id)
      fn()
    }, ms)
    pending.set(id, fn)
  }

  const publish = (): void => deps.publish([...stack.entries], stack.blank)

  const clearSlideTimer = (): void => {
    if (slideTimer !== null) deps.clearTimer(slideTimer)
    slideTimer = null
  }

  /** Monta o conteúdo, anotando o que precisa ser solto quando ele sair da tela. */
  const build = (entry: ScreenEntry | null): { content: ScreenContent; release: Array<() => void> } | null => {
    const release: Array<() => void> = []
    const content = contentFor(entry, {
      videoOf: deps.videoOf,
      loopStream: (id) => loops.get(id)?.stream() ?? null,
      photoUrl: (id) => {
        const url = deps.photoUrl(id)
        if (url) release.push(() => deps.releasePhotoUrl(id))
        return url
      },
      fixedImageId: deps.fixedImageId,
      now: deps.now,
    })
    if (!content) {
      for (const r of release) r()
      return null
    }
    // A captura do vídeo do motor é nova a cada vez: para depois de sair. A do loop é do próprio loop.
    if (content.kind === 'stream' && entry?.kind === 'video') {
      const stream = content.stream
      release.push(() => {
        for (const t of stream.getTracks()) t.stop()
      })
    }
    return { content, release }
  }

  const show = (content: ScreenContent, fadeMs: number, release: Array<() => void>): void => {
    deps.screen()?.show(content, fadeMs)
    deps.preview(content)
    const old = held
    held = release
    if (old.length > 0) later(fadeMs + RELEASE_SLACK_MS, () => old.forEach((r) => r()))
  }

  const schedule = (): void => {
    clearSlideTimer()
    const e = shownEntry
    if (e?.kind !== 'slideshow') return
    slideTimer = deps.setTimer(() => {
      slideTimer = null
      render(SLIDE_FADE_MS, false)
    }, msToNextSlide(e.startedAt, deps.now(), e.seconds))
  }

  /** Mostra o que está à mostra agora, se mudou (ou sempre, com `force`). */
  function render(fadeMs: number, force: boolean): void {
    const now = deps.now()
    const candidates = stack.blank ? [] : [...stack.entries].reverse()
    let chosen: { entry: ScreenEntry | null; key: string } | null = null
    let built: ReturnType<typeof build> = null
    for (const entry of candidates) {
      const key = keyOf(entry, now)
      if (key === shownKey && !force) {
        chosen = { entry, key }
        break
      }
      built = build(entry)
      if (built) {
        chosen = { entry, key }
        break
      }
    }
    if (!chosen) {
      const key = FIXED + (deps.fixedImageId() ?? '')
      chosen = { entry: null, key }
      if (key !== shownKey || force) built = build(null)
    }
    shownEntry = chosen.entry
    if (built) {
      shownKey = chosen.key
      show(built.content, fadeMs, built.release)
    }
    schedule()
  }

  const changed = (fadeMs = PHOTO_FADE_MS): void => {
    publish()
    render(fadeMs, false)
  }

  /** Tira a entrada do canal (e solta o loop dele depois da fusão de `fadeMs`). */
  const dropChannel = (channelId: string, fadeMs = PHOTO_FADE_MS): boolean => {
    finished.add(channelId)
    const id = tracked.get(channelId)
    if (id === undefined) return false
    tracked.delete(channelId)
    stack = removeEntry(stack, id)
    const loop = loops.get(id)
    if (loop) {
      loops.delete(id)
      later(fadeMs + RELEASE_SLACK_MS, () => loop.dispose())
    }
    return true
  }

  /** Canal que começou a tocar: a entrada dele (ou `null`, sem imagem) e a fusão de entrada. */
  const enter = (c: ChannelInfo): number | null => {
    const cue = deps.cueOf(c.cueId)
    if (!cue) return null
    if (isVideoCue(cue)) {
      stack = pushEntry(stack, { kind: 'video', id: c.id, channelId: c.id })
      tracked.set(c.id, c.id)
      if (!deps.screen() && !toasted.has(c.id)) {
        toasted.add(c.id)
        deps.toastOnce(`Telão fechado: ${c.name} está tocando só o som`)
      }
      return Math.max(PHOTO_FADE_MS, cue.fadeIn * 1000)
    }
    if (!cue.screen) return null
    if (cue.screen.kind === 'video') {
      const loop = deps.loopVideo(cue.screen.video.file)
      if (loop) loops.set(c.id, loop)
    }
    stack = pushEntry(stack, { kind: 'attached', id: c.id, channelId: c.id, screen: cue.screen })
    tracked.set(c.id, c.id)
    return PHOTO_FADE_MS
  }

  const onSnapshot = (snapshot: { channels: readonly ChannelInfo[] }): void => {
    let dirty = false
    /** Fusão de quem entrou por cima (vale mais) e de quem saiu de cima (a do fade do som). */
    let enterFade: number | null = null
    let leaveFade = PHOTO_FADE_MS
    const shownId = shownEntry?.id
    const present = new Set<string>()
    for (const c of snapshot.channels) {
      present.add(c.id)
      if (isPreviewId(c.cueId)) continue
      if (LEAVING.has(c.status)) {
        // A imagem sai junto com o som: o resto do fade dele (fim da faixa, Abaixar e parar), no mínimo 0,5 s.
        const fade = Math.max(PHOTO_FADE_MS, deps.fadeLeftOf(c.id) * 1000)
        if (tracked.get(c.id) === shownId) leaveFade = Math.max(leaveFade, fade)
        if (dropChannel(c.id, fade)) dirty = true
        continue
      }
      if (c.status !== 'playing' || tracked.has(c.id) || finished.has(c.id)) continue
      const fade = enter(c)
      if (fade === null) {
        finished.add(c.id) // sem imagem: não olha de novo
        continue
      }
      dirty = true
      enterFade = fade
    }
    for (const id of tracked.keys()) if (!present.has(id) && dropChannel(id)) dirty = true
    for (const id of finished) if (!present.has(id)) finished.delete(id)
    for (const id of toasted) if (!present.has(id)) toasted.delete(id)
    if (dirty) changed(enterFade ?? leaveFade)
  }

  const offEngine = deps.subscribeEngine(onSnapshot)
  const offEnd = deps.addEndListener((_cueId, channelId) => {
    if (dropChannel(channelId)) changed()
  })

  return {
    show(entry) {
      stack = pushEntry(stack, entry)
      changed()
    },
    remove(id) {
      const channel = [...tracked.entries()].find(([, entryId]) => entryId === id)?.[0]
      if (channel !== undefined) dropChannel(channel)
      else stack = removeEntry(stack, id)
      changed()
    },
    clearAll(fadeMs) {
      const fade = Math.max(PHOTO_FADE_MS, fadeMs ?? 0)
      for (const channelId of tracked.keys()) dropChannel(channelId, fade)
      stack = clearStack(stack)
      changed(fade)
    },
    toggleBlank() {
      stack = toggleBlank(stack)
      changed()
    },
    refresh() {
      render(0, true)
    },
    update() {
      render(PHOTO_FADE_MS, false)
    },
    dispose() {
      offEngine()
      offEnd()
      clearSlideTimer()
      for (const [id, fn] of pending) {
        deps.clearTimer(id)
        fn()
      }
      pending.clear()
      for (const r of held) r()
      held = []
      for (const loop of loops.values()) loop.dispose()
      loops.clear()
    },
  }
}
