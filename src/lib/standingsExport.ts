import { jsPDF } from 'jspdf'
import autoTable from 'jspdf-autotable'
import { describeScoring, scoringConfigFor } from './scoring'
import { formatDhaka } from './time'
import type { Contest, ContestProblemEntry, ScoringConfig, StandingRow } from './types'

export interface StandingsExportData {
  brand: string
  contestTitle: string
  statusLabel: string
  exportedAtText: string
  scoringRule: string
  scoringType: ScoringConfig['type']
  problemLetters: string[]
  headers: string[]
  rows: Array<{
    rank: string
    displayName: string
    solved: string
    metric: string
    cells: Array<{ text: string; status: 'solved' | 'attempted' | 'unattempted' }>
  }>
}

function formatCellText(
  cell: StandingRow['problems'][string] | undefined,
): { text: string; status: 'solved' | 'attempted' | 'unattempted' } {
  if (!cell || cell.status === 'unattempted') {
    return { text: '—', status: 'unattempted' }
  }
  if (cell.status === 'solved') {
    const mins = cell.acMinutes !== null ? ` ${cell.acMinutes}m` : ''
    const wrong = cell.wrongBeforeAc > 0 ? ` (-${cell.wrongBeforeAc})` : ''
    return { text: `✓${mins}${wrong}`, status: 'solved' }
  }
  return { text: String(cell.attempts), status: 'attempted' }
}

/**
 * Pure builder for contest rank-list exports (PDF and PNG).
 * Strictly omits private/PII fields such as emails, userIds, or secret hashes.
 */
export function buildStandingsExportData(args: {
  contest: Pick<Contest, 'title' | 'contestProblems' | 'scoring'>
  rows: StandingRow[]
  statusLabel: string
  exportedAtMs?: number
}): StandingsExportData {
  const { contest, rows, statusLabel, exportedAtMs = Date.now() } = args
  const config = scoringConfigFor(contest)
  const sortedProblems: ContestProblemEntry[] = [...contest.contestProblems].sort(
    (a, b) => a.order - b.order,
  )
  const problemLetters = sortedProblems.map((p) => p.letter)
  const metricHeader = config.type === 'icpc' ? 'Penalty' : 'Points'
  const headers = ['#', 'Participant', 'Solved', metricHeader, ...problemLetters]

  const exportRows = rows.map((row, idx) => ({
    rank: String(idx + 1),
    displayName: row.displayName.trim() || 'Participant',
    solved: String(row.solvedCount),
    metric: config.type === 'icpc' ? `${row.penaltyMinutes}m` : `${row.points} pts`,
    cells: sortedProblems.map((p) => formatCellText(row.problems[p.problemId])),
  }))

  return {
    brand: 'CodePath',
    contestTitle: contest.title,
    statusLabel,
    exportedAtText: formatDhaka(new Date(exportedAtMs)),
    scoringRule: describeScoring(config),
    scoringType: config.type,
    problemLetters,
    headers,
    rows: exportRows,
  }
}

export function standingsExportFilename(contestTitle: string, ext: 'pdf' | 'png'): string {
  const slug =
    contestTitle
      .trim()
      .toLowerCase()
      .replace(/[^a-z0-9]+/g, '-')
      .replace(/^-+|-+$/g, '') || 'contest'
  return `${slug}-standings.${ext}`
}

/**
 * Generate a multi-page PDF rank list using jsPDF + jspdf-autotable.
 * Works identically in browser and Node tests.
 */
