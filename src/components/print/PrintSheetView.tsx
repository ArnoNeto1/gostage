import type { ReactNode } from 'react'
import type { PrintSheet } from '../../app/printSheet'

/** Linha de títulos das tabelas (repete no alto de cada página impressa). */
const HEAD_ROW = 'border-b-[1pt] border-black text-left align-bottom text-[7.5pt] tracking-[0.08em] uppercase'
/** Linha do corpo: nunca é cortada entre duas páginas. */
const BODY_ROW = 'break-inside-avoid border-b-[0.5pt] border-black align-top'
const CELL = 'py-[2mm] pr-[2mm]'

function Th({ className = '', children }: { className?: string; children: ReactNode }) {
  return <th className={`pb-[1.5mm] pr-[2mm] font-semibold ${className}`}>{children}</th>
}

/**
 * A folha do roteiro como vai para o papel: preto no branco, medidas em pontos e milímetros
 * (A4 em pé, 186 mm úteis com margens de 12 mm). A mesma folha aparece na prévia e na impressão.
 */
export function PrintSheetView({ sheet }: { sheet: PrintSheet }) {
  // Com uma lista só, uma seção sem título: a folha sai como sempre.
  const sections = sheet.sections ?? [{ title: '', cues: sheet.cues }]
  return (
    <article className="bg-white font-sans text-[10pt] leading-snug text-black">
      <header className="border-b-[1.5pt] border-black pb-[3mm]">
        <p className="text-[8pt] font-semibold tracking-[0.14em] uppercase">Roteiro de sonoplastia</p>
        <h1 className="mt-[1mm] font-display text-[22pt] leading-tight font-bold">{sheet.eventName}</h1>
        <p className="mt-[1mm] text-[9.5pt]">
          Impresso em {sheet.printedAt} · {sheet.cueCount} · {sheet.totalDuration} no total
        </p>
      </header>

      {sheet.cues.length === 0 && sections.length <= 1 ? (
        <p className="mt-[5mm]">O roteiro está vazio.</p>
      ) : (
        sections.map((section, sectionIndex) => (
          <section key={sectionIndex} className={section.title ? 'mt-[6mm]' : undefined}>
            {section.title && <h2 className="font-display text-[14pt] font-bold [break-after:avoid]">{section.title}</h2>}
            {section.cues.length === 0 ? (
              <p className="mt-[3mm]">Lista vazia.</p>
            ) : (
              <table className="mt-[4mm] w-full border-collapse">
              <thead className="[display:table-header-group]">
                <tr className={HEAD_ROW}>
                  <Th className="w-[9mm]">Nº</Th>
                  <Th>Faixa e nota de deixa</Th>
                  <Th className="w-[23mm]">Etiqueta</Th>
                  <Th className="w-[16mm] text-right">Duração</Th>
                  <Th className="w-[52mm] pl-[3mm]">Como entra e sai</Th>
                </tr>
              </thead>
              <tbody>
                {section.cues.map((cue) => (
                  <tr key={cue.number} className={BODY_ROW}>
                    <td className={`${CELL} font-mono text-[11pt] font-bold tabular-nums`}>{cue.number}</td>
                    {cue.step !== undefined ? (
                      // Passo: o texto ocupa o lugar da etiqueta, da duração e do entra e sai.
                      <td colSpan={4} className={CELL}>
                        <p className="font-display text-[11pt] leading-tight font-semibold">
                          <span className="mr-[1.5mm] text-[7.5pt] tracking-[0.08em] uppercase">Passo</span>
                          {cue.step}
                        </p>
                        {cue.note && (
                          <p className="mt-[1.5mm] border-l-[2.5pt] border-black pl-[2mm] text-[10.5pt] leading-snug font-semibold">
                            <span className="mr-[1.5mm] text-[7.5pt] tracking-[0.08em] uppercase">Deixa</span>
                            {cue.note}
                          </p>
                        )}
                      </td>
                    ) : (
                      <>
                        <td className={`${CELL} pr-[3mm]`}>
                          <p className="font-display text-[13pt] leading-tight font-semibold">{cue.name}</p>
                          {!cue.hasAudio && <p className="text-[8pt] font-bold uppercase">Sem áudio</p>}
                          {cue.note && (
                            <p className="mt-[1.5mm] border-l-[2.5pt] border-black pl-[2mm] text-[10.5pt] leading-snug font-semibold">
                              <span className="mr-[1.5mm] text-[7.5pt] tracking-[0.08em] uppercase">Deixa</span>
                              {cue.note}
                            </p>
                          )}
                        </td>
                        <td className={CELL}>{cue.tag}</td>
                        <td className={`${CELL} text-right font-mono tabular-nums`}>{cue.duration}</td>
                        <td className="py-[2mm] pl-[3mm] text-[9pt]">
                          <p>
                            <span className="font-semibold">Entra:</span> {cue.enters}
                          </p>
                          <p>
                            <span className="font-semibold">Sai:</span> {cue.exits}
                          </p>
                        </td>
                      </>
                    )}
                  </tr>
                ))}
              </tbody>
            </table>
            )}
          </section>
        ))
      )}

      {sheet.pads.length > 0 && (
        <section className="mt-[7mm]">
          <h2 className="font-display text-[14pt] font-bold [break-after:avoid]">Efeitos ({sheet.pads.length})</h2>
          <table className="mt-[2mm] w-full border-collapse">
            <thead className="[display:table-header-group]">
              <tr className={HEAD_ROW}>
                <Th className="w-[14mm]">Banco</Th>
                <Th className="w-[13mm]">Tecla</Th>
                <Th>Nome</Th>
                <Th className="w-[28mm]">Modo</Th>
                <Th className="w-[17mm]">Repetir</Th>
                <Th className="w-[18mm] text-right">Duração</Th>
              </tr>
            </thead>
            <tbody>
              {/* Pela posição na folha: dois efeitos sem tecla teriam o mesmo banco e tecla. */}
              {sheet.pads.map((pad, index) => (
                <tr key={index} className={BODY_ROW}>
                  <td className={CELL}>{pad.bank}</td>
                  <td className={`${CELL} font-mono font-bold`}>{pad.key}</td>
                  <td className={`${CELL} font-semibold`}>
                    {pad.name}
                    {!pad.hasAudio && <span className="ml-[1.5mm] text-[8pt] font-bold uppercase">Sem áudio</span>}
                  </td>
                  <td className={CELL}>{pad.mode}</td>
                  <td className={CELL}>{pad.loop ? 'Sim' : 'Não'}</td>
                  <td className={`${CELL} text-right font-mono tabular-nums`}>{pad.duration}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </section>
      )}
    </article>
  )
}
