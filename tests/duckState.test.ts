import { describe, expect, it } from 'vitest'
import { DuckState } from '../src/audio/duckState'

// O ducking junta o botão MICROFONE (manual) e a voz nas entradas (automático), com a trava da chamada 3:
// com a música abaixada só pela voz, apertar o botão sobe e segura o automático até a voz parar.

const view = (d: DuckState) => ({ active: d.active, auto: d.auto })

describe('DuckState', () => {
  it('começa sem abaixar', () => {
    expect(view(new DuckState())).toEqual({ active: false, auto: false })
  })

  it('voz liga: ativo e auto; voz desliga: volta', () => {
    const d = new DuckState()
    d.setAuto(true)
    expect(view(d)).toEqual({ active: true, auto: true })
    d.setAuto(false)
    expect(view(d)).toEqual({ active: false, auto: false })
  })

  it('com a voz abaixando, toggle sobe e segura; voz para e volta: abaixa de novo', () => {
    const d = new DuckState()
    d.setAuto(true)
    d.toggleManual()
    expect(view(d)).toEqual({ active: false, auto: false })
    d.setAuto(true) // a voz segue: nada muda
    expect(view(d)).toEqual({ active: false, auto: false })
    d.setAuto(false)
    expect(view(d)).toEqual({ active: false, auto: false })
    d.setAuto(true) // voz nova: o automático vale de novo
    expect(view(d)).toEqual({ active: true, auto: true })
  })

  it('segurado pelo botão, apertar de novo devolve ao automático', () => {
    const d = new DuckState()
    d.setAuto(true)
    d.toggleManual()
    d.toggleManual()
    expect(view(d)).toEqual({ active: true, auto: true })
    d.setAuto(false)
    expect(view(d)).toEqual({ active: false, auto: false })
  })

  it('manual ligado: voz não muda nada; desligar o manual durante a voz sobe e segura o automático', () => {
    const d = new DuckState()
    d.toggleManual()
    expect(view(d)).toEqual({ active: true, auto: false })
    d.setAuto(true)
    expect(view(d)).toEqual({ active: true, auto: false })
    d.setAuto(false)
    expect(view(d)).toEqual({ active: true, auto: false })
    d.setAuto(true)
    d.toggleManual() // vale o que o operador fez: a música sobe na hora
    expect(view(d)).toEqual({ active: false, auto: false })
    expect(d.held).toBe(true)
    d.toggleManual() // apertar de novo devolve ao automático
    expect(view(d)).toEqual({ active: true, auto: true })
    d.toggleManual()
    d.setAuto(false)
    expect(view(d)).toEqual({ active: false, auto: false })
    expect(d.held).toBe(false)
  })

  it('manual ligado sem voz: desligar só sobe (não segura nada)', () => {
    const d = new DuckState()
    d.toggleManual()
    d.toggleManual()
    expect(view(d)).toEqual({ active: false, auto: false })
    expect(d.held).toBe(false)
    d.setAuto(true)
    expect(view(d)).toEqual({ active: true, auto: true })
  })

  it('held: só com voz e o operador segurando', () => {
    const d = new DuckState()
    d.setAuto(true)
    expect(d.held).toBe(false)
    d.toggleManual()
    expect(d.held).toBe(true)
    d.setManual(true)
    expect(d.held).toBe(false)
  })

  it('segurar (setManual true/false) com voz: soltar devolve ao automático', () => {
    const d = new DuckState()
    d.setAuto(true)
    d.setManual(true)
    expect(view(d)).toEqual({ active: true, auto: false })
    d.setManual(false)
    expect(view(d)).toEqual({ active: true, auto: true })
    d.setAuto(false)
    expect(view(d)).toEqual({ active: false, auto: false })
  })

  it('segurar sem voz: apertar abaixa, soltar sobe', () => {
    const d = new DuckState()
    d.setManual(true)
    expect(view(d)).toEqual({ active: true, auto: false })
    d.setManual(false)
    expect(view(d)).toEqual({ active: false, auto: false })
  })

  it('segurar depois do toggle que segurou o automático: soltar devolve ao automático', () => {
    const d = new DuckState()
    d.setAuto(true)
    d.toggleManual() // sobe e segura
    d.setManual(true)
    d.setManual(false)
    expect(view(d)).toEqual({ active: true, auto: true })
  })
})
