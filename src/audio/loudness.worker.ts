// Medição de volume e forma de onda fora da thread principal (Web Worker embutido no bundle:
// ?worker&inline). A thread principal decodifica (o Web Audio não existe em worker) e manda o áudio em
// trechos; cada trecho passa pela medição e pela forma de onda e volta, para ser reaproveitado (nada
// de lixo de memória por trecho).
import { LoudnessMeter, type LoudnessReply, type LoudnessRequest } from './loudness'
import { WaveformBuilder } from './waveformBuilder'

interface WorkerScope {
  onmessage: ((event: MessageEvent<LoudnessRequest>) => void) | null
  postMessage(message: LoudnessReply, transfer: Transferable[]): void
}

const scope = self as unknown as WorkerScope
let meter: LoudnessMeter | null = null
let shape: WaveformBuilder | null = null

scope.onmessage = ({ data }) => {
  switch (data.type) {
    case 'start':
      meter = new LoudnessMeter(data.sampleRate, data.channelCount)
      shape = new WaveformBuilder(data.sampleRate, data.channelCount, data.frames)
      break
    case 'chunk':
      meter?.push(data.channels)
      shape?.push(data.channels)
      scope.postMessage({ type: 'chunk', channels: data.channels }, data.channels.map((channel) => channel.buffer))
      break
    case 'finish': {
      const waveform = shape ? shape.result() : null
      scope.postMessage(
        { type: 'result', result: meter ? meter.result() : { lufs: null, peakDb: null }, waveform },
        waveform ? [waveform.peak.buffer, waveform.rms.buffer] : [],
      )
      meter = null
      shape = null
      break
    }
  }
}
