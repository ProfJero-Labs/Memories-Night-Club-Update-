// Reads a spreadsheet in the browser, with no library: .xlsx (a zip of XML files, unpacked with the
// browser's own DecompressionStream) or .csv. Returns [{ name, rows: [[cell, …], …] }], each cell a
// string, a number or null. A formula cell gives its saved value, or { formula } when the file has
// none saved (files written by some tools), so the caller can work it out.

export async function readSheets(file) {
  if (/\.csv$/i.test(file.name) || file.type === 'text/csv') return [{ name: file.name, rows: parseCsv(await file.text()) }];
  const buf = await file.arrayBuffer();
  const get = unzip(buf);
  const xml = async path => { const t = await get(path); return t == null ? null : new DOMParser().parseFromString(t, 'application/xml'); };
  const wb = await xml('xl/workbook.xml');
  if (!wb) throw new Error('This doesn’t look like an Excel (.xlsx) file. Save it as .xlsx or .csv and try again.');
  const rels = await xml('xl/_rels/workbook.xml.rels');
  const target = {};
  for (const r of rels ? [...rels.getElementsByTagName('Relationship')] : []) target[r.getAttribute('Id')] = r.getAttribute('Target');
  const shared = [];
  const ss = await xml('xl/sharedStrings.xml');
  for (const si of ss ? [...ss.getElementsByTagName('si')] : []) shared.push([...si.getElementsByTagName('t')].map(t => t.textContent).join(''));
  const out = [];
  for (const s of [...wb.getElementsByTagName('sheet')]) {
    const rid = s.getAttribute('r:id') || s.getAttributeNS('http://schemas.openxmlformats.org/officeDocument/2006/relationships', 'id');
    let path = target[rid] || ''; path = path.startsWith('/') ? path.slice(1) : `xl/${path.replace(/^\.?\//, '')}`;
    const doc = await xml(path); if (!doc) continue;
    const rows = [];
    for (const row of [...doc.getElementsByTagName('row')]) {
      const r = Number(row.getAttribute('r')) - 1, cells = [];
      for (const c of [...row.getElementsByTagName('c')]) {
        const col = colIndex(c.getAttribute('r')), t = c.getAttribute('t'), v = c.getElementsByTagName('v')[0]?.textContent, f = c.getElementsByTagName('f')[0]?.textContent;
        let val = null;
        if (t === 's') val = shared[Number(v)] ?? '';
        else if (t === 'inlineStr') val = [...c.getElementsByTagName('t')].map(x => x.textContent).join('');
        else if (t === 'str' || t === 'e') val = v ?? (f ? { formula: f } : null);
        else if (v != null && v !== '') val = Number(v);
        else if (f) val = { formula: f };
        cells[col] = val;
      }
      rows[r] = cells;
    }
    out.push({ name: s.getAttribute('name'), rows: Array.from(rows, r => r || []) });
  }
  return out;
}

const colIndex = ref => { let n = 0; for (const ch of String(ref).replace(/\d+$/, '')) n = n * 26 + ch.charCodeAt(0) - 64; return n - 1; };

// The zip's central directory: name → reader.
function unzip(buf) {
  const v = new DataView(buf), u8 = new Uint8Array(buf);
  let e = buf.byteLength - 22;
  while (e >= 0 && v.getUint32(e, true) !== 0x06054b50) e--;
  if (e < 0) return async () => null;
  const files = {}, dec = new TextDecoder();
  let p = v.getUint32(e + 16, true);
  for (let i = 0, n = v.getUint16(e + 10, true); i < n && v.getUint32(p, true) === 0x02014b50; i++) {
    const nl = v.getUint16(p + 28, true), el = v.getUint16(p + 30, true), cl = v.getUint16(p + 32, true);
    files[dec.decode(u8.subarray(p + 46, p + 46 + nl))] = { method: v.getUint16(p + 10, true), size: v.getUint32(p + 20, true), off: v.getUint32(p + 42, true) };
    p += 46 + nl + el + cl;
  }
  return async name => {
    const f = files[name]; if (!f) return null;
    const start = f.off + 30 + v.getUint16(f.off + 26, true) + v.getUint16(f.off + 28, true), data = u8.slice(start, start + f.size);
    if (f.method === 0) return dec.decode(data);
    return await new Response(new Blob([data]).stream().pipeThrough(new DecompressionStream('deflate-raw'))).text();
  };
}

export function parseCsv(text) {
  const rows = []; let row = [], cell = '', q = false;
  const push = () => { const s = cell.trim(); row.push(s === '' ? null : /^-?[\d,]*\.?\d+$/.test(s) ? Number(s.replace(/,/g, '')) : s); cell = ''; };
  for (let i = 0; i < text.length; i++) {
    const ch = text[i];
    if (q) { if (ch === '"' && text[i + 1] === '"') { cell += '"'; i++; } else if (ch === '"') q = false; else cell += ch; }
    else if (ch === '"') q = true;
    else if (ch === ',') push();
    else if (ch === '\n' || ch === '\r') { if (ch === '\r' && text[i + 1] === '\n') i++; push(); rows.push(row); row = []; }
    else cell += ch;
  }
  if (cell !== '' || row.length) { push(); rows.push(row); }
  return rows;
}

// Budget lines from any sheet with a "Budget Code" (or "Code") column. Amounts are in cedis.
// Returns { lines: [{ code, name, qty, unitCostPesewas, amountPesewas, glCode, kind }], sheets, skipped }.
export function budgetLines(sheets) {
  const lines = [], used = [], seen = new Set();
  let skipped = 0;
  const num = x => (typeof x === 'number' ? x : typeof x === 'string' && /^-?[\d,]*\.?\d+$/.test(x.trim()) ? Number(x.replace(/,/g, '')) : null);
  for (const s of sheets) {
    const h = s.rows.findIndex(r => r.some(c => typeof c === 'string' && /^(budget\s*)?code$/i.test(c.trim())));
    if (h < 0) continue;
    const head = s.rows[h].map(c => (typeof c === 'string' ? c.trim().toLowerCase() : ''));
    const at = (...res) => head.findIndex(x => res.some(re => re.test(x)));
    const ci = at(/^(budget\s*)?code$/), ni = at(/description|item|line|name/), qi = at(/quantity|qty/), ui = at(/unit/), ai = at(/amount/), gi = at(/gl/);
    if (ai < 0 && (qi < 0 || ui < 0)) continue;
    let n = 0;
    for (const r of s.rows.slice(h + 1)) {
      const code = typeof r[ci] === 'string' ? r[ci].trim().toUpperCase() : '';
      if (!/^[A-Z]{1,5}-?\d+[A-Z]?$/.test(code)) continue;
      if (seen.has(code)) { skipped++; continue; }
      const qty = qi >= 0 ? num(r[qi]) : null, unit = ui >= 0 ? num(r[ui]) : null;
      let amount = ai >= 0 ? num(r[ai]) : null;
      if (amount == null && qty != null && unit != null) amount = qty * unit;
      if (amount == null) { skipped++; continue; }
      seen.add(code); n++;
      lines.push({ code, name: typeof r[ni] === 'string' ? r[ni].trim() : code, qty, unitCostPesewas: unit == null ? null : Math.round(unit * 100), amountPesewas: Math.round(amount * 100),
        glCode: gi >= 0 && r[gi] != null ? String(r[gi]).match(/\d{3,6}/)?.[0] || '' : '', kind: /^(BB|SB)-/.test(code) ? 'stock' : 'expense' });
    }
    if (n) used.push(`${s.name} (${n})`);
  }
  return { lines, sheets: used, skipped };
}
