// Relógio do celular em relação ao notebook (função pura, testada em tests/remoteClock.test.ts).

const KEEP = 10

export interface RemoteClock {
  /** Uma ida e volta de ping: hora do celular ao enviar, hora do notebook na resposta, hora do celular ao receber. */
  sample(sentAt: number, hostTime: number, receivedAt: number): void
  /** Quanto somar ao Date.now() do celular para obter o do notebook. */
  offset(): number
}

/** Usa a amostra de menor ida e volta entre as últimas 10: é a menos afetada por atraso de rede. */
export function createClock(): RemoteClock {
  const samples: { rtt: number; offset: number }[] = []
  return {
    sample(sentAt, hostTime, receivedAt) {
      const rtt = receivedAt - sentAt
      if (!Number.isFinite(rtt) || rtt < 0) return
      samples.push({ rtt, offset: hostTime + rtt / 2 - receivedAt })
      if (samples.length > KEEP) samples.shift()
    },
    offset() {
      let best: { rtt: number; offset: number } | null = null
      for (const s of samples) if (!best || s.rtt < best.rtt) best = s
      return best ? best.offset : 0
    },
  }
}
