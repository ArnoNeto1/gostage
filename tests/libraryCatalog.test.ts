import { describe, expect, it } from 'vitest'
import { fileExtension, isAcceptedAudioFile } from '../src/domain/validation'
import {
  LIBRARY_CATEGORIES,
  LIBRARY_FILE_TYPES,
  LIBRARY_SOUNDS,
  RECORDING_LICENSE,
  libraryAssetName,
  libraryFileUrl,
  libraryGroups,
  soundCredit,
  type FileSound,
  type LibrarySound,
} from '../src/library/catalog'
import { isSynthId } from '../src/library/synths'

// node:fs sem os tipos do Node no projeto (tsconfig.app.json só tem os do navegador): só o que o teste usa.
interface NodeFs {
  existsSync(path: URL): boolean
  readdirSync(path: URL): string[]
  readFileSync(path: URL): Uint8Array
}
const fs = (await import(/* @vite-ignore */ `node:${'fs'}`)) as NodeFs
const FOLDER = new URL('../public/biblioteca/', import.meta.url)
const NOTICES = new URL('../desktop/AVISOS-DE-TERCEIROS.txt', import.meta.url)

const ascii = (bytes: Uint8Array, from: number, length: number): string => String.fromCharCode(...bytes.subarray(from, from + length))

/**
 * Duração (s) de um Ogg (Opus ou Vorbis), pela posição de grânulo da última página; `null` se não
 * for um Ogg que dê para ler.
 */
function oggDuration(bytes: Uint8Array): number | null {
  if (ascii(bytes, 0, 4) !== 'OggS') return null
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength)
  const packet = 27 + bytes[26]
  let rate: number
  let preSkip = 0
  if (ascii(bytes, packet, 8) === 'OpusHead') {
    rate = 48_000
    preSkip = view.getUint16(packet + 10, true)
  } else if (ascii(bytes, packet + 1, 6) === 'vorbis') {
    rate = view.getUint32(packet + 12, true)
  } else {
    return null
  }
  for (let at = bytes.length - 4; at >= 0; at--) {
    if (ascii(bytes, at, 4) !== 'OggS') continue
    const granule = view.getUint32(at + 6, true) + view.getUint32(at + 10, true) * 2 ** 32
    return (granule - preSkip) / rate
  }
  return null
}

/** MP3: começa com etiqueta ID3 ou com a sincronia de quadro (11 bits em 1). */
const looksLikeMp3 = (bytes: Uint8Array): boolean => ascii(bytes, 0, 3) === 'ID3' || (bytes[0] === 0xff && (bytes[1] & 0xe0) === 0xe0)

interface Folder {
  files: readonly string[]
  read(name: string): Uint8Array
  notices: string
}

/**
 * Problemas dos sons de arquivo: arquivo listado que falta, fora do padrão `<id>.<ogg|opus|mp3>`,
 * vazio, ilegível ou com duração diferente da do catálogo; arquivo da pasta fora do catálogo (iria
 * para o pré-carregamento do app sem uso); licença e crédito; aviso de terceiros.
 */
function fileProblems(sounds: readonly LibrarySound[], folder: Folder): string[] {
  const problems: string[] = []
  const listed = sounds.filter((sound): sound is FileSound => sound.origin !== 'sintetizado')
  for (const sound of listed) {
    const extension = fileExtension(sound.file)
    if (sound.file !== `${sound.id}${extension}` || !LIBRARY_FILE_TYPES.includes(extension)) {
      problems.push(`${sound.id}: o arquivo deve se chamar ${sound.id}.ogg, .opus ou .mp3 (está ${sound.file})`)
    }
    if (sound.origin === 'gravacao' && sound.license !== RECORDING_LICENSE) problems.push(`${sound.id}: gravação sem CC0`)
    if (!sound.license.trim() || !sound.credit.trim()) problems.push(`${sound.id}: sem licença ou crédito`)
    if (!folder.notices.includes(sound.file)) problems.push(`${sound.id}: ${sound.file} não está nos avisos de terceiros`)
    if (!folder.files.includes(sound.file)) {
      problems.push(`${sound.id}: ${sound.file} não existe em public/biblioteca`)
      continue
    }
    const bytes = folder.read(sound.file)
    if (bytes.length === 0) problems.push(`${sound.id}: arquivo vazio`)
    else if (extension === '.mp3' ? !looksLikeMp3(bytes) : oggDuration(bytes) === null) problems.push(`${sound.id}: arquivo ilegível`)
    const seconds = extension === '.mp3' ? null : oggDuration(bytes)
    if (seconds !== null && Math.abs(seconds - sound.duration) > 0.15) {
      problems.push(`${sound.id}: dura ${seconds.toFixed(2)} s, o catálogo diz ${sound.duration} s`)
    }
  }
  for (const file of folder.files) {
    if (!listed.some((sound) => sound.file === file)) problems.push(`${file}: está em public/biblioteca mas não no catálogo`)
  }
  return problems
}

