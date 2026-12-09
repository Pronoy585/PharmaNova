const PDFDocument = require('pdfkit');
const { Parser } = require('json2csv');

/** Prevents CSV/Excel formula injection from user-controlled text. */
const safeCell = (v) => {
  if (typeof v === 'string' && /^[=+\-@\t\r]/.test(v)) return `'${v}`;
  return v;
};

/**
 * report = { title, subtitle?, columns: [{key,label,type?}], rows: [...], summary?: {label:value} }
 */
function toCsv(report) {
  const fields = report.columns.map((c) => ({ label: c.label, value: (row) => safeCell(formatCell(row[c.key], c, true)) }));
  const parser = new Parser({ fields, withBOM: true });
  return parser.parse(report.rows);
}

function formatCell(v, col, raw = false) {
  if (v === null || v === undefined) return '';
  if (v instanceof Date || col.type === 'date') {
    const d = new Date(v);
    return Number.isNaN(d.getTime()) ? '' : d.toISOString().slice(0, 10);
  }
  if (col.type === 'money' || col.type === 'number') {
    const n = Number(v);
    if (Number.isNaN(n)) return '';
    return raw ? n : n.toLocaleString('en-US', { minimumFractionDigits: col.type === 'money' ? 2 : 0, maximumFractionDigits: 2 });
  }
  return String(v);
}

function toPdf(report, res, meta = {}) {
  const doc = new PDFDocument({ size: 'A4', margin: 36, layout: report.columns.length > 6 ? 'landscape' : 'portrait' });
  doc.pipe(res);
  const pageW = doc.page.width - 72;

  doc.fontSize(18).fillColor('#003F3B').text(meta.pharmacyName || 'Pharmacy', { continued: false });
  doc.fontSize(14).fillColor('#172B2A').text(report.title);
  if (report.subtitle) doc.fontSize(9).fillColor('#666').text(report.subtitle);
  doc.fontSize(8).fillColor('#999').text(`Generated ${new Date().toISOString().replace('T', ' ').slice(0, 16)} UTC`);
  doc.moveDown();

  if (report.summary) {
    doc.fontSize(10).fillColor('#172B2A');
    Object.entries(report.summary).forEach(([k, v]) => {
      doc.font('Helvetica-Bold').text(`${k}: `, { continued: true }).font('Helvetica').text(String(v));
    });
    doc.moveDown();
  }

  const cols = report.columns;
  const colW = pageW / cols.length;
  const drawRow = (cells, header = false) => {
    const y = doc.y;
    if (y > doc.page.height - 70) { doc.addPage(); }
    const top = doc.y;
    if (header) doc.rect(36, top - 2, pageW, 16).fill('#E8EDEC').fillColor('#172B2A');
    doc.font(header ? 'Helvetica-Bold' : 'Helvetica').fontSize(8).fillColor('#172B2A');
    cells.forEach((c, i) => {
      doc.text(String(c).slice(0, 40), 38 + i * colW, top, { width: colW - 4, height: 12, ellipsis: true, lineBreak: false });
    });
    doc.y = top + 15;
  };

  drawRow(cols.map((c) => c.label), true);
  report.rows.forEach((row) => drawRow(cols.map((c) => formatCell(row[c.key], c))));
  if (!report.rows.length) doc.moveDown().fontSize(10).fillColor('#888').text('No data for the selected period.');
  doc.end();
}

module.exports = { toCsv, toPdf, safeCell };
