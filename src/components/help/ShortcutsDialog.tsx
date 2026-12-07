import { Keyboard } from 'lucide-react'
import type { ReactNode } from 'react'
import { CUE_DEBOUNCE_MS } from '../../audio/constants'
import type { ShortcutId } from '../../app/keymap'
import { escapeNote, keymapWarning, modifierNote, numpadNote, padKeysForGuide, typingNote } from '../../app/keymapText'
import { keyParts } from '../../app/keyRules'
import { DEFAULT_SETTINGS } from '../../domain/defaults'
import { useKeymapStore } from '../../store/keymapStore'
import { useProjectStore } from '../../store/projectStore'
import { useUiStore } from '../../store/uiStore'
import { TextButton } from '../common/buttons'
import { formatSeconds } from '../common/fields'
import { Modal } from '../common/Modal'
import { KeyCaps } from './KeyCaps'

/** Guia de atalhos e travas de segurança (F1 ou "?"), com as teclas atuais do operador. */
export function ShortcutsDialog() {
  const open = useUiStore((s) => s.dialog === 'shortcuts')
  const close = useUiStore((s) => s.closeDialog)
  const live = useUiStore((s) => s.mode === 'live')
  const settings = useProjectStore((s) => s.project?.settings) ?? DEFAULT_SETTINGS
  const presenterRemote = useUiStore((s) => s.presenterRemote)
  const map = useKeymapStore((s) => s.map)
  if (!open) return null
  const doubleTap = (CUE_DEBOUNCE_MS / 1000).toLocaleString('pt-BR')
  const keys = (id: ShortcutId): string[] | null => {
    const binding = map[id]
    return binding ? keyParts(binding) : null
  }
  const warning = keymapWarning(map)

  return (
    <Modal
      title="Atalhos e travas de segurança"
      onClose={close}
      footer={
        <>
          <p className="text-sm text-faint">F1 ou ? abre este guia.</p>
          {live ? (
            <p className="text-sm text-dim">Para trocar as teclas, volte ao modo edição.</p>
          ) : (
            <TextButton icon={<Keyboard size={15} aria-hidden />} onClick={() => useUiStore.getState().openDialog('keys')}>
              Trocar teclas
            </TextButton>
          )}
        </>
      }
    >
      {warning && (
        <p role="alert" className="mb-5 rounded-lg border border-warn/50 bg-warn/10 px-3 py-2 font-semibold text-warn">
          {warning}
        </p>
      )}
      <div className="grid gap-x-8 gap-y-6 md:grid-cols-2">
        <Group title="Roteiro e emergência">
          <Row keys={keys('go')}>Tocar: toca a faixa selecionada e já seleciona a próxima, ou sai da repetição quando uma faixa está repetindo um trecho</Row>
          <Row keys={keys('selectNext')}>Seleciona a faixa seguinte, sem tocar</Row>
          <Row keys={keys('selectPrev')}>Seleciona a faixa anterior, sem tocar</Row>
          {presenterRemote && (
            <>
              <Row keys={keys('remoteGo')}>Passador de slides: toca a próxima faixa, como o Tocar, ou sai da repetição quando uma faixa está repetindo um trecho</Row>
              <Row keys={keys('remotePrev')}>Passador de slides: volta a seleção para a faixa anterior, sem tocar</Row>
            </>
          )}
          <Row keys={keys('lowerRaiseAll')}>
            Abaixar tudo: as músicas descem no jeito escolhido nos Ajustes e os efeitos somem em{' '}
            {formatSeconds(settings.fadeAllDuration)}. Com todas as músicas que tocam já abaixadas, vira Subir tudo
          </Row>
          <Row keys={keys('lowerStopAll')}>Abaixar e parar tudo: músicas e efeitos somem em {formatSeconds(settings.fadeAllDuration)} e param</Row>
          <Row keys={keys('duck')}>
            {settings.duckMode === 'push'
              ? 'Microfone: segure para abaixar a música durante a fala; soltou, ela volta'
              : 'Microfone: abaixa a música para a fala; aperte de novo para voltar'}
          </Row>
          <Row keys={keys('panic')}>Parar tudo: para músicas e efeitos na hora</Row>
        </Group>
        <Group title="Efeitos do banco à mostra">
          <Row keys={padKeysForGuide(map)}>Os 12 efeitos, na ordem da grade</Row>
          <Row keys={['Num 1', '…', 'Num 0']}>{numpadNote(map)}</Row>
          <Row keys={['Mouse']}>O efeito toca ao apertar o botão, sem esperar soltar</Row>
        </Group>
        <Group title="Teclas fixas">
          <Row keys={['Ctrl', 'Z']}>Desfazer (só no modo edição): volta a última mudança no roteiro, nos efeitos, no nome ou nos ajustes do evento</Row>
          <Row keys={['Ctrl', 'Y']}>Refazer o que foi desfeito, só no modo edição (também Ctrl + Shift + Z)</Row>
          <Row keys={['Ctrl', 'P']}>Imprimir roteiro (a folha com as faixas e os efeitos)</Row>
          <Row keys={['F1']}>Este guia (também ?)</Row>
        </Group>
      </div>
      <section className="mt-6">
        <h3 className="mb-2 font-display text-lg font-semibold text-dim">Travas de segurança</h3>
        <ul className="flex list-disc flex-col gap-1.5 pl-5 text-ink marker:text-faint">
          <li>{typingNote(map)}</li>
          <li>Segurar uma tecla não toca de novo.</li>
          <li>Dois toques no Tocar em menos de {doubleTap} s tocam uma faixa só.</li>
          <li>{escapeNote(map)}</li>
          <li>Com o passador ligado ou ao vivo, F5 e Ctrl+R não recarregam a página (o botão de apresentação do passador manda F5).</li>
          <li>
            Ao vivo, a edição fica travada, Desfazer e Refazer também. Para voltar a editar, segure o botão &quot;Segure para
            editar&quot; por 1 s.
          </li>
          <li>Ao vivo, mudar a posição de uma faixa que está tocando exige Alt + clique na barra.</li>
          <li>{modifierNote(map)}</li>
          <li>O volume Geral não entra no Desfazer: é ajuste da hora, não edição do evento.</li>
        </ul>
      </section>
    </Modal>
  )
}

function Group({ title, children }: { title: string; children: ReactNode }) {
  return (
    <section>
      <h3 className="mb-2 font-display text-lg font-semibold text-dim">{title}</h3>
      <dl className="flex flex-col gap-2.5">{children}</dl>
    </section>
  )
}

function Row({ keys, children }: { keys: readonly string[] | null; children: ReactNode }) {
  return (
    <div className="grid grid-cols-[8.5rem_1fr] items-baseline gap-3">
      <dt>
        <KeyCaps parts={keys} />
      </dt>
      <dd className="text-ink">{children}</dd>
    </div>
  )
}
