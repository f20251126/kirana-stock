/**
 * Local server: runs backend/*.gs unchanged inside a mock of the Google Apps Script services, with an
 * in-memory spreadsheet, and serves the frontend. Nothing is sent to Google, and data resets on restart.
 *   npm run demo   -> http://localhost:8787 with sample stock and two logins
 *   npm run dev    -> same, but empty: shows the first-time setup screen (setup code 1234)
 * AI reading is simulated (it always returns MOCK_BILL), so no API key is needed.
 */
const http = require('http');
const fs = require('fs');
const path = require('path');
const vm = require('vm');
const crypto = require('crypto');

const DEMO = process.argv.includes('--demo');
const ROOT = path.join(__dirname, '..');
const PORT = Number(process.env.PORT || 8787);
const UPLOADS = path.join(__dirname, 'uploads');
fs.mkdirSync(UPLOADS, { recursive: true });

/* ---------------- mock spreadsheet ---------------- */

const colNum = (s) => s.toUpperCase().split('').reduce((n, ch) => n * 26 + ch.charCodeAt(0) - 64, 0);

function chain(target) {
  // Unknown methods (formatting, validation, protection...) become chainable no-ops.
  return new Proxy(target, {
    get(t, k) {
      if (k in t) return t[k];
      if (typeof k === 'symbol') return undefined;
      return () => chain(t);
    }
  });
}

// Like Sheets: a leading apostrophe means "plain text", even if the rest looks like a formula.
class PlainText { constructor(s) { this.s = s; } toJSON() { return this.s; } }

function computed(v) {
  if (v instanceof PlainText) return v.s;
  if (typeof v === 'string' && v.startsWith('=')) {
    if (/^=SUMIFS|^=ROUND/.test(v)) return 0;
    return '';
  }
  return v;
}

class Sheet {
  constructor(name, rows) { this.name = name; this.cells = rows.map((r) => r.slice()); this.maxRows = Math.max(1000, rows.length); return chain(this); }
  getName() { return this.name; }
  getMaxRows() { return this.maxRows; }
  getLastRow() {
    for (let r = this.cells.length - 1; r >= 0; r--) if (this.cells[r] && this.cells[r].some((v) => v !== '' && v !== null && v !== undefined)) return r + 1;
    return 0;
  }
  cell(r, c) { return (this.cells[r - 1] || [])[c - 1] ?? ''; }
  put(r, c, v) {
    while (this.cells.length < r) this.cells.push([]);
    const row = this.cells[r - 1];
    while (row.length < c) row.push('');
    row[c - 1] = typeof v === 'string' && v.startsWith("'") ? new PlainText(v.slice(1)) : v;
  }
  getRange(a, b, nr, nc) {
    if (typeof a === 'string') {
      const m = a.match(/^([A-Z]+)(\d*)(?::([A-Z]+)(\d*))?$/i);
      const c1 = colNum(m[1]), r1 = Number(m[2] || 1);
      const c2 = m[3] ? colNum(m[3]) : c1;
      const r2 = m[3] ? (m[4] ? Number(m[4]) : this.maxRows) : r1;
      return new Range(this, r1, c1, r2 - r1 + 1, c2 - c1 + 1);
    }
    return new Range(this, a, b, nr || 1, nc || 1);
  }
  appendRow(vals) { const r = this.getLastRow() + 1; vals.forEach((v, i) => this.put(r, i + 1, v)); return this; }
  deleteRow(r) { this.cells.splice(r - 1, 1); return this; }
}

