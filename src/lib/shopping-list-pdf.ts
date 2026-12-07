// Client-side only — jsPDF is imported dynamically, like lib/export.ts.

import { boxLabel, groupBySupplier, listTotals, type ShoppingListLine } from './shopping-list'

/**
 * "Shkarko PDF" / "Dërgo në telefon" on Lista e blerjeve: the list as an
 * invoice-style A4 page — Nr, Produkti, Sasia (with "= N kuti"), Çmimi,
 * Totali and an empty box to tick by hand — with the grand total at the
 * bottom. Grouped by supplier, with a subtotal each, when the page shows
 * "Ndaj sipas furnitorit".
 *
 * Uses jsPDF's built-in Helvetica, whose encoding (WinAnsi) has ë, ç and the
 * rest of Latin-1; anything outside it is replaced before drawing (see `pdfText`).
 *
 * Prices are the list's own, the same ones the page shows. The page is open
 * to admin and staff only, who both see purchase prices; cashiers never get here.
 */

export interface ListPdf {
  blob: Blob
  filename: string
}

type JsPdfModules = [typeof import('jspdf'), typeof import('jspdf-autotable')]
let modules: Promise<JsPdfModules> | null = null

/**
 * Starts loading jsPDF ahead of the click. Phones only open the share sheet
 * while the tap still counts as "just happened"; with the library already
 * loaded, building the file doesn't wait on the network and use that up.
 */
export function preloadListPdf(): Promise<JsPdfModules> {
  if (!modules) {
    modules = Promise.all([import('jspdf'), import('jspdf-autotable')])
    modules.catch(() => {
      modules = null // try again on the click
    })
  }
  return modules
}

const pad = (n: number) => String(n).padStart(2, '0')

/** Characters Helvetica (WinAnsi) can draw; others become a plain stand-in. */
export function pdfText(s: string): string {
  return s
    .normalize('NFC')
    .replace(/[‘’‚′]/g, "'")
    .replace(/[“”„″]/g, '"')
    .replace(/[–—]/g, '-')
    .replace(/…/g, '...')
    .replace(/[   ]/g, ' ')
    .replace(/[^\n -~ -ÿ]/g, '?')
}

function money(n: number): string {
  return `${Math.round(n)} L`
}

/** A unit price: whole lek as they are, otherwise 2 decimals. */
function price(n: number): string {
  return Number.isInteger(n) ? `${n} L` : `${n.toFixed(2)} L`
}

function qty(line: ShoppingListLine): string {
  const n = Number(line.sasia.toFixed(3))
  const unit = line.productId === null ? '' : ` ${line.njesia}`
  const box = boxLabel(line.sasia, line.sasiaPakete)
  return `${n}${unit}${box ? `\n${box}` : ''}`
}

