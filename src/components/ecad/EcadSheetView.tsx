import type { EcadHeader, EcadLine } from '../../app/ecadReport'
import { brDate } from '../../backup/xlsxWriter'

const HEAD = 'border-b-[1pt] border-black pb-[1.5mm] pr-[2mm] text-left align-bottom text-[7.5pt] font-semibold tracking-[0.08em] uppercase'

/** A folha do relatório como vai para o papel (A4 em pé): preto no branco, só as linhas marcadas, numeradas em sequência. */
export function EcadSheetView({ header, lines }: { header: EcadHeader; lines: readonly EcadLine[] }) {
  const info: [string, string][] = [
    ['Evento', header.evento],
    ['Data do evento', brDate(header.data)],
    ['Intérprete', header.interprete],
    ['Local', header.local],
    ['Cidade/UF', [header.cidade, header.uf].filter((x) => x.trim()).join(' / ')],
    ['Produtor/Responsável pelo evento', header.responsavel],
    ['Telefone', header.telefone],
  ]
  return (
    <article className="bg-white font-sans text-[10pt] leading-snug text-black">
      <header className="border-b-[1.5pt] border-black pb-[3mm]">
        <p className="text-[8pt] font-semibold tracking-[0.14em] uppercase">Relatório do ECAD</p>
        <h1 className="mt-[1mm] font-display text-[20pt] leading-tight font-bold">Repertório musical</h1>
        <dl className="mt-[2mm] grid grid-cols-2 gap-x-[6mm] gap-y-[1mm] text-[9.5pt]">
          {info.map(([label, value]) => (
            <div key={label}>
              <dt className="inline font-semibold">{label}: </dt>
              <dd className="inline">{value.trim() || '—'}</dd>
            </div>
          ))}
        </dl>
      </header>
      {lines.length === 0 ? (
        <p className="mt-[5mm]">Nenhuma música marcada.</p>
      ) : (
        <table className="mt-[4mm] w-full border-collapse">
          <thead className="[display:table-header-group]">
            <tr>
              <th className={`${HEAD} w-[10mm]`}>Nº</th>
              <th className={HEAD}>Título das músicas</th>
              <th className={HEAD}>Referência autoral</th>
            </tr>
          </thead>
          <tbody>
            {lines.map((line, i) => (
              <tr key={line.entryId} className="break-inside-avoid border-b-[0.5pt] border-black align-top">
                <td className="py-[1.8mm] pr-[2mm] font-mono tabular-nums">{i + 1}</td>
                <td className="py-[1.8mm] pr-[2mm] font-semibold">{line.title}</td>
                <td className="py-[1.8mm]">{line.authors}</td>
              </tr>
            ))}
          </tbody>
        </table>
      )}
    </article>
  )
}