class Range {
  constructor(sh, r, c, nr, nc) { Object.assign(this, { sh, r, c, nr, nc }); return chain(this); }
  map(fn) { const out = []; for (let i = 0; i < this.nr; i++) { const row = []; for (let j = 0; j < this.nc; j++) row.push(fn(this.sh.cell(this.r + i, this.c + j))); out.push(row); } return out; }
  getValues() { return this.map(computed); }
  getValue() { return computed(this.sh.cell(this.r, this.c)); }
  getFormulas() { return this.map((v) => (typeof v === 'string' && v.startsWith('=') ? v : '')); }
  setValues(rows) { rows.forEach((row, i) => row.forEach((v, j) => this.sh.put(this.r + i, this.c + j, v))); return this; }
  setFormulas(rows) { return this.setValues(rows); }
  setValue(v) { this.sh.put(this.r, this.c, v); return this; }
  setFormula(v) { return this.setValue(v); }
  clearContent() { for (let i = 0; i < this.nr; i++) for (let j = 0; j < this.nc; j++) if (this.sh.cells[this.r + i - 1]) this.sh.put(this.r + i, this.c + j, ''); return this; }
  insertCells() {
    // shift columns c..c+nc-1 down by nr, starting at row r
    const last = this.sh.getLastRow();
    for (let row = last; row >= this.r; row--) for (let j = 0; j < this.nc; j++) this.sh.put(row + this.nr, this.c + j, this.sh.cell(row, this.c + j));
    for (let i = 0; i < this.nr; i++) for (let j = 0; j < this.nc; j++) this.sh.put(this.r + i, this.c + j, '');
    return this;
  }
}

const sheets = [new Sheet('Sheet1', [])]; // what a brand new Google Sheet looks like
const spreadsheet = {
  getSheetByName: (n) => sheets.find((s) => s.name === n) || null,
  getSheets: () => sheets.slice(),
  insertSheet: (n) => { const s = new Sheet(n, []); sheets.push(s); return s; },
  deleteSheet: (s) => { sheets.splice(sheets.findIndex((x) => x.name === s.name), 1); }
};
Sheet.prototype.protect = function () { return chain({ getEditors: () => [], canDomainEdit: () => false }); };

/* ---------------- mock services ---------------- */

const props = { SETUP_CODE: '1234', GEMINI_API_KEY: 'mock-gemini', ANTHROPIC_API_KEY: 'mock-claude' };
const toBuf = (x) => Buffer.isBuffer(x) ? x : (Array.isArray(x) ? Buffer.from(x.map((b) => b & 255)) : Buffer.from(String(x), 'utf8'));
const signed = (buf) => Array.from(buf).map((b) => (b > 127 ? b - 256 : b));

