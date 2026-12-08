import { describe, expect, it } from 'vitest'
import { DEFAULT_SETTINGS, createCue, createProject } from '../src/domain/defaults'
import { buildChecklist, checklistSummary, listNames, smartFollowApplies, type CheckId, type CheckItem, type ChecklistInput } from '../src/app/checklist'
import { PANIC_WITHOUT_KEY } from '../src/app/keymapText'
import { findProjectStepIssues, findStepIssues } from '../src/app/stepChecks'
import { createList } from '../src/domain/lists'
import { createStepCue } from '../src/domain/steps'

const NOW = new Date(2026, 11, 3, 18, 0).getTime()
const GB = 1024 ** 3

/** Tudo certo: notebook na tomada, mesa escolhida, fone, roteiro carregado, cópia em dia. */
function ready(): ChecklistInput {
  return {
    now: NOW,
    audio: { ready: true, contextState: 'running' },
    output: { supported: true, deviceId: 'mesa', missing: false, label: 'Mesa de som (USB)' },
    preview: { deviceId: 'fone', missing: false, sharesEventOutput: false, label: 'Fone do operador' },
    cues: [
      { id: 'c1', name: 'Entrada', hasAudio: true, seconds: 90, measured: true, smartFollow: false, smartPending: false },
      { id: 'c2', name: 'Hino', hasAudio: true, seconds: 210.5, measured: true, smartFollow: false, smartPending: false },
    ],
    pads: [{ id: 'p1', name: 'Aplausos', state: 'ready' }],
    levelMusic: true,
    storage: { desktop: false, persisted: true, freeBytes: 50 * GB },
    backup: {
      last: { at: new Date(2026, 11, 3, 17, 0).getTime(), fileName: 'x.zip', projectUpdatedAt: 100, kind: 'auto' },
      updatedAt: 100,
      access: 'granted',
      copying: false,
    },
    battery: { charging: true, level: 0.87 },
    wake: 'active',
    masterVolume: 1,
    panicKey: 'Shift + Esc',
    steps: [],
  }
}

function item(input: ChecklistInput, id: CheckId): CheckItem {
  const found = buildChecklist(input).find((entry) => entry.id === id)
  if (!found) throw new Error(`item ${id} não apareceu`)
  return found
}

const with_ = <K extends keyof ChecklistInput>(key: K, value: ChecklistInput[K]): ChecklistInput => ({ ...ready(), [key]: value })