export function generateStandingsPdfBytes(data: StandingsExportData): Uint8Array {
  const landscape = data.problemLetters.length > 5
  const doc = new jsPDF({
    orientation: landscape ? 'landscape' : 'portrait',
    unit: 'pt',
    format: 'a4',
  })

  const pageWidth = doc.internal.pageSize.getWidth()
  const pageHeight = doc.internal.pageSize.getHeight()
  const marginX = 36

  doc.setFont('helvetica', 'bold')
  doc.setFontSize(11)
  doc.setTextColor(24, 24, 27)
  doc.text(`${data.brand} · Official Contest Standings`, marginX, 34)

  doc.setFontSize(16)
  const titleLines = doc.splitTextToSize(data.contestTitle, pageWidth - marginX * 2) as string[]
  doc.text(titleLines, marginX, 54)

  const afterTitleY = 54 + titleLines.length * 18
  doc.setFont('helvetica', 'normal')
  doc.setFontSize(9)
  doc.setTextColor(82, 82, 91)
  doc.text(`Status: ${data.statusLabel}  ·  Generated: ${data.exportedAtText}`, marginX, afterTitleY)

  const ruleLines = doc.splitTextToSize(data.scoringRule, pageWidth - marginX * 2) as string[]
  doc.text(ruleLines, marginX, afterTitleY + 13)

  const tableStartY = afterTitleY + 13 + ruleLines.length * 11 + 10

  const body =
    data.rows.length > 0
      ? data.rows.map((r) => [
          r.rank,
          r.displayName,
          r.solved,
          r.metric,
          ...r.cells.map((c) => c.text),
        ])
      : [['—', 'No participants registered yet.', '0', '—', ...data.problemLetters.map(() => '—')]]

  const columnStyles: Record<number, { halign?: 'left' | 'center' | 'right'; cellWidth?: number }> = {
    0: { halign: 'left', cellWidth: 28 },
    1: { halign: 'left' },
    2: { halign: 'right', cellWidth: 46 },
    3: { halign: 'right', cellWidth: 58 },
  }
  for (let i = 0; i < data.problemLetters.length; i++) {
    columnStyles[4 + i] = { halign: 'center' }
  }

  autoTable(doc, {
    startY: tableStartY,
    margin: { left: marginX, right: marginX, top: 44, bottom: 38 },
    head: [data.headers],
    body,
    showHead: 'everyPage',
    styles: {
      font: 'helvetica',
      fontSize: 8.5,
      cellPadding: { top: 5, right: 5, bottom: 5, left: 5 },
      textColor: [24, 24, 27],
      lineColor: [228, 228, 231],
      lineWidth: 0.5,
      overflow: 'linebreak',
    },
    headStyles: {
      fillColor: [24, 24, 27],
      textColor: [255, 255, 255],
      fontStyle: 'bold',
      fontSize: 8.5,
    },
    alternateRowStyles: {
      fillColor: [250, 250, 250],
    },
    columnStyles,
    didParseCell(hookData) {
      if (hookData.section !== 'body' || hookData.column.index < 4) return
      const row = data.rows[hookData.row.index]
      const cell = row?.cells[hookData.column.index - 4]
      if (!cell) return
      if (cell.status === 'solved') {
        hookData.cell.styles.textColor = [4, 120, 87]
        hookData.cell.styles.fontStyle = 'bold'
      } else if (cell.status === 'attempted') {
        hookData.cell.styles.textColor = [185, 28, 28]
        hookData.cell.styles.fontStyle = 'bold'
      } else {
        hookData.cell.styles.textColor = [161, 161, 170]
      }
    },
    didDrawPage() {
      const pageCount = doc.getNumberOfPages()
      if (pageCount > 1) {
        doc.setFont('helvetica', 'bold')
        doc.setFontSize(8.5)
        doc.setTextColor(82, 82, 91)
        doc.text(`${data.brand} — ${data.contestTitle}`, marginX, 26)
      }
    },
  })

  const totalPages = doc.getNumberOfPages()
  for (let p = 1; p <= totalPages; p++) {
    doc.setPage(p)
    doc.setFont('helvetica', 'normal')
    doc.setFontSize(8)
    doc.setTextColor(113, 113, 122)
    doc.text(
      `${data.brand} · ${data.exportedAtText}`,
      marginX,
      pageHeight - 18,
    )
    doc.text(`Page ${p} of ${totalPages}`, pageWidth - marginX, pageHeight - 18, {
      align: 'right',
    })
  }

  return new Uint8Array(doc.output('arraybuffer'))
}

export interface StandingsPngColumnLayout {
  label: string
  x: number
  width: number
  align: 'left' | 'right' | 'center'
}

export interface StandingsPngLayout {
  width: number
  height: number
  paddingX: number
  headerTopY: number
  tableTopY: number
  headHeight: number
  rowHeight: number
  columns: StandingsPngColumnLayout[]
}

/**
 * Pure layout geometry for the PNG export canvas — verifies zero column
 * overlap and sufficient padding across arbitrary problem counts.
 */
