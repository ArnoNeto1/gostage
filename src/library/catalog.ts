import type { PadColor, PadMode } from '../domain/types'
import { fileExtension } from '../domain/validation'
import type { SynthId } from './synths'

// Catálogo da biblioteca de efeitos embutida: o que aparece na janela "Biblioteca".
// - Sintetizados: gerados na hora pelo próprio GoStage (synths.ts), sem arquivo.
// - De arquivo (gravações em domínio público e sons gerados por IA): ficam em public/biblioteca/ e só
//   aparecem se estiverem listados em FILE_SOUNDS. tests/libraryCatalog.test.ts confere que cada
//   arquivo listado existe, que nenhum arquivo da pasta ficou de fora do catálogo e que todos estão
//   nos avisos de terceiros (desktop/AVISOS-DE-TERCEIROS.txt).

export type LibraryCategoryId = 'publico' | 'tensao' | 'celebracao' | 'sinais' | 'passagem'

/** De onde vem o som: gravação em domínio público (CC0), gerado por IA ou sintetizado pelo GoStage. */
export type LibraryOrigin = 'gravacao' | 'ia' | 'sintetizado'

export interface LibraryCategory {
  id: LibraryCategoryId
  label: string
  /** Como nasce um efeito novo com um som desta categoria (a cor; na passagem de som, liga-desliga repetindo). */
  pad: { color: PadColor; mode?: PadMode; loop?: boolean }
  /**
   * Só na mesa de efeitos: a biblioteca aberta pelo roteiro não mostra. A passagem de som alinha a mesa
   * a −18 dBFS, e as faixas do roteiro passam pelo "Nivelar o volume das músicas" (alvo −16 LUFS), que
   * mudaria esse nível (e muda de novo depois da medição).
   */
  padOnly?: boolean
}

/** As categorias, na ordem da janela. Categoria sem som não aparece. */
export const LIBRARY_CATEGORIES: readonly LibraryCategory[] = [
  { id: 'publico', label: 'Público', pad: { color: 'amber' } },
  { id: 'tensao', label: 'Tensão e impacto', pad: { color: 'red' } },
  { id: 'celebracao', label: 'Celebração', pad: { color: 'violet' } },
  { id: 'sinais', label: 'Sinais', pad: { color: 'cyan' } },
  { id: 'passagem', label: 'Passagem de som', pad: { color: 'slate', mode: 'toggle', loop: true }, padOnly: true },
]

interface SoundBase {
  /** Id estável (minúsculas, números e hífen): nunca muda depois de publicado. */
  id: string
  /** Nome em pt-BR: vira o nome do efeito ou da faixa. */
  name: string
  category: LibraryCategoryId
  /** Duração (s), mostrada na janela. */
  duration: number
  /** Uma linha sobre o som (opcional). */
  hint?: string
}

/** Som gerado na hora pelo GoStage: o id é o da receita em synths.ts. */
export interface SynthSound extends SoundBase {
  id: SynthId
  origin: 'sintetizado'
}

/** Som de arquivo, em public/biblioteca/<file>. */
export interface FileSound extends SoundBase {
  origin: 'gravacao' | 'ia'
  /** Nome do arquivo: `<id>.ogg`, `<id>.opus` ou `<id>.mp3`. */
  file: string
  /** Licença: 'CC0 1.0' nas gravações; nos sons de IA, os termos da ferramenta que os gerou. */
  license: string
  /** Autor e site de onde veio (gravação; o endereço completo fica nos avisos de terceiros), ou a ferramenta de IA. */
  credit: string
}

export type LibrarySound = SynthSound | FileSound

/** Pasta dos sons de arquivo (em public/, vai para a raiz do build e para o pré-carregamento do app). */
export const LIBRARY_FOLDER = 'biblioteca'

/** Formatos aceitos na pasta da biblioteca. */
export const LIBRARY_FILE_TYPES: readonly string[] = ['.ogg', '.opus', '.mp3']

/** Licença obrigatória das gravações. */
export const RECORDING_LICENSE = 'CC0 1.0'

/** Sons gerados por IA: os termos da ferramenta, num plano pago (com uso comercial). */
const AI_LICENSE = 'Termos de uso da ElevenLabs, plano pago com uso comercial'
const AI_SFX = 'ElevenLabs, efeitos sonoros'
/** Banco de amostras de orquestra em domínio público de onde vêm o rufar e o prato. */
const VSCO = 'Versilian Studios, VSCO 2 Community Edition'