describe('checagem antes do evento', () => {
  it('tudo certo: os 11 itens em ✓, na ordem, e o rodapé diz "Tudo pronto"', () => {
    const items = buildChecklist(ready())
    expect(items.map((entry) => entry.id)).toEqual([
      'audio',
      'output',
      'preview',
      'script',
      'pads',
      'leveling',
      'storage',
      'backup',
      'battery',
      'screen',
      'master',
    ])
    expect(items.every((entry) => entry.tone === 'ok')).toBe(true)
    expect(checklistSummary(items)).toEqual({ attention: 0, text: 'Tudo pronto' })
  })

  it('áudio: ✓ ativo; ✗ não ativado (ação: ativar); ✗ pausado pelo sistema (ação: retomar)', () => {
    expect(item(ready(), 'audio').tone).toBe('ok')
    expect(item(with_('audio', { ready: false, contextState: 'inactive' }), 'audio')).toMatchObject({
      tone: 'bad',
      action: { run: { kind: 'activateAudio' } },
    })
    expect(item(with_('audio', { ready: true, contextState: 'suspended' }), 'audio')).toMatchObject({
      tone: 'bad',
      action: { run: { kind: 'resumeAudio' } },
    })
  })

  it('saída do evento: ✓ na escolhida; ⚠ na padrão do sistema; ✗ a escolhida sumiu', () => {
    const out = ready().output
    expect(item(ready(), 'output')).toMatchObject({ tone: 'ok', text: 'O som sai em "Mesa de som (USB)".' })
    expect(item(with_('output', { ...out, deviceId: '', label: null }), 'output')).toMatchObject({
      tone: 'warn',
      text: expect.stringContaining('Confira se é a mesa de som'),
      action: { run: { kind: 'openSettings' } },
    })
    expect(item(with_('output', { ...out, missing: true }), 'output')).toMatchObject({
      tone: 'bad',
      text: expect.stringContaining('sumiu'),
      action: { run: { kind: 'openSettings' } },
    })
    expect(item(with_('output', { ...out, supported: false }), 'output')).toMatchObject({ tone: 'warn' })
  })

  it('fone da prévia: ✓ no fone; ⚠ sem fone; ✗ mesma saída do evento; ⚠ o fone sumiu', () => {
    const preview = ready().preview
    expect(item(ready(), 'preview').tone).toBe('ok')
    expect(item(with_('preview', { ...preview, deviceId: '', label: null }), 'preview')).toMatchObject({
      tone: 'warn',
      text: expect.stringContaining('a prévia sai nas caixas do evento'),
    })
    expect(item(with_('preview', { ...preview, sharesEventOutput: true }), 'preview')).toMatchObject({
      tone: 'bad',
      text: expect.stringContaining('o público ouviria'),
    })
    expect(item(with_('preview', { ...preview, missing: true }), 'preview')).toMatchObject({
      tone: 'warn',
      text: expect.stringContaining('sumiu'),
    })
  })

  it('roteiro: ✓ com a duração total; ✗ vazio; ✗ faixas sem áudio (até 3 nomes e "mais N")', () => {
    expect(item(ready(), 'script')).toMatchObject({ tone: 'ok', text: '2 faixas, 5:00 no total.' })
    expect(item(with_('cues', []), 'script')).toMatchObject({ tone: 'bad', text: 'O roteiro está vazio.' })
    const cues = ['Entrada', 'Hino', 'Valsa', 'Homenagem', 'Saída'].map((name, i) => ({
      id: `c${i}`,
      name,
      hasAudio: false,
      seconds: 0,
      measured: false,
      smartFollow: false,
      smartPending: false,
    }))
    const broken = item(with_('cues', [...ready().cues, ...cues]), 'script')
    expect(broken).toMatchObject({
      tone: 'bad',
      text: '5 faixas sem áudio: "Entrada", "Hino", "Valsa" e mais 2.',
      action: { label: 'Abrir a faixa', run: { kind: 'openCue', cueId: 'c0' } },
    })
    expect(broken.detail).toContain('7 faixas, 5:00 no total.')
  })

  it('efeitos: ✓ prontos; ⚠ carregando; ✗ falha de leitura ou sem áudio (ação: abrir o efeito)', () => {
    expect(item(ready(), 'pads')).toMatchObject({ tone: 'ok', text: 'O efeito está pronto.' })
    expect(item(with_('pads', []), 'pads')).toMatchObject({ tone: 'ok', text: 'Nenhum efeito na mesa.' })
    expect(
      item(
        with_('pads', [
          { id: 'p1', name: 'Aplausos', state: 'loading' },
          { id: 'p2', name: 'Sino', state: 'loading' },
        ]),
        'pads',
      ),
    ).toMatchObject({ tone: 'warn', text: '2 efeitos ainda carregando.' })
    expect(
      item({ ...with_('pads', [{ id: 'p1', name: 'Aplausos', state: 'loading' }]), audio: { ready: false, contextState: 'inactive' } }, 'pads')
        .text,
    ).toBe('Os efeitos carregam quando o áudio for ativado.')
    expect(
      item(
        with_('pads', [
          { id: 'p1', name: 'Aplausos', state: 'ready' },
          { id: 'p2', name: 'Sino', state: 'failed' },
          { id: 'p3', name: 'Tambor', state: 'missing' },
        ]),
        'pads',
      ),
    ).toMatchObject({
      tone: 'bad',
      text: '2 efeitos não vão tocar: "Sino" e "Tambor".',
      action: { run: { kind: 'openPad', padId: 'p2' } },
    })
  })

  it('nivelar o volume: ✓ tudo medido; ⚠ N faixas sem ajuste até a medição terminar; desligado = informativo', () => {
    expect(item(ready(), 'leveling').tone).toBe('ok')
    const cues = ready().cues.map((cue) => ({ ...cue, measured: false }))
    expect(item(with_('cues', cues), 'leveling')).toMatchObject({
      tone: 'warn',
      text: '2 faixas tocam sem ajuste até a medição terminar.',
    })
    expect(item(with_('levelMusic', false), 'leveling').tone).toBe('info')
  })

  it('armazenamento: ✓ garantido; ⚠ não persistente (explica o risco); ⚠ pouco espaço; app de Windows = ✓ com nota', () => {
    const storage = ready().storage
    expect(item(ready(), 'storage').tone).toBe('ok')
    expect(item(with_('storage', { ...storage, persisted: false }), 'storage')).toMatchObject({
      tone: 'warn',
      text: expect.stringContaining('pode apagar os áudios'),
      action: { run: { kind: 'requestStorage' } },
    })
    expect(item(with_('storage', { ...storage, freeBytes: 500 * 1024 ** 2 }), 'storage')).toMatchObject({
      tone: 'warn',
      text: 'Pouco espaço livre no disco: cerca de 500 MB.',
    })
    expect(item(with_('storage', { desktop: true, persisted: false, freeBytes: 20 * GB }), 'storage')).toMatchObject({
      tone: 'ok',
      text: 'Os dados ficam na pasta do app de Windows.',
    })
    expect(item(with_('storage', { desktop: true, persisted: null, freeBytes: 0.2 * GB }), 'storage').tone).toBe('warn')
  })

  it('cópia de segurança: ✓ depois da última mudança; ⚠ mudou depois dela; ✗ nunca teve (com a ação certa)', () => {
    const backup = ready().backup
    expect(item(ready(), 'backup')).toMatchObject({ tone: 'ok', text: 'Cópia em dia: na pasta hoje às 17:00.' })
    expect(
      item(with_('backup', { ...backup, last: backup.last && { ...backup.last, kind: 'manual' } }), 'backup').text,
    ).toBe('Cópia em dia: exportada hoje às 17:00.')
    expect(item(with_('backup', { ...backup, updatedAt: 200 }), 'backup')).toMatchObject({
      tone: 'warn',
      text: 'Houve mudanças depois da última cópia (hoje às 17:00).',
      action: { label: 'Fazer cópia agora', run: { kind: 'backupNow' } },
    })
    expect(item(with_('backup', { ...backup, last: null }), 'backup')).toMatchObject({ tone: 'bad', action: { run: { kind: 'backupNow' } } })
    expect(item(with_('backup', { ...backup, last: null, access: 'prompt' }), 'backup').action?.run).toEqual({ kind: 'reauthorizeFolder' })
    expect(item(with_('backup', { ...backup, last: null, access: 'none' }), 'backup').action).toEqual({
      label: 'Exportar',
      run: { kind: 'openEvents' },
    })
    expect(item(with_('backup', { ...backup, updatedAt: 200, copying: true }), 'backup')).toMatchObject({
      tone: 'warn',
      text: 'Fazendo a cópia agora…',
    })
  })

  it('cópia por download: ⚠ (nada confirma que o arquivo foi salvo); pelo seletor de arquivo ou na pasta, ✓', () => {
    const backup = ready().backup
    const download = backup.last && { ...backup.last, kind: 'download' as const }
    expect(item(with_('backup', { ...backup, last: download }), 'backup')).toMatchObject({
      tone: 'warn',
      text: 'Exportada por download hoje às 17:00; confira se o arquivo está na pasta Downloads.',
      action: { label: 'Fazer cópia agora', run: { kind: 'backupNow' } },
    })
    expect(checklistSummary(buildChecklist(with_('backup', { ...backup, last: download }))).attention).toBe(1)
    // Mudou depois do download: vale o aviso de mudanças. Sem pasta, a ação é exportar de novo.
    expect(item(with_('backup', { ...backup, last: download, updatedAt: 200 }), 'backup').text).toBe(
      'Houve mudanças depois da última cópia (hoje às 17:00).',
    )
    expect(item(with_('backup', { ...backup, last: download, access: 'none' }), 'backup').action?.run).toEqual({ kind: 'openEvents' })
    // Cópia automática em andamento depois de um download: "fazendo a cópia".
    expect(item(with_('backup', { ...backup, last: download, copying: true }), 'backup').text).toBe('Fazendo a cópia agora…')
    // Seletor de arquivo e pasta continuam em dia.
    expect(item(with_('backup', { ...backup, last: backup.last && { ...backup.last, kind: 'manual' } }), 'backup').tone).toBe('ok')
    expect(item(ready(), 'backup').tone).toBe('ok')
  })

  it('bateria: ✓ na tomada; ⚠ fora da tomada com a porcentagem; sem suporte, o item some', () => {
    expect(item(ready(), 'battery')).toMatchObject({ tone: 'ok', text: 'Na tomada (bateria em 87%).' })
    expect(item(with_('battery', { charging: false, level: 0.64 }), 'battery')).toMatchObject({
      tone: 'warn',
      text: 'Fora da tomada: bateria em 64%.',
    })
    expect(buildChecklist(with_('battery', null)).some((entry) => entry.id === 'battery')).toBe(false)
  })

  it('tela: ✓ acesa; ⚠ pode apagar (ação: manter acesa); sem suporte, só a orientação', () => {
    expect(item(ready(), 'screen').tone).toBe('ok')
    expect(item(with_('wake', 'released'), 'screen')).toMatchObject({
      tone: 'warn',
      text: 'A tela pode apagar durante o evento.',
      action: { run: { kind: 'keepScreenOn' } },
    })
    const unsupported = item(with_('wake', 'unsupported'), 'screen')
    expect(unsupported.tone).toBe('warn')
    expect(unsupported.action).toBeUndefined()
  })

  it('volume Geral: ✗ no zero; ✓ com o valor em dB', () => {
    expect(item(with_('masterVolume', 0), 'master')).toMatchObject({ tone: 'bad', text: expect.stringContaining('no zero') })
    expect(item(with_('masterVolume', 0.5), 'master')).toMatchObject({ tone: 'ok', text: 'Volume Geral em -6,0 dB.' })
  })

  it('rodapé conta atenção e problema; o informativo não conta', () => {
    const items = buildChecklist({
      ...ready(),
      levelMusic: false,
      output: { ...ready().output, deviceId: '', label: null },
      masterVolume: 0,
    })
    expect(checklistSummary(items)).toEqual({ attention: 2, text: '2 pontos de atenção' })
    expect(checklistSummary(buildChecklist(with_('masterVolume', 0))).text).toBe('1 ponto de atenção')
  })

  it('troca inteligente: some sem a opção; info no navegador; warn com pendência; ok pronta', () => {
    expect(buildChecklist(ready()).some((entry) => entry.id === 'smartFollow')).toBe(false)
    const on = (pending: boolean[], desktop: boolean): ChecklistInput => ({
      ...ready(),
      storage: { ...ready().storage, desktop },
      cues: pending.map((smartPending, i) => ({
        id: `s${i}`,
        name: `Faixa ${i}`,
        hasAudio: true,
        seconds: 60,
        measured: true,
        smartFollow: true,
        smartPending,
      })),
    })
    expect(item(on([true], false), 'smartFollow')).toMatchObject({
      tone: 'info',
      title: 'Troca inteligente',
      text: 'Disponível no app de Windows: aqui as faixas usam a emenda comum.',
    })
    expect(item(on([true, false, true], true), 'smartFollow')).toMatchObject({
      tone: 'warn',
      text: '2 trocas inteligentes ainda sem análise: "Faixa 0" e "Faixa 2". Até lá, usam a emenda comum.',
      detail: 'A análise corre sozinha com tudo em silêncio.',
    })
    expect(item(on([true], true), 'smartFollow').text).toBe('1 troca inteligente ainda sem análise: "Faixa 0". Até lá, usa a emenda comum.')
    expect(item(on([false, false], true), 'smartFollow')).toMatchObject({ tone: 'ok', text: 'As 2 trocas inteligentes estão prontas.' })
  })

  it('a troca inteligente vale pela emenda efetiva da faixa (sem Repetir)', () => {
    const plain = createCue({ autoFollow: false })
    const on = { ...DEFAULT_SETTINGS, sequenceFollow: true, sequenceSmartFollow: true }
    expect(smartFollowApplies(plain, DEFAULT_SETTINGS)).toBe(false)
    expect(smartFollowApplies(createCue({ autoFollow: true, smartFollow: true }), DEFAULT_SETTINGS)).toBe(true)
    expect(smartFollowApplies(plain, on)).toBe(true)
    expect(smartFollowApplies(createCue({ loop: true }), on)).toBe(false)
    expect(smartFollowApplies(createCue({ autoFollow: true, smartFollow: true }), { ...on, sequenceSmartFollow: false })).toBe(false)
  })

  it('Parar tudo sem tecla: ⚠ com o aviso e a ação de escolher a tecla; com tecla, o item não aparece', () => {
    expect(buildChecklist(ready()).some((entry) => entry.id === 'shortcuts')).toBe(false)
    expect(item(with_('panicKey', null), 'shortcuts')).toMatchObject({
      tone: 'warn',
      title: 'Atalhos',
      text: PANIC_WITHOUT_KEY,
      action: { run: { kind: 'openKeys' } },
    })
    expect(checklistSummary(buildChecklist(with_('panicKey', null)))).toEqual({ attention: 1, text: '1 ponto de atenção' })
  })

  it('lista de nomes: aspas, "e" no fim e "e mais N"', () => {
    expect(listNames(['A'])).toBe('"A"')
    expect(listNames(['A', 'B'])).toBe('"A" e "B"')
    expect(listNames(['A', 'B', 'C'])).toBe('"A", "B" e "C"')
    expect(listNames(['A', 'B', 'C', 'D', 'E'])).toBe('"A", "B", "C" e mais 2')
    expect(listNames(['  '])).toBe('"sem nome"')
    expect(listNames(['x'.repeat(60)])).toBe(`"${'x'.repeat(39)}…"`)
  })
})

