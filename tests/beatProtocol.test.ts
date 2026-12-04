import { describe, expect, it } from 'vitest'
import {
  BEAT_PREFIX,
  MAX_BEAT_CHUNKS,
  beatBufferBytes,
  beatCancelMessage,
  beatInputReadyMessage,
  beatInputView,
  beatOutputViews,
  beatStartMessage,
  readBeatBufferInfo,
  readBeatHostMessage,
} from '../src/services/beatProtocol'

const ID = '3f2c8a1e-9b7d-4c1a-8e2f-0a1b2c3d4e5f'
const type = (name: string) => `stagecue:beats:${name}`

/** Valores por trecho: entrada (1500 quadros × 128 faixas), batida e tempo forte (1500 cada). */
const INPUT = 1500 * 128
const OUTPUT = 1500

describe('batidas: mensagens para o app', () => {
  it('pedido, entrada pronta e cancelar têm o formato que o app confere', () => {
    expect(BEAT_PREFIX).toBe('stagecue:beats:')
    expect(beatStartMessage(ID, 3)).toEqual({ type: 'stagecue:beats:start', id: ID, chunks: 3, frames: 1500, bins: 128 })
    expect(beatInputReadyMessage(ID)).toEqual({ type: 'stagecue:beats:input-ready', id: ID })
    expect(beatCancelMessage(ID)).toEqual({ type: 'stagecue:beats:cancel', id: ID })
  })
})

describe('batidas: mensagens do app conferidas', () => {
  it('progresso, fim (frames = trechos) e cancelado válidos', () => {
    expect(readBeatHostMessage({ type: type('progress'), id: ID, done: 0, total: 3 })).toEqual({ kind: 'progress', id: ID, done: 0, total: 3 })
    expect(readBeatHostMessage({ type: type('progress'), id: ID, done: 3, total: 3 })).toEqual({ kind: 'progress', id: ID, done: 3, total: 3 })
    expect(readBeatHostMessage({ type: type('done'), id: ID, chunks: 3 })).toEqual({ kind: 'done', id: ID, frames: 3 })
    expect(readBeatHostMessage({ type: type('done'), id: ID, chunks: MAX_BEAT_CHUNKS })).toEqual({ kind: 'done', id: ID, frames: 64 })
    expect(readBeatHostMessage({ type: type('canceled'), id: ID })).toEqual({ kind: 'canceled', id: ID })
  })

  it('erro com e sem `fatal` (só `fatal: true` conta)', () => {
    expect(readBeatHostMessage({ type: type('error'), id: ID, message: '  Outra análise ou separação em andamento.  ' })).toStrictEqual({
      kind: 'error',
      id: ID,
      message: 'Outra análise ou separação em andamento.',
    })
    expect(readBeatHostMessage({ type: type('error'), id: ID, message: 'O modelo de batidas está danificado.', fatal: true })).toStrictEqual({
      kind: 'error',
      id: ID,
      message: 'O modelo de batidas está danificado.',
      fatal: true,
    })
    for (const fatal of [false, 'sim', 1, null]) {
      expect(readBeatHostMessage({ type: type('error'), id: ID, message: 'Falhou.', fatal })).toStrictEqual({ kind: 'error', id: ID, message: 'Falhou.' })
    }
  })

  it('erro com `busy`: recusa passageira (outra análise ou a separação ocupada); só `busy: true` conta', () => {
    expect(readBeatHostMessage({ type: type('error'), id: ID, message: 'Outra análise ou separação em andamento.', busy: true })).toStrictEqual({
      kind: 'error',
      id: ID,
      message: 'Outra análise ou separação em andamento.',
      busy: true,
    })
    for (const busy of [false, 'sim', 1, null]) {
      expect(readBeatHostMessage({ type: type('error'), id: ID, message: 'Falhou.', busy })).toStrictEqual({ kind: 'error', id: ID, message: 'Falhou.' })
    }
  })

  it('erro longo demais é cortado', () => {
    const message = readBeatHostMessage({ type: type('error'), id: ID, message: 'x'.repeat(5000), fatal: true })
    expect(message?.kind === 'error' && message.message.length).toBe(300)
  })

  it('recusa o que foge do formato: prefixo errado, id inválido, trechos fora de 1..64, erro vazio', () => {
    const bad: unknown[] = [
      null,
      undefined,
      42,
      'stagecue:closing',
      { type: 'stagecue:separate:done', id: ID, frames: 3 },
      { type: 'stagecue:separate:error', id: ID, message: 'Falhou.' },
      { type: 'stagecue:beat:done', id: ID, chunks: 3 },
      { type: 'beats:done', id: ID, chunks: 3 },
      { type: type('done'), id: 'a b', chunks: 3 },
      { type: type('done'), id: '', chunks: 3 },
      { type: type('done'), id: 'x'.repeat(65), chunks: 3 },
      { type: type('done'), id: 42, chunks: 3 },
      { type: type('done'), chunks: 3 },
      { type: type('done'), id: ID, chunks: 0 },
      { type: type('done'), id: ID, chunks: 65 },
      { type: type('done'), id: ID, chunks: 1.5 },
      { type: type('done'), id: ID, chunks: '3' },
      { type: type('done'), id: ID, chunks: Number.NaN },
      { type: type('done'), id: ID, frames: 3 }, // o fim diz os trechos em `chunks`
      { type: type('progress'), id: ID, done: 4, total: 3 },
      { type: type('progress'), id: ID, done: -1, total: 3 },
      { type: type('progress'), id: ID, done: 0.5, total: 3 },
      { type: type('progress'), id: ID, done: 0, total: 0 },
      { type: type('progress'), id: ID, done: 0, total: 65 },
      { type: type('progress'), id: ID, done: '1', total: 3 },
      { type: type('error'), id: ID, message: '   ' },
      { type: type('error'), id: ID, message: '' },
      { type: type('error'), id: ID, message: 42, fatal: true },
      { type: type('error'), id: ID, fatal: true },
      { type: type('error'), id: 'a b', message: 'Falhou.' },
      { type: type('start'), id: ID, chunks: 3 },
      { type: type('buffer'), id: ID, chunks: 3 },
      { type: type('qualquer'), id: ID },
    ]
    for (const data of bad) expect(readBeatHostMessage(data)).toBeNull()
  })

  it('dados do buffer compartilhado: só os das batidas, com 1 a 64 trechos', () => {
    expect(readBeatBufferInfo({ type: type('buffer'), id: ID, chunks: 1 })).toEqual({ id: ID, frames: 1 })
    expect(readBeatBufferInfo({ type: type('buffer'), id: ID, chunks: 64 })).toEqual({ id: ID, frames: 64 })
    const bad: unknown[] = [
      undefined,
      null,
      'stagecue:beats:buffer',
      { type: type('buffer'), id: ID, chunks: 0 },
      { type: type('buffer'), id: ID, chunks: 65 },
      { type: type('buffer'), id: ID, chunks: 2.5 },
      { type: type('buffer'), id: ID, chunks: '2' },
      { type: type('buffer'), id: ID, frames: 2 },
      { type: type('buffer'), id: 'a b', chunks: 2 },
      { type: type('buffer'), id: '', chunks: 2 },
      { type: 'stagecue:separate:buffer', id: ID, frames: 2 },
      { type: 'stagecue:separate:buffer', id: ID, chunks: 2 },
      { type: type('done'), id: ID, chunks: 2 },
    ]
    for (const data of bad) expect(readBeatBufferInfo(data)).toBeNull()
  })
})

