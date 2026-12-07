import type { EcadLine } from '../../app/ecadReport'
import { textInputClass } from '../common/fields'

interface Props {
  lines: readonly EcadLine[]
  onCheck: (line: EcadLine, checked: boolean) => void
  onEdit: (line: EcadLine, field: 'title' | 'authors', value: string) => void
}

/** As músicas que tocaram no dia: marcar quais entram no formulário e acertar título e autores. */
export function EcadLinesTable({ lines, onCheck, onEdit }: Props) {
  let number = 0
  return (
    <table className="w-full border-collapse text-sm">
      <thead>
        <tr className="border-b border-line text-left text-xs tracking-wide text-faint uppercase">
          <th className="w-10 py-1.5 pr-2 font-semibold">
            <span className="sr-only">Entra no relatório</span>
          </th>
          <th className="w-10 py-1.5 pr-2 font-semibold">Nº</th>
          <th className="py-1.5 pr-2 font-semibold">Título</th>
          <th className="py-1.5 font-semibold">Autores</th>
        </tr>
      </thead>
      <tbody>
        {lines.map((line) => {
          if (line.checked) number += 1
          const label = line.title.trim() || 'sem título'
          return (
            <tr key={line.entryId} className={`border-b border-line/50 align-top ${line.checked ? '' : 'opacity-60'}`}>
              <td className="py-1.5 pr-2">
                <input
                  type="checkbox"
                  checked={line.checked}
                  aria-label={`Entra no relatório: ${label}`}
                  onChange={(e) => onCheck(line, e.target.checked)}
                />
              </td>
              <td className="py-1.5 pr-2 font-mono tabular-nums">{line.checked ? number : '–'}</td>
              <td className="py-1.5 pr-2">
                <input
                  aria-label={`Título: ${label}`}
                  value={line.title}
                  maxLength={200}
                  onChange={(e) => onEdit(line, 'title', e.target.value)}
                  className={textInputClass}
                />
                {!line.live && <span className="mt-0.5 block text-xs text-faint">fora do Ao vivo</span>}
              </td>
              <td className="py-1.5">
                <input
                  aria-label={`Autores: ${label}`}
                  value={line.authors}
                  maxLength={200}
                  onChange={(e) => onEdit(line, 'authors', e.target.value)}
                  className={textInputClass}
                />
              </td>
            </tr>
          )
        })}
      </tbody>
    </table>
  )
}
