import { describe, expect, it } from 'vitest'
import { DEFAULT_SETTINGS, createCue } from '../src/domain/defaults'
import { RHYTHM_VERSION } from '../src/domain/rhythm'
import type { AssetMeta, AssetRhythm, Cue } from '../src/domain/types'
import { rhythmTargets, smartFollowing, vampRhythmRequest } from '../src/services/rhythmQueue'

// Repetir trecho e a fila de ritmo: a faixa com trecho também precisa das batidas (o encaixe dos marcadores e o
// trecho padrão), e o editor pede o áudio dela na frente sem tomar o lugar do pedido da troca inteligente. A fila
// analisando de verdade: tests/rhythmQueue.test.ts.

/** Áudio com o volume medido; sem forma de onda e sem ritmo (ou com o ritmo dado). */
const meta = (id: string, rhythm: AssetRhythm | null = null): AssetMeta => ({
  id,
  projectId: 'p1',
  name: `${id}.mp3`,
  mimeType: 'audio/mpeg',
  size: 1,
  duration: 60,
  createdAt: 1,
  loudness: { status: 'measured', lufs: -14, peak: -1 },
  waveform: null,
  rhythm,
})
const assets = Object.fromEntries(['a1', 'a2', 'a3'].map((id) => [id, meta(id)]))

const smart = (id: string, assetId: string | null, extra: Partial<Cue> = {}): Cue =>
  createCue({ id, name: id, assetId, autoFollow: true, smartFollow: true, ...extra })
const plain = (id: string, assetId: string | null, extra: Partial<Cue> = {}): Cue => createCue({ id, name: id, assetId, ...extra })
const VAMP: Partial<Cue> = { vamp: true, vampStart: 10, vampEnd: 20 }

const ANALYZED: AssetRhythm = {
  status: 'analyzed',
  version: RHYTHM_VERSION,
  beats: Float32Array.of(1, 1.5),
  downbeats: Float32Array.of(1),
  strength: Uint8Array.of(200, 180),
}
const FAILED: AssetRhythm = { status: 'failed', version: RHYTHM_VERSION }

describe('fila de ritmo: faixas com o Repetir trecho', () => {
  it('a faixa com trecho entra: só o áudio dela (sem a próxima), na ordem do roteiro e sem repetir', () => {
    expect(rhythmTargets([plain('c1', 'a1'), plain('c2', 'a2', VAMP), plain('c3', 'a3')], assets, DEFAULT_SETTINGS)).toEqual(['a2'])
    const mixed = [plain('c1', 'a3', VAMP), smart('c2', 'a1'), plain('c3', 'a2'), plain('c4', 'a3', VAMP), plain('c5', null, VAMP)]
    expect(rhythmTargets(mixed, assets, DEFAULT_SETTINGS)).toEqual(['a3', 'a1', 'a2'])
  })

  it('troca inteligente valendo numa faixa: emenda ligada (da faixa ou do roteiro), a opção e sem Repetir', () => {
    expect(smartFollowing(smart('c1', 'a1'), DEFAULT_SETTINGS)).toBe(true)
    expect(smartFollowing(plain('c1', 'a1'), DEFAULT_SETTINGS)).toBe(false)
    expect(smartFollowing(smart('c1', 'a1', { loop: true }), DEFAULT_SETTINGS)).toBe(false)
    expect(smartFollowing(plain('c1', 'a1'), { ...DEFAULT_SETTINGS, sequenceFollow: true, sequenceSmartFollow: true })).toBe(true)
  })

  it('editor com o trecho ligado: pede o áudio da faixa na frente só se falta o ritmo dele e a troca inteligente não pediu', () => {
    const cue = plain('c1', 'a1', VAMP)
    expect(vampRhythmRequest(cue, meta('a1'), DEFAULT_SETTINGS)).toBe('a1')
    expect(vampRhythmRequest(cue, meta('a1', ANALYZED), DEFAULT_SETTINGS)).toBeNull()
    expect(vampRhythmRequest(cue, meta('a1', FAILED), DEFAULT_SETTINGS)).toBeNull()
    expect(vampRhythmRequest({ ...cue, vamp: false }, meta('a1'), DEFAULT_SETTINGS)).toBeNull()
    expect(vampRhythmRequest(cue, undefined, DEFAULT_SETTINGS)).toBeNull()
    expect(vampRhythmRequest({ ...cue, assetId: null }, meta('a1'), DEFAULT_SETTINGS)).toBeNull()
    // Com a troca inteligente, o campo dela já põe este áudio (e o da próxima) na frente.
    expect(vampRhythmRequest({ ...cue, autoFollow: true, smartFollow: true }, meta('a1'), DEFAULT_SETTINGS)).toBeNull()
  })
})
