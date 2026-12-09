import { newId } from '../lib/ids'
import { DEFAULT_LIST_ID, DEFAULT_LIST_NAME, sequenceOf } from './lists'
import type { Cue, EcadSettings, EqBand, EqBands, Pad, PadBank, PadColor, PadMode, Project, ProjectSettings, TagId } from './types'

export const SCHEMA_VERSION = 1 as const

export const PADS_PER_BANK = 12
export const PAD_BANKS: readonly PadBank[] = ['A', 'B']
/**
 * Nome de cada slot do banco: as teclas padrão dos efeitos. É o nome do efeito ("Efeito A1", "AQ"), que não
 * muda com as teclas do operador; a tecla de agora vem do mapa de teclas (app/keymap.ts).
 */
export const PAD_HOTKEYS: readonly string[] = ['1', '2', '3', '4', '5', '6', '7', '8', '9', '0', 'Q', 'W']

export const TAGS: Readonly<Record<TagId, { label: string; color: string }>> = {
  entrada: { label: 'Entrada', color: '#3B82F6' },
  hino: { label: 'Hino', color: '#EAB308' },
  fundo: { label: 'Fundo', color: '#14B8A6' },
  homenagem: { label: 'Homenagem', color: '#A855F7' },
  encerramento: { label: 'Encerramento', color: '#F97316' },
  vinheta: { label: 'Vinheta', color: '#EC4899' },
  outro: { label: 'Outro', color: '#64748B' },
}
export const TAG_IDS = Object.keys(TAGS) as TagId[]

export const PAD_COLORS: Readonly<Record<PadColor, string>> = {
  slate: '#475569',
  blue: '#2563EB',
  green: '#16A34A',
  amber: '#D97706',
  red: '#DC2626',
  violet: '#7C3AED',
  cyan: '#0891B2',
  pink: '#DB2777',
}
export const PAD_COLOR_IDS = Object.keys(PAD_COLORS) as PadColor[]

/** Nome de cada modo de disparo dos efeitos (mesa de efeitos e roteiro impresso). */
export const PAD_MODE_LABEL: Readonly<Record<PadMode, string>> = {
  overlap: 'Sobrepor',
  retrigger: 'Recomeçar',
  toggle: 'Liga-desliga',
}

/** Equalizador zerado: o som como está. */
export const FLAT_EQ: Readonly<EqBands> = Object.freeze({ low: 0, mid: 0, high: 0 })

/** Faixas do equalizador, na ordem do sinal e da tela. */
export const EQ_BAND_IDS: readonly EqBand[] = ['low', 'mid', 'high']

export const EQ_BAND_LABEL: Readonly<Record<EqBand, string>> = {
  low: 'Graves',
  mid: 'Médios',
  high: 'Agudos',
}

export const DEFAULT_SETTINGS: Readonly<ProjectSettings> = {
  masterVolume: 1,
  duckLevel: 0.18,
  duckAttack: 0.6,
  duckRelease: 1.0,
  duckMode: 'toggle',
  fadeAllDuration: 3,
  manualFadeOut: 2.5,
  loopCrossfade: 1,
  levelMusic: true,
  masterEq: FLAT_EQ,
  sequenceFollow: false,
  sequenceFollowSeconds: 6,
  sequenceSmartFollow: true,
  lowerMode: 'fundo',
  lowerLevel: 0.2,
  screenImageId: null,
}

/** Nome do slot no nome do efeito ("1"... "0", "Q", "W"); a tecla de agora vem do mapa de teclas. */
export function padHotkey(slot: number): string {
  return PAD_HOTKEYS[slot] ?? ''
}

export function createCue(partial: Partial<Cue> = {}): Cue {
  return {
    id: newId(),
    assetId: null,
    name: 'Nova faixa',
    note: '',
    songTitle: '',
    songAuthors: '',
    tag: 'outro',
    volume: 1,
    trimIn: 0,
    trimOut: null,
    fadeIn: 0,
    fadeOut: 2,
    loop: false,
    vamp: false,
    vampStart: 0,
    vampEnd: 0,
    transition: 'overlap',
    crossfadeDuration: 3,
    autoFollow: false,
    autoFollowSeconds: 6,
    smartFollow: false,
    eq: { ...FLAT_EQ },
    listId: DEFAULT_LIST_ID,
    ...partial,
  }
}

export function createPad(bank: PadBank, slot: number, partial: Partial<Pad> = {}): Pad {
  return {
    id: newId(),
    bank,
    slot,
    assetId: null,
    name: `Efeito ${bank}${padHotkey(slot)}`,
    songTitle: '',
    songAuthors: '',
    ecad: false,
    color: 'blue',
    volume: 1,
    mode: 'overlap',
    loop: false,
    fadeIn: 0,
    fadeOut: 0.5,
    trimIn: 0,
    trimOut: null,
    ...partial,
  }
}

/** Cabeçalho do ECAD de um evento novo ou antigo: só o intérprete tem padrão. */
export const DEFAULT_ECAD: Readonly<EcadSettings> = {
  interprete: 'Diversos (música mecânica)',
  local: '',
  cidade: '',
  uf: '',
  responsavel: '',
  telefone: '',
}

export function createProject(name: string): Project {
  const now = Date.now()
  return {
    schemaVersion: SCHEMA_VERSION,
    id: newId(),
    name: name.trim() || 'Evento sem nome',
    createdAt: now,
    updatedAt: now,
    cues: [],
    lists: [{ id: DEFAULT_LIST_ID, name: DEFAULT_LIST_NAME, ...sequenceOf(DEFAULT_SETTINGS), loop: false }],
    pads: [],
    settings: { ...DEFAULT_SETTINGS, masterEq: { ...FLAT_EQ } },
    ecad: { ...DEFAULT_ECAD },
  }
}
