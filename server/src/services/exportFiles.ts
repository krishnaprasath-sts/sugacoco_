/** Report downloads: CSV, Excel (.xlsx) and PDF from the same header + rows. */
import { existsSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import type { Response } from 'express';
import ExcelJS from 'exceljs';
import PDFDocument from 'pdfkit';
import { env } from '../config/env.js';

/** server/assets/sugacoco-logo.png. Same relative path from src/services and dist/services. */
export const LOGO_PATH = fileURLToPath(new URL('../../assets/sugacoco-logo.png', import.meta.url));
export const hasLogo = existsSync(LOGO_PATH);

// Brand colours, taken from the logo (hex without '#', so the same values serve Excel and PDF):
// orange for bands and rules, a deeper orange for text on white, charcoal for header fills.
const ORANGE = 'F58220';
const ACCENT = 'C2540A';
const ACCENT_DARK = '9A4208';
const INK = '2B2B2B';
const TINT = 'FFF4EA';
const BOX = 'F3F4F6';
const ZEBRA = 'FAFAFB';
const RULE = 'E5E7EB';

export type ColType = 'text' | 'number' | 'money' | 'date' | 'datetime';
export type Col = { header: string; type?: ColType; width?: number };
export type ExportFormat = 'csv' | 'xlsx' | 'pdf';
/** A "Total" line under the table, lined up with the columns. `cells`: column number (from 0) → value. */
export type TotalRow = { label: string; currency?: string; cells: Record<number, number | string | null> };
/** Headline figures shown as boxes above the table: one line of boxes per currency. */
export type SummaryGroup = { heading: string; boxes: { label: string; value: string }[] };
export type ExportDoc = {
  /** File name without extension or date, e.g. "orders-report". */
  name: string;
  /** Title printed on the Excel sheet and PDF. */
  title: string;
  /** One line under the title, e.g. the filters used. */
  subtitle?: string;
  cols: Col[];
  rows: unknown[][];
  /** Column (from 0) holding each row's currency code: money in that row is grouped the way that currency is written. */
  currencyCol?: number;
  summary?: SummaryGroup[];
  totals?: TotalRow[];
  /** Small notes printed under the table. */
  footer?: string[];
};

const today = () => new Date().toISOString().slice(0, 10);
const isEmpty = (v: unknown) => v == null || v === '';

/** Rupees group the Indian way (85,63,568.00); dollars and euros the international way (8,563,568.00). */
export const moneyText = (v: unknown, currency?: string) =>
  Number(v ?? 0).toLocaleString(!currency || currency === 'INR' ? 'en-IN' : 'en-US', { minimumFractionDigits: 2, maximumFractionDigits: 2 });
export const countText = (v: unknown) => Number(v ?? 0).toLocaleString('en-IN');

/**
 * One total per currency (amounts in different currencies are never added together): adds up the given
 * columns of the rows. `sums` holds the plain numbers, so a report can work out more from them (e.g. an average).
 */
export function totalRows(
  doc: Pick<ExportDoc, 'rows' | 'currencyCol'>,
  sumCols: number[],
  opts: { skip?: (row: unknown[]) => boolean } = {},
): (TotalRow & { sums: Record<number, number>; count: number })[] {
  const groups = new Map<string, { sums: Record<number, number>; count: number }>();
  for (const row of doc.rows) {
    if (opts.skip?.(row)) continue;
    const currency = doc.currencyCol === undefined ? '' : String(row[doc.currencyCol] ?? '');
    let g = groups.get(currency);
    if (!g) groups.set(currency, (g = { sums: Object.fromEntries(sumCols.map((c) => [c, 0])), count: 0 }));
    g.count++;
    for (const c of sumCols) g.sums[c] += Number(row[c] ?? 0) || 0;
  }
  return [...groups].map(([currency, g]) => ({
    label: 'Total',
    currency: currency || undefined,
    cells: { ...g.sums, ...(doc.currencyCol === undefined ? {} : { [doc.currencyCol]: currency }) },
    sums: g.sums,
    count: g.count,
  }));
}
/** DB values are UTC strings ("2026-10-29" or "2026-10-29 10:12:00"). */
const toDate = (v: unknown) => {
  if (v instanceof Date) return v;
  const s = String(v);
  return new Date(s.length === 10 ? `${s}T00:00:00Z` : `${s.replace(' ', 'T')}${/Z|[+-]\d\d:?\d\d$/.test(s) ? '' : 'Z'}`);
};
/** Excel has no time zones: shift UTC to IST so the sheet shows Indian time. */
const IST_MS = 330 * 60 * 1000;

function attach(res: Response, name: string, ext: string, type: string) {
  res.setHeader('Content-Type', type);
  res.setHeader('Content-Disposition', `attachment; filename="${name}-${today()}.${ext}"`);
  res.setHeader('Cache-Control', 'no-store');
}

export function sendExport(res: Response, format: ExportFormat, doc: ExportDoc) {
  if (format === 'xlsx') return sendXlsx(res, doc);
  if (format === 'pdf') return sendPdf(res, doc);
  return sendCsv(res, doc);
}

function sendCsv(res: Response, { name, cols, rows }: ExportDoc) {
  // Quote every cell; neutralise spreadsheet formulas (=, +, -, @).
  const cell = (v: unknown) => {
    let s = v == null ? '' : v instanceof Date ? v.toISOString() : String(v);
    if (/^[=+\-@]/.test(s)) s = `'${s}`;
    return `"${s.replace(/"/g, '""')}"`;
  };
  const csv = [cols.map((c) => c.header), ...rows].map((r) => r.map(cell).join(',')).join('\r\n');
  attach(res, name, 'csv', 'text/csv; charset=utf-8');
  res.send('﻿' + csv);
}

const XL_FORMAT: Record<ColType, string | undefined> = {
  text: undefined,
  number: '#,##0',
  // Indian grouping (34,76,818.00) in any Excel locale.
  money: '[>=10000000]##\\,##\\,##\\,##0.00;[>=100000]##\\,##\\,##0.00;##,##0.00',
  date: 'dd-mmm-yyyy',
  datetime: 'dd-mmm-yyyy hh:mm AM/PM',
};
/** Dollars and euros: international grouping (3,476,818.00). */
const XL_MONEY_INTERNATIONAL = '#,##0.00';
const xlFormat = (type: ColType, currency?: string, value?: unknown) => {
  if (type === 'money' && currency && currency !== 'INR') return XL_MONEY_INTERNATIONAL;
  // Quantities such as 5.5 MT keep their decimals (a whole-number format would show "6").
  if (type === 'number' && !isEmpty(value) && !Number.isInteger(Number(value))) return '#,##0.###';
  return XL_FORMAT[type];
};
/** Width a value needs in Excel characters, as it will be displayed. */
const displayLen = (v: unknown, type: ColType = 'text') => {
  if (isEmpty(v)) return 0;
  if (type === 'date') return 11;
  if (type === 'datetime') return 20;
  if (type === 'money') return Number(v).toLocaleString('en-IN', { minimumFractionDigits: 2 }).length;
  if (type === 'number') return Number(v).toLocaleString('en-IN').length;
  return String(v).length;
};

async function sendXlsx(res: Response, { name, title, subtitle, cols, rows, footer, currencyCol, summary, totals }: ExportDoc) {
  const wb = new ExcelJS.Workbook();
  wb.creator = env.company.name;
  wb.created = new Date();
  const ws = wb.addWorksheet(title.slice(0, 31), {
    pageSetup: { orientation: 'landscape', paperSize: 9, fitToPage: true, fitToWidth: 1, fitToHeight: 0, margins: { left: 0.4, right: 0.4, top: 0.5, bottom: 0.5, header: 0.3, footer: 0.3 } },
    properties: { defaultRowHeight: 20 },
  });
  const last = cols.length;
  const border = { style: 'thin' as const, color: { argb: `FF${RULE}` } };
  const borders = { top: border, left: border, bottom: border, right: border };
  const solid = (argb: string) => ({ type: 'pattern' as const, pattern: 'solid' as const, fgColor: { argb } });
  // Summary boxes take 2 rows + a gap per currency, from row 6; the table header comes after them.
  const SUMMARY_TOP = 6;
  const HEAD = SUMMARY_TOP + (summary?.length ?? 0) * 3; // table header row

  // Column widths: fit the longest value (or the header + room for the filter arrow), within limits.
  // Total rows are bold and hold the biggest numbers, so they count too.
  cols.forEach((c, i) => {
    const longest = Math.max(...rows.map((r) => displayLen(r[i], c.type)), ...(totals ?? []).map((t) => displayLen(t.cells[i], c.type) + 1), 0);
    ws.getColumn(i + 1).width = Math.min(45, Math.max(c.header.length + 5, longest + 3, 9));
  });

  // Title block: logo on the left (rows 1-4), title / filters / download time beside it.
  for (const [r, h] of [[1, 24], [2, 18], [3, 16], [4, 8], [5, 6]] as const) ws.getRow(r).height = h;
  const textCol = hasLogo ? 3 : 1;
  if (hasLogo) {
    const img = wb.addImage({ filename: LOGO_PATH, extension: 'png' });
    ws.addImage(img, { tl: { col: 0.15, row: 0.15 }, ext: { width: 132, height: 56 } });
  }
  const titleLines: [string, Partial<ExcelJS.Font>][] = [
    [title, { bold: true, size: 16, color: { argb: `FF${ACCENT}` } }],
    [subtitle ?? '', { size: 10, color: { argb: 'FF4B5563' } }],
    [`Downloaded ${new Date().toLocaleString('en-IN', { timeZone: 'Asia/Kolkata', dateStyle: 'medium', timeStyle: 'short' })}  ·  ${rows.length} ${rows.length === 1 ? 'row' : 'rows'}`, { size: 9, italic: true, color: { argb: 'FF9CA3AF' } }],
  ];
  titleLines.forEach(([text, font], i) => {
    ws.mergeCells(i + 1, textCol, i + 1, Math.max(textCol, last));
    const cell = ws.getCell(i + 1, textCol);
    cell.value = text;
    cell.font = font;
    cell.alignment = { vertical: 'middle' };
  });

  // Summary: one line of boxes per currency (currency name first, then the headline figures).
  (summary ?? []).forEach((group, gi) => {
    const top = SUMMARY_TOP + gi * 3;
    const boxes = [{ label: 'Currency', value: group.heading }, ...group.boxes].slice(0, last);
    ws.getRow(top).height = 16;
    ws.getRow(top + 1).height = 24;
    ws.getRow(top + 2).height = 8;
    // Share the table's columns between the boxes by width, so the boxes come out about equally wide
    // and together span the whole table. A column is widened when a figure would not fit its box.
    const width = (col: number) => ws.getColumn(col).width ?? 9;
    const totalWidth = cols.reduce((n, _, i) => n + width(i + 1), 0);
    let from = 1;
    let used = 0;
    boxes.forEach((b, i) => {
      const lastBox = i === boxes.length - 1;
      let to = from;
      // Take columns until this box reaches its share, leaving at least one column for each box still to come.
      while (!lastBox && to < last - (boxes.length - 1 - i) && used + width(to) < (totalWidth * (i + 1)) / boxes.length) used += width(to++);
      if (lastBox) to = last;
      used += width(to);
      const need = Math.max(b.label.length * 0.9, b.value.length * 1.3) + 3;
      let have = 0;
      for (let c = from; c <= to; c++) have += width(c);
      if (have < need) ws.getColumn(to).width = width(to) + (need - have);
      const first = i === 0; // the currency box is filled charcoal
      for (const [row, text, font] of [
        [top, b.label.toUpperCase(), { size: 8, color: { argb: first ? 'FFFFA04D' : 'FF6B7280' } }],
        [top + 1, b.value, { size: 13, bold: true, color: { argb: first ? 'FFFFFFFF' : 'FF1F1F1F' } }],
      ] as [number, string, Partial<ExcelJS.Font>][]) {
        if (to > from) ws.mergeCells(row, from, row, to);
        const cell = ws.getCell(row, from);
        cell.value = text;
        cell.font = font;
        cell.fill = solid(first ? `FF${INK}` : `FF${BOX}`);
        cell.alignment = { vertical: 'middle', horizontal: 'left', indent: 1 };
        // A white line on the right keeps the boxes apart.
        if (!lastBox) ws.getCell(row, to).border = { right: { style: 'medium', color: { argb: 'FFFFFFFF' } } };
      }
      from = to + 1;
    });
  });

  // Table header
  const headerRow = ws.getRow(HEAD);
  headerRow.height = 30;
  cols.forEach((c, i) => {
    const cell = headerRow.getCell(i + 1);
    cell.value = c.header;
    cell.font = { bold: true, size: 10, color: { argb: 'FFFFFFFF' } };
    cell.fill = { type: 'pattern', pattern: 'solid', fgColor: { argb: `FF${INK}` } };
    cell.alignment = { vertical: 'middle', horizontal: c.type === 'money' || c.type === 'number' ? 'right' : 'left', indent: 1 };
    cell.border = borders;
  });

  // Rows
  rows.forEach((r, ri) => {
    const row = ws.getRow(HEAD + 1 + ri);
    row.height = 20;
    cols.forEach((c, i) => {
      const v = r[i];
      const cell = row.getCell(i + 1);
      const type = c.type ?? 'text';
      if (!isEmpty(v)) {
        if (type === 'money' || type === 'number') cell.value = Number(v);
        else if (type === 'date') cell.value = toDate(v);
        else if (type === 'datetime') cell.value = new Date(toDate(v).getTime() + IST_MS);
        else cell.value = String(v);
      }
      const numFmt = xlFormat(type, currencyCol === undefined ? undefined : String(r[currencyCol] ?? ''), v);
      if (numFmt) cell.numFmt = numFmt;
      cell.font = { size: 10, color: { argb: 'FF111827' } };
      cell.alignment = { vertical: 'middle', horizontal: type === 'money' || type === 'number' ? 'right' : 'left', indent: type === 'text' ? 1 : 0 };
      cell.border = borders;
      if (ri % 2) cell.fill = solid(`FF${ZEBRA}`);
    });
  });

  // Total rows: straight under the table, numbers under their own columns, so they read as part of it.
  let fr = HEAD + rows.length + 1;
  const strong = { style: 'medium' as const, color: { argb: `FF${ORANGE}` } };
  (totals ?? []).forEach((t, ti) => {
    const row = ws.getRow(fr);
    row.height = 26;
    cols.forEach((c, i) => {
      const cell = row.getCell(i + 1);
      const type = c.type ?? 'text';
      const v = t.cells[i];
      if (i === 0 && isEmpty(v)) cell.value = t.label;
      else if (!isEmpty(v)) cell.value = type === 'money' || type === 'number' ? Number(v) : String(v);
      const numFmt = xlFormat(type, t.currency, v);
      if (numFmt) cell.numFmt = numFmt;
      cell.font = { bold: true, size: 10.5, color: { argb: `FF${ACCENT_DARK}` } };
      cell.fill = solid(`FF${TINT}`);
      cell.alignment = { vertical: 'middle', horizontal: type === 'money' || type === 'number' ? 'right' : 'left', indent: type === 'text' ? 1 : 0 };
      // An orange line above the first total row separates the totals from the data.
      cell.border = { ...borders, ...(ti === 0 ? { top: strong } : {}) };
    });
    fr++;
  });

  // Notes
  fr++;
  for (const line of footer ?? []) {
    ws.mergeCells(fr, 1, fr, last);
    const cell = ws.getCell(fr, 1);
    cell.value = line;
    cell.font = { italic: true, size: 9, color: { argb: 'FF6B7280' } };
    cell.alignment = { vertical: 'middle', indent: 1 };
    fr++;
  }

  ws.views = [{ state: 'frozen', ySplit: HEAD, showGridLines: false }];
  ws.autoFilter = { from: { row: HEAD, column: 1 }, to: { row: HEAD + rows.length, column: last } };
  ws.pageSetup.printTitlesRow = `${HEAD}:${HEAD}`;

  attach(res, name, 'xlsx', 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet');
  await wb.xlsx.write(res);
  res.end();
}

// Built-in PDF fonts have no ₹ glyph, so amounts print as plain numbers; the currency is its own column.
const pdfValue = (v: unknown, type: ColType = 'text', currency?: string) => {
  if (isEmpty(v)) return '—';
  if (type === 'money') return moneyText(v, currency);
  if (type === 'number') return Number(v).toLocaleString('en-IN', { maximumFractionDigits: 3 });
  if (type === 'date' || type === 'datetime') {
    const d = toDate(v);
    return Number.isNaN(d.getTime())
      ? String(v)
      : d.toLocaleString('en-IN', { day: '2-digit', month: 'short', year: 'numeric', timeZone: 'Asia/Kolkata', ...(type === 'datetime' ? { hour: '2-digit', minute: '2-digit' } : {}) });
  }
  return String(v);
};

function sendPdf(res: Response, { name, title, subtitle, cols, rows, footer, currencyCol, summary, totals }: ExportDoc) {
  attach(res, name, 'pdf', 'application/pdf');
  const doc = new PDFDocument({ size: 'A4', layout: 'landscape', margin: 30, bufferPages: true, info: { Title: title, Author: env.company.name } });
  doc.pipe(res);
  const L = 30;
  const R = doc.page.width - 30;
  const W = R - L;
  const BOTTOM = doc.page.height - 40;

  // Column widths: share the page width by each column's weight (default 1).
  const weights = cols.map((c) => c.width ?? 12);
  const sum = weights.reduce((a, b) => a + b, 0);
  const widths = weights.map((w) => (w / sum) * W);
  const align = (c: Col) => (c.type === 'money' || c.type === 'number' ? 'right' : 'left') as 'left' | 'right';

  // Header block on the first page.
  doc.rect(0, 0, doc.page.width, 5).fill(`#${ORANGE}`);
  let y = 20;
  if (hasLogo) doc.image(LOGO_PATH, L, y, { height: 44 });
  const tx = hasLogo ? L + 120 : L;
  doc.fillColor(`#${ACCENT}`).font('Helvetica-Bold').fontSize(16).text(title, tx, y + 2, { width: R - tx });
  doc.fillColor('#6B7280').font('Helvetica').fontSize(9);
  if (subtitle) doc.text(subtitle, tx, doc.y + 2, { width: R - tx });
  doc.text(`Downloaded ${new Date().toLocaleString('en-IN', { timeZone: 'Asia/Kolkata', dateStyle: 'medium', timeStyle: 'short' })}  ·  ${rows.length} ${rows.length === 1 ? 'row' : 'rows'}`, tx, doc.y + 1, { width: R - tx });
  y = Math.max(y + 50, doc.y + 10);

  // Summary: one line of boxes per currency. A charcoal box with the currency, then the headline figures.
  // The font shrinks a little when a figure is too long for its box.
  const fitted = (text: string, width: number, size: number, min = 6.5) => {
    doc.fontSize(size);
    while (size > min && doc.widthOfString(text) > width) doc.fontSize((size -= 0.5));
    return text;
  };
  for (const group of summary ?? []) {
    const boxes = group.boxes.slice(0, 5);
    if (!boxes.length) continue;
    const gap = 8;
    const chipW = 78;
    const boxH = 40;
    const boxW = (W - chipW - gap * boxes.length) / boxes.length;
    doc.roundedRect(L, y, chipW, boxH, 5).fill(`#${INK}`);
    doc.fillColor('#FFA04D').font('Helvetica').fontSize(7).text('CURRENCY', L, y + 8, { width: chipW, align: 'center' });
    doc.fillColor('#FFFFFF').font('Helvetica-Bold');
    doc.text(fitted(group.heading, chipW - 12, 14), L, y + 19, { width: chipW, align: 'center' });
    let x = L + chipW + gap;
    for (const b of boxes) {
      doc.roundedRect(x, y, boxW, boxH, 5).fill(`#${BOX}`);
      doc.fillColor('#6B7280').font('Helvetica').fontSize(7).text(b.label.toUpperCase(), x + 10, y + 8, { width: boxW - 20 });
      doc.fillColor('#1F1F1F').font('Helvetica-Bold');
      doc.text(fitted(b.value, boxW - 20, 13), x + 10, y + 19, { width: boxW - 20 });
      x += boxW + gap;
    }
    y += boxH + 8;
  }
  if (summary?.length) y += 4;

  // Column headings: when a word is wider than its column the heading is set a little smaller,
  // so it wraps between words ("Credit / used") and never inside one ("Outstandin / g").
  // (All headings share the one size, so the row looks even.)
  doc.font('Helvetica-Bold');
  let headSize = 8;
  doc.fontSize(headSize);
  const tooWide = () => cols.some((c, i) => c.header.split(/\s+/).some((word) => doc.widthOfString(word) > widths[i] - 8));
  while (headSize > 6 && tooWide()) doc.fontSize((headSize -= 0.25));
  const drawHead = () => {
    doc.font('Helvetica-Bold').fontSize(headSize);
    const h = Math.max(20, ...cols.map((c, i) => doc.heightOfString(c.header, { width: widths[i] - 8 }) + 10));
    doc.rect(L, y, W, h).fill(`#${INK}`);
    let x = L;
    cols.forEach((c, i) => {
      doc.fillColor('#FFFFFF').text(c.header, x + 4, y + 5, { width: widths[i] - 8, align: align(c) });
      x += widths[i];
    });
    y += h;
  };
  drawHead();

  rows.forEach((r, ri) => {
    doc.font('Helvetica').fontSize(8);
    const currency = currencyCol === undefined ? undefined : String(r[currencyCol] ?? '');
    const cells = cols.map((c, i) => pdfValue(r[i], c.type, currency));
    const h = Math.max(18, ...cells.map((s, i) => doc.heightOfString(s, { width: widths[i] - 8 }) + 8));
    if (y + h > BOTTOM) {
      doc.addPage();
      y = 30;
      drawHead();
      doc.font('Helvetica').fontSize(8);
    }
    if (ri % 2) doc.rect(L, y, W, h).fill(`#${ZEBRA}`);
    let x = L;
    cells.forEach((s, i) => {
      doc.fillColor('#111827').text(s, x + 4, y + 4, { width: widths[i] - 8, align: align(cols[i]) });
      x += widths[i];
    });
    y += h;
    doc.moveTo(L, y).lineTo(R, y).strokeColor(`#${RULE}`).lineWidth(0.5).stroke();
  });

  // Total rows: a shaded band straight under the table, each figure under its own column.
  (totals ?? []).forEach((t, ti) => {
    const h = 24;
    if (y + h > BOTTOM) {
      doc.addPage();
      y = 30;
      drawHead();
    }
    doc.rect(L, y, W, h).fill(`#${TINT}`);
    if (ti === 0) doc.moveTo(L, y).lineTo(R, y).strokeColor(`#${ORANGE}`).lineWidth(1.2).stroke();
    doc.fillColor(`#${ACCENT_DARK}`).font('Helvetica-Bold');
    // The label runs across the empty columns before the first figure.
    const firstFigure = cols.findIndex((_, i) => !isEmpty(t.cells[i]));
    const labelCols = Math.max(1, firstFigure < 0 ? cols.length : firstFigure);
    const labelW = widths.slice(0, labelCols).reduce((a, b) => a + b, 0);
    const values = cols.map((c, i) => (isEmpty(t.cells[i]) ? '' : pdfValue(t.cells[i], c.type, t.currency)));
    // One size for the whole row: the largest that lets every figure fit its column.
    let size = 9;
    doc.fontSize(size);
    while (size > 6.5 && values.some((s, i) => s && doc.widthOfString(s) > widths[i] - 8)) doc.fontSize((size -= 0.25));
    const textY = y + (h - size) / 2 - 1;
    if (isEmpty(t.cells[0])) doc.text(t.label, L + 4, textY, { width: labelW - 8 });
    let x = L;
    cols.forEach((c, i) => {
      if (values[i]) doc.text(values[i], x + 4, textY, { width: widths[i] - 8, align: align(c) });
      x += widths[i];
    });
    y += h;
    doc.moveTo(L, y).lineTo(R, y).strokeColor(`#${RULE}`).lineWidth(0.5).stroke();
  });

  if (footer?.length) {
    y += 10;
    if (y + footer.length * 12 > BOTTOM) {
      doc.addPage();
      y = 30;
    }
    doc.fillColor('#6B7280').font('Helvetica-Oblique').fontSize(8);
    for (const line of footer) {
      doc.text(line, L, y, { width: W });
      y = doc.y + 2;
    }
  }

  // Page numbers on every page.
  const range = doc.bufferedPageRange();
  for (let i = range.start; i < range.start + range.count; i++) {
    doc.switchToPage(i);
    doc.page.margins.bottom = 0; // writing inside the bottom margin must not start a new page
    doc.fillColor('#9CA3AF').font('Helvetica').fontSize(7.5).text(`${env.company.name}  ·  ${title}  ·  Page ${i + 1} of ${range.count}`, L, doc.page.height - 25, { width: W, align: 'center', lineBreak: false });
  }
  doc.end();
}
