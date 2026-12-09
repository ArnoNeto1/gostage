import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { defaultTarget, onProjectorPrefsChange, setProjectorIo, useProjectorStore, type ProjectorPrefs, type ScreenInfo } from '../src/store/projectorStore'

// Primeira vez (nenhum monitor guardado): o monitor marcado na janela Telão é o mesmo em que o telão abre,
// e ele fica guardado (é com ele que o app avisa "desconectado" e "voltou").

const app: ScreenInfo = { id: 'DISPLAY1', name: 'Notebook', width: 1920, height: 1080, hasApp: true }
const proj: ScreenInfo = { id: 'DISPLAY2', name: 'Projetor', width: 1280, height: 720, hasApp: false }

let posted: unknown[]
let prefs: ProjectorPrefs[]

beforeEach(() => {
  posted = []
  prefs = []
  setProjectorIo({
    post: (m) => posted.push(m),
    open: () => null,
    setInterval: () => 0,
    clearInterval: () => undefined,
  })
  onProjectorPrefsChange((p) => prefs.push(p))
  useProjectorStore.getState().reset()
})

afterEach(() => {
  onProjectorPrefsChange(null)
  setProjectorIo()
  useProjectorStore.getState().reset()
})

describe('monitor padrão do telão', () => {
  it('o primeiro monitor que não é o do app; senão o do app; sem monitores, nenhum', () => {
    expect(defaultTarget([app, proj])).toBe(proj.id)
    expect(defaultTarget([app])).toBe(app.id)
    expect(defaultTarget([])).toBeNull()
  })

  it('Abrir telão sem monitor guardado: abre no padrão (o marcado na janela) e guarda ele', async () => {
    useProjectorStore.getState().setScreens([app, proj], false)
    await useProjectorStore.getState().openScreen()
    expect(useProjectorStore.getState().targetId).toBe(proj.id)
    expect(posted.at(-1)).toEqual({ type: 'stagecue:projector:target', id: proj.id })
    expect(posted).not.toContainEqual({ type: 'stagecue:projector:target', id: null })
    expect(prefs[0]?.targetId).toBe(proj.id)
  })

  it('com monitor guardado, abre nele', async () => {
    useProjectorStore.getState().setScreens([app, proj], false)
    useProjectorStore.getState().loadPrefs({ targetId: app.id, open: false })
    await useProjectorStore.getState().openScreen()
    expect(useProjectorStore.getState().targetId).toBe(app.id)
    expect(posted).toEqual([{ type: 'stagecue:projector:target', id: app.id }])
  })
})
