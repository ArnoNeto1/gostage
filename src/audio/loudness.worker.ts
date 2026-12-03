// Medição de volume fora da thread principal (Web Worker embutido no bundle: ?worker&inline).
// A thread principal decodifica (o Web Audio não existe em worker) e manda o áudio em trechos;
// cada trecho volta depois de medido, para ser reaproveitado (nada de lixo de memória por trecho).
import { LoudnessMeter, type LoudnessReply, type LoudnessRequest } from './loudness'

interface WorkerScope {
  onmessage: ((event: MessageEvent<LoudnessRequest>) => void) | null
  postMessage(message: LoudnessReply, transfer: Transferable[]): void
}

const scope = self as unknown as WorkerScope
let meter: LoudnessMeter | null = null

scope.onmessage = ({ data }) => {
  switch (data.type) {
    case 'start':
      meter = new LoudnessMeter(data.sampleRate, data.channelCount)
      break
    case 'chunk':
      meter?.push(data.channels)
      scope.postMessage({ type: 'chunk', channels: data.channels }, data.channels.map((channel) => channel.buffer))
      break
    case 'finish':
      scope.postMessage({ type: 'result', result: meter ? meter.result() : { lufs: null, peakDb: null } }, [])
      meter = null
      break
  }
}