const Utilities = {
  DigestAlgorithm: { SHA_256: 'sha256' },
  getUuid: () => crypto.randomUUID(),
  sleep: () => {},
  computeDigest: (alg, s) => signed(crypto.createHash(alg).update(toBuf(s)).digest()),
  computeHmacSha256Signature: (v, k) => signed(crypto.createHmac('sha256', toBuf(k)).update(toBuf(v)).digest()),
  base64Encode: (x) => toBuf(x).toString('base64'),
  base64EncodeWebSafe: (x) => toBuf(x).toString('base64').replace(/\+/g, '-').replace(/\//g, '_'),
  base64Decode: (s) => signed(Buffer.from(s, 'base64')),
  base64DecodeWebSafe: (s) => signed(Buffer.from(s.replace(/-/g, '+').replace(/_/g, '/'), 'base64')),
  newBlob: (data, mime, name) => ({ data: toBuf(data), mime, name, getDataAsString() { return this.data.toString('utf8'); }, getBytes() { return signed(this.data); } }),
  formatDate: (d, tz, fmt) => {
    const t = new Date(d.getTime() + 330 * 60000); // IST
    const p = (n) => String(n).padStart(2, '0');
    const map = { yyyy: t.getUTCFullYear(), yy: String(t.getUTCFullYear()).slice(2), MM: p(t.getUTCMonth() + 1), dd: p(t.getUTCDate()), HH: p(t.getUTCHours()), mm: p(t.getUTCMinutes()), ss: p(t.getUTCSeconds()) };
    return fmt.replace(/yyyy|yy|MM|dd|HH|mm|ss/g, (k) => map[k]);
  }
};

let lastAIRequest = null;
const MOCK_BILL = {
  document_type: 'Tax Invoice',
  bill_no: 'DEMO/0427',
  bill_date: new Date(Date.now() - 864e5).toISOString().slice(0, 10),
  seller_name: 'Example Wholesale Traders',
  buyer_name: 'Demo Kirana Store',
  lines: [
    { description: 'Chakki Fresh Atta 10 kg', quantity_as_printed: '5 bag x 10 kg', catalog_match: 'Wheat Atta', match_confidence: 'high', quantity: 50, unit: 'kg' },
    { description: 'Sona Masoori Rice 25 kg', quantity_as_printed: '4 bag x 25 kg', catalog_match: 'Everyday Rice', match_confidence: 'medium', quantity: 100, unit: 'kg' },
    { description: 'Roasted Makhana 200 g', quantity_as_printed: '12 pkt', catalog_match: '', match_confidence: 'none', quantity: 12, unit: 'pack' }
  ],
  reader_notes: 'Simulated reading from the local demo server.'
};

const services = {
  SpreadsheetApp: { getActiveSpreadsheet: () => spreadsheet, Dimension: { ROWS: 'ROWS' }, newDataValidation: () => chain({}) },
  PropertiesService: { getScriptProperties: () => ({ getProperty: (k) => (k in props ? props[k] : null), setProperty: (k, v) => { props[k] = String(v); } }) },
  LockService: { getScriptLock: () => ({ waitLock() {}, releaseLock() {} }) },
  ContentService: { MimeType: { JSON: 'json' }, createTextOutput: (s) => ({ s, setMimeType() { return this; }, getContent() { return this.s; } }) },
  Logger: { log: (...a) => console.log('[gas]', ...a) },
  Utilities,
  DriveApp: {
    folder: { getId: () => 'mock-folder', createFile: (blob) => { const name = Date.now() + '-' + blob.name.replace(/[^\w.\- ]/g, '_'); fs.writeFileSync(path.join(UPLOADS, name), blob.data); return { getUrl: () => '/uploads/' + encodeURIComponent(name) }; } },
    getFolderById() { return this.folder; },
    createFolder() { return this.folder; }
  },
  UrlFetchApp: {
    fetch: (url, opts) => {
      const reply = (code, obj) => ({ getResponseCode: () => code, getContentText: () => JSON.stringify(obj) });
      if (url.includes('/v1beta/models?')) {
        const names = ['gemini-2.5-flash', 'gemini-flash-latest', 'gemini-flash-lite-latest', 'gemini-2.5-flash-preview-tts', 'gemini-3-flash-preview',
          'gemini-3.1-flash-lite', 'gemini-3.5-flash', 'gemini-3.5-flash-lite', 'gemini-3.7-flash', 'gemini-3.8-flash', 'gemini-3.8-flash-tts', 'gemini-3.1-pro-preview', 'gemini-3.1-flash-image'];
        return reply(200, { models: names.map((n) => ({ name: 'models/' + n, supportedGenerationMethods: ['generateContent'] })) });
      }
      lastAIRequest = { url, body: JSON.parse(opts.payload) };
      if (props.MOCK_GEMINI === 'keytest') {
        if (/gemini-3\.8-flash:|gemini-flash-latest:/.test(url)) return reply(503, { error: { message: 'high demand' } });
        if (/gemini-2\.5-flash:/.test(url)) return reply(404, { error: { message: 'not found' } });
        return reply(200, { candidates: [{ content: { parts: [{ text: 'OK' }] } }] });
      }
      const text = JSON.stringify(MOCK_BILL);
      if (url.includes('generativelanguage.googleapis.com')) {
        if (props.MOCK_GEMINI === 'busyfirst' && url.includes('/models/gemini-3.8-flash:')) return reply(503, { error: { code: 503, message: 'This model is currently experiencing high demand.' } });
        if (props.MOCK_GEMINI === 'quota') return reply(429, { error: { code: 429, message: 'Resource has been exhausted (e.g. check quota).' } });
        if (props.MOCK_GEMINI === 'noschema' && lastAIRequest.body.generationConfig.responseSchema) return reply(400, { error: { message: 'Invalid JSON payload: responseSchema' } });
        return reply(200, { modelVersion: 'gemini-flash-mock', candidates: [{ finishReason: 'STOP', content: { parts: [{ text: 'thinking…', thought: true }, { text: '```json\n' + text + '\n```' }] } }] });
      }
      return reply(200, { model: lastAIRequest.body.model, stop_reason: 'end_turn', content: [{ type: 'thinking', thinking: '' }, { type: 'text', text }] });
    }
  },
  console
};

const ctx = vm.createContext(services);
for (const f of ['Catalog.gs', 'Code.gs']) vm.runInContext(fs.readFileSync(path.join(ROOT, 'backend', f), 'utf8'), ctx, { filename: f });
vm.runInContext('setupStockSheet()', ctx);
if (DEMO) require('./demo_data')(spreadsheet, (action, params, token) => {
  const r = JSON.parse(ctx.doPost({ postData: { contents: JSON.stringify({ action, params, token }) } }).getContent());
  if (!r.ok) throw new Error(action + ': ' + r.error);
  return r.data;
});

/* ---------------- http ---------------- */

const TYPES = { '.html': 'text/html', '.js': 'text/javascript', '.css': 'text/css', '.png': 'image/png', '.jpg': 'image/jpeg', '.pdf': 'application/pdf', '.webmanifest': 'application/manifest+json', '.json': 'application/json' };

http.createServer((req, res) => {
  const url = new URL(req.url, 'http://x');
  if (req.method === 'POST' && url.pathname === '/api') {
    let body = '';
    req.on('data', (c) => { body += c; });
    req.on('end', () => {
      const out = ctx.doPost({ postData: { contents: body } }).getContent();
      res.writeHead(200, { 'Content-Type': 'application/json', 'Access-Control-Allow-Origin': '*' });
      res.end(out);
    });
    return;
  }
  if (url.pathname === '/debug/sheet') {
    const sh = spreadsheet.getSheetByName(url.searchParams.get('name') || 'Daily Log');
    res.writeHead(200, { 'Content-Type': 'application/json' });
    return res.end(JSON.stringify(sh ? sh.cells.slice(0, Number(url.searchParams.get('rows') || 60)) : null, null, 1));
  }
  if (url.pathname === '/debug/ai-request') {
    res.writeHead(200, { 'Content-Type': 'application/json' });
    const r = lastAIRequest ? JSON.parse(JSON.stringify(lastAIRequest)) : null;
    if (r && r.body.messages) r.body.messages[0].content.forEach((b) => { if (b.source) b.source.data = '[' + b.source.data.length + ' base64 chars]'; });
    if (r && r.body.contents) r.body.contents[0].parts.forEach((pt) => { if (pt.inlineData) pt.inlineData.data = '[' + pt.inlineData.data.length + ' base64 chars]'; });
    return res.end(JSON.stringify(r, null, 1));
  }
  if (url.pathname === '/debug/run') { // test helper: run an editor function, return the logs + props
    const logs = [];
    const orig = services.Logger.log;
    services.Logger.log = (m) => logs.push(String(m));
    try { vm.runInContext(url.searchParams.get('fn') + '()', ctx); } catch (e) { logs.push('ERROR ' + e.message); }
    services.Logger.log = orig;
    res.writeHead(200, { 'Content-Type': 'application/json' });
    return res.end(JSON.stringify({ logs, props }));
  }
  if (url.pathname === '/debug/prop') { // test helper: /debug/prop?k=MOCK_GEMINI&v=quota  (empty v deletes)
    const k = url.searchParams.get('k'), v = url.searchParams.get('v');
    if (v) props[k] = v; else delete props[k];
    res.writeHead(200); return res.end('ok');
  }
  if (url.pathname === '/config.js') { // always use the local mock, never the real deployed server
    res.writeHead(200, { 'Content-Type': 'text/javascript', 'Cache-Control': 'no-store' });
    return res.end('window.APP_CONFIG = { API_URL: "/api", APP_NAME: "Kirana Stock" };');
  }
  let p = url.pathname === '/' ? '/index.html' : decodeURIComponent(url.pathname);
  const dir = p.startsWith('/uploads/') ? UPLOADS : path.join(ROOT, 'frontend');
  const file = path.join(dir, p.startsWith('/uploads/') ? p.slice(9) : p);
  if (!file.startsWith(dir + path.sep) || !fs.existsSync(file) || fs.statSync(file).isDirectory()) { res.writeHead(404); return res.end('not found'); }
  res.writeHead(200, { 'Content-Type': TYPES[path.extname(file)] || 'application/octet-stream', 'Cache-Control': 'no-store' });
  fs.createReadStream(file).pipe(res);
}).listen(PORT, '127.0.0.1', () => {
  console.log(`Kirana Stock on http://localhost:${PORT}`);
  console.log(DEMO ? 'Logins: owner / demo123 (admin), helper / demo123 (staff)' : 'Setup code: 1234');
});