export function computeStandingsPngLayout(data: StandingsExportData): StandingsPngLayout {
  const paddingX = 32
  const rankWidth = 44
  const longestNameLen = data.rows.reduce((m, r) => Math.max(m, r.displayName.length), 14)
  const nameWidth = Math.min(280, Math.max(170, longestNameLen * 7.2))
  const solvedWidth = 68
  const metricWidth = 88
  const problemColWidth = 76

  const columns: StandingsPngColumnLayout[] = []
  let cursor = paddingX

  const pushCol = (label: string, width: number, align: 'left' | 'right' | 'center') => {
    columns.push({ label, x: cursor, width, align })
    cursor += width
  }

  pushCol('#', rankWidth, 'left')
  pushCol('Participant', nameWidth, 'left')
  pushCol('Solved', solvedWidth, 'right')
  pushCol(data.scoringType === 'icpc' ? 'Penalty' : 'Points', metricWidth, 'right')
  for (const letter of data.problemLetters) {
    pushCol(letter, problemColWidth, 'center')
  }

  const width = Math.max(680, cursor + paddingX)
  const headerTopY = 28
  const tableTopY = 128
  const headHeight = 34
  const rowHeight = 32
  const rowCount = Math.max(1, data.rows.length)
  const footerHeight = 38
  const height = tableTopY + headHeight + rowCount * rowHeight + footerHeight

  return {
    width,
    height,
    paddingX,
    headerTopY,
    tableTopY,
    headHeight,
    rowHeight,
    columns,
  }
}

function fitCanvasText(
  ctx: CanvasRenderingContext2D,
  text: string,
  maxWidth: number,
): string {
  if (ctx.measureText(text).width <= maxWidth) return text
  let trimmed = text
  while (trimmed.length > 1 && ctx.measureText(`${trimmed}…`).width > maxWidth) {
    trimmed = trimmed.slice(0, -1)
  }
  return `${trimmed}…`
}

