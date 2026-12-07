import type { ReactNode } from 'react'
import { CUE_DEBOUNCE_MS } from '../../audio/constants'
import { DEFAULT_SETTINGS } from '../../domain/defaults'
import { useProjectStore } from '../../store/projectStore'
import { useUiStore } from '../../store/uiStore'
import { formatSeconds } from '../common/fields'
import { Modal } from '../common/Modal'

/** Guia de atalhos e travas de segurança (F1 ou "?"). */
export function ShortcutsDialog() {
  const open = useUiStore((s) => s.dialog === 'shortcuts')
  const close = useUiStore((s) => s.closeDialog)
  const settings = useProjectStore((s) => s.project?.settings) ?? DEFAULT_SETTINGS
  const presenterRemote = useUiStore((s) => s.presenterRemote)
  if (!open) return null
  const doubleTap = (CUE_DEBOUNCE_MS / 1000).toLocaleString('pt-BR')

  return (
    <Modal title="Atalhos e travas de segurança" onClose={close} footer={<p className="text-sm text-faint">F1 ou ? abre este guia.</p>}>
      <div className="grid gap-x-8 gap-y-6 md:grid-cols-2">
        <Group title="Roteiro e emergência">
          <Row keys={['Espaço']}>Tocar: toca a faixa selecionada e já seleciona a próxima, ou sai da repetição quando uma faixa está repetindo um trecho</Row>
          <Row keys={['↑', '↓']}>Escolhe a próxima faixa, sem tocar</Row>
          {presenterRemote && (
            <>
              <Row keys={['PageDown']}>Passador de slides: toca a próxima faixa, como o Espaço, ou sai da repetição quando uma faixa está repetindo um trecho</Row>
              <Row keys={['PageUp']}>Passador de slides: volta a seleção para a faixa anterior, sem tocar</Row>
            </>
          )}
          <Row keys={['F']}>
            Abaixar tudo: as músicas descem no jeito escolhido nos Ajustes e continuam; os efeitos somem em{' '}
            {formatSeconds(settings.fadeAllDuration)}. Com alguma faixa abaixada, vira Subir tudo
          </Row>
          <Row keys={['Shift', 'F']}>Abaixar e parar tudo: músicas e efeitos somem em {formatSeconds(settings.fadeAllDuration)} e param</Row>
          <Row keys={['D']}>
            {settings.duckMode === 'push'
              ? 'Microfone: segure para abaixar a música durante a fala; soltou, ela volta'
              : 'Microfone: abaixa a música para a fala; aperte de novo para voltar'}
          </Row>
          <Row keys={['Shift', 'Esc']}>Parar tudo: para músicas e efeitos na hora</Row>
        </Group>
        <Group title="Efeitos do banco à mostra">
          <Row keys={['1', '…', '9', '0', 'Q', 'W']}>Os 12 efeitos, na ordem da grade</Row>
          <Row keys={['Num 1', '…', 'Num 0']}>Teclado numérico: os 10 primeiros</Row>
          <Row keys={['Mouse']}>O efeito toca ao apertar o botão, sem esperar soltar</Row>
        </Group>
        <Group title="Edição (só no modo edição)">
          <Row keys={['Ctrl', 'Z']}>Desfazer: volta a última mudança no roteiro, nos efeitos, no nome ou nos ajustes do evento</Row>
          <Row keys={['Ctrl', 'Y']}>Refazer o que foi desfeito (também Ctrl + Shift + Z)</Row>
          <Row keys={['Ctrl', 'P']}>Imprimir roteiro (a folha com as faixas e os efeitos)</Row>
        </Group>
      </div>
      <section className="mt-6">
        <h3 className="mb-2 font-display text-lg font-semibold text-dim">Travas de segurança</h3>
        <ul className="flex list-disc flex-col gap-1.5 pl-5 text-ink marker:text-faint">
          <li>
            Enquanto você digita num campo ou com uma janela aberta, os atalhos não agem. Só o Parar tudo funciona sempre (e,
            no editor de uma faixa ou de um efeito, também Desfazer e Refazer).
          </li>
          <li>Segurar uma tecla não toca de novo.</li>
          <li>Dois toques no Tocar em menos de {doubleTap} s tocam uma faixa só.</li>
          <li>Esc sozinho não faz nada: o Parar tudo exige o Shift junto.</li>
          <li>Com o passador ligado ou ao vivo, F5 e Ctrl+R não recarregam a página (o botão de apresentação do passador manda F5).</li>
          <li>
            Ao vivo, a edição fica travada, Desfazer e Refazer também. Para voltar a editar, segure o botão &quot;Segure para
            editar&quot; por 1 s.
          </li>
          <li>Ao vivo, mudar a posição de uma faixa que está tocando exige Alt + clique na barra.</li>
          <li>
            Teclas com Ctrl, Alt ou Cmd ficam com o navegador, menos Desfazer, Refazer e Imprimir. Num campo de texto, o
            Ctrl+Z desfaz a digitação do próprio campo. O Ctrl+P abre o Imprimir roteiro, que espera o silêncio: a impressão
            do navegador pausaria o app inteiro.
          </li>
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

function Row({ keys, children }: { keys: readonly string[]; children: ReactNode }) {
  return (
    <div className="grid grid-cols-[8.5rem_1fr] items-baseline gap-3">
      <dt className="flex flex-wrap items-center gap-1">
        {keys.map((key, index) =>
          key === '…' ? (
            <span key={index} className="text-faint">
              …
            </span>
          ) : (
            <kbd
              key={index}
              className="min-w-7 rounded-md border border-b-2 border-line-strong bg-panel-2 px-1.5 py-0.5 text-center font-mono text-sm font-semibold text-ink"
            >
              {key}
            </kbd>
          ),
        )}
      </dt>
      <dd className="text-ink">{children}</dd>
    </div>
  )
}
