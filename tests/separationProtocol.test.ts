import { describe, expect, it } from 'vitest'
import { HostSilentError, openJobChannel } from '../src/services/separationHost'
import {
  MAX_SEPARATION_SECONDS,
  bufferBytes,
  cancelMessage,
  durationProblem,
  formatRemaining,
  inputReadyMessage,
  isJobId,
  planeView,
  readBufferInfo,
  readHostMessage,
  remainingSeconds,
  separationBlock,
  startMessage,
  tooManyFrames,
  type SeparationConditions,
} from '../src/services/separationProtocol'
import { FakeHost } from './fakeSeparationHost'

const ID = '3f2c8a1e-9b7d-4c1a-8e2f-0a1b2c3d4e5f'

describe('separação: mensagens para o app', () => {
  it('pedido, áudio pronto e cancelar têm o formato que o app confere', () => {
    expect(startMessage(ID, 44100)).toEqual({
      type: 'stagecue:separate:start',
      id: ID,
      frames: 44100,
      sampleRate: 44100,
      channels: 2,
    })
    expect(inputReadyMessage(ID)).toEqual({ type: 'stagecue:separate:input-ready', id: ID })
    expect(cancelMessage(ID)).toEqual({ type: 'stagecue:separate:cancel', id: ID })
  })

  it('id: só letras, números, "-" e "_", de 1 a 64 caracteres', () => {
    expect(isJobId(ID)).toBe(true)
    expect(isJobId('a_b-C9')).toBe(true)
    expect(isJobId('')).toBe(false)
    expect(isJobId('x'.repeat(65))).toBe(false)
    expect(isJobId('a b')).toBe(false)
    expect(isJobId('<script>')).toBe(false)
    expect(isJobId(42)).toBe(false)
  })
})

describe('separação: mensagens do app conferidas', () => {
  const type = (name: string) => `stagecue:separate:${name}`

  it('progresso, fim, cancelado e erro válidos', () => {
    expect(readHostMessage({ type: type('progress'), id: ID, done: 3, total: 42 })).toEqual({ kind: 'progress', id: ID, done: 3, total: 42 })
    expect(readHostMessage({ type: type('done'), id: ID, frames: 1000 })).toEqual({ kind: 'done', id: ID, frames: 1000 })
    expect(readHostMessage({ type: type('canceled'), id: ID })).toEqual({ kind: 'canceled', id: ID })
    expect(readHostMessage({ type: type('error'), id: ID, message: '  Falhou.  ' })).toEqual({ kind: 'error', id: ID, message: 'Falhou.' })
  })

  it('recusa o que foge do formato', () => {
    const bad: unknown[] = [
      null,
      'stagecue:closing',
      42,
      { type: 'stagecue:close-state', id: ID },
      { type: type('progress'), id: 'a b', done: 1, total: 2 },
      { type: type('progress'), id: ID, done: -1, total: 2 },
      { type: type('progress'), id: ID, done: 3, total: 2 },
      { type: type('progress'), id: ID, done: 1.5, total: 2 },
      { type: type('progress'), id: ID, done: 0, total: 0 },
      { type: type('progress'), id: ID, done: '1', total: 2 },
      { type: type('done'), id: ID, frames: 0 },
      { type: type('done'), id: ID, frames: Number.NaN },
      { type: type('done'), id: ID, frames: (MAX_SEPARATION_SECONDS + 2) * 44100 },
      { type: type('error'), id: ID, message: '   ' },
      { type: type('error'), id: ID },
      { type: type('start'), id: ID, frames: 10 },
      { type: type('qualquer'), id: ID },
    ]
    for (const data of bad) expect(readHostMessage(data)).toBeNull()
  })

  it('erro longo demais é cortado (nada de texto gigante na janela)', () => {
    const message = readHostMessage({ type: type('error'), id: ID, message: 'x'.repeat(5000) })
    expect(message?.kind === 'error' && message.message.length).toBe(300)
  })

  it('dados do buffer compartilhado: só os da separação', () => {
    expect(readBufferInfo({ type: type('buffer'), id: ID, frames: 500 })).toEqual({ id: ID, frames: 500 })
    expect(readBufferInfo({ type: type('buffer'), id: ID, frames: 0 })).toBeNull()
    expect(readBufferInfo({ type: type('buffer'), id: '', frames: 5 })).toBeNull()
    expect(readBufferInfo({ type: 'outra-coisa', id: ID, frames: 5 })).toBeNull()
    expect(readBufferInfo(undefined)).toBeNull()
  })
})

describe('separação: buffer de 4 planos', () => {
  it('cada plano tem `frames` amostras, um depois do outro', () => {
    const frames = 10
    const buffer = new ArrayBuffer(bufferBytes(frames))
    expect(buffer.byteLength).toBe(160)
    planeView(buffer, frames, 2).fill(7)
    const all = new Float32Array(buffer)
    expect(all.slice(20, 30).every((v) => v === 7)).toBe(true)
    expect(all.slice(0, 20).every((v) => v === 0)).toBe(true)
    expect(all.slice(30).every((v) => v === 0)).toBe(true)
  })

  it('nada é lido fora do buffer: plano inválido ou buffer menor dão erro', () => {
    expect(() => planeView(new ArrayBuffer(bufferBytes(10) - 4), 10, 0)).toThrow(RangeError)
    expect(() => planeView(new ArrayBuffer(bufferBytes(10)), 10, 4)).toThrow(RangeError)
    expect(() => planeView(new ArrayBuffer(bufferBytes(10)), 10, -1)).toThrow(RangeError)
  })
})