/**
 * Sons de arquivo. Para pôr um som novo: o arquivo em public/biblioteca/<id>.ogg (ou .opus/.mp3), a
 * entrada aqui e o crédito em desktop/AVISOS-DE-TERCEIROS.txt. Exemplo:
 * { id: 'aplausos-plateia', name: 'Aplausos de plateia', category: 'publico', origin: 'gravacao',
 *   file: 'aplausos-plateia.ogg', duration: 8.2, license: 'CC0 1.0',
 *   credit: 'Fulano de Tal, Freesound' },
 */
const FILE_SOUNDS: readonly FileSound[] = [
  {
    id: 'aplausos-curtos',
    name: 'Aplausos curtos',
    category: 'publico',
    origin: 'gravacao',
    file: 'aplausos-curtos.ogg',
    duration: 6.3,
    license: RECORDING_LICENSE,
    credit: 'Sandermotions, Freesound',
    hint: 'Plateia de teatro aplaudindo',
  },
  {
    id: 'aplausos-longos',
    name: 'Aplausos longos',
    category: 'publico',
    origin: 'gravacao',
    file: 'aplausos-longos.ogg',
    duration: 25,
    license: RECORDING_LICENSE,
    credit: 'eXpl0it3r, OpenGameArt',
    hint: 'Salão cheio aplaudindo; dá para repetir',
  },
  { id: 'ovacao', name: 'Ovação', category: 'publico', origin: 'ia', file: 'ovacao.ogg', duration: 7.6, license: AI_LICENSE, credit: AI_SFX, hint: 'Aplausos com gritos e assobios' },
  { id: 'risadas', name: 'Risadas', category: 'publico', origin: 'ia', file: 'risadas.ogg', duration: 4.8, license: AI_LICENSE, credit: AI_SFX, hint: 'Plateia rindo, sobe e acalma' },
  {
    id: 'rufar',
    name: 'Rufar de tambor',
    category: 'tensao',
    origin: 'gravacao',
    file: 'rufar.ogg',
    duration: 8,
    license: RECORDING_LICENSE,
    credit: VSCO,
    hint: 'Caixa rufando; dá para repetir até o anúncio',
  },
  {
    id: 'rufar-com-prato',
    name: 'Rufar com prato',
    category: 'tensao',
    origin: 'gravacao',
    file: 'rufar-com-prato.ogg',
    duration: 10,
    license: RECORDING_LICENSE,
    credit: VSCO,
    hint: 'O rufar cresce e o prato bate aos 4 s',
  },
  { id: 'suspense', name: 'Suspense', category: 'tensao', origin: 'ia', file: 'suspense.ogg', duration: 5.4, license: AI_LICENSE, credit: AI_SFX, hint: 'Cresce até o ápice, para o anúncio' },
  { id: 'impacto', name: 'Impacto', category: 'tensao', origin: 'ia', file: 'impacto.ogg', duration: 3, license: AI_LICENSE, credit: AI_SFX, hint: 'Golpe grave de cinema' },
  { id: 'whoosh', name: 'Whoosh', category: 'tensao', origin: 'ia', file: 'whoosh.ogg', duration: 1.4, license: AI_LICENSE, credit: AI_SFX, hint: 'Passagem rápida de ar, para transição' },
  { id: 'fanfarra', name: 'Fanfarra', category: 'celebracao', origin: 'ia', file: 'fanfarra.ogg', duration: 4.8, license: AI_LICENSE, credit: AI_SFX, hint: 'Trompetes e tímpanos de formatura' },
  { id: 'tada', name: 'Ta-dá', category: 'celebracao', origin: 'ia', file: 'tada.ogg', duration: 2, license: AI_LICENSE, credit: AI_SFX, hint: 'Duas notas de metais, para anunciar quem ganhou' },
  {
    id: 'vinheta',
    name: 'Vinheta',
    category: 'celebracao',
    origin: 'ia',
    file: 'vinheta.ogg',
    duration: 2.6,
    license: AI_LICENSE,
    credit: AI_SFX,
    hint: 'Cordas e sinos, para chamar o nome do formando',
  },
  { id: 'brilho', name: 'Brilho', category: 'celebracao', origin: 'ia', file: 'brilho.ogg', duration: 1.6, license: AI_LICENSE, credit: AI_SFX, hint: 'Sininhos mágicos subindo' },
  {
    id: 'contagem-falada',
    name: 'Contagem falada',
    category: 'sinais',
    origin: 'ia',
    file: 'contagem-falada.ogg',
    duration: 2.7,
    license: AI_LICENSE,
    credit: 'ElevenLabs, voz Rômulo Franklin',
    hint: 'Voz: “Três… dois… um!”',
  },
]

