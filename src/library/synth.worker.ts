// Síntese dos sons da biblioteca fora da thread principal (Web Worker embutido no bundle:
// ?worker&inline). A receita mais pesada (o gongo) leva centenas de ms num notebook fraco: na thread
// da página, atrasaria o relógio do motor de áudio (o laço e os fades da faixa que estiver tocando).
// Cada pedido é um som: gera, grava o WAV e devolve o arquivo pronto (synthRender.ts).
import { answerSynthRequest, type SynthReply, type SynthRequest } from './synthRender'

interface WorkerScope {
  onmessage: ((event: MessageEvent<SynthRequest>) => void) | null
  postMessage(message: SynthReply): void
}

const scope = self as unknown as WorkerScope

scope.onmessage = ({ data }) => {
  answerSynthRequest(data).then((reply) => scope.postMessage(reply))
}