export function renderStandingsPngDataUrl(data: StandingsExportData): string {
  const layout = computeStandingsPngLayout(data)
  const dpr = 2
  const canvas = document.createElement('canvas')
  canvas.width = Math.round(layout.width * dpr)
  canvas.height = Math.round(layout.height * dpr)

  const ctx = canvas.getContext('2d')
  if (!ctx) throw new Error('Canvas 2D context is not available.')
  ctx.scale(dpr, dpr)

  // Clean light report background
  ctx.fillStyle = '#ffffff'
  ctx.fillRect(0, 0, layout.width, layout.height)

  // Brand + title + metadata
  ctx.fillStyle = '#18181b'
  ctx.font = 'bold 12px Inter, system-ui, -apple-system, sans-serif'
  ctx.fillText(`${data.brand} · Official Contest Standings`, layout.paddingX, layout.headerTopY)

  ctx.font = 'bold 20px Inter, system-ui, -apple-system, sans-serif'
  ctx.fillText(
    fitCanvasText(ctx, data.contestTitle, layout.width - layout.paddingX * 2),
    layout.paddingX,
    layout.headerTopY + 26,
  )

  ctx.fillStyle = '#52525b'
  ctx.font = '12px Inter, system-ui, -apple-system, sans-serif'
  ctx.fillText(
    `Status: ${data.statusLabel}   ·   Generated: ${data.exportedAtText}`,
    layout.paddingX,
    layout.headerTopY + 48,
  )

  ctx.fillStyle = '#71717a'
  ctx.font = '11px Inter, system-ui, -apple-system, sans-serif'
  ctx.fillText(
    fitCanvasText(ctx, data.scoringRule, layout.width - layout.paddingX * 2),
    layout.paddingX,
    layout.headerTopY + 68,
  )

  // Table header bar
  ctx.fillStyle = '#18181b'
  ctx.fillRect(
    layout.paddingX,
    layout.tableTopY,
    layout.width - layout.paddingX * 2,
    layout.headHeight,
  )

  ctx.fillStyle = '#ffffff'
  ctx.font = 'bold 12px Inter, system-ui, -apple-system, sans-serif'
  ctx.textBaseline = 'middle'
  const headTextY = layout.tableTopY + layout.headHeight / 2
  for (const col of layout.columns) {
    if (col.align === 'right') {
      ctx.textAlign = 'right'
      ctx.fillText(col.label, col.x + col.width - 8, headTextY)
    } else if (col.align === 'center') {
      ctx.textAlign = 'center'
      ctx.fillText(col.label, col.x + col.width / 2, headTextY)
    } else {
      ctx.textAlign = 'left'
      ctx.fillText(col.label, col.x + 8, headTextY)
    }
  }

  // Rows
  const drawRows =
    data.rows.length > 0
      ? data.rows
      : [
          {
            rank: '—',
            displayName: 'No participants registered yet.',
            solved: '0',
            metric: '—',
            cells: data.problemLetters.map(() => ({
              text: '—',
              status: 'unattempted' as const,
            })),
          },
        ]

  drawRows.forEach((row, rIdx) => {
    const y = layout.tableTopY + layout.headHeight + rIdx * layout.rowHeight
    ctx.fillStyle = rIdx % 2 === 1 ? '#fafafa' : '#ffffff'
    ctx.fillRect(layout.paddingX, y, layout.width - layout.paddingX * 2, layout.rowHeight)

    ctx.strokeStyle = '#e4e4e7'
    ctx.lineWidth = 1
    ctx.beginPath()
    ctx.moveTo(layout.paddingX, y + layout.rowHeight)
    ctx.lineTo(layout.width - layout.paddingX, y + layout.rowHeight)
    ctx.stroke()

    const midY = y + layout.rowHeight / 2
    const values = [row.rank, row.displayName, row.solved, row.metric, ...row.cells.map((c) => c.text)]

    layout.columns.forEach((col, cIdx) => {
      let color = '#18181b'
      let font = '12px Inter, system-ui, -apple-system, sans-serif'
      if (cIdx === 0) color = '#71717a'
      if (cIdx === 1 || cIdx === 3) font = '600 12px Inter, system-ui, -apple-system, sans-serif'
      if (cIdx >= 4) {
        const cellStatus = row.cells[cIdx - 4]?.status
        if (cellStatus === 'solved') {
          color = '#047857'
          font = '600 12px Inter, system-ui, -apple-system, sans-serif'
        } else if (cellStatus === 'attempted') {
          color = '#b91c1c'
          font = '600 12px Inter, system-ui, -apple-system, sans-serif'
        } else {
          color = '#a1a1aa'
        }
      }
      ctx.fillStyle = color
      ctx.font = font
      const text = fitCanvasText(ctx, values[cIdx] ?? '', col.width - 14)
      if (col.align === 'right') {
        ctx.textAlign = 'right'
        ctx.fillText(text, col.x + col.width - 8, midY)
      } else if (col.align === 'center') {
        ctx.textAlign = 'center'
        ctx.fillText(text, col.x + col.width / 2, midY)
      } else {
        ctx.textAlign = 'left'
        ctx.fillText(text, col.x + 8, midY)
      }
    })
  })

  // Footer
  ctx.textBaseline = 'alphabetic'
  ctx.textAlign = 'left'
  ctx.fillStyle = '#71717a'
  ctx.font = '11px Inter, system-ui, -apple-system, sans-serif'
  ctx.fillText(
    `${data.brand} · ${data.rows.length} ranked ${data.rows.length === 1 ? 'participant' : 'participants'} · ${data.exportedAtText}`,
    layout.paddingX,
    layout.height - 14,
  )

  return canvas.toDataURL('image/png')
}

function triggerDownloadUrl(filename: string, url: string, revokeAfter: boolean): void {
  const link = document.createElement('a')
  link.href = url
  link.download = filename
  document.body.appendChild(link)
  link.click()
  document.body.removeChild(link)
  if (revokeAfter) {
    window.setTimeout(() => URL.revokeObjectURL(url), 1000)
  }
}

export function exportStandingsPdf(args: {
  contest: Pick<Contest, 'title' | 'contestProblems' | 'scoring'>
  rows: StandingRow[]
  statusLabel: string
}): void {
  const data = buildStandingsExportData(args)
  const bytes = generateStandingsPdfBytes(data)
  const buffer = bytes.buffer.slice(bytes.byteOffset, bytes.byteOffset + bytes.byteLength) as ArrayBuffer
  const blob = new Blob([buffer], { type: 'application/pdf' })
  const url = URL.createObjectURL(blob)
  triggerDownloadUrl(standingsExportFilename(args.contest.title, 'pdf'), url, true)
}

export function exportStandingsPng(args: {
  contest: Pick<Contest, 'title' | 'contestProblems' | 'scoring'>
  rows: StandingRow[]
  statusLabel: string
}): void {
  const data = buildStandingsExportData(args)
  const dataUrl = renderStandingsPngDataUrl(data)
  triggerDownloadUrl(standingsExportFilename(args.contest.title, 'png'), dataUrl, false)
}