const realFolder: Folder = {
  files: fs.existsSync(FOLDER) ? fs.readdirSync(FOLDER) : [],
  read: (name) => fs.readFileSync(new URL(name, FOLDER)),
  notices: new TextDecoder().decode(fs.readFileSync(NOTICES)),
}

describe('catálogo da biblioteca', () => {
  it('ids únicos e estáveis (minúsculas, números e hífen), nomes únicos', () => {
    const ids = LIBRARY_SOUNDS.map((sound) => sound.id)
    expect(new Set(ids).size).toBe(ids.length)
    for (const id of ids) expect(id).toMatch(/^[a-z0-9]+(-[a-z0-9]+)*$/)
    const names = LIBRARY_SOUNDS.map((sound) => sound.name.toLocaleLowerCase('pt-BR'))
    expect(new Set(names).size).toBe(names.length)
  })

  it('categorias e origens válidas, nome em até 60 letras (cabe no efeito) e duração de efeito', () => {
    const categories = new Set(LIBRARY_CATEGORIES.map((category) => category.id))
    expect(categories.size).toBe(LIBRARY_CATEGORIES.length)
    for (const sound of LIBRARY_SOUNDS) {
      expect(categories.has(sound.category), sound.id).toBe(true)
      expect(['gravacao', 'ia', 'sintetizado']).toContain(sound.origin)
      expect(sound.name.trim().length, sound.id).toBeGreaterThan(0)
      expect(sound.name.length, sound.id).toBeLessThanOrEqual(60)
      expect(sound.duration, sound.id).toBeGreaterThan(0)
      expect(sound.duration, sound.id).toBeLessThanOrEqual(60)
    }
  })

  it('todo som sintetizado tem receita; hoje o catálogo lista os oito', () => {
    const synthesized = LIBRARY_SOUNDS.filter((sound) => sound.origin === 'sintetizado')
    for (const sound of synthesized) expect(isSynthId(sound.id), sound.id).toBe(true)
    expect(synthesized.map((sound) => sound.id).sort()).toEqual(
      ['buzina', 'campainha', 'contagem', 'ding', 'gongo', 'ruido-rosa', 'sino', 'tom-1khz'].sort(),
    )
  })

  it('a janela mostra só as categorias com som, na ordem das categorias, com todos os sons', () => {
    const groups = libraryGroups()
    const used = LIBRARY_CATEGORIES.filter((category) => LIBRARY_SOUNDS.some((sound) => sound.category === category.id))
    expect(groups.map((group) => group.category.id)).toEqual(used.map((category) => category.id))
    expect(groups.flatMap((group) => group.sounds)).toHaveLength(LIBRARY_SOUNDS.length)
    const file = (id: string, category: FileSound['category']): FileSound => ({
      id,
      name: id,
      category,
      origin: 'ia',
      file: `${id}.ogg`,
      duration: 1,
      license: 'Termos da ferramenta',
      credit: 'Ferramenta',
    })
    const mixed = [file('a', 'passagem'), file('b', 'publico'), file('c', 'passagem'), file('d', 'tensao')]
    expect(libraryGroups(mixed).map((group) => [group.category.id, group.sounds.map((s) => s.id)])).toEqual([
      ['publico', ['b']],
      ['tensao', ['d']],
      ['passagem', ['a', 'c']],
    ])
  })

  it('origem em pt-BR ao lado do nome e o nome do áudio gravado no evento', () => {
    const sino = LIBRARY_SOUNDS.find((sound) => sound.id === 'sino') as LibrarySound
    expect(soundCredit(sino)).toBe('Sintetizado pelo GoStage')
    expect(libraryAssetName(sino)).toBe('Sino (biblioteca).wav')
    const recording: FileSound = {
      id: 'aplausos',
      name: 'Aplausos',
      category: 'publico',
      origin: 'gravacao',
      file: 'aplausos.ogg',
      duration: 5,
      license: RECORDING_LICENSE,
      credit: 'Fulano, https://freesound.org/s/1/',
    }
    expect(soundCredit(recording)).toBe('Gravação em domínio público (CC0) · Fulano, https://freesound.org/s/1/')
    expect(soundCredit({ ...recording, origin: 'ia', credit: 'Ferramenta X' })).toBe('Gerado por IA · Ferramenta X')
    expect(libraryAssetName(recording)).toBe('Aplausos (biblioteca).ogg')
    expect(libraryFileUrl(recording)).toBe('biblioteca/aplausos.ogg')
    // O áudio gravado no evento é aceito como qualquer arquivo importado.
    expect(isAcceptedAudioFile({ name: libraryAssetName(recording), type: '' })).toBe(true)
  })
})