describe('checagem: autores para o relatório do ECAD', () => {
  const cue = (id: string, noAuthors?: boolean) => ({ id, name: id, hasAudio: true, seconds: 60, measured: true, smartFollow: false, smartPending: false, noAuthors })

  it('todas com autor: o item não aparece', () => {
    const input = with_('cues', [cue('c1', false), cue('c2')])
    expect(buildChecklist(input).some((entry) => entry.id === 'ecad')).toBe(false)
  })

  it('uma faixa sem autor: informativo, no singular', () => {
    const found = item(with_('cues', [cue('c1', true), cue('c2', false)]), 'ecad')
    expect(found).toMatchObject({ tone: 'info', text: '1 música do roteiro sem autor (para o relatório do ECAD)' })
    expect(checklistSummary([found])).toEqual({ attention: 0, text: 'Tudo pronto' })
  })

  it('várias sem autor: no plural', () => {
    expect(item(with_('cues', [cue('c1', true), cue('c2', true), cue('c3', true)]), 'ecad').text).toBe(
      '3 músicas do roteiro sem autor (para o relatório do ECAD)',
    )
  })
})

describe('checagem: passos', () => {
  const song = (id: string, name: string, loop = false) => createCue({ id, name, assetId: 'a', loop })
  const volume = (id: string, target: string | null) =>
    createCue({ id, ...createStepCue('volume'), step: { kind: 'volume', target, level: 0.3, seconds: 3, stopAtZero: true } })
  const group = (id: string, count: number) => createCue({ id, ...createStepCue('group'), step: { kind: 'group', count } })
  const wait = (id: string, from: 'end' | 'start') => createCue({ id, ...createStepCue('wait'), step: { kind: 'wait', seconds: 5, from } })
  const open = (id: string) => ({ label: 'Abrir o passo', run: { kind: 'openCue', cueId: id } })

  it('checagem: os casos da tabela, com tom e texto exatos; roteiro só com passos = "O roteiro está vazio."', () => {
    const cues = [
      song('m1', 'Hino', true), // 01
      wait('w2', 'end'), // 02: espera o fim de uma faixa que repete
      volume('v3', 'sumiu'), // 03
      group('g4', 2), // 04: logo abaixo, uma Esperar encerra o grupo
      wait('w5', 'end'), // 05: abaixo de um passo, nada a avisar
      group('g6', 2), // 06: só 1 linha de baixo
      song('m7', 'Fim'), // 07
      wait('w8', 'start'), // 08: o grupo acima acaba aqui
      group('g9', 2), // 09: última linha, sem nada embaixo
    ]
    const found = buildChecklist({ ...ready(), steps: findStepIssues(cues) }).filter((entry) => entry.id.startsWith('step-'))
    const byId = Object.fromEntries(found.map((entry) => [entry.id, entry]))
    expect(byId['step-w2']).toMatchObject({ tone: 'info', title: 'Passo Esperar', text: 'O passo 02 espera «Hino» acabar, mas ela repete: só conta se o Repetir for desligado ao vivo.', action: open('w2') })
    expect(byId['step-v3']).toMatchObject({ tone: 'warn', title: 'Passo Volume', text: 'O passo 03 aponta para uma música que foi apagada do roteiro.', action: open('v3') })
    expect(byId['step-g4']).toMatchObject({ tone: 'warn', title: 'Passo Tocar juntas', text: 'O passo 04 não tem linhas abaixo para tocar juntas.', action: open('g4') })
    expect(byId['step-g6']).toMatchObject({ tone: 'warn', title: 'Passo Tocar juntas', text: 'O passo 06 tem só 1 linha abaixo para tocar junto.' })
    expect(byId['step-g9']).toMatchObject({ tone: 'warn', text: 'O passo 09 não tem linhas abaixo para tocar juntas.' })
    expect(byId['step-w5']).toBeUndefined()
    expect(byId['step-m1']).toBeUndefined()

    // Esperar na última linha.
    const last = findStepIssues([song('m1', 'Hino'), wait('w2', 'end')])
    expect(buildChecklist({ ...ready(), steps: last }).find((entry) => entry.id === 'step-w2')).toMatchObject({
      tone: 'warn',
      title: 'Passo Esperar',
      text: 'O passo 02 é a última linha: não há o que tocar depois da espera.',
    })

    const onlySteps = buildChecklist({ ...ready(), cues: [], steps: findStepIssues([volume('v', null)]) })
    expect(onlySteps.find((entry) => entry.id === 'script')).toMatchObject({ tone: 'bad', text: 'O roteiro está vazio.' })
    expect(buildChecklist(ready()).some((entry) => entry.id.startsWith('step-'))).toBe(false)
  })
})

