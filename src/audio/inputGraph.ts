import { CUT_RAMP } from './constants'
import { inputConstraints } from './inputDevices'
import { rampTo } from './ramp'

/** Um aparelho aberto: um stream, um source e um splitter, divididos entre os canais dele. */
export interface DeviceTap {
  stream: MediaStream
  source: MediaStreamAudioSourceNode
  splitter: ChannelSplitterNode
  /** Canais que a trilha entrega (getSettings), se o navegador diz. */
  channels: number | null
}

/** Nós de um canal: `splitter → analyser` (mede antes do volume) e `splitter → volume → cut → bus`. */
export interface ChannelNodes {
  splitter: ChannelSplitterNode
  analyser: AnalyserNode
  volume: GainNode
  cut: GainNode
  buffer: Float32Array<ArrayBuffer>
}

const METER_FFT = 1024

export function openDefaultStream(deviceId: string): Promise<MediaStream> {
  return navigator.mediaDevices.getUserMedia({ audio: inputConstraints(deviceId) })
}

/** Liga o stream a um splitter de 2 saídas (esquerdo e direito do aparelho). */
export function makeTap(ctx: AudioContext, stream: MediaStream): DeviceTap {
  const source = new MediaStreamAudioSourceNode(ctx, { mediaStream: stream })
  const splitter = new ChannelSplitterNode(ctx, { numberOfOutputs: 2 })
  source.connect(splitter)
  const count = stream.getTracks()[0]?.getSettings?.().channelCount
  return { stream, source, splitter, channels: typeof count === 'number' ? count : null }
}

/** Nós do canal. O Cortar nasce sempre em 0; aberto, sobe por rampa (nunca por salto). */
export function buildChannelNodes(
  ctx: AudioContext,
  tap: DeviceTap,
  bus: AudioNode,
  ch: { channel: 0 | 1; volume: number; cut: boolean },
): ChannelNodes {
  const analyser = new AnalyserNode(ctx, { fftSize: METER_FFT })
  const volume = new GainNode(ctx, { gain: ch.volume })
  const cut = new GainNode(ctx, { gain: 0 })
  tap.splitter.connect(analyser, ch.channel)
  tap.splitter.connect(volume, ch.channel)
  volume.connect(cut)
  cut.connect(bus)
  if (!ch.cut) rampTo(cut.gain, 1, CUT_RAMP, ctx.currentTime)
  return { splitter: tap.splitter, analyser, volume, cut, buffer: new Float32Array(analyser.fftSize) }
}

/** Solta as ligações do canal (depois da rampa do Cortar). */
export function disconnectChannelNodes(n: ChannelNodes): void {
  n.splitter.disconnect(n.analyser)
  n.splitter.disconnect(n.volume)
  n.analyser.disconnect()
  n.volume.disconnect()
  n.cut.disconnect()
}
