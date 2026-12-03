/** Micro-fade anti-estalo (stop, pause, seek, início de cue), em segundos. */
export const MICRO_FADE = 0.02
/** Rampa para mudanças de fader/volume ao vivo (s). */
export const FADER_RAMP = 0.05
/** Ataque mínimo dos pads (s): evita click sem amolecer o transiente. */
export const PAD_MIN_ATTACK = 0.002

/** Limiter "brickwall" no fim da cadeia master (impede clipping nas caixas). */
export const LIMITER = { threshold: -1, knee: 0, ratio: 20, attack: 0.002, release: 0.1 } as const

/** Intervalo do watchdog que cuida de Trim Out, loop e fim de faixa (ms). */
export const WATCHDOG_MS = 20
/** Antecedência para pré-carregar o próximo segmento de um loop (s). */
export const LOOP_PRELOAD_LEAD = 2
/** Janela anti-clique-duplo por cue (ms). */
export const CUE_DEBOUNCE_MS = 400
/** Prazo para o <audio> ficar pronto (metadata + seek) antes de desistir (ms). */
export const MEDIA_READY_TIMEOUT_MS = 8000
/** Canal "parando" há mais que isso é finalizado à força pelo watchdog (s). */
export const STOP_GRACE = 0.5
/** Duração da prévia de trecho no editor (s). */
export const PREVIEW_SECONDS = 6

export const MAX_VOICES_PER_PAD = 16
export const MAX_PAD_VOICES = 64
/** Pads acima disso geram aviso (AudioBuffer descomprimido ≈ 10 MB por minuto estéreo). */
export const PAD_LONG_WARNING_SECONDS = 60
/**
 * Efeito mais longo que isto nem é decodificado: horas de áudio virariam GB de RAM e derrubariam o
 * app ao abrir o evento (e o app de Windows, que recarrega quando cai, cairia de novo). 10 min ≈ 230 MB (s).
 */
export const PAD_MAX_SECONDS = 10 * 60
/** Sem duração conhecida, o efeito só é decodificado se o arquivo for pequeno (bytes). */
export const PAD_UNKNOWN_MAX_BYTES = 20 * 1024 * 1024
/** Decodificações simultâneas de pads ao abrir um evento. */
export const DECODE_CONCURRENCY = 2

/**
 * "Nivelar o volume das músicas": alvo de loudness das faixas do roteiro, limite do ajuste (±dB),
 * teto do pico depois do ajuste (dBFS) e rampa ao ligar/desligar com a faixa tocando (s).
 */
export const LEVELING = { targetLufs: -16, maxGainDb: 12, peakCeilingDb: -1, rampSeconds: 1 } as const
/** Áudio mais longo que isto não é medido: decodificado inteiro, ocuparia RAM demais (s). */
export const MEASURE_MAX_SECONDS = 15 * 60
/** Arquivo maior que isto também não (o arquivo e o áudio decodificado ficam juntos na RAM). */
export const MEASURE_MAX_BYTES = 300 * 1024 * 1024

export const METER_FFT_SIZE = 2048
/** Pico linear (pós-proteção) a partir do qual o medidor acende CLIP: o clipper de segurança está agindo. */
export const CLIP_THRESHOLD = 0.95
export const MAX_CUE_GAIN = 1.5

/** Mesa de entradas: máximo de canais, tamanho do nome, ganho máximo (linear) e rampa do "Cortar" (s). */
export const INPUT_MAX_CHANNELS = 8
export const INPUT_NAME_MAX = 40
export const INPUT_VOLUME_MAX = 1.5
export const CUT_RAMP = 0.03
