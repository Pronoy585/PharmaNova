const PDFDocument = require('pdfkit');

const fmt = (n, cur = '') => `${cur ? `${cur} ` : ''}${Number(n || 0).toLocaleString('en-US', { minimumFractionDigits: 2, maximumFractionDigits: 2 })}`;
const dt = (d) => (d ? new Date(d).toISOString().slice(0, 10) : '');

/**
 * doc: { kind: 'Invoice'|'Purchase Invoice', number, date, status, party: {label, lines[]},
 *        rows: [{name, detail, qty, price, total}], totals: [[label, value], ...], footer }
 */
function renderInvoice(res, settings, doc) {
  const cur = settings.currency || 'BDT';
  const pdf = new PDFDocument({ size: 'A4', margin: 48 });
  pdf.pipe(res);

  pdf.fontSize(20).fillColor('#003F3B').text(settings.pharmacyName, { continued: false });
  pdf.fontSize(9).fillColor('#555');
  [settings.address, settings.phone, settings.email].filter(Boolean).forEach((l) => pdf.text(l));
  pdf.moveDown();

  pdf.fontSize(16).fillColor('#172B2A').text(doc.kind.toUpperCase(), { align: 'right' });
  pdf.fontSize(10).fillColor('#172B2A')
    .text(`No: ${doc.number}`, { align: 'right' })
    .text(`Date: ${dt(doc.date)}`, { align: 'right' })
    .text(`Status: ${doc.status}`, { align: 'right' });
  pdf.moveDown();

  pdf.font('Helvetica-Bold').fontSize(10).text(doc.party.label);
  pdf.font('Helvetica').fontSize(10);
  doc.party.lines.filter(Boolean).forEach((l) => pdf.text(l));
  pdf.moveDown();

  const left = 48; const width = pdf.page.width - 96;
  const cols = [
    { k: 'name', label: 'Item', w: width * 0.44, align: 'left' },
    { k: 'qty', label: 'Qty', w: width * 0.1, align: 'right' },
    { k: 'price', label: 'Unit price', w: width * 0.22, align: 'right' },
    { k: 'total', label: 'Total', w: width * 0.24, align: 'right' },
  ];
  const row = (cells, bold) => {
    if (pdf.y > pdf.page.height - 120) pdf.addPage();
    const y = pdf.y;
    if (bold) pdf.rect(left, y - 3, width, 18).fill('#E8EDEC').fillColor('#172B2A');
    pdf.font(bold ? 'Helvetica-Bold' : 'Helvetica').fontSize(9).fillColor('#172B2A');
    let x = left;
    cols.forEach((c, i) => {
      pdf.text(String(cells[i]), x + 4, y, { width: c.w - 8, align: c.align, lineBreak: false, ellipsis: true });
      x += c.w;
    });
    pdf.y = y + 18;
  };
  row(cols.map((c) => c.label), true);
  doc.rows.forEach((r) => row([r.detail ? `${r.name} (${r.detail})` : r.name, r.qty, fmt(r.price), fmt(r.total)], false));

  pdf.moveDown();
  doc.totals.forEach(([label, value, strong]) => {
    const y = pdf.y;
    pdf.font(strong ? 'Helvetica-Bold' : 'Helvetica').fontSize(strong ? 11 : 10);
    pdf.text(label, left + width * 0.5, y, { width: width * 0.25, align: 'right', lineBreak: false });
    pdf.text(fmt(value, strong ? cur : ''), left + width * 0.75, y, { width: width * 0.25 - 4, align: 'right', lineBreak: false });
    pdf.y = y + (strong ? 18 : 15);
  });

  if (doc.footer) {
    pdf.moveDown(2).font('Helvetica-Oblique').fontSize(9).fillColor('#666').text(doc.footer, { align: 'center' });
  }
  pdf.end();
}

module.exports = { renderInvoice };