describe('separação: quando pode', () => {
  const ok: SeparationConditions = {
    desktop: true,
    sharedBuffers: true,
    mode: 'edit',
    playing: false,
    running: false,
    hasAudio: true,
    duration: 240,
  }

  it('pode: app de Windows, modo edição, silêncio e áudio de até 15 min', () => {
    expect(separationBlock(ok)).toBeNull()
    expect(separationBlock({ ...ok, duration: 15 * 60 })).toBeNull()
  })

  it('no navegador fica desabilitado, com a dica', () => {
    expect(separationBlock({ ...ok, desktop: false, sharedBuffers: false })).toBe('Disponível no app de Windows')
  })

  it('no app de Windows com um WebView2 Runtime sem buffers compartilhados: pede para atualizar', () => {
    expect(separationBlock({ ...ok, sharedBuffers: false })).toBe('Atualize o WebView2 Runtime para separar a voz')
  })

  it('ao vivo, tocando, outra separação ou sem áudio: não', () => {
    expect(separationBlock({ ...ok, mode: 'live' })).toBe('Só no modo edição')
    expect(separationBlock({ ...ok, playing: true })).toMatch(/Pare o som/)
    expect(separationBlock({ ...ok, running: true })).toBe('Já há uma separação em andamento')
    expect(separationBlock({ ...ok, hasAudio: false })).toBe('Escolha o áudio da faixa primeiro')
  })

  it('recusa com frase clara: duração desconhecida ou mais de 15 min', () => {
    expect(separationBlock({ ...ok, duration: 0 })).toBe('Não dá para separar: a duração deste áudio é desconhecida.')
    expect(durationProblem(Number.NaN)).toMatch(/desconhecida/)
    expect(durationProblem(Number.POSITIVE_INFINITY)).toMatch(/desconhecida/)
    expect(separationBlock({ ...ok, duration: 15 * 60 + 1 })).toBe('Não dá para separar faixas com mais de 15 minutos.')
  })

  it('o áudio decodificado também é conferido (a duração do arquivo pode mentir)', () => {
    expect(tooManyFrames(15 * 60 * 44100)).toBe(false)
    expect(tooManyFrames(15 * 60 * 44100 + 22050)).toBe(false) // folga de 0,5 s
    expect(tooManyFrames(15 * 60 * 44100 + 22051)).toBe(true)
  })
})

describe('separação: tempo estimado', () => {
  it('média dos trechos prontos vezes os que faltam', () => {
    expect(remainingSeconds(10_000, 5, 42)).toBeCloseTo(74, 5)
    expect(remainingSeconds(0, 0, 42)).toBeNull()
    expect(remainingSeconds(5000, 0, 42)).toBeNull()
    expect(formatRemaining(null)).toBe('Calculando o tempo…')
    expect(formatRemaining(30)).toBe('Falta menos de 1 min')
    expect(formatRemaining(150)).toBe('Faltam cerca de 3 min')
  })
})

describe('separação: canal de uma separação com o app', () => {
  const never = new AbortController().signal

  it('só os eventos desta separação, na ordem; buffers de outra são soltos na hora', async () => {
    const host = new FakeHost()
    const channel = openJobChannel(host, 'job1')
    const other = host.give('job0', 4)
    const mine = host.give('job1', 4)
    const repeated = host.give('job1', 4)
    host.emit({ type: 'stagecue:separate:progress', id: 'job0', done: 1, total: 2 })
    host.emit({ type: 'stagecue:separate:progress', id: 'job1', done: 1, total: 2 })
    host.emit({ type: 'stagecue:separate:done', id: 'job1', frames: 4 })
    expect(host.released).toEqual([other, repeated])
    expect(await channel.next(never, 1000)).toMatchObject({ kind: 'buffer', buffer: mine, frames: 4 })
    expect(await channel.next(never, 1000)).toEqual({ kind: 'progress', id: 'job1', done: 1, total: 2 })
    expect(await channel.next(never, 1000)).toEqual({ kind: 'done', id: 'job1', frames: 4 })
    channel.close()
  })

  it('app calado: desiste no prazo; cancelar rejeita com o motivo', async () => {
    const host = new FakeHost()
    const channel = openJobChannel(host, 'job1')
    await expect(channel.next(never, 20)).rejects.toBeInstanceOf(HostSilentError)
    const abort = new AbortController()
    const waiting = channel.next(abort.signal, 10_000)
    abort.abort(new Error('ao vivo'))
    await expect(waiting).rejects.toThrow('ao vivo')
    channel.close()
  })

  it('fechar solta o buffer que ninguém pegou; o que chega depois também é solto', () => {
    const host = new FakeHost()
    const channel = openJobChannel(host, 'job1')
    const first = host.give('job1', 4)
    channel.close()
    const late = host.give('job1', 4)
    expect(host.released).toEqual([first, late])
  })
})
