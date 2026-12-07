import type { EcadHeader } from '../../app/ecadReport'
import { brDate } from '../../backup/xlsxWriter'
import { Field, textInputClass } from '../common/fields'

type Editable = Exclude<keyof EcadHeader, 'data'>

/** Campo e largura (de 6 colunas) de cada um, na ordem do formulário do ECAD. */
const LAYOUT: { key: Editable; label: string; span: string; max: number }[] = [
  { key: 'evento', label: 'Evento', span: 'sm:col-span-3', max: 200 },
  { key: 'interprete', label: 'Intérprete', span: 'sm:col-span-3', max: 200 },
  { key: 'local', label: 'Local', span: 'sm:col-span-3', max: 200 },
  { key: 'cidade', label: 'Cidade', span: 'sm:col-span-2', max: 200 },
  { key: 'uf', label: 'UF', span: 'sm:col-span-1', max: 2 },
  { key: 'responsavel', label: 'Produtor/Responsável pelo evento', span: 'sm:col-span-4', max: 200 },
  { key: 'telefone', label: 'Telefone', span: 'sm:col-span-2', max: 200 },
]

/**
 * O cabeçalho do formulário. Tudo é guardado no evento (menos o nome do evento, que vale só para
 * este relatório) e a data é a do dia escolhido.
 */
export function EcadHeaderFields({ header, onChange }: { header: EcadHeader; onChange: (key: Editable, value: string) => void }) {
  return (
    <div className="grid grid-cols-1 gap-3 sm:grid-cols-6">
      {LAYOUT.map(({ key, label, span, max }) => (
        <div key={key} className={span}>
          <Field label={label}>
            <input
              value={header[key]}
              maxLength={max}
              onChange={(e) => onChange(key, e.target.value)}
              className={key === 'uf' ? `${textInputClass} uppercase` : textInputClass}
            />
          </Field>
        </div>
      ))}
      <p className="text-sm text-dim sm:col-span-6">
        Data do evento: <span className="font-semibold text-ink">{brDate(header.data)}</span>
      </p>
    </div>
  )
}
