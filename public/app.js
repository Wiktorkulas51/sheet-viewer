import { parseCsv, serializeCsv, encodeField, detectDelimiter, dominantEol } from '/csv.js';

const $ = (id) => document.getElementById(id);
const token = new URLSearchParams(location.search).get('t');
const ROW = 30, HEAD = 34, OVERSCAN = 8;
const MAX_ROWS = 1_100_000; // Chrome stops growing an element at about 33 million pixels.
const grid = $('grid'), rowsEl = $('rows'), head = $('head');

let doc, delimiter = ',', rows = [], header = false, view = [], columns = [], lefts = [0];
let sel = { r: 0, c: 0 }, anchor = sel, eol = '\n', sort = null, query = '', sheet = 0, gutter = 48, editor = null;
let undo = [], redo = [], dirty = false, saving = null, timer = 0, blocked = false;

const api = async (path, body) => {
  const res = await fetch(`/api/${path}`, { method: body ? 'POST' : 'GET', headers: { 'x-token': token }, body: body && JSON.stringify(body) });
  const data = await res.json();
  if (!res.ok) throw Object.assign(new Error(data.error), { status: res.status });
  return data;
};
const editable = () => doc?.kind === 'csv';
const esc = (s) => s.replace(/[&<>"]/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' })[c]);
const fold = (s) => s.toLowerCase().normalize('NFD').replace(/[\u0300-\u036f]/g, '').replaceAll('ł', 'l');
const letter = (i) => { let s = ''; for (i++; i; i = Math.floor((i - 1) / 26)) s = String.fromCharCode(65 + ((i - 1) % 26)) + s; return s; };
const toNumber = (s) => {
  const t = s.replace(/[\s\u00a0\u202f]|zł|%|€|\$/g, '');
  if (!/^[-+]?(\d+|\d{1,3}(,\d{3})+)?([.,]\d+)?$/.test(t) || !/\d/.test(t)) return NaN;
  return Number(/,\d{3},/.test(t) || (t.includes(',') && t.includes('.')) ? t.replaceAll(',', '') : t.replace(',', '.'));
};
const setStatus = (text, error = false) => { $('status').textContent = text; $('status').classList.toggle('error', error); };
const area = () => ({ r1: Math.min(anchor.r, sel.r), r2: Math.max(anchor.r, sel.r), c1: Math.min(anchor.c, sel.c), c2: Math.max(anchor.c, sel.c) });
const label = (c) => (header && rows[0]?.v[c]) || letter(c);

// ---------- loading ----------
async function load({ keep = false } = {}) {
  const place = keep && { sel: { ...sel }, top: grid.scrollTop, left: grid.scrollLeft, header, widths: columns.map((c) => c.w) };
  try { doc = await api('file'); } catch (error) { $('empty').textContent = error.message; $('empty').hidden = false; return; }
  document.title = doc.name; $('name').textContent = doc.name; $('name').title = doc.path;
  $('onlyoffice').hidden = !doc.onlyOffice; $('add-row').hidden = $('delete-row').hidden = !editable(); $('export').hidden = editable();
  $('notice').hidden = true; blocked = dirty = false; undo = []; redo = [];
  setStatus(editable() ? '' : 'Tylko odczyt');
  if (editable()) {
    delimiter = doc.name.toLowerCase().endsWith('.tsv') ? '\t' : detectDelimiter(doc.text);
    rows = parseCsv(doc.text, delimiter); eol = dominantEol(rows); doc.text = null;
  } else {
    sheet = Math.min(sheet, doc.sheets.length - 1);
    rows = doc.sheets[sheet].rows.map((v) => ({ v }));
    $('sheets').hidden = doc.sheets.length < 2;
    $('sheets').replaceChildren(...doc.sheets.map((s, i) => Object.assign(document.createElement('button'), { textContent: s.name, onclick: () => { sheet = i; sort = null; sel = { r: 0, c: 0 }; grid.scrollTo(0, 0); showSheet(); } })));
  }
  showSheet(place);
}
function showSheet(place) {
  if (!editable()) rows = doc.sheets[sheet].rows.map((v) => ({ v }));
  [...$('sheets').children].forEach((b, i) => b.setAttribute('aria-current', i === sheet));
  const first = rows[0]?.v ?? [];
  header = place ? place.header : rows.length > 1 && first.length > 1 && first.every((v) => v.trim() && Number.isNaN(toNumber(v)) && !/^\d{4}-\d\d/.test(v));
  measure(place?.widths); refresh();
  if (place) { sel = place.sel; grid.scrollTo(place.left, place.top); }
  select(sel.r, sel.c, false);
}
function measure(widths) {
  const ctx = document.createElement('canvas').getContext('2d'); ctx.font = '15px Atkinson';
  const sample = rows.slice(0, 300);
  const count = rows.reduce((m, r) => Math.max(m, r.v.length), 1);
  columns = Array.from({ length: count }, (_, c) => {
    const vals = sample.slice(header ? 1 : 0).map((r) => r.v[c] ?? '').filter(Boolean);
    const longest = [label(c), ...vals].reduce((m, v) => Math.max(m, ctx.measureText(v.slice(0, 80)).width), 0);
    return { w: widths?.[c] ?? Math.round(Math.min(380, Math.max(64, longest + 34))), num: vals.length > 0 && vals.filter((v) => !Number.isNaN(toNumber(v))).length / vals.length > .8 };
  });
}

// ---------- view ----------
function refresh() {
  rows.forEach((r, i) => { r.n = i; });
  const words = fold(query.trim());
  view = rows.slice(header ? 1 : 0);
  if (words) view = view.filter((r) => (r.f ??= fold(r.v.join('\u0001'))).includes(words));
  if (sort) {
    const { c, dir } = sort, collator = new Intl.Collator('pl', { numeric: true });
    const keyed = view.map((r) => { const s = r.v[c] ?? ''; return { r, s, n: columns[c]?.num ? toNumber(s) : NaN }; });
    keyed.sort((a, b) => {
      if (!a.s || !b.s) return !a.s - !b.s; // blanks stay last in both directions
      const an = Number.isNaN(a.n), bn = Number.isNaN(b.n);
      return dir * (!an && !bn ? a.n - b.n : an !== bn ? an - bn : collator.compare(a.s, b.s));
    });
    view = keyed.map((k) => k.r);
  }
  const total = rows.length - (header ? 1 : 0), nf = new Intl.NumberFormat('pl');
  $('count').textContent = view.length > MAX_ROWS ? `pierwsze ${nf.format(MAX_ROWS)} z ${nf.format(total)}` : words ? `${nf.format(view.length)} z ${nf.format(total)}` : `Wiersze: ${nf.format(total)}`;
  if (view.length > MAX_ROWS) view.length = MAX_ROWS;
  $('header-toggle').setAttribute('aria-pressed', header);
  $('empty').hidden = view.length > 0;
  $('empty').textContent = words ? 'Nic nie pasuje do wyszukiwania.' : 'Ten arkusz jest pusty.';
  layout();
}
function layout() {
  gutter = 26 + String(rows.length).length * 9;
  lefts = [gutter]; for (const c of columns) lefts.push(lefts.at(-1) + c.w);
  $('sizer').style.width = `${lefts.at(-1)}px`; $('sizer').style.height = `${HEAD + view.length * ROW}px`;
  render();
}
function visibleColumns() {
  const from = grid.scrollLeft, to = from + grid.clientWidth;
  let a = 0; while (a < columns.length - 1 && lefts[a + 1] < from + gutter) a++;
  let b = a; while (b < columns.length - 1 && lefts[b + 1] < to) b++;
  return [a, b];
}
function render() {
  if (!columns.length) return; // the resize observer fires before the file arrives
  const [a, b] = visibleColumns(), width = lefts.at(-1), box = area(), many = box.r1 !== box.r2 || box.c1 !== box.c2, needle = fold(query.trim());
  let h = `<span class="gutter" style="width:${gutter}px"></span>`;
  for (let c = a; c <= b; c++) h += `<div class="col${columns[c].num ? ' num' : ''}${c === sel.c ? ' on' : ''}" role="columnheader" data-c="${c}" style="left:${lefts[c]}px;width:${columns[c].w}px" title="${esc(label(c))}">${esc(label(c))}${sort?.c === c ? `<i class="sort ${sort.dir > 0 ? 'up' : 'down'}"></i>` : ''}<i class="grip" data-c="${c}"></i></div>`;
  head.innerHTML = h;
  const first = Math.max(0, Math.floor(grid.scrollTop / ROW) - OVERSCAN), last = Math.min(view.length, Math.ceil((grid.scrollTop + grid.clientHeight) / ROW) + OVERSCAN);
  let html = '';
  for (let i = first; i < last; i++) {
    const row = view[i];
    html += `<div class="row${i === sel.r ? ' on' : ''}" role="row" data-r="${i}" style="top:${HEAD + i * ROW}px;width:${width}px"><span class="gutter" style="width:${gutter}px">${row.n + 1}</span>`;
    for (let c = a; c <= b; c++) {
      const v = row.v[c] ?? '';
      html += `<div class="cell${columns[c].num ? ' num' : ''}${i === sel.r && c === sel.c ? ' at' : ''}${many && i >= box.r1 && i <= box.r2 && c >= box.c1 && c <= box.c2 ? ' in' : ''}${needle && v && fold(v).includes(needle) ? ' hit' : ''}" role="gridcell" data-c="${c}" style="left:${lefts[c]}px;width:${columns[c].w}px">${esc(v.length > 300 ? v.slice(0, 300) : v)}</div>`;
    }
    html += '</div>';
  }
  rowsEl.innerHTML = html;
}
let frame = 0;
const schedule = () => { frame ||= requestAnimationFrame(() => { frame = 0; render(); }); };

function select(r, c, scroll = true, extend = false) {
  sel = { r: Math.max(0, Math.min(view.length - 1, r)), c: Math.max(0, Math.min(columns.length - 1, c)) };
  if (!extend) anchor = sel;
  const row = view[sel.r], value = row?.v[sel.c] ?? '', box = area(), height = box.r2 - box.r1 + 1;
  $('delete-row').textContent = height > 1 ? `Usuń wiersze (${height})` : 'Usuń wiersz';
  clearTimeout(sumTimer);
  $('address').textContent = row ? `${label(sel.c)}, wiersz ${row.n + 1}` : '';
  $('value').textContent = value; $('value').scrollTop = 0;
  $('link').hidden = !/^https?:\/\/\S+$/.test(value.trim()); $('delete-row').disabled = !row;
  if (row && (height > 1 || box.c1 !== box.c2)) {
    $('address').textContent = `${height} × ${box.c2 - box.c1 + 1}`; $('value').textContent = ''; $('link').hidden = true;
    sumTimer = setTimeout(summarize, 60);
  }
  if (scroll && row) {
    const y = sel.r * ROW, x = lefts[sel.c], x2 = lefts[sel.c + 1];
    if (y < grid.scrollTop) grid.scrollTop = y; else if (y + ROW + HEAD > grid.scrollTop + grid.clientHeight) grid.scrollTop = y + ROW + HEAD - grid.clientHeight;
    if (x - gutter < grid.scrollLeft) grid.scrollLeft = x - gutter; else if (x2 > grid.scrollLeft + grid.clientWidth) grid.scrollLeft = Math.min(x - gutter, x2 - grid.clientWidth);
  }
  render();
}

let sumTimer = 0;
function summarize() {
  const box = area(), nf = new Intl.NumberFormat('pl', { maximumFractionDigits: 2 });
  let sum = 0, numbers = 0, filled = 0;
  for (let r = box.r1; r <= box.r2; r++) for (let c = box.c1; c <= box.c2; c++) {
    const v = view[r]?.v[c]; if (!v) continue;
    filled++; const n = toNumber(v); if (!Number.isNaN(n)) { sum += n; numbers++; }
  }
  $('value').textContent = `Wypełnione: ${nf.format(filled)}${numbers ? `, suma: ${nf.format(sum)}, średnia: ${nf.format(sum / numbers)}` : ''}`;
}
const areaCells = () => { const b = area(), out = []; for (let r = b.r1; r <= b.r2; r++) for (let c = b.c1; c <= b.c2; c++) if (view[r]) out.push({ row: view[r], c }); return out; };

// ---------- editing ----------
function apply(change, forward = true) {
  if (change.cells) for (const x of change.cells) { [x.row.v, x.row.r] = forward ? x.next : x.prev; x.row.f = undefined; }
  if (change.insert || change.remove) {
    const add = !!change.insert === forward, list = change.insert || change.remove, last = rows.at(-1);
    // Only the last line may lack a line break, so a new last line takes over the old ending.
    if (add) {
      const at = new Map(list.map((x) => [x.at, x.row])), kept = rows; let k = 0;
      rows = Array.from({ length: kept.length + list.length }, (_, i) => at.get(i) ?? kept[k++]);
      if (last && rows.at(-1) !== last) { const end = last.e; for (const x of list) x.row.e ||= eol; last.e ||= eol; rows.at(-1).e = end; }
    } else {
      const gone = new Set(list.map((x) => x.row));
      rows = rows.filter((r) => !gone.has(r));
      if (rows.length && gone.has(last)) rows.at(-1).e = last.e;
    }
  }
  const width = rows.reduce((m, r) => Math.max(m, r.v.length), 1);
  if (width !== columns.length) measure(columns.map((c) => c.w));
}
function commit(change) { apply(change); undo.push(change); if (undo.length > 500) undo.shift(); redo = []; touched(); }
function step(from, to, forward) {
  const change = from.pop(); if (!change) return;
  apply(change, forward); to.push(change); refresh();
  const row = change.cells?.[0].row, at = row ? view.indexOf(row) : -1;
  select(at >= 0 ? at : sel.r, change.cells?.[0].c ?? sel.c); touched();
}
function setCells(list) {
  const grouped = new Map();
  for (const { row, c, value } of list) {
    if ((row.v[c] ?? '') === value) continue;
    const x = grouped.get(row) ?? { row, c, prev: [row.v, row.r], next: [[...row.v], [...row.r]] };
    while (x.next[0].length <= c) { x.next[0].push(''); x.next[1].push(''); }
    x.next[1][c] = encodeField(value, delimiter, x.next[1][c]); x.next[0][c] = value; grouped.set(row, x);
  }
  if (grouped.size) commit({ cells: [...grouped.values()] });
}
function edit(initial) {
  const row = view[sel.r]; if (!editable() || !row || editor || blocked) return;
  select(sel.r, sel.c);
  const c = sel.c, field = document.createElement('textarea'), old = row.v[c] ?? '';
  field.className = 'edit'; field.spellcheck = false; field.value = initial ?? old; field.setAttribute('aria-label', label(c));
  const lines = Math.min(8, Math.max(field.value.split('\n').length, Math.ceil(field.value.length * 7.6 / Math.max(columns[c].w, 240))));
  Object.assign(field.style, { left: `${lefts[c]}px`, top: `${HEAD + sel.r * ROW}px`, width: `${Math.max(columns[c].w, old.length > 20 ? 240 : 0)}px`, height: `${Math.max(ROW, lines * 22 + 10)}px` });
  let done = false;
  const finish = (save, dr = 0, dc = 0) => {
    if (done) return; done = true; editor = null; field.remove();
    if (save) setCells([{ row, c, value: field.value }]);
    select(sel.r + dr, sel.c + dc); if (dr || dc || !save) grid.focus();
  };
  editor = { finish };
  field.onkeydown = (e) => {
    e.stopPropagation();
    if (e.key === 'Enter' && !e.shiftKey) { e.preventDefault(); finish(true, 1); }
    else if (e.key === 'Tab') { e.preventDefault(); finish(true, 0, e.shiftKey ? -1 : 1); }
    else if (e.key === 'Escape') finish(false);
    else if (e.ctrlKey && e.key.toLowerCase() === 's') { e.preventDefault(); finish(true); grid.focus(); }
  };
  field.onblur = () => finish(true);
  $('sizer').append(field); field.focus();
  if (initial === undefined) field.select();
}

// ---------- saving ----------
function touched() { dirty = true; setStatus('Zapisuję'); clearTimeout(timer); timer = setTimeout(save, 250); }
async function save() {
  clearTimeout(timer);
  if (saving) { await saving; return dirty && !blocked && save(); }
  if (!dirty || blocked) return;
  dirty = false;
  saving = api('save', { text: serializeCsv(rows, delimiter), encoding: doc.encoding, version: doc.version })
    .then((r) => { doc.version = r.version; setStatus(dirty ? 'Zapisuję' : 'Zapisano'); })
    .catch((error) => {
      dirty = true;
      if (error.status === 409) return conflict();
      setStatus('Nie zapisano', true); notify(error.message ?? 'Brak połączenia z aplikacją.', false);
    });
  await saving; saving = null;
}
function notify(text, canReload) { $('notice').firstElementChild.textContent = text; $('reload').hidden = !canReload; $('notice').hidden = false; }
function conflict() { blocked = true; setStatus('Nie zapisano', true); notify('Inny program zmienił ten plik. Wczytanie z dysku odrzuci Twoją ostatnią niezapisaną zmianę.', true); }

// ---------- events ----------
grid.addEventListener('scroll', schedule, { passive: true });
new ResizeObserver(schedule).observe(grid);
rowsEl.addEventListener('mousedown', (e) => {
  const cell = e.target.closest('.cell'), row = e.target.closest('.row'); if (!row) return;
  const r = Number(row.dataset.r), c = cell ? Number(cell.dataset.c) : sel.c;
  editor?.finish(true); grid.focus({ preventScroll: true }); e.preventDefault();
  if (!cell) { if (!e.shiftKey) anchor = { r, c: columns.length - 1 }; return select(r, 0, false, true); }
  select(r, c, true, e.shiftKey);
  if (e.detail === 2) return edit();
  const drag = (m) => {
    const over = document.elementFromPoint(m.clientX, m.clientY)?.closest('.cell'); if (!over) return;
    const r2 = Number(over.parentElement.dataset.r), c2 = Number(over.dataset.c);
    if (r2 !== sel.r || c2 !== sel.c) select(r2, c2, true, true);
  };
  addEventListener('mousemove', drag); addEventListener('mouseup', () => removeEventListener('mousemove', drag), { once: true });
});
head.addEventListener('mousedown', (e) => {
  if (!e.target.classList.contains('grip')) return;
  e.preventDefault(); const c = Number(e.target.dataset.c), x = e.clientX, w = columns[c].w;
  const move = (m) => { columns[c].w = Math.max(40, w + m.clientX - x); layout(); };
  const up = () => { removeEventListener('mousemove', move); setTimeout(() => { resizing = false; }); };
  resizing = true; addEventListener('mousemove', move); addEventListener('mouseup', up, { once: true });
});
let resizing = false;
head.addEventListener('click', (e) => {
  const col = e.target.closest('.col'); if (!col || resizing || e.target.classList.contains('grip')) return;
  editor?.finish(true); const c = Number(col.dataset.c);
  sort = sort?.c !== c ? { c, dir: 1 } : sort.dir > 0 ? { c, dir: -1 } : null;
  refresh(); grid.scrollTop = 0; select(0, c);
});
grid.addEventListener('keydown', (e) => {
  const page = Math.max(1, Math.floor(grid.clientHeight / ROW) - 2), ctrl = e.ctrlKey || e.metaKey;
  const moves = { ArrowUp: [ctrl ? -1e9 : -1, 0], ArrowDown: [ctrl ? 1e9 : 1, 0], ArrowLeft: [0, ctrl ? -1e9 : -1], ArrowRight: [0, ctrl ? 1e9 : 1], PageUp: [-page, 0], PageDown: [page, 0], Home: [ctrl ? -1e9 : 0, -1e9], End: [ctrl ? 1e9 : 0, 1e9], Tab: [0, e.shiftKey ? -1 : 1] };
  if (moves[e.key]) { e.preventDefault(); select(sel.r + moves[e.key][0], sel.c + moves[e.key][1], true, e.shiftKey && e.key !== 'Tab'); }
  else if (ctrl && !e.altKey && e.key.toLowerCase() === 'a') { e.preventDefault(); anchor = { r: view.length - 1, c: columns.length - 1 }; select(0, 0, false, true); }
  else if (e.key === 'Enter' || e.key === 'F2') { e.preventDefault(); edit(); }
  else if (e.key === 'Delete' && editable() && !blocked && view[sel.r]) { setCells(areaCells().map((x) => ({ ...x, value: '' }))); select(sel.r, sel.c, false, true); }
  else if (e.key.length === 1 && !ctrl && !e.altKey) { e.preventDefault(); edit(e.key); }
  // AltGr arrives as Ctrl+Alt on Windows and types Polish letters.
  else if (e.key.length === 1 && e.getModifierState('AltGraph')) { e.preventDefault(); edit(e.key); }
});
addEventListener('keydown', (e) => {
  if (!(e.ctrlKey || e.metaKey) || e.altKey) return;
  const key = e.key.toLowerCase(), typing = document.activeElement === $('search');
  if (key === 'f') { e.preventDefault(); $('search').focus(); $('search').select(); }
  else if (key === 's') { e.preventDefault(); save(); }
  else if (!typing && !blocked && (key === 'z' || key === 'y')) { e.preventDefault(); const fwd = key === 'y' || e.shiftKey; fwd ? step(redo, undo, true) : step(undo, redo, false); }
});
grid.addEventListener('copy', (e) => { if (editor || !view[sel.r]) return; e.preventDefault(); const b = area(), single = b.r1 === b.r2 && b.c1 === b.c2;
  e.clipboardData.setData('text/plain', single ? view[sel.r].v[sel.c] ?? '' : view.slice(b.r1, b.r2 + 1).map((r) => Array.from({ length: b.c2 - b.c1 + 1 }, (_, i) => encodeField(r.v[b.c1 + i] ?? '', '\t')).join('\t')).join('\r\n')); });
grid.addEventListener('paste', (e) => {
  if (editor || !editable() || blocked || !view[sel.r]) return; e.preventDefault();
  const text = e.clipboardData.getData('text/plain').replace(/\r?\n$/, '');
  const block = /[\t\n]/.test(text) ? parseCsv(text, '\t').map((r) => r.v) : [[text]], b = area();
  const missing = b.r1 + block.length - view.length;
  if (missing > 0) {
    if (sort || query) return notify('Wklejany zakres nie mieści się pod spodem. Wyłącz sortowanie i wyszukiwanie, a potem wklej ponownie.', false);
    const blank = () => Array.from({ length: columns.length }, () => '');
    commit({ insert: Array.from({ length: missing }, (_, i) => ({ row: { v: blank(), r: blank(), e: '' }, at: rows.length + i })) });
    refresh();
  }
  setCells(block.flatMap((line, i) => (view[b.r1 + i] ? line.map((value, j) => ({ row: view[b.r1 + i], c: b.c1 + j, value })) : [])));
  layout(); select(b.r1, b.c1);
});
let searchTimer = 0;
$('search').addEventListener('input', () => { clearTimeout(searchTimer); searchTimer = setTimeout(() => { query = $('search').value; refresh(); grid.scrollTop = 0; select(0, sel.c, false); }, 120); });
$('search').addEventListener('keydown', (e) => { if (e.key === 'Enter' || e.key === 'ArrowDown') { e.preventDefault(); grid.focus(); } });
$('header-toggle').onclick = () => { const row = view[sel.r]; header = !header; measure(columns.map((c) => c.w)); refresh(); select(Math.max(0, view.indexOf(row)), sel.c); };
$('add-row').onclick = () => {
  if (blocked) return; query = $('search').value = ''; sort = null;
  const blank = () => Array.from({ length: columns.length }, () => '');
  commit({ insert: [{ row: { v: blank(), r: blank(), e: '' }, at: rows.length }] });
  refresh(); select(view.length - 1, 0); edit();
};
$('delete-row').onclick = () => {
  const b = area(), list = view.slice(b.r1, b.r2 + 1).map((row) => ({ row, at: row.n })); if (!list.length || blocked) return;
  commit({ remove: list }); refresh(); select(b.r1, sel.c); grid.focus();
};
$('export').onclick = async () => {
  const text = rows.map((r) => r.v.map((v) => encodeField(v, ';')).join(';')).join('\r\n') + '\r\n';
  try { setStatus(`Zapisano: ${(await api('export', { text, sheet: doc.sheets.length > 1 ? doc.sheets[sheet].name : '' })).name}`); } catch (e) { notify(e.message, false); }
};
$('onlyoffice').onclick = async () => { await save(); api('onlyoffice', {}).catch((e) => notify(e.message, false)); };
$('link').onclick = () => api('link', { url: view[sel.r].v[sel.c].trim() }).catch((e) => notify(e.message, false));
$('help-open').onclick = () => $('help').showModal();
$('reload').onclick = () => load({ keep: true });
addEventListener('beforeunload', (e) => { editor?.finish(true); if (dirty || saving) { save(); e.preventDefault(); } });

await document.fonts.load('15px Atkinson').catch(() => {});
await load(); grid.focus();
new EventSource(`/api/events?t=${token}`).addEventListener('changed', () => {
  if (editor || dirty || saving) return; // the next save detects the conflict
  load({ keep: true });
});