describe('checagem: várias listas', () => {
  it('checagem cita a lista com mais de uma; aviso de recomeçar sem sequência', () => {
    const missing = [
      { id: 'c1', name: 'Entrada', hasAudio: false, seconds: 0, measured: false, smartFollow: false, smartPending: false, list: 'Roteiro' },
      { id: 'c2', name: 'Hino', hasAudio: true, seconds: 10, measured: true, smartFollow: false, smartPending: false, list: 'Festa' },
      { id: 'c3', name: 'Valsa', hasAudio: false, seconds: 0, measured: false, smartFollow: false, smartPending: false, list: 'Festa' },
      { id: 'c4', name: 'Baile', hasAudio: false, seconds: 0, measured: false, smartFollow: false, smartPending: false, list: 'Festa' },
    ]
    expect(item(with_('cues', missing), 'script').text).toBe('Roteiro: 1 faixa sem áudio: "Entrada". Festa: 2 faixas sem áudio: "Valsa" e "Baile".')
    // Uma lista só: o texto de hoje, sem nome.
    expect(item(with_('cues', [{ ...missing[0], list: undefined }]), 'script').text).toBe('1 faixa sem áudio: "Entrada".')

    const pausa = createList('Pausa', { loop: true })
    const loop = item({ ...ready(), idleLoops: [{ id: pausa.id, name: pausa.name }] }, `loop-${pausa.id}`)
    expect(loop).toMatchObject({
      tone: 'info',
      text: '«Pausa» tem "Recomeçar do início" ligado, mas a sequência está desligada: a chave não faz nada.',
    })
    expect(buildChecklist(ready()).some((entry) => entry.id.startsWith('loop-'))).toBe(false)
  })

  it('passos: a posição conta dentro da lista e o texto cita a lista só com mais de uma', () => {
    const project = createProject('Evento')
    const festa = createList('Festa')
    project.lists.push(festa)
    const wait = createCue({ id: 'w', ...createStepCue('wait'), listId: festa.id })
    project.cues.push(
      createCue({ id: 'm1', assetId: 'a', listId: project.lists[0].id }),
      createCue({ id: 'm2', assetId: 'a', listId: festa.id }),
      wait,
    )
    const issues = findProjectStepIssues(project)
    expect(issues).toEqual([{ kind: 'lastWait', id: 'w', number: '02', list: 'Festa' }])
    expect(buildChecklist({ ...ready(), steps: issues }).find((entry) => entry.id === 'step-w')?.text).toBe(
      'Festa: o passo 02 é a última linha: não há o que tocar depois da espera.',
    )
    project.lists.pop()
    project.cues = project.cues.slice(0, 1)
    expect(findProjectStepIssues(project)).toEqual([])
  })

  it('faixas sem áudio: agrupa pelo id da lista, na ordem das abas (nomes iguais ficam separados)', () => {
    const row = (id: string, listId: string, list: string, listIndex: number) => ({
      id, name: id.toUpperCase(), hasAudio: false, seconds: 0, measured: false, smartFollow: false, smartPending: false, list, listId, listIndex,
    })
    // No array, a Festa (2ª aba) vem antes; duas abas chamadas "Pausa".
    const cues = [row('f1', 'festa', 'Festa', 1), row('a1', 'pausa-a', 'Pausa', 0), row('b1', 'pausa-b', 'Pausa', 2), row('a2', 'pausa-a', 'Pausa', 0)]
    expect(item(with_('cues', cues), 'script').text).toBe(
      'Pausa: 2 faixas sem áudio: "A1" e "A2". Festa: 1 faixa sem áudio: "F1". Pausa: 1 faixa sem áudio: "B1".',
    )
  })

  it('Volume com a música em outra lista: não é "apagada" (o passo acha a música em qualquer lista)', () => {
    const project = createProject('Evento')
    const festa = createList('Festa')
    project.lists.push(festa)
    const hino = createCue({ id: 'h', assetId: 'a', listId: project.lists[0].id })
    const volume = createCue({ id: 'v', listId: festa.id, step: { kind: 'volume', target: 'h', level: 0.3, seconds: 2, stopAtZero: false } })
    const gone = createCue({ id: 'g', listId: festa.id, step: { kind: 'volume', target: 'sumiu', level: 0.3, seconds: 2, stopAtZero: false } })
    project.cues.push(hino, createCue({ id: 'm', assetId: 'a', listId: festa.id }), volume, gone)
    expect(findProjectStepIssues(project)).toEqual([{ kind: 'missingTarget', id: 'g', number: '03', list: 'Festa' }])
  })
})
