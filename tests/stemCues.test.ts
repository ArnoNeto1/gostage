import { describe, expect, it } from 'vitest'
import { DEFAULT_SETTINGS, createCue, createProject } from '../src/domain/defaults'
import { createList } from '../src/domain/lists'
import { buildStemCues, emendsNext, insertStemCues, separationReadyNotice } from '../src/services/stemCues'
import { useProjectStore } from '../src/store/projectStore'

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

describe('faixas da separação com várias listas', () => {
  function open(listIds: string[], original: string) {
    const project = createProject('Evento')
    project.lists = listIds.map((id) => ({ ...createList(id), id }))
    project.cues = [createCue({ id: 'c1', name: 'Hino', assetId: 'a1', listId: original })]
    useProjectStore.setState({ project, revision: 0 })
  }
  const listIds = () => useProjectStore.getState().project?.cues.map((c) => c.listId)

  it('a original mudou de lista durante a separação: as faixas entram na lista de agora dela', () => {
    open(['roteiro', 'festa'], 'festa')
    const cues = buildStemCues({ ...source, listId: 'roteiro' }, 'a2', 'a3')
    expect(insertStemCues('c1', cues, 'Separar')).toBe(true)
    expect(listIds()).toEqual(['festa', 'festa', 'festa'])
  })

  it('a lista da original foi excluída (e a original com ela): as faixas entram na primeira lista', () => {
    open(['roteiro'], 'roteiro')
    useProjectStore.setState((s) => ({ project: s.project && { ...s.project, cues: [] } }))
    const cues = buildStemCues({ ...source, listId: 'festa' }, 'a2', 'a3')
    insertStemCues('c1', cues, 'Separar')
    expect(listIds()).toEqual(['roteiro', 'roteiro'])
  })
})