export async function buildListPdf(
  lines: ShoppingListLine[],
  grouped: boolean,
  now: Date = new Date()
): Promise<ListPdf> {
  const [{ default: jsPDF }, { default: autoTable }] = await preloadListPdf()

  const doc = new jsPDF({ orientation: 'p', unit: 'mm', format: 'a4' })
  const pageW = doc.internal.pageSize.getWidth()
  const pageH = doc.internal.pageSize.getHeight()
  const margin = 15
  const ink: [number, number, number] = [30, 41, 59]
  const muted: [number, number, number] = [100, 116, 139]

  const date = `${now.getFullYear()}-${pad(now.getMonth() + 1)}-${pad(now.getDate())}`
  const shown = `${pad(now.getDate())}.${pad(now.getMonth() + 1)}.${now.getFullYear()}, ora ${pad(now.getHours())}:${pad(now.getMinutes())}`

  // ── Header ───────────────────────────────────────────────
  doc.setTextColor(...ink)
  doc.setFont('helvetica', 'bold')
  doc.setFontSize(18)
  doc.text(pdfText('Lista e blerjeve'), margin, 20)
  doc.setFont('helvetica', 'normal')
  doc.setFontSize(9)
  doc.setTextColor(...muted)
  doc.text(pdfText(shown), margin, 26)
  doc.text(
    pdfText(`${lines.length} ${lines.length === 1 ? 'rresht' : 'rreshta'}${grouped ? ' · sipas furnitorit' : ''}`),
    pageW - margin,
    26,
    { align: 'right' }
  )
  doc.setDrawColor(203, 213, 225)
  doc.setLineWidth(0.3)
  doc.line(margin, 29, pageW - margin, 29)

  // ── Table ────────────────────────────────────────────────
  // Rows that are list lines get the hand-tick box; headings and subtotals don't.
  const lineRows = new Set<number>()
  type Cell = string | { content: string; colSpan?: number; styles?: Record<string, unknown> }
  const body: Cell[][] = []
  let nr = 0

  const pushLine = (l: ShoppingListLine) => {
    nr++
    lineRows.add(body.length)
    const total = l.sasia * l.cmimiBlerjes
    body.push([
      String(nr),
      pdfText(l.emri),
      pdfText(qty(l)),
      l.cmimiBlerjes > 0 ? price(l.cmimiBlerjes) : '-',
      total > 0 ? money(total) : '-',
      '',
    ])
  }

  if (grouped) {
    for (const g of groupBySupplier(lines)) {
      body.push([
        {
          content: pdfText(g.title),
          colSpan: 6,
          styles: { halign: 'left', fontStyle: 'bold', fillColor: [241, 245, 249], textColor: ink, cellPadding: { top: 3, bottom: 2, left: 2, right: 2 } },
        },
      ])
      g.lines.forEach(pushLine)
      body.push([
        {
          content: pdfText(`Nëntotali - ${g.title}`),
          colSpan: 4,
          styles: { halign: 'right', fontStyle: 'bold', textColor: muted },
        },
        { content: money(listTotals(g.lines).total), styles: { halign: 'right', fontStyle: 'bold' } },
        '',
      ])
    }
  } else {
    lines.forEach(pushLine)
  }

  autoTable(doc, {
    startY: 34,
    margin: { left: margin, right: margin, bottom: 18 },
    head: [['Nr', 'Produkti', 'Sasia', pdfText('Çmimi'), 'Totali', '']],
    body,
    theme: 'plain',
    styles: { font: 'helvetica', fontSize: 9, cellPadding: 2.2, textColor: ink, valign: 'middle', lineColor: [226, 232, 240] },
    headStyles: { fontStyle: 'bold', fontSize: 8, textColor: muted, fillColor: [248, 250, 252], lineWidth: { bottom: 0.4 } },
    bodyStyles: { lineWidth: { bottom: 0.2 } },
    columnStyles: {
      0: { cellWidth: 10, halign: 'center', textColor: muted },
      1: { cellWidth: 'auto' },
      2: { cellWidth: 38 },
      3: { cellWidth: 24, halign: 'right' },
      4: { cellWidth: 26, halign: 'right', fontStyle: 'bold' },
      5: { cellWidth: 11 },
    },
    // Headings line up with their numbers (columnStyles don't reach the head).
    didParseCell: (data) => {
      if (data.section === 'head' && (data.column.index === 3 || data.column.index === 4)) {
        data.cell.styles.halign = 'right'
      }
    },
    // The hand-tick box: drawn, since Helvetica has no ☐.
    didDrawCell: (data) => {
      if (data.section !== 'body' || data.column.index !== 5 || !lineRows.has(data.row.index)) return
      const s = 4.2
      doc.setDrawColor(100, 116, 139)
      doc.setLineWidth(0.35)
      doc.rect(data.cell.x + (data.cell.width - s) / 2, data.cell.y + (data.cell.height - s) / 2, s, s)
    },
  })

  // ── Grand total ──────────────────────────────────────────
  let y = ((doc as unknown as { lastAutoTable?: { finalY: number } }).lastAutoTable?.finalY ?? 34) + 8
  if (y > pageH - 30) {
    doc.addPage()
    y = 20
  }
  const total = listTotals(lines).total
  doc.setDrawColor(...ink)
  doc.setLineWidth(0.5)
  doc.line(pageW - margin - 80, y - 4, pageW - margin, y - 4)
  doc.setFont('helvetica', 'normal')
  doc.setFontSize(10)
  doc.setTextColor(...muted)
  doc.text(pdfText('Para që të duhen'), pageW - margin - 80, y + 2)
  doc.setFont('helvetica', 'bold')
  doc.setFontSize(14)
  doc.setTextColor(...ink)
  doc.text(money(total), pageW - margin, y + 2, { align: 'right' })

  // ── Footer on every page ─────────────────────────────────
  const pages = doc.getNumberOfPages()
  for (let i = 1; i <= pages; i++) {
    doc.setPage(i)
    doc.setFont('helvetica', 'normal')
    doc.setFontSize(7)
    doc.setTextColor(148, 163, 184)
    doc.text(pdfText(`Lista e blerjeve · ${shown} · Faqe ${i} / ${pages}`), pageW / 2, pageH - 8, { align: 'center' })
  }

  return { blob: doc.output('blob'), filename: `lista-blerjeve-${date}.pdf` }
}

export function downloadPdf({ blob, filename }: ListPdf): void {
  const url = URL.createObjectURL(blob)
  const a = document.createElement('a')
  a.href = url
  a.download = filename
  document.body.appendChild(a)
  a.click()
  document.body.removeChild(a)
  // Some phones read the blob after click() returns: free it later.
  setTimeout(() => URL.revokeObjectURL(url), 30_000)
}

/**
 * "Dërgo në telefon": the system share sheet with the PDF (WhatsApp, Viber,
 * email, Save to Files...) where the browser can share files; a download
 * everywhere else, or if sharing is refused.
 */
export async function shareOrDownloadPdf(pdf: ListPdf): Promise<'shared' | 'cancelled' | 'downloaded'> {
  const file = new File([pdf.blob], pdf.filename, { type: 'application/pdf' })
  const nav = navigator as Navigator & { canShare?: (data: ShareData) => boolean }
  if (typeof nav.share === 'function' && nav.canShare?.({ files: [file] })) {
    try {
      await nav.share({ files: [file], title: 'Lista e blerjeve' })
      return 'shared'
    } catch (e) {
      // Closed the share sheet: nothing more to do.
      if (e instanceof DOMException && e.name === 'AbortError') return 'cancelled'
      // NotAllowedError and the like: fall through to a plain download.
    }
  }
  downloadPdf(pdf)
  return 'downloaded'
}
