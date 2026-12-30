// Shared by the page and the tests. Every field keeps its raw source text, so
// saving one cell leaves the rest of the file byte for byte unchanged.
export function parseCsv(text, delimiter, maxRows = Infinity) {
  const rows = [];
  let values = [], raws = [], i = 0;
  const n = text.length;
  while (i < n && rows.length < maxRows) {
    const start = i;
    let value;
    if (text[i] === '"') {
      let out = '', from = ++i;
      for (;;) {
        const q = text.indexOf('"', i);
        if (q === -1) { out += text.slice(from); i = n; break; }
        if (text[q + 1] === '"') { out += text.slice(from, q + 1); i = from = q + 2; continue; }
        out += text.slice(from, q); i = q + 1; break;
      }
      const tail = i;
      while (i < n && text[i] !== delimiter && text[i] !== '\n' && text[i] !== '\r') i++;
      value = out + text.slice(tail, i);
    } else {
      while (i < n && text[i] !== delimiter && text[i] !== '\n' && text[i] !== '\r') i++;
      value = text.slice(start, i);
    }
    const raw = text.slice(start, i);
    values.push(value);
    raws.push(raw === value ? value : raw);
    if (i < n && text[i] === delimiter) {
      i++;
      // A delimiter at the very end of the file still opens one more empty field.
      if (i === n) { values.push(''); raws.push(''); rows.push({ v: values, r: raws, e: '' }); values = []; raws = []; }
      continue;
    }
    let eol = '';
    if (i < n) { eol = text[i] === '\r' && text[i + 1] === '\n' ? '\r\n' : text[i]; i += eol.length; }
    rows.push({ v: values, r: raws, e: eol });
    values = []; raws = [];
  }
  return rows;
}

export function serializeCsv(rows, delimiter) {
  const out = [];
  for (const row of rows) out.push(row.r.join(delimiter), row.e);
  return out.join('');
}

export function encodeField(value, delimiter, previousRaw = '') {
  const needsQuotes = previousRaw.startsWith('"') || value.includes(delimiter) || /["\r\n]|^\s|\s$/.test(value);
  return needsQuotes ? `"${value.replaceAll('"', '""')}"` : value;
}

export function detectDelimiter(text) {
  const sample = text.slice(0, 200_000);
  let best = ',', bestScore = 0;
  for (const d of [',', ';', '\t', '|']) {
    const counts = parseCsv(sample, d, 60).filter((r) => r.v.length > 1 || r.v[0] !== '').map((r) => r.v.length);
    if (!counts.length) continue;
    const freq = new Map();
    for (const c of counts) freq.set(c, (freq.get(c) || 0) + 1);
    const [cols, hits] = [...freq].sort((a, b) => b[1] - a[1] || b[0] - a[0])[0];
    if (cols < 2) continue;
    const score = (hits / counts.length) * 100 + Math.min(cols, 30) / 10;
    if (score > bestScore) { bestScore = score; best = d; }
  }
  return best;
}

export function dominantEol(rows) {
  let crlf = 0, lf = 0;
  for (const r of rows.slice(0, 500)) { if (r.e === '\r\n') crlf++; else if (r.e) lf++; }
  return crlf > lf ? '\r\n' : '\n';
}
