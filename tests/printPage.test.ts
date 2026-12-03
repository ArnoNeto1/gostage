import { describe, expect, it } from 'vitest'
import { printPage, type PrintHost } from '../src/components/print/printPage'

type FakeHost = PrintHost & { fire(): void }

/** Janela de mentira: o `print()` do teste diz o que o navegador faz durante a impressão. */
function fakeHost(onPrint: (host: FakeHost) => void = () => undefined): FakeHost {
  const events = new EventTarget()
  const host: FakeHost = {
    document: { title: 'StageCue' },
    addEventListener: (type, listener, options) => events.addEventListener(type, listener, options),
    print: () => onPrint(host),
    fire: () => {
      events.dispatchEvent(new Event('afterprint'))
    },
  }
  return host
}

describe('Imprimir roteiro: a janela fecha quando a impressão volta', () => {
  it('imprime com o título do roteiro (nome do PDF) e só então fecha a janela', () => {
    const steps: string[] = []
    const host = fakeHost((h) => steps.push(`imprimiu "${h.document.title}"`))
    printPage(host, 'Roteiro - Formatura', () => steps.push('fechou a janela'))
    // Fechada, a janela não deixa o botão Imprimir focado: o Espaço volta a ser TOCAR.
    expect(steps).toEqual(['imprimiu "Roteiro - Formatura"', 'fechou a janela'])
  })

  it('o título da página volta no afterprint, uma vez só', () => {
    const host = fakeHost()
    printPage(host, 'Roteiro - Formatura', () => undefined)
    expect(host.document.title).toBe('Roteiro - Formatura')
    host.fire()
    expect(host.document.title).toBe('StageCue')
    host.document.title = 'Outro'
    host.fire()
    expect(host.document.title).toBe('Outro')
  })

  it('Chrome: o afterprint chega antes de o print() voltar; o título volta e a janela fecha depois', () => {
    const steps: string[] = []
    const host = fakeHost((h) => {
      h.fire()
      steps.push(`título "${h.document.title}" ao fim da impressão`)
    })
    printPage(host, 'Roteiro - Formatura', () => steps.push('fechou a janela'))
    expect(steps).toEqual(['título "StageCue" ao fim da impressão', 'fechou a janela'])
  })
})
