import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { parseCsv, serializeCsv, encodeField, detectDelimiter } from '../public/csv.js';
import { decode, encode } from '../files.mjs';
import { startServer } from '../server.mjs';

test('untouched files survive a round trip byte for byte', () => {
  const cases = [
    'a,b\r\n1,2\r\n', 'a;b\n"x;""y""";\n', 'a,b\n"line\r\nbreak",2', '\n\na,,\n', 'a,b,', '"quoted","plain"\n', '"open, never closed\nnext', '"a"tail,b\n', '',
  ];
  for (const text of cases) for (const d of [',', ';', '\t']) assert.equal(serializeCsv(parseCsv(text, d), d), text);
});

test('quoted fields are read correctly', () => {
  assert.deepEqual(parseCsv('"x;""y""";"a\nb"\n;', ';').map((r) => r.v), [['x;"y"', 'a\nb'], ['', '']]);
});

test('edited values read back as typed', () => {
  for (const value of ['a,b', 'say "hi"', 'two\nlines', ' padded ', '', 'zł']) assert.equal(parseCsv(encodeField(value, ','), ',')[0]?.v[0] ?? '', value);
});

test('delimiter is detected despite commas inside values', () => {
  assert.equal(detectDelimiter('nazwa;kwota\nA, B, C;1,50\nD;2,00\n'), ';');
});

test('encodings survive and unsupported characters are refused', () => {
  for (const enc of ['utf-8', 'utf-8-bom', 'utf-16le', 'windows-1250']) assert.deepEqual(decode(encode('zażółć;gęślą\r\n', enc)), { encoding: enc, text: 'zażółć;gęślą\r\n' });
  assert.throws(() => encode('漢', 'windows-1250'), { status: 422 });
});

test('server saves with a backup, refuses stale versions and foreign requests', async (t) => {
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), 'sheet-'));
  const file = path.join(dir, 'żółty plik.csv');
  await fs.writeFile(file, 'a,b\n1,2\n');
  const app = await startServer(file, { backupDir: path.join(dir, 'backups') });
  t.after(async () => { app.close(); await fs.rm(dir, { recursive: true }); });
  const call = (p, body, token = app.token) => fetch(`${app.origin}/api/${p}`, { method: body ? 'POST' : 'GET', headers: { 'x-token': token }, body: body && JSON.stringify(body) });

  assert.equal((await call('file', null, 'wrong')).status, 403);
  const doc = await (await call('file')).json();
  assert.equal((await call('save', { text: 'a,b\n1,3\n', encoding: doc.encoding, version: doc.version })).status, 200);
  assert.equal(await fs.readFile(file, 'utf8'), 'a,b\n1,3\n');
  const [backup] = await fs.readdir(path.join(dir, 'backups'));
  assert.equal(await fs.readFile(path.join(dir, 'backups', backup), 'utf8'), 'a,b\n1,2\n');
  assert.equal((await call('save', { text: 'lost', encoding: doc.encoding, version: doc.version })).status, 409);
  assert.equal(await fs.readFile(file, 'utf8'), 'a,b\n1,3\n');
});