describe('batidas: buffer compartilhado', () => {
  it('tamanho: trechos × 1500 quadros × (128 + 2) float32', () => {
    expect(beatBufferBytes(1)).toBe(1500 * 130 * 4)
    expect(beatBufferBytes(3)).toBe(3 * 1500 * 130 * 4)
  })

  it('as entradas vêm primeiro, depois as batidas e por fim os tempos fortes, sem se sobrepor', () => {
    const chunks = 2
    const buffer = new ArrayBuffer(beatBufferBytes(chunks))
    const input = beatInputView(buffer, chunks)
    const { beat, downbeat } = beatOutputViews(buffer, chunks)
    for (const view of [input, beat, downbeat]) expect(view.buffer).toBe(buffer) // sem cópia
    expect([input.byteOffset, input.length]).toEqual([0, chunks * INPUT])
    expect([beat.byteOffset, beat.length]).toEqual([chunks * INPUT * 4, chunks * OUTPUT])
    expect([downbeat.byteOffset, downbeat.length]).toEqual([(chunks * INPUT + chunks * OUTPUT) * 4, chunks * OUTPUT])

    input.fill(1)
    beat.fill(2)
    downbeat.fill(3)
    const all = new Float32Array(buffer)
    expect(all.subarray(0, chunks * INPUT).every((v) => v === 1)).toBe(true)
    expect(all.subarray(chunks * INPUT, chunks * (INPUT + OUTPUT)).every((v) => v === 2)).toBe(true)
    expect(all.subarray(chunks * (INPUT + OUTPUT)).every((v) => v === 3)).toBe(true)
    expect(all.length).toBe(chunks * (INPUT + 2 * OUTPUT))
  })

  it('trecho a trecho: o trecho 1 começa logo depois do trecho 0 em cada parte', () => {
    const chunks = 2
    const buffer = new ArrayBuffer(beatBufferBytes(chunks))
    const all = new Float32Array(buffer)
    // Trecho 1, quadro 7, faixa 5 na entrada; trecho 1, quadro 7 nas saídas.
    all[INPUT + 7 * 128 + 5] = 11
    all[chunks * INPUT + OUTPUT + 7] = 22
    all[chunks * INPUT + chunks * OUTPUT + OUTPUT + 7] = 33
    const { beat, downbeat } = beatOutputViews(buffer, chunks)
    expect(beatInputView(buffer, chunks)[INPUT + 7 * 128 + 5]).toBe(11)
    expect(beat[OUTPUT + 7]).toBe(22)
    expect(downbeat[OUTPUT + 7]).toBe(33)
  })

  it('nada é lido fora do buffer: buffer menor que o combinado ou trechos inválidos dão RangeError', () => {
    const short = new ArrayBuffer(beatBufferBytes(2) - 4)
    expect(() => beatInputView(short, 2)).toThrow(RangeError)
    expect(() => beatOutputViews(short, 2)).toThrow(RangeError)
    const one = new ArrayBuffer(beatBufferBytes(1))
    for (const chunks of [0, -1, 1.5, Number.NaN, 65]) {
      expect(() => beatInputView(one, chunks)).toThrow(RangeError)
      expect(() => beatOutputViews(one, chunks)).toThrow(RangeError)
    }
  })
})