describe('sons de arquivo (public/biblioteca)', () => {
  it('todo arquivo listado existe no build, no padrão, legível e com a duração do catálogo; nada sobra na pasta', () => {
    expect(fileProblems(LIBRARY_SOUNDS, realFolder)).toEqual([])
  })

  it('a seção da biblioteca está nos avisos de terceiros (com os sintetizados)', () => {
    expect(realFolder.notices.includes('Biblioteca de efeitos'), 'seção da biblioteca').toBe(true)
    expect(realFolder.notices.includes('Os sons sintetizados da biblioteca'), 'linha dos sintetizados').toBe(true)
  })

  it('a conferência acusa arquivo faltando, sobrando, fora do padrão, sem CC0, ilegível ou fora dos avisos', () => {
    const ogg = (granule: number): Uint8Array => {
      // Uma página com o cabeçalho OpusHead (pre-skip 312) e a última com o grânulo final.
      const bytes = new Uint8Array(200)
      bytes.set([...'OggS'].map((c) => c.charCodeAt(0)), 0)
      bytes[26] = 1
      bytes[27] = 19
      bytes.set([...'OpusHead'].map((c) => c.charCodeAt(0)), 28)
      new DataView(bytes.buffer).setUint16(38, 312, true)
      bytes.set([...'OggS'].map((c) => c.charCodeAt(0)), 100)
      new DataView(bytes.buffer).setUint32(106, granule, true)
      return bytes
    }
    const sound = (id: string, extra: Partial<FileSound> = {}): FileSound => ({
      id,
      name: id,
      category: 'publico',
      origin: 'gravacao',
      file: `${id}.ogg`,
      duration: 2,
      license: RECORDING_LICENSE,
      credit: 'Fulano',
      ...extra,
    })
    const folder: Folder = {
      files: ['certo.ogg', 'longo.ogg', 'ruim.ogg', 'sobra.ogg', 'Errado.ogg'],
      read: (name) => (name === 'ruim.ogg' ? new Uint8Array([1, 2, 3]) : ogg(name === 'longo.ogg' ? 312 + 48_000 * 5 : 312 + 96_000)),
      notices: 'certo.ogg longo.ogg ruim.ogg Errado.ogg falta.ogg',
    }
    const problems = fileProblems(
      [
        sound('certo'),
        sound('falta'),
        sound('longo'),
        sound('ruim'),
        sound('sem-aviso', { license: 'CC-BY 4.0' }),
        sound('errado', { file: 'Errado.ogg' }),
      ],
      folder,
    )
    expect(problems).toEqual([
      'falta: falta.ogg não existe em public/biblioteca',
      'longo: dura 5.00 s, o catálogo diz 2 s',
      'ruim: arquivo ilegível',
      'sem-aviso: gravação sem CC0',
      'sem-aviso: sem-aviso.ogg não está nos avisos de terceiros',
      'sem-aviso: sem-aviso.ogg não existe em public/biblioteca',
      'errado: o arquivo deve se chamar errado.ogg, .opus ou .mp3 (está Errado.ogg)',
      'sobra.ogg: está em public/biblioteca mas não no catálogo',
    ])
    expect(oggDuration(ogg(312 + 96_000))).toBe(2)
  })
})
