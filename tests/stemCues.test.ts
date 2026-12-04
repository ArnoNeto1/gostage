import { describe, expect, it } from 'vitest'
import { DEFAULT_SETTINGS, createCue } from '../src/domain/defaults'
import { buildStemCues, emendsNext, separationReadyNotice } from '../src/services/stemCues'

const source = createCue({ id: 'c1', name: 'Hino', assetId: 'a1', autoFollow: true, autoFollowSeconds: 5, fadeOut: 3, volume: 0.8 })

describe('faixas da separação', () => {
  it('nascem sem "Emendar na próxima" (o instrumental emendaria na voz a cappella); o resto é copiado', () => {
    const [instrumental, vocal] = buildStemCues(source, 'a2', 'a3')
    expect(instrumental).toMatchObject({ name: 'Hino (instrumental)', assetId: 'a2', autoFollow: false, fadeOut: 3, volume: 0.8 })
    expect(vocal).toMatchObject({ name: 'Hino (voz)', assetId: 'a3', autoFollow: false, fadeOut: 3, volume: 0.8 })
    expect(source.autoFollow).toBe(true) // a original não muda
  })

  it('só emenda de verdade quem não está repetindo', () => {
    expect(emendsNext(source, DEFAULT_SETTINGS)).toBe(true)
    expect(emendsNext({ ...source, loop: true }, DEFAULT_SETTINGS)).toBe(false)
    expect(emendsNext({ ...source, autoFollow: false }, DEFAULT_SETTINGS)).toBe(false)
  })
})

describe('aviso de separação pronta', () => {
  const cues = buildStemCues(source, 'a2', 'a3')
  const ready = 'Separação pronta: “Hino (instrumental)” e “Hino (voz)” entraram no roteiro, logo depois da original.'

  it('original que emenda na próxima: avisa que agora ela emenda no instrumental, pede para conferir e fica na tela', () => {
    expect(separationReadyNotice(source, cues, DEFAULT_SETTINGS)).toEqual({
      level: 'warning',
      message: `${ready} Atenção: “Hino” emenda na próxima e agora vai emendar em “Hino (instrumental)”. Confira a ordem do roteiro.`,
      sticky: true,
    })
  })

  it('original que não emenda (ou repete, ou saiu do roteiro): o aviso de sempre, que some sozinho', () => {
    const plain = { level: 'info', message: ready, sticky: false }
    expect(separationReadyNotice({ ...source, autoFollow: false }, cues, DEFAULT_SETTINGS)).toEqual(plain)
    expect(separationReadyNotice({ ...source, loop: true }, cues, DEFAULT_SETTINGS)).toEqual(plain)
    expect(separationReadyNotice(undefined, cues, DEFAULT_SETTINGS)).toEqual(plain)
  })

  it('com a chave do roteiro ligada, o aviso diz que o instrumental também vai emendar na voz', () => {
    const on = { ...DEFAULT_SETTINGS, sequenceFollow: true }
    const extra = 'Com o roteiro em sequência, “Hino (instrumental)” também vai emendar em “Hino (voz)”.'
    expect(separationReadyNotice({ ...source, autoFollow: false }, cues, on).message).toContain(extra)
    expect(separationReadyNotice(undefined, cues, on).message).toBe(`${ready} ${extra}`)
    expect(separationReadyNotice(source, cues, DEFAULT_SETTINGS).message).not.toContain('Com o roteiro em sequência')
  })

  it('com a chave do roteiro ligada, emenda quem não tem emenda própria (menos quem repete)', () => {
    const on = { ...DEFAULT_SETTINGS, sequenceFollow: true }
    expect(emendsNext({ ...source, autoFollow: false }, on)).toBe(true)
    expect(emendsNext({ ...source, autoFollow: false, loop: true }, on)).toBe(false)
  })
})
