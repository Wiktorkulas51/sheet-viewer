import http from 'node:http';
import fs from 'node:fs';
import path from 'node:path';
import os from 'node:os';
import { randomBytes } from 'node:crypto';
import { spawn } from 'node:child_process';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { readDocument, saveCsv, exportCsv, versionOf } from './files.mjs';

const root = path.dirname(fileURLToPath(import.meta.url));
const dataDir = path.join(process.env.LOCALAPPDATA || os.homedir(), 'sheet-viewer');
const ONLYOFFICE = 'C:/Program Files/ONLYOFFICE/DesktopEditors/DesktopEditors.exe';
const BROWSERS = ['C:/Program Files/Google/Chrome/Application/chrome.exe', 'C:/Program Files (x86)/Microsoft/Edge/Application/msedge.exe'];
const FONT_DIR = path.join(root, 'node_modules/@fontsource-variable/atkinson-hyperlegible-next/files');
const assets = {
  '/': ['public/index.html', 'text/html; charset=utf-8'],
  '/app.js': ['public/app.js', 'text/javascript; charset=utf-8'],
  '/csv.js': ['public/csv.js', 'text/javascript; charset=utf-8'],
  '/style.css': ['public/style.css', 'text/css; charset=utf-8'],
  '/icon.svg': ['public/icon.svg', 'image/svg+xml'],
};
const detached = (exe, args) => spawn(exe, args, { detached: true, stdio: 'ignore' }).unref();

export function startServer(file, { backupDir = path.join(dataDir, 'backups'), onIdle = () => {}, openFile = (f) => spawn(process.execPath, [fileURLToPath(import.meta.url), f], { detached: true, stdio: 'ignore', windowsHide: true }).unref(), idleMs = 4000 } = {}) {
  const token = randomBytes(24).toString('hex');
  const clients = new Set();
  const state = { backedUp: false };
  let version = null, idle = null, origin = '';

  const armIdle = (ms) => { clearTimeout(idle); idle = setTimeout(() => { if (!clients.size) onIdle(); }, ms); };
  const json = (res, status, body) => { res.writeHead(status, { 'content-type': 'application/json; charset=utf-8', 'cache-control': 'no-store' }); res.end(JSON.stringify(body)); };
  const readBody = async (req) => { const parts = []; for await (const p of req) parts.push(p); return JSON.parse(Buffer.concat(parts).toString('utf8')); };

  const server = http.createServer(async (req, res) => {
    const url = new URL(req.url, origin);
    // The Host check stops other websites from reaching this server through DNS rebinding.
    if (`http://${req.headers.host}` !== origin) return res.writeHead(403).end();
    try {
      if (req.method === 'GET' && assets[url.pathname]) {
        const [name, type] = assets[url.pathname];
        res.writeHead(200, { 'content-type': type, 'cache-control': 'no-store', 'content-security-policy': "default-src 'self'; style-src 'self' 'unsafe-inline'; frame-ancestors 'none'" });
        return res.end(fs.readFileSync(path.join(root, name)));
      }
      const font = /^\/fonts\/([a-z0-9-]+\.woff2)$/.exec(url.pathname);
      if (font && fs.existsSync(path.join(FONT_DIR, font[1]))) {
        res.writeHead(200, { 'content-type': 'font/woff2', 'cache-control': 'max-age=86400' });
        return res.end(fs.readFileSync(path.join(FONT_DIR, font[1])));
      }
      if (!url.pathname.startsWith('/api/')) return res.writeHead(404).end();
      if ((req.headers['x-token'] || url.searchParams.get('t')) !== token) return json(res, 403, { error: 'Brak dostępu.' });

      if (req.method === 'GET' && url.pathname === '/api/file') {
        const doc = await readDocument(file);
        version = doc.version;
        return json(res, 200, { ...doc, onlyOffice: fs.existsSync(ONLYOFFICE) });
      }
      if (req.method === 'GET' && url.pathname === '/api/events') {
        res.writeHead(200, { 'content-type': 'text/event-stream', 'cache-control': 'no-store' });
        res.write(': ok\n\n');
        clients.add(res); clearTimeout(idle);
        req.on('close', () => { clients.delete(res); if (!clients.size) armIdle(idleMs); });
        return;
      }
      if (req.method === 'POST' && url.pathname === '/api/save') {
        if (!/\.(csv|tsv|txt)$/i.test(file)) return json(res, 405, { error: 'Ten typ pliku jest tylko do odczytu.' });
        version = await saveCsv(file, await readBody(req), backupDir, state);
        return json(res, 200, { version });
      }
      if (req.method === 'POST' && url.pathname === '/api/export') {
        const { text, sheet } = await readBody(req);
        const target = await exportCsv(file, text, sheet);
        openFile(target);
        return json(res, 200, { name: path.basename(target) });
      }
      if (req.method === 'POST' && url.pathname === '/api/onlyoffice') { detached(ONLYOFFICE, [file]); return json(res, 200, {}); }
      if (req.method === 'POST' && url.pathname === '/api/link') {
        const link = new URL((await readBody(req)).url);
        if (!/^https?:$/.test(link.protocol)) return json(res, 400, { error: 'To nie jest adres strony.' });
        detached('rundll32.exe', ['url.dll,FileProtocolHandler', link.href]);
        return json(res, 200, {});
      }
      return res.writeHead(404).end();
    } catch (error) {
      const busy = ['EBUSY', 'EPERM', 'EACCES'].includes(error.code);
      return json(res, error.status || 500, { error: busy ? 'Plik jest zablokowany przez inny program. Zamknij go tam i spróbuj ponownie.' : error.message });
    }
  });

  // Agents rewrite these files while they are open, so the page has to hear about it.
  fs.watchFile(file, { interval: 1000 }, () => {
    fs.readFile(file, (error, buffer) => {
      if (error || !version || versionOf(buffer) === version) return;
      for (const c of clients) c.write('event: changed\ndata: 1\n\n');
    });
  });

  return new Promise((resolve) => server.listen(0, '127.0.0.1', () => {
    origin = `http://127.0.0.1:${server.address().port}`;
    armIdle(60_000);
    resolve({ origin, token, url: `${origin}/?t=${token}`, close: () => { clearTimeout(idle); fs.unwatchFile(file); server.closeAllConnections(); server.close(); } });
  }));
}

if (import.meta.url === pathToFileURL(process.argv[1] || '').href) {
  const file = process.argv[2] && path.resolve(process.argv[2]);
  if (!file) { console.error('Usage: node server.mjs <file> [--no-open]'); process.exit(1); }
  const app = await startServer(file, { onIdle: () => process.exit(0) });
  if (process.argv.includes('--no-open')) console.log(app.url);
  else {
    const browser = BROWSERS.find((b) => fs.existsSync(b));
    // A separate profile keeps browser extensions from restyling or reading the sheet.
    detached(browser, [`--app=${app.url}`, `--user-data-dir=${path.join(dataDir, 'browser')}`, '--no-first-run', '--no-default-browser-check', '--disable-extensions', '--disable-sync', '--window-size=1400,900']);
  }
}
