import { deleteDB } from 'idb'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { PlayLogEntry } from '../src/app/playLog'
import { createProject } from '../src/domain/defaults'
import * as db from '../src/persistence/db'
import { DB_NAME, closeDb, getKv, setKv } from '../src/persistence/db'
import { deleteProject, saveProject } from '../src/persistence/projectRepo'
import { appendEntry, deleteLog, playLogWrites, readLog, resetPlayLogWarning, setEntryExcluded, updateEntry } from '../src/services/playLogStore'
import { useUiStore } from '../src/store/uiStore'

const entry = (id: string, over: Partial<PlayLogEntry> = {}): PlayLogEntry => ({
  id,
  at: '2026-12-07T20:00:00.000Z',
  kind: 'cue',
  refId: 'a',
  title: 'Ave Maria',
  authors: 'Schubert',
  playedMs: 10_000,
  ...over,
})

beforeEach(async () => {
  await closeDb()
  await deleteDB(DB_NAME)
  resetPlayLogWarning()
  useUiStore.setState({ toasts: [] })
})
afterEach(() => vi.restoreAllMocks())

describe('registro guardado no kv', () => {
  it('guarda em ordem e atualiza a duração', async () => {
    appendEntry('p1', entry('1'))
    appendEntry('p1', entry('2', { title: 'B' }))
    updateEntry('p1', '1', 42_000)
    expect((await readLog('p1')).map((e) => [e.id, e.playedMs])).toEqual([
      ['1', 42_000],
      ['2', 10_000],
    ])
    expect(await readLog('outro')).toEqual([])
  })

  it('gravações simultâneas não se perdem (fila)', async () => {
    for (let i = 0; i < 20; i++) appendEntry('p1', entry(String(i)))
    await playLogWrites()
    expect((await readLog('p1')).map((e) => e.id)).toEqual(Array.from({ length: 20 }, (_, i) => String(i)))
  })

  it('dado ruim no kv vira lista vazia; linha ruim é descartada uma a uma', async () => {
    await setKv('playLog:p1', 'lixo')
    expect(await readLog('p1')).toEqual([])
    await setKv('playLog:p1', { a: 1 })
    expect(await readLog('p1')).toEqual([])
    await setKv('playLog:p1', [
      entry('ok'),
      null,
      { id: 1 },
      { ...entry('y'), kind: 'zzz' },
    ])
    expect((await readLog('p1')).map((e) => e.id)).toEqual(['ok'])
    appendEntry('p1', entry('novo'))
    expect((await readLog('p1')).map((e) => e.id)).toEqual(['ok', 'novo'])
  })

  it('linha sem a marca do modo ao vivo (que saiu do app) é lida; a marca antiga é ignorada', async () => {
    await setKv('playLog:p1', [entry('nova'), { ...entry('antiga'), live: false }])
    const log = await readLog('p1')
    expect(log.map((e) => e.id)).toEqual(['nova', 'antiga'])
    expect(log.some((e) => 'live' in e)).toBe(false)
  })

  it('cada linha gravada vai com live: true, para o 0.10.0 (que só lê linhas com a marca) não perder o registro', async () => {
    await setKv('playLog:p1', [{ ...entry('antiga'), live: false }])
    appendEntry('p1', entry('nova'))
    await playLogWrites()
    const raw = (await getKv('playLog:p1')) as { id: string; live: unknown }[]
    expect(raw.map((e) => [e.id, e.live])).toEqual([
      ['antiga', true],
      ['nova', true],
    ])
  })

  it('duração negativa (relógio que voltou) é lida como 0, a linha não some', async () => {
    await setKv('playLog:p1', [entry('neg', { playedMs: -5000 })])
    expect(await readLog('p1')).toMatchObject([{ id: 'neg', playedMs: 0 }])
  })

  it('assetId e a escolha do operador (excluded) ficam; valores fora do formato são ignorados; linha antiga segue sem eles', async () => {
    appendEntry('p1', entry('a', { assetId: 'A1' }))
    appendEntry('p1', entry('b', { assetId: null }))
    appendEntry('p1', entry('old'))
    setEntryExcluded('p1', 'a', true)
    setEntryExcluded('p1', 'b', false)
    setEntryExcluded('p1', 'sumiu', true)
    const log = await readLog('p1')
    expect(log).toHaveLength(3)
    expect(log[0]).toMatchObject({ id: 'a', assetId: 'A1', excluded: true })
    expect(log[1]).toMatchObject({ id: 'b', assetId: null, excluded: false })
    expect('assetId' in log[2] || 'excluded' in log[2]).toBe(false)
    await setKv('playLog:p1', [{ ...entry('x'), assetId: 7, excluded: 'sim' }])
    const bad = (await readLog('p1'))[0]
    expect('assetId' in bad || 'excluded' in bad).toBe(false)
  })

  it('apagar o registro tira a chave', async () => {
    appendEntry('p1', entry('1'))
    deleteLog('p1')
    await playLogWrites()
    expect(await getKv('playLog:p1')).toBeUndefined()
  })

  it('apagar o evento apaga o registro dele e só dele', async () => {
    const p = createProject('Evento')
    await saveProject(p)
    appendEntry(p.id, entry('1'))
    appendEntry('outro', entry('2'))
    await playLogWrites()
    await deleteProject(p.id)
    expect(await getKv(`playLog:${p.id}`)).toBeUndefined()
    expect(await readLog('outro')).toHaveLength(1)
  })

  it('falha de gravação: um aviso só na tela, e a fila segue', async () => {
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {})
    const spy = vi.spyOn(db, 'setKv').mockRejectedValue(new Error('cheio'))
    appendEntry('p1', entry('1'))
    appendEntry('p1', entry('2'))
    await playLogWrites()
    expect(spy).toHaveBeenCalled()
    expect(warn).toHaveBeenCalled()
    const toasts = useUiStore.getState().toasts.filter((t) => t.message === 'O registro do que tocou falhou; o som continua.')
    expect(toasts).toHaveLength(1)
    spy.mockRestore()
    appendEntry('p1', entry('3'))
    expect((await readLog('p1')).map((e) => e.id)).toEqual(['3'])
  })
})
