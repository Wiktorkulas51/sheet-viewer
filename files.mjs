import fs from 'node:fs/promises';
import path from 'node:path';
import { createHash } from 'node:crypto';
import * as XLSX from 'xlsx';

export const MAX_BYTES = 150 * 1024 * 1024;
const TEXT_TYPES = new Set(['.csv', '.tsv', '.txt']);

// Old Polish Excel exports use windows-1250, which Node can decode but not encode.
const cp1250 = new Map();
{
  const decoder = new TextDecoder('windows-1250');
  for (let b = 0; b < 256; b++) cp1250.set(decoder.decode(Uint8Array.of(b)), b);
}

export const versionOf = (buffer) => createHash('sha1').update(buffer).digest('hex');

export function decode(buffer) {
  if (buffer[0] === 0xff && buffer[1] === 0xfe) return { encoding: 'utf-16le', text: buffer.subarray(2).toString('utf16le') };
  if (buffer[0] === 0xef && buffer[1] === 0xbb && buffer[2] === 0xbf) return { encoding: 'utf-8-bom', text: buffer.subarray(3).toString('utf8') };
  try {
    return { encoding: 'utf-8', text: new TextDecoder('utf-8', { fatal: true }).decode(buffer) };
  } catch {
    return { encoding: 'windows-1250', text: new TextDecoder('windows-1250').decode(buffer) };
  }
}

export function encode(text, encoding) {
  if (encoding === 'utf-16le') return Buffer.concat([Buffer.from([0xff, 0xfe]), Buffer.from(text, 'utf16le')]);
  if (encoding === 'utf-8-bom') return Buffer.concat([Buffer.from([0xef, 0xbb, 0xbf]), Buffer.from(text, 'utf8')]);
  if (encoding === 'windows-1250') {
    const bytes = [];
    for (const ch of text) {
      const b = cp1250.get(ch);
      if (b === undefined) throw Object.assign(new Error(`Znak „${ch}” nie mieści się w kodowaniu tego pliku (windows-1250). Zmień go, żeby zapisać.`), { status: 422 });
      bytes.push(b);
    }
    return Buffer.from(bytes);
  }
  return Buffer.from(text, 'utf8');
}

export async function readDocument(file) {
  const stat = await fs.stat(file).catch(() => null);
  if (!stat?.isFile()) throw Object.assign(new Error('Nie ma już takiego pliku. Sprawdź, czy nie został przeniesiony.'), { status: 404 });
  if (stat.size > MAX_BYTES) throw Object.assign(new Error('Plik ma ponad 150 MB. Otwórz go w OnlyOffice.'), { status: 413 });
  const buffer = await fs.readFile(file);
  const base = { name: path.basename(file), path: file, version: versionOf(buffer) };
  if (TEXT_TYPES.has(path.extname(file).toLowerCase())) return { ...base, kind: 'csv', ...decode(buffer) };

  let book;
  try {
    book = XLSX.read(buffer, { dense: true, cellFormula: false, cellHTML: false });
  } catch (error) {
    const locked = /password|encrypt/i.test(error.message);
    throw Object.assign(new Error(locked ? 'Arkusz jest zabezpieczony hasłem. Otwórz go w OnlyOffice.' : 'Nie udało się odczytać arkusza. Plik może być uszkodzony.'), { status: 422 });
  }
  const sheets = book.SheetNames.map((name) => {
    const sheet = book.Sheets[name];
    const rows = Array.from(sheet?.['!data'] ?? [], (row) => Array.from(row ?? [], (c) => String(c?.w ?? c?.v ?? '')));
    // Some generators repeat the value in every merged cell, while Excel shows only the first one.
    for (const { s, e } of sheet?.['!merges'] ?? []) {
      for (let r = s.r; r <= Math.min(e.r, rows.length - 1); r++) for (let c = s.c; c <= Math.min(e.c, rows[r].length - 1); c++) if (r !== s.r || c !== s.c) rows[r][c] = '';
    }
    return { name, rows };
  });
  return { ...base, kind: 'sheet', sheets };
}

export async function saveCsv(file, { text, encoding, version }, backupDir, state) {
  const current = await fs.readFile(file);
  if (versionOf(current) !== version) throw Object.assign(new Error('Plik zmienił się na dysku.'), { status: 409 });
  const next = encode(text, encoding);
  if (!state.backedUp) {
    await fs.mkdir(backupDir, { recursive: true });
    const stamp = new Date().toISOString().replace(/[:.]/g, '-');
    await fs.writeFile(path.join(backupDir, `${stamp}_${path.basename(file)}`), current);
    state.backedUp = true;
    const old = (await fs.readdir(backupDir)).sort().slice(0, -50);
    await Promise.all(old.map((f) => fs.rm(path.join(backupDir, f), { force: true })));
  }
  await fs.writeFile(file, next);
  return versionOf(next);
}

// Never overwrites: a taken name gets the next free number.
export async function exportCsv(source, text, sheet) {
  const suffix = sheet ? ` - ${sheet.replace(/[<>:"/\\|?*\x00-\x1f]/g, '_')}` : '';
  const base = path.join(path.dirname(source), path.parse(source).name + suffix);
  for (let i = 1; i < 1000; i++) {
    const target = i === 1 ? `${base}.csv` : `${base} (${i}).csv`;
    try { await fs.writeFile(target, encode(text, 'utf-8-bom'), { flag: 'wx' }); return target; } catch (error) { if (error.code !== 'EEXIST') throw error; }
  }
  throw new Error('Nie udało się znaleźć wolnej nazwy pliku.');
}