const SYNTHESIZED: readonly SynthSound[] = [
  { id: 'sino', name: 'Sino', category: 'sinais', origin: 'sintetizado', duration: 4, hint: 'Uma badalada de sino de bronze' },
  {
    id: 'gongo',
    name: 'Gongo',
    category: 'sinais',
    origin: 'sintetizado',
    duration: 6,
    hint: 'Grave, com o brilho crescendo depois do golpe',
  },
  {
    id: 'campainha',
    name: 'Campainha de escola',
    category: 'sinais',
    origin: 'sintetizado',
    duration: 3,
    hint: 'Martelo elétrico batendo na campainha',
  },
  { id: 'ding', name: 'Ding', category: 'sinais', origin: 'sintetizado', duration: 1.5, hint: 'Aviso curto e suave' },
  {
    id: 'contagem',
    name: 'Contagem com bipes',
    category: 'sinais',
    origin: 'sintetizado',
    duration: 4,
    hint: 'Três bipes curtos e um longo',
  },
  {
    id: 'buzina',
    name: 'Buzina de erro',
    category: 'sinais',
    origin: 'sintetizado',
    duration: 1,
    hint: 'Grave e áspera, de resposta errada',
  },
  {
    id: 'tom-1khz',
    name: 'Tom de 1 kHz',
    category: 'passagem',
    origin: 'sintetizado',
    duration: 10,
    hint: 'Seno a −18 dBFS, para alinhar o ganho na mesa',
  },
  {
    id: 'ruido-rosa',
    name: 'Ruído rosa',
    category: 'passagem',
    origin: 'sintetizado',
    duration: 10,
    hint: '−18 dBFS RMS, para ouvir as caixas na passagem de som',
  },
]

/** Todos os sons da biblioteca. */
export const LIBRARY_SOUNDS: readonly LibrarySound[] = [...FILE_SOUNDS, ...SYNTHESIZED]

/** Como a janela diz a origem de cada som (discreto, ao lado do nome). */
export const ORIGIN_LABEL: Readonly<Record<LibraryOrigin, string>> = {
  sintetizado: 'Sintetizado pelo GoStage',
  gravacao: 'Gravação em domínio público (CC0)',
  ia: 'Gerado por IA',
}

export const librarySound = (id: string): LibrarySound | undefined => LIBRARY_SOUNDS.find((sound) => sound.id === id)

export function libraryCategory(id: LibraryCategoryId): LibraryCategory {
  return LIBRARY_CATEGORIES.find((category) => category.id === id) ?? LIBRARY_CATEGORIES[0]
}

/** As categorias que têm som, na ordem da janela, cada uma com os sons dela na ordem do catálogo. */
export function libraryGroups(sounds: readonly LibrarySound[] = LIBRARY_SOUNDS): { category: LibraryCategory; sounds: LibrarySound[] }[] {
  return LIBRARY_CATEGORIES.map((category) => ({ category, sounds: sounds.filter((s) => s.category === category.id) })).filter(
    (group) => group.sounds.length > 0,
  )
}

/** O som pode virar faixa do roteiro? Os das categorias só da mesa (`padOnly`), não. */
export const fitsCueList = (sound: LibrarySound): boolean => libraryCategory(sound.category).padOnly !== true

/** O que a janela mostra para o destino: aberta pelo roteiro, sem as categorias só da mesa. */
export function libraryGroupsFor(kind: 'pad' | 'cue'): ReturnType<typeof libraryGroups> {
  return libraryGroups(kind === 'pad' ? LIBRARY_SOUNDS : LIBRARY_SOUNDS.filter(fitsCueList))
}

/** Endereço do arquivo de um som, relativo à página (funciona no navegador, no app instalado e no de Windows). */
export const libraryFileUrl = (sound: FileSound): string => `${LIBRARY_FOLDER}/${encodeURIComponent(sound.file)}`

/** Nome do áudio gravado no evento: "Sino (biblioteca).wav" (vai assim nas cópias de segurança). */
export function libraryAssetName(sound: LibrarySound): string {
  const extension = sound.origin === 'sintetizado' ? '.wav' : fileExtension(sound.file)
  return `${sound.name} (biblioteca)${extension}`
}

/** Origem e crédito numa linha: "Gravação em domínio público (CC0) · Fulano, freesound.org/…". */
export const soundCredit = (sound: LibrarySound): string =>
  sound.origin === 'sintetizado' ? ORIGIN_LABEL.sintetizado : `${ORIGIN_LABEL[sound.origin]} · ${sound.credit}`
