/**
 * KIRANA STOCK: server (Google Apps Script, bound to the stock Google Sheet).
 *
 * The sheet is the source of truth:
 *   - "Daily Log" holds one row per stock movement (Date, Item Name, Type In/Out, Quantity, ...).
 *   - Each category tab (Staples, Oils and Ghee ...) lists items with Initial Stock, Unit and Reorder At,
 *     and its formulas work out Total In / Total Out / Current Stock from the Daily Log.
 *   - The app appends to or edits the Daily Log, and adds items to category tabs.
 *
 * Script Properties (Project Settings > Script Properties):
 *   GEMINI_API_KEY     (Google AI Studio key: the main AI bill reader)
 *   SETUP_CODE         (one-time code used to create the first admin from the app)
 *   GEMINI_MODEL       (optional, comma-separated list tried in order; see GEMINI_DEFAULT_MODELS below)
 *   ANTHROPIC_API_KEY  (optional: Claude, used automatically if Gemini fails or hits its limit)
 *   AI_PROVIDER        (optional: gemini (default) or claude, which one to try first)
 *   CLAUDE_MODEL       (optional, default claude-opus-5-5)
 *   CLAUDE_EFFORT      (optional, low|medium|high, default medium)
 *   BILLS_FOLDER_ID    (optional; set automatically by setupStockSheet)
 *   TOKEN_SECRET       (set automatically)
 */

var APP = {
  LOG: 'Daily Log',
  USERS: 'App Users',
  PENDING: 'Pending Requests',
  AUDIT: 'Audit Trail',
  LOG_HEADERS: ['Date', 'Item Name', 'Type (In/Out)', 'Quantity', 'Handled By', 'Notes',
    'Bill No', 'Bill Date', 'Supplier / From', 'Customer / To', 'Bill File', 'Entry ID', 'Recorded At'],
  USER_HEADERS: ['Username', 'Display Name', 'Role', 'Password Hash', 'Active', 'Created At'],
  PENDING_HEADERS: ['Request ID', 'Requested At', 'Requested By', 'Kind', 'Status', 'Payload (JSON)', 'Resolved By', 'Resolved At', 'Resolution Note'],
  AUDIT_HEADERS: ['When', 'Who', 'Action', 'Details'],
  // Category tabs: any tab whose first two headers are these is treated as a category.
  ITEM_HEADERS: ['Item Name', 'Initial Stock', 'Total In', 'Total Out', 'Current Stock', 'Unit', 'Reorder At', 'Status'],
  DEFAULT_UNIT: 'pcs',
  DEFAULT_REORDER: 5,
  TOKEN_DAYS: 30,
  HASH_ROUNDS: 2000
};
var SYSTEM_SHEETS = [APP.LOG, APP.USERS, APP.PENDING, APP.AUDIT];

/* ============================== HTTP ============================== */

function doGet() {
  return json_({ ok: true, app: 'kirana-stock', time: new Date().toISOString() });
}

function doPost(e) {
  var req;
  try {
    req = JSON.parse((e && e.postData && e.postData.contents) || '{}');
  } catch (err) {
    return json_({ ok: false, error: 'Bad request' });
  }
  try {
    var result = route_(req);
    return json_({ ok: true, data: result });
  } catch (err) {
    var msg = (err && err.message) ? err.message : String(err);
    return json_({ ok: false, error: msg, code: err && err.code });
  }
}

function json_(obj) {
  return ContentService.createTextOutput(JSON.stringify(obj)).setMimeType(ContentService.MimeType.JSON);
}

function fail_(msg, code) {
  var e = new Error(msg);
  e.code = code || 'error';
  throw e;
}

var PUBLIC_ACTIONS = { status: 1, login: 1, createFirstAdmin: 1 };
var ADMIN_ACTIONS = {
  addItem: 1, editItem: 1, adjustStock: 1, editEntry: 1, deleteEntry: 1,
  listUsers: 1, saveUser: 1, resetPassword: 1, listPending: 1, resolvePending: 1, audit: 1, saveSettings: 1
};

function route_(req) {
  var action = req.action;
  var user = null;
  if (!PUBLIC_ACTIONS[action]) {
    user = authUser_(req.token);
    if (ADMIN_ACTIONS[action] && user.role !== 'admin') fail_('Only admins can do this.', 'forbidden');
  }
  var p = req.params || {};
  switch (action) {
    case 'status': return apiStatus_();
    case 'login': return apiLogin_(p);
    case 'createFirstAdmin': return apiCreateFirstAdmin_(p);
    case 'me': return { user: user };
    case 'changePassword': return apiChangePassword_(user, p);
    case 'catalog': return apiCatalog_();
    case 'history': return apiHistory_(user, p);
    case 'extractBill': return apiExtractBill_(user, p);
    case 'submitEntry': return apiSubmitEntry_(user, p);
    case 'myPending': return apiMyPending_(user);
    case 'addItem': return apiAddItem_(user, p);
    case 'editItem': return apiEditItem_(user, p);
    case 'adjustStock': return apiAdjustStock_(user, p);
    case 'editEntry': return apiEditEntry_(user, p);
    case 'deleteEntry': return apiDeleteEntry_(user, p);
    case 'listUsers': return apiListUsers_();
    case 'saveUser': return apiSaveUser_(user, p);
    case 'resetPassword': return apiResetPassword_(user, p);
    case 'listPending': return apiListPending_();
    case 'resolvePending': return apiResolvePending_(user, p);
    case 'audit': return apiAudit_(p);
    case 'saveSettings': return apiSaveSettings_(user, p);
    default: fail_('Unknown action: ' + action);
  }
}

/* ============================== helpers ============================== */

function ss_() { return SpreadsheetApp.getActiveSpreadsheet(); }
function props_() { return PropertiesService.getScriptProperties(); }
function prop_(k, d) { var v = props_().getProperty(k); return (v === null || v === undefined || v === '') ? d : v; }

function sheet_(name, headers) {
  var sh = ss_().getSheetByName(name);
  if (!sh && headers) {
    sh = ss_().insertSheet(name);
    sh.getRange(1, 1, 1, headers.length).setValues([headers]);
  }
  if (!sh) fail_('Sheet "' + name + '" not found. Run setupStockSheet() first.');
  return sh;
}

function withLock_(fn) {
  var lock = LockService.getScriptLock();
  lock.waitLock(30000);
  try { return fn(); } finally { lock.releaseLock(); }
}

function str_(v) { return (v === null || v === undefined) ? '' : String(v).trim(); }
function num_(v) { var n = Number(v); return isFinite(n) ? n : 0; }
/** Quantities can be fractional (2.5 kg); rounding keeps 0.1 + 0.2 from showing as 0.30000000000000004. */
function round_(n) { return Math.round(n * 1000) / 1000; }
/** Text typed by a user or read off a bill: stops Sheets running it as a formula, or turning bill no. "12-08" into a date. */
function text_(v) { var s = str_(v); return /^[=+\-@'\d]/.test(s) ? "'" + s : s; }
function isFormulaText_(v) { return typeof v === 'string' && v.charAt(0) === '='; }
function normKey_(s) { return str_(s).toUpperCase().replace(/[\s\-_.\/]/g, ''); }

function newId_(prefix) {
  var d = Utilities.formatDate(new Date(), 'Asia/Kolkata', 'yyMMddHHmmss');
  return prefix + '-' + d + '-' + Utilities.getUuid().slice(0, 4).toUpperCase();
}

function parseDate_(v) {
  if (!v) return '';
  if (Object.prototype.toString.call(v) === '[object Date]') return v;
  var s = String(v).trim();
  var m = s.match(/^(\d{4})-(\d{2})-(\d{2})/);
  if (m) return new Date(Number(m[1]), Number(m[2]) - 1, Number(m[3]));
  m = s.match(/^(\d{1,2})[\/.\-](\d{1,2})[\/.\-](\d{2,4})$/);
  if (m) {
    var y = Number(m[3]); if (y < 100) y += 2000;
    return new Date(y, Number(m[2]) - 1, Number(m[1]));
  }
  return s;
}

/** parseDate_ for cells: anything that isn't a date is stored as plain text. */
function date_(v) { var d = parseDate_(v); return typeof d === 'string' ? text_(d) : d; }

function iso_(v) {
  if (Object.prototype.toString.call(v) === '[object Date]' && !isNaN(v.getTime())) {
    return Utilities.formatDate(v, 'Asia/Kolkata', 'yyyy-MM-dd');
  }
  return str_(v);
}

function audit_(who, action, details) {
  var sh = sheet_(APP.AUDIT, APP.AUDIT_HEADERS);
  sh.appendRow([new Date(), who, action, typeof details === 'string' ? details : JSON.stringify(details)]);
}

/* ============================== auth ============================== */

function hashPassword_(password, salt) {
  salt = salt || Utilities.getUuid().replace(/-/g, '');
  var h = salt + '|' + password;
  for (var i = 0; i < APP.HASH_ROUNDS; i++) {
    h = Utilities.base64Encode(Utilities.computeDigest(Utilities.DigestAlgorithm.SHA_256, h + '|' + salt));
  }
  return salt + '$' + h;
}

function checkPassword_(password, stored) {
  stored = str_(stored);
  var salt = stored.split('$')[0];
  return !!salt && hashPassword_(password, salt) === stored;
}

function tokenSecret_() {
  var s = props_().getProperty('TOKEN_SECRET');
  if (!s) { s = Utilities.getUuid() + Utilities.getUuid(); props_().setProperty('TOKEN_SECRET', s); }
  return s;
}

function sign_(payload) {
  return Utilities.base64EncodeWebSafe(Utilities.computeHmacSha256Signature(payload, tokenSecret_()));
}

function makeToken_(username) {
  var payload = Utilities.base64EncodeWebSafe(JSON.stringify({ u: username, exp: Date.now() + APP.TOKEN_DAYS * 864e5 }));
  return payload + '.' + sign_(payload);
}

function readUsers_() {
  var sh = sheet_(APP.USERS, APP.USER_HEADERS);
  var last = sh.getLastRow();
  if (last < 2) return [];
  return sh.getRange(2, 1, last - 1, 6).getValues().map(function (r, i) {
    return {
      row: i + 2, username: str_(r[0]).toLowerCase(), name: str_(r[1]) || str_(r[0]),
      role: str_(r[2]).toLowerCase() === 'admin' ? 'admin' : 'normal', hash: str_(r[3]),
      active: !(r[4] === false || str_(r[4]).toUpperCase() === 'FALSE' || str_(r[4]).toUpperCase() === 'NO')
    };
  }).filter(function (u) { return u.username; });
}

function publicUser_(u) { return { username: u.username, name: u.name, role: u.role, active: u.active }; }

function authUser_(token) {
  if (!token || String(token).indexOf('.') < 0) fail_('Please sign in.', 'auth');
  var parts = String(token).split('.');
  if (sign_(parts[0]) !== parts[1]) fail_('Session invalid. Please sign in again.', 'auth');
  var data;
  try { data = JSON.parse(Utilities.newBlob(Utilities.base64DecodeWebSafe(parts[0])).getDataAsString()); }
  catch (e) { fail_('Session invalid. Please sign in again.', 'auth'); }
  if (!data.exp || data.exp < Date.now()) fail_('Session expired. Please sign in again.', 'auth');
  var u = readUsers_().filter(function (x) { return x.username === data.u; })[0];
  if (!u || !u.active) fail_('Account disabled or removed.', 'auth');
  return publicUser_(u);
}

function apiStatus_() {
  return {
    needsFirstAdmin: readUsers_().length === 0,
    setupDone: props_().getProperty('SETUP_DONE') === 'yes',
    aiReady: aiProviders_().length > 0
  };
}

function apiLogin_(p) {
  var username = str_(p.username).toLowerCase();
  var u = readUsers_().filter(function (x) { return x.username === username; })[0];
  if (!u || !checkPassword_(String(p.password || ''), u.hash)) fail_('Wrong username or password.', 'auth');
  if (!u.active) fail_('This account is disabled. Ask an admin.', 'auth');
  return { token: makeToken_(u.username), user: publicUser_(u) };
}

function apiCreateFirstAdmin_(p) {
  return withLock_(function () {
    if (readUsers_().length) fail_('An admin already exists. Please sign in.');
    var code = props_().getProperty('SETUP_CODE');
    if (!code) fail_('Owner must set SETUP_CODE in Script Properties first.');
    if (String(p.setupCode || '') !== code) fail_('Setup code is wrong.');
    var username = validUsername_(p.username);
    validPassword_(p.password);
    sheet_(APP.USERS, APP.USER_HEADERS).appendRow([username, text_(p.name) || username, 'admin', hashPassword_(String(p.password)), true, new Date()]);
    audit_(username, 'createFirstAdmin', { username: username });
    var u = readUsers_()[0];
    return { token: makeToken_(u.username), user: publicUser_(u) };
  });
}

function validUsername_(v) {
  var u = str_(v).toLowerCase();
  if (!/^[a-z0-9._-]{3,30}$/.test(u)) fail_('Username: 3-30 letters/numbers (no spaces).');
  return u;
}
function validPassword_(v) {
  if (String(v || '').length < 6) fail_('Password must be at least 6 characters.');
}

function apiChangePassword_(user, p) {
  return withLock_(function () {
    var u = readUsers_().filter(function (x) { return x.username === user.username; })[0];
    if (!checkPassword_(String(p.oldPassword || ''), u.hash)) fail_('Current password is wrong.');
    validPassword_(p.newPassword);
    sheet_(APP.USERS).getRange(u.row, 4).setValue(hashPassword_(String(p.newPassword)));
    audit_(user.username, 'changePassword', '');
    return { done: true };
  });
}

function apiListUsers_() { return { users: readUsers_().map(publicUser_) }; }

function apiSaveUser_(admin, p) {
  return withLock_(function () {
    var sh = sheet_(APP.USERS, APP.USER_HEADERS);
    var users = readUsers_();
    var username = validUsername_(p.username);
    var role = p.role === 'admin' ? 'admin' : 'normal';
    var existing = users.filter(function (x) { return x.username === username; })[0];
    if (existing) {
      if (existing.username === admin.username && (role !== 'admin' || p.active === false)) {
        fail_('You cannot remove your own admin access.');
      }
      sh.getRange(existing.row, 2, 1, 2).setValues([[text_(p.name) || existing.name, role]]);
      sh.getRange(existing.row, 5).setValue(p.active !== false);
      audit_(admin.username, 'updateUser', { username: username, role: role, active: p.active !== false });
    } else {
      validPassword_(p.password);
      sh.appendRow([username, text_(p.name) || username, role, hashPassword_(String(p.password)), true, new Date()]);
      audit_(admin.username, 'addUser', { username: username, role: role });
    }
    return { users: readUsers_().map(publicUser_) };
  });
}

function apiResetPassword_(admin, p) {
  return withLock_(function () {
    var u = readUsers_().filter(function (x) { return x.username === str_(p.username).toLowerCase(); })[0];
    if (!u) fail_('User not found.');
    validPassword_(p.password);
    sheet_(APP.USERS).getRange(u.row, 4).setValue(hashPassword_(String(p.password)));
    audit_(admin.username, 'resetPassword', { username: u.username });
    return { done: true };
  });
}

/* ============================== catalog ============================== */

function categorySheets_() {
  return ss_().getSheets().filter(function (sh) {
    var n = sh.getName();
    if (SYSTEM_SHEETS.indexOf(n) >= 0) return false;
    var h = sh.getRange(1, 1, 1, 2).getValues()[0];
    return str_(h[0]) === APP.ITEM_HEADERS[0] && str_(h[1]) === APP.ITEM_HEADERS[1];
  });
}

/** Reads one category tab. Items are rows with a name in A plus something in B or C (stock / formula). */
function readCategory_(sh) {
  var last = sh.getLastRow();
  var out = { name: sh.getName(), items: [], sections: [], lastItemRow: 1 };
  if (last < 2) return out;
  var vals = sh.getRange(1, 1, last, 7).getValues();
  var section = '';
  for (var i = 1; i < vals.length; i++) {
    var a = vals[i][0], b = vals[i][1], c = vals[i][2];
    if (isFormulaText_(a)) continue;
    var name = str_(a);
    if (!name) continue;
    var hasStockCols = !(b === '' || b === null) || !(c === '' || c === null);
    if (!hasStockCols) {
      section = name;
      out.sections.push({ name: name, row: i + 1 });
      continue;
    }
    out.items.push({ name: name, category: out.name, section: section, row: i + 1, initial: num_(b),
      unit: str_(vals[i][5]) || APP.DEFAULT_UNIT,
      reorderAt: vals[i][6] === '' || vals[i][6] === null ? APP.DEFAULT_REORDER : num_(vals[i][6]) });
    out.lastItemRow = i + 1;
  }
  return out;
}

function readLog_() {
  var sh = sheet_(APP.LOG);
  var last = sh.getLastRow();
  if (last < 2) return [];
  return sh.getRange(2, 1, last - 1, APP.LOG_HEADERS.length).getValues().map(function (r, i) {
    return {
      row: i + 2, date: iso_(r[0]), item: str_(r[1]), type: str_(r[2]), qty: num_(r[3]),
      by: str_(r[4]), notes: str_(r[5]), billNo: str_(r[6]), billDate: iso_(r[7]),
      from: str_(r[8]), to: str_(r[9]), file: str_(r[10]), id: str_(r[11]), recordedAt: iso_(r[12])
    };
  }).filter(function (x) { return x.item; });
}

function buildCatalog_() {
  var log = readLog_();
  var totals = {};
  log.forEach(function (e) {
    var t = totals[e.item] || (totals[e.item] = { inQ: 0, outQ: 0 });
    var ty = e.type.toLowerCase();
    if (ty === 'in') t.inQ += e.qty; else if (ty === 'out') t.outQ += e.qty;
  });
  var categories = [], items = [];
  categorySheets_().forEach(function (sh) {
    var c = readCategory_(sh);
    categories.push({ name: c.name, sections: c.sections.map(function (s) { return s.name; }) });
    c.items.forEach(function (it) {
      var t = totals[it.name] || { inQ: 0, outQ: 0 };
      it.totalIn = round_(t.inQ); it.totalOut = round_(t.outQ);
      it.current = round_(it.initial + t.inQ - t.outQ);
      it.low = it.current <= it.reorderAt;
      items.push(it);
    });
  });
  return { categories: categories, items: items };
}

function apiCatalog_() {
  var c = buildCatalog_();
  c.requireApproval = requireApproval_();
  return c;
}

/** When on (default), Stock IN/OUT entered by staff waits in Pending Requests until an admin approves it. */
function requireApproval_() { return prop_('REQUIRE_APPROVAL', 'yes') !== 'no'; }

function apiSaveSettings_(admin, p) {
  if (p.requireApproval !== undefined) {
    props_().setProperty('REQUIRE_APPROVAL', p.requireApproval ? 'yes' : 'no');
    audit_(admin.username, 'saveSettings', { requireApproval: !!p.requireApproval });
  }
  return { requireApproval: requireApproval_() };
}

function findItem_(catalog, name) {
  var key = normKey_(name);
  return catalog.items.filter(function (it) { return normKey_(it.name) === key; })[0] || null;
}

function apiHistory_(user, p) {
  var log = readLog_();
  if (p.item) log = log.filter(function (e) { return e.item === p.item; });
  if (p.mine) log = log.filter(function (e) { return e.by === user.name; });
  if (p.billNo) log = log.filter(function (e) { return normKey_(e.billNo) === normKey_(p.billNo); });
  // Date range on the movement date (YYYY-MM-DD strings compare correctly).
  if (p.dateFrom) log = log.filter(function (e) { return e.date && e.date >= p.dateFrom; });
  if (p.dateTo) log = log.filter(function (e) { return e.date && e.date <= p.dateTo; });
  if (p.type === 'In' || p.type === 'Out') log = log.filter(function (e) { return e.type === p.type; });
  if (p.asc) {
    log.sort(function (a, b) { return a.date < b.date ? -1 : a.date > b.date ? 1 : a.row - b.row; });
  } else {
    log.reverse();
  }
  var limit = Math.min(Number(p.limit) || 100, 5000);
  return { entries: log.slice(0, limit), total: log.length };
}

/* ============================== AI bill reading ============================== */

var BILL_SCHEMA = {
  type: 'object',
  additionalProperties: false,
  required: ['document_type', 'bill_no', 'bill_date', 'seller_name', 'buyer_name', 'consignee_name',
    'lines', 'reader_notes'],
  properties: {
    document_type: { type: 'string', description: 'e.g. Tax Invoice, Cash Memo, Delivery Challan' },
    bill_no: { type: 'string', description: 'Invoice / bill / challan number exactly as printed, "" if not found' },
    bill_date: { type: 'string', description: 'Bill date as YYYY-MM-DD, "" if not found' },
    seller_name: { type: 'string', description: 'Company that issued the bill (supplier)' },
    buyer_name: { type: 'string', description: 'Billed-to party' },
    consignee_name: { type: 'string', description: 'Ship-to / consignee party, "" if same as buyer or absent' },
    lines: {
      type: 'array',
      items: {
        type: 'object',
        additionalProperties: false,
        required: ['description', 'quantity_as_printed', 'catalog_match', 'match_confidence', 'quantity', 'unit'],
        properties: {
          description: { type: 'string', description: 'Product name with brand and pack size, as printed on the line' },
          quantity_as_printed: { type: 'string', description: 'Quantity as printed with its unit and pack size, e.g. "4 bag x 25 kg"' },
          catalog_match: { type: 'string', description: 'Exact item name copied from the catalog list, or "" if no catalog item matches' },
          match_confidence: { type: 'string', enum: ['high', 'medium', 'low', 'none'] },
          quantity: { type: 'number', description: 'Quantity converted to the catalog unit of the matched item; the printed number if there is no match' },
          unit: { type: 'string', description: 'Unit that quantity is given in, e.g. kg, litre, pack, pcs' }
        }
      }
    },
    reader_notes: { type: 'string', description: 'Short note on anything unclear or unreadable; "" if all clear' }
  }
};

var BILL_SYSTEM_PROMPT = [
  'You read photographed or scanned bills (tax invoices, cash memos, delivery challans) for an Indian kirana (grocery) store.',
  'Bills may be printed or handwritten, in English, Hindi or another Indian language, and photos may be rotated, skewed or faint.',
  'Report exactly what is written. Never invent values: use "" for text you cannot find and say so in reader_notes.',
  'The CATALOG lists generic products with the unit the store counts them in. Bills usually name a brand and pack size, so match',
  'each line to the generic product (a branded 10 kg atta bag is "Wheat Atta") and copy the catalog name exactly, without the unit.',
  'Give "high" only when the product is clearly the same kind of thing, "medium"/"low" when unsure, "" and "none" when absent.',
  'Convert quantity to the catalog unit using the printed pack size: 4 bags of 25 kg is 100 for an item counted in kg, and 2 cartons',
  'of 48 packs is 96 for an item counted in packs. If the pack size is not printed, give the printed number, set confidence to "low"',
  'and mention it in reader_notes. Ignore freight, discount, tax, round-off and other non-product lines.'
].join(' ');

/** Which AI services to try, in order. AI_PROVIDER: "gemini" (default) or "claude"; the other one is the backup. */
function aiProviders_() {
  var order = prop_('AI_PROVIDER', 'gemini').toLowerCase() === 'claude' ? ['claude', 'gemini'] : ['gemini', 'claude'];
  return order.filter(function (p) {
    return !!props_().getProperty(p === 'gemini' ? 'GEMINI_API_KEY' : 'ANTHROPIC_API_KEY');
  });
}

function apiExtractBill_(user, p) {
  var providers = aiProviders_();
  if (!providers.length) fail_('AI is not set up yet: the owner must add GEMINI_API_KEY (or ANTHROPIC_API_KEY) in Script Properties.');
  var file = p.file || {};
  if (!file.base64 || !file.mimeType) fail_('No bill file received.');
  var mime = String(file.mimeType).toLowerCase();
  if (mime !== 'application/pdf' && !/^image\/(jpeg|png|webp|gif)$/.test(mime)) fail_('Please upload a photo (JPG/PNG) or a PDF.');

  var catalog = buildCatalog_();
  var byCat = {};
  catalog.items.forEach(function (it) { (byCat[it.category] = byCat[it.category] || []).push(it.name + ' [' + it.unit + ']'); });
  var catalogText = Object.keys(byCat).map(function (c) { return c + ': ' + byCat[c].join('; '); }).join('\n');
  var userText = 'CATALOG (category: item name [unit])\n' + catalogText + '\n\nExtract the bill details.';

  var out = null, model = '', errors = [];
  for (var i = 0; i < providers.length && !out; i++) {
    try {
      var r = providers[i] === 'gemini' ? callGemini_(mime, file.base64, userText) : callClaude_(mime, file.base64, userText);
      out = r.result; model = r.model;
    } catch (e) {
      errors.push((providers[i] === 'gemini' ? 'Gemini' : 'Claude') + ': ' + e.message);
    }
  }
  if (!out) fail_('Could not read the bill automatically (' + errors.join(' | ') + '). Please enter the details manually.');

  out = normalizeBill_(out);
  // Double-check every match against the real catalog so a bad name can never reach the sheet.
  out.lines = out.lines.map(function (l) {
    var hit = l.catalog_match ? findItem_(catalog, l.catalog_match) : null;
    if (!hit && l.description) hit = findItem_(catalog, l.description);
    l.catalog_match = hit ? hit.name : '';
    if (!hit) l.match_confidence = 'none';
    return l;
  });
  out.duplicates = out.bill_no ? apiHistory_(user, { billNo: out.bill_no, limit: 50 }).entries : [];
  out.model = model;
  out.fallbackNote = errors.length ? errors.join(' | ') : '';
  return out;
}

/** Fills in any field a model left out, so the app always gets the same shape. */
function normalizeBill_(o) {
  o = o || {};
  var s = function (v) { return v === null || v === undefined ? '' : String(v); };
  return {
    document_type: s(o.document_type), bill_no: s(o.bill_no), bill_date: s(o.bill_date),
    seller_name: s(o.seller_name), buyer_name: s(o.buyer_name), consignee_name: s(o.consignee_name),
    reader_notes: s(o.reader_notes),
    lines: (Array.isArray(o.lines) ? o.lines : []).map(function (l) {
      l = l || {};
      return {
        description: s(l.description), quantity_as_printed: s(l.quantity_as_printed), catalog_match: s(l.catalog_match),
        match_confidence: ['high', 'medium', 'low', 'none'].indexOf(l.match_confidence) >= 0 ? l.match_confidence : 'low',
        quantity: Number(l.quantity) || 0, unit: s(l.unit)
      };
    })
  };
}

function parseJsonText_(text) {
  var t = String(text || '').trim().replace(/^```(?:json)?\s*/i, '').replace(/```\s*$/, '');
  try { return JSON.parse(t); } catch (e) { fail_('unreadable answer'); }
}

/* ---- Google Gemini ---- */

/** Gemini takes an OpenAPI-style schema: upper-case types, no additionalProperties. */
function toGeminiSchema_(s) {
  if (Array.isArray(s)) return s.map(toGeminiSchema_);
  if (!s || typeof s !== 'object') return s;
  var o = {};
  Object.keys(s).forEach(function (k) {
    if (k === 'additionalProperties') return;
    if (k === 'type') o.type = String(s.type).toUpperCase();
    else if (k === 'properties') {
      o.properties = {};
      Object.keys(s.properties).forEach(function (pk) { o.properties[pk] = toGeminiSchema_(s.properties[pk]); });
    } else if (k === 'items') o.items = toGeminiSchema_(s.items);
    else o[k] = s[k];
  });
  return o;
}

/** GEMINI_MODEL may list several models, comma-separated; each is tried in turn (busy / out of quota -> next). */
// testGeminiKey saves the models that actually work for your key into GEMINI_MODEL; this list is only the starting point.
var GEMINI_DEFAULT_MODELS = 'gemini-3.8-flash,gemini-3.7-flash,gemini-3.6-flash,gemini-3.5-flash,gemini-flash-latest,' +
  'gemini-3.5-flash-lite,gemini-3.1-flash-lite,gemini-flash-lite-latest';

function geminiModels_() {
  return prop_('GEMINI_MODEL', GEMINI_DEFAULT_MODELS).split(',')
    .map(function (m) { return m.trim(); }).filter(function (m) { return m; });
}

function callGemini_(mime, base64, userText) {
  var key = props_().getProperty('GEMINI_API_KEY');
  var send = function (model, withSchema) {
    var body = {
      systemInstruction: { parts: [{ text: BILL_SYSTEM_PROMPT }] },
      contents: [{
        role: 'user',
        parts: [{ inlineData: { mimeType: mime, data: base64 } },
          { text: userText + (withSchema ? '' : '\n\nReply with only JSON matching this schema:\n' + JSON.stringify(BILL_SCHEMA)) }]
      }],
      generationConfig: { responseMimeType: 'application/json', maxOutputTokens: 16000 }
    };
    if (withSchema) body.generationConfig.responseSchema = toGeminiSchema_(BILL_SCHEMA);
    var res = UrlFetchApp.fetch('https://generativelanguage.googleapis.com/v1beta/models/' + encodeURIComponent(model) + ':generateContent', {
      method: 'post', contentType: 'application/json', headers: { 'x-goog-api-key': key },
      payload: JSON.stringify(body), muteHttpExceptions: true
    });
    var data;
    try { data = JSON.parse(res.getContentText()); } catch (e) { data = {}; }
    return { code: res.getResponseCode(), data: data };
  };

  var problems = [];
  var models = geminiModels_();
  for (var i = 0; i < models.length; i++) {
    var model = models[i];
    var r = send(model, true);
    if (r.code === 400) r = send(model, false); // some models reject response schemas; ask for JSON in the prompt instead
    if (r.code !== 200) {
      var msg = (r.data.error && r.data.error.message) || ('HTTP ' + r.code);
      if (r.code === 429) msg = 'free limit reached';
      else if (r.code === 503 || r.code === 500) msg = 'busy right now';
      else if (r.code === 404) msg = 'not available for this key';
      problems.push(model + ': ' + msg.slice(0, 120));
      continue; // try the next model
    }
    var cand = (r.data.candidates || [])[0];
    if (!cand) { problems.push(model + ': no answer (' + ((r.data.promptFeedback && r.data.promptFeedback.blockReason) || 'blocked') + ')'); continue; }
    if (cand.finishReason === 'MAX_TOKENS') fail_('bill too long to read in one go');
    var text = ((cand.content && cand.content.parts) || []).filter(function (pt) { return pt.text && !pt.thought; })
      .map(function (pt) { return pt.text; }).join('');
    try {
      return { result: parseJsonText_(text), model: r.data.modelVersion || model };
    } catch (e) {
      problems.push(model + ': unreadable answer');
    }
  }
  fail_(problems.join('; ') + '. Try again in a minute');
}

/* ---- Anthropic Claude (optional backup) ---- */

function callClaude_(mime, base64, userText) {
  var key = props_().getProperty('ANTHROPIC_API_KEY');
  var block = mime === 'application/pdf'
    ? { type: 'document', source: { type: 'base64', media_type: 'application/pdf', data: base64 } }
    : { type: 'image', source: { type: 'base64', media_type: mime, data: base64 } };
  var body = {
    model: prop_('CLAUDE_MODEL', 'claude-opus-5-5'),
    max_tokens: 8000,
    system: BILL_SYSTEM_PROMPT,
    output_config: {
      effort: prop_('CLAUDE_EFFORT', 'medium'),
      format: { type: 'json_schema', schema: BILL_SCHEMA }
    },
    messages: [{ role: 'user', content: [block, { type: 'text', text: userText }] }]
  };
  var headers = { 'x-api-key': key, 'anthropic-version': '2026-10-21' };
  if (prop_('CLAUDE_FALLBACKS', 'on') === 'on') {
    headers['anthropic-beta'] = 'server-side-fallback-2026-07-01';
    body.fallbacks = 'default';
  }
  var res = UrlFetchApp.fetch('https://api.anthropic.com/v1/messages', {
    method: 'post', contentType: 'application/json', headers: headers,
    payload: JSON.stringify(body), muteHttpExceptions: true
  });
  var code = res.getResponseCode();
  var data;
  try { data = JSON.parse(res.getContentText()); } catch (e) { data = {}; }
  if (code !== 200) fail_((data.error && data.error.message) || ('HTTP ' + code));
  if (data.stop_reason === 'refusal') fail_('declined to read this file');
  if (data.stop_reason === 'max_tokens') fail_('bill too long to read in one go');
  var text = (data.content || []).filter(function (b) { return b.type === 'text'; }).map(function (b) { return b.text; }).join('');
  return { result: parseJsonText_(text), model: data.model || body.model };
}

/* ============================== entries ============================== */

function saveBillFile_(file, label) {
  if (!file || !file.base64) return '';
  var folderId = props_().getProperty('BILLS_FOLDER_ID');
  var folder;
  try { folder = folderId ? DriveApp.getFolderById(folderId) : null; } catch (e) { folder = null; }
  if (!folder) {
    folder = DriveApp.createFolder('Kirana Stock - Bills');
    props_().setProperty('BILLS_FOLDER_ID', folder.getId());
  }
  var ext = file.mimeType === 'application/pdf' ? '.pdf' : (file.mimeType === 'image/png' ? '.png' : '.jpg');
  var name = (label || 'bill').replace(/[^\w\- ]+/g, '_').slice(0, 80) + ext;
  var blob = Utilities.newBlob(Utilities.base64Decode(file.base64), file.mimeType, name);
  return folder.createFile(blob).getUrl();
}

/**
 * params: { direction: 'In'|'Out', date, billNo, billDate, from, to, notes, file?, force?,
 *           lines: [{ item, qty, newItem?: {category, section, name} }] }
 * Lines for items not in the catalog become a Pending Request for an admin.
 */
function apiSubmitEntry_(user, p) {
  var dir = p.direction === 'Out' ? 'Out' : (p.direction === 'In' ? 'In' : '');
  if (!dir) fail_('Choose Stock In or Stock Out.');
  var lines = (p.lines || []).filter(function (l) { return str_(l.item) || l.newItem; });
  if (!lines.length) fail_('Add at least one item.');
  lines.forEach(function (l) {
    if (!(num_(l.qty) > 0)) fail_('Quantity must be more than 0 for ' + (l.item || 'each line') + '.');
  });

  return withLock_(function () {
    var catalog = buildCatalog_();
    if (p.billNo && !p.force) {
      var dup = readLog_().filter(function (e) { return normKey_(e.billNo) === normKey_(p.billNo) && e.type === dir; });
      if (dup.length) {
        var err = new Error('Bill ' + p.billNo + ' was already entered (' + dup.length + ' line(s), by ' + dup[0].by + ' on ' + dup[0].recordedAt + ').');
        err.code = 'duplicate';
        throw err;
      }
    }
    if (p.billNo && !p.force) {
      var waiting = readPending_().filter(function (r) {
        var e = r.payload.entry || {};
        return r.status === 'Pending' && e.direction === dir && normKey_(e.billNo) === normKey_(p.billNo);
      });
      if (waiting.length) {
        var err2 = new Error('Bill ' + p.billNo + ' was already sent for approval by ' + waiting[0].by + ' (' + waiting[0].at + ').');
        err2.code = 'duplicate';
        throw err2;
      }
    }
    var known = [], unknown = [];
    lines.forEach(function (l) {
      var hit = l.item ? findItem_(catalog, l.item) : null;
      if (hit && !l.newItem) known.push({ item: hit, qty: num_(l.qty) });
      else unknown.push({ name: str_(l.newItem ? l.newItem.name : l.item), qty: num_(l.qty), newItem: l.newItem || null, known: false });
    });
    // Staff entries wait for an admin when approval is switched on; admins' own entries save straight away.
    var needsApproval = user.role !== 'admin' && requireApproval_();
    if (needsApproval) {
      unknown = known.map(function (k) { return { name: k.item.name, unit: k.item.unit, qty: k.qty, known: true }; }).concat(unknown);
      known = [];
    }

    var fileUrl = saveBillFile_(p.file, [dir, p.billNo || 'no-bill', iso_(new Date())].join(' '));
    var date = date_(p.date) || new Date();
    var now = new Date();
    var base = {
      date: date, by: user.name, notes: text_(p.notes), billNo: text_(p.billNo), billDate: date_(p.billDate),
      from: text_(p.from), to: text_(p.to), file: fileUrl
    };
    var log = sheet_(APP.LOG);
    var written = known.map(function (k) {
      var id = newId_('E');
      log.appendRow([base.date, text_(k.item.name), dir, k.qty, base.by, base.notes, base.billNo, base.billDate, base.from, base.to, base.file, id, now]);
      var after = round_(k.item.current + (dir === 'In' ? k.qty : -k.qty));
      return { id: id, item: k.item.name, unit: k.item.unit, qty: k.qty, before: k.item.current, after: after, negative: after < 0 };
    });

    var pendingId = '';
    if (unknown.length) {
      pendingId = newId_('R');
      var payload = { entry: { direction: dir, date: iso_(date), billNo: str_(p.billNo), billDate: iso_(parseDate_(p.billDate)), from: str_(p.from), to: str_(p.to), notes: str_(p.notes), file: fileUrl }, lines: unknown };
      sheet_(APP.PENDING, APP.PENDING_HEADERS).appendRow([pendingId, now, user.name, needsApproval ? 'entry' : 'new-items', 'Pending', JSON.stringify(payload), '', '', '']);
    }
    return { written: written, pendingId: pendingId, pendingLines: unknown, file: fileUrl, needsApproval: needsApproval };
  });
}

function apiMyPending_(user) {
  return { requests: readPending_().filter(function (r) { return r.by === user.name; }).reverse().slice(0, 50) };
}

/* ============================== admin ============================== */

function readPending_() {
  var sh = sheet_(APP.PENDING, APP.PENDING_HEADERS);
  var last = sh.getLastRow();
  if (last < 2) return [];
  return sh.getRange(2, 1, last - 1, 9).getValues().map(function (r, i) {
    var payload = {};
    try { payload = JSON.parse(r[5]); } catch (e) { }
    return { row: i + 2, id: str_(r[0]), at: iso_(r[1]), by: str_(r[2]), kind: str_(r[3]), status: str_(r[4]), payload: payload, resolvedBy: str_(r[6]), note: str_(r[8]) };
  }).filter(function (r) { return r.id; });
}

function apiListPending_() {
  return { requests: readPending_().filter(function (r) { return r.status === 'Pending'; }) };
}

/**
 * params: { id, decision: 'approve'|'reject', note, lines: [{ action: 'record'|'map'|'add'|'skip', category, section, name, mapTo, initial, unit, reorderAt, qty }] }
 * approve: adds any new items to their category tabs, then writes the Daily Log rows.
 */
function apiResolvePending_(admin, p) {
  return withLock_(function () {
    var req = readPending_().filter(function (r) { return r.id === p.id; })[0];
    if (!req || req.status !== 'Pending') fail_('Request not found or already handled.');
    var sh = sheet_(APP.PENDING);
    var result = { added: [], written: [] };
    if (p.decision === 'approve') {
      var e = req.payload.entry || {};
      // Check every line before writing any, so a mistake in line 3 can't leave lines 1 and 2 half-approved.
      var before = buildCatalog_(), adding = {};
      (p.lines || []).forEach(function (l) {
        if (l.action === 'skip') return;
        if (!(num_(l.qty) > 0)) fail_('Quantity must be more than 0 for ' + l.name + '.');
        if (l.action === 'add') {
          var key = normKey_(l.name);
          if (findItem_(before, l.name) || adding[key]) fail_('"' + l.name + '" already exists. Record it against the existing item.');
          adding[key] = 1;
          checkNewItem_(l);
        } else if (!findItem_(before, l.action === 'record' ? l.name : l.mapTo)) {
          fail_('Item "' + (l.action === 'record' ? l.name : l.mapTo) + '" not found.');
        }
      });
      (p.lines || []).forEach(function (l) {
        var itemName = '';
        if (l.action === 'add') { itemName = addItemInternal_(admin, l); result.added.push(itemName); }
        else if (l.action === 'map' || l.action === 'record') {
          var want = l.action === 'record' ? l.name : l.mapTo;
          var hit = findItem_(buildCatalog_(), want);
          if (!hit) fail_('Item ' + want + ' not found.');
          itemName = hit.name;
        }
        if (!itemName || !(num_(l.qty) > 0)) return;
        var id = newId_('E');
        sheet_(APP.LOG).appendRow([date_(e.date) || new Date(), text_(itemName), e.direction, num_(l.qty), req.by, text_(e.notes) + (e.notes ? ' | ' : '') + 'approved by ' + admin.name,
          text_(e.billNo), date_(e.billDate), text_(e.from), text_(e.to), str_(e.file), id, new Date()]);
        result.written.push({ id: id, item: itemName, qty: num_(l.qty) });
      });
    }
    sh.getRange(req.row, 5, 1, 1).setValue(p.decision === 'approve' ? 'Approved' : 'Rejected');
    sh.getRange(req.row, 7, 1, 3).setValues([[admin.name, new Date(), text_(p.note)]]);
    audit_(admin.username, 'resolvePending', { id: req.id, decision: p.decision, result: result });
    return result;
  });
}

/** The eight cells of an item row, with the same formulas everywhere. */
function itemRow_(row, name, initial, unit, reorderAt) {
  return [name, initial].concat(itemFormulas_(row).slice(0, 3), [unit, reorderAt], itemFormulas_(row).slice(3));
}
function itemFormulas_(row) {
  var sum = function (type) { return '=SUMIFS(\'Daily Log\'!D:D, \'Daily Log\'!B:B, A' + row + ', \'Daily Log\'!C:C, "' + type + '")'; };
  return [sum('In'), sum('Out'), '=ROUND(B' + row + ' + C' + row + ' - D' + row + ', 3)',
    '=IF(E' + row + '<=0, "❌ Out of stock", IF(E' + row + '<=G' + row + ', "⚠️ Reorder soon", "✅ Good"))'];
}

function amount_(v, label, d) {
  if (v === undefined || v === null || v === '') return d;
  var n = Number(v);
  if (!isFinite(n) || n < 0) fail_(label + ' must be 0 or more.');
  return round_(n);
}

/** it: { category, section, name, initial, unit, reorderAt }. Returns the cleaned values or throws. */
function checkNewItem_(it) {
  var name = str_(it.name);
  if (!name) fail_('Item name is required.');
  // SUMIFS treats these characters as operators or wildcards, which would break the totals.
  if (/^[=+\-@<>']/.test(name) || /[*?~]/.test(name)) fail_('Item name cannot start with = + - @ < > \' or contain * ? ~.');
  if (!categorySheets_().some(function (c) { return c.getName() === it.category; })) fail_('Category "' + it.category + '" not found.');
  return {
    name: name, category: it.category, section: it.section || '', unit: str_(it.unit) || APP.DEFAULT_UNIT,
    initial: amount_(it.initial, 'Initial stock', 0),
    reorderAt: amount_(it.reorderAt, 'Reorder level', APP.DEFAULT_REORDER)
  };
}

function addItemInternal_(admin, raw) {
  var it = checkNewItem_(raw), category = it.category, section = it.section, name = it.name;
  var catalog = buildCatalog_();
  var dupe = findItem_(catalog, name);
  if (dupe) fail_('"' + dupe.name + '" already exists in ' + dupe.category + '.');
  var sh = ss_().getSheetByName(category);
  var cat = readCategory_(sh);
  var row;
  if (section && cat.sections.length) {
    var sIdx = -1;
    cat.sections.forEach(function (s, i) { if (s.name === section) sIdx = i; });
    if (sIdx < 0) fail_('Section "' + section + '" not found in ' + category + '.');
    var inSection = cat.items.filter(function (it) { return it.section === section; });
    var afterRow = inSection.length ? inSection[inSection.length - 1].row : cat.sections[sIdx].row;
    row = afterRow + 1;
    // Shift only columns A:H down so the lookup panel on the right is untouched.
    var tail = Math.max(cat.lastItemRow - row + 1, 0);
    if (tail > 0) {
      sh.getRange(row, 1, 1, 8).insertCells(SpreadsheetApp.Dimension.ROWS);
    }
  } else {
    row = cat.lastItemRow + 1;
  }
  sh.getRange(row, 1, 1, 8).setValues([itemRow_(row, text_(name), it.initial, text_(it.unit), it.reorderAt)]);
  audit_(admin.username, 'addItem', it);
  return name;
}

function apiAddItem_(admin, p) {
  return withLock_(function () {
    return { name: addItemInternal_(admin, p) };
  });
}

/** Changes an item's opening stock, unit or reorder level. Item names stay fixed: past log rows refer to them. */
function apiEditItem_(admin, p) {
  return withLock_(function () {
    var it = findItem_(buildCatalog_(), p.item);
    if (!it) fail_('Item not found.');
    var after = {
      initial: amount_(p.initial, 'Initial stock', it.initial),
      unit: str_(p.unit) || it.unit,
      reorderAt: amount_(p.reorderAt, 'Reorder level', it.reorderAt)
    };
    var sh = ss_().getSheetByName(it.category);
    sh.getRange(it.row, 2).setValue(after.initial);
    sh.getRange(it.row, 6, 1, 2).setValues([[text_(after.unit), after.reorderAt]]);
    audit_(admin.username, 'editItem', { item: it.name, before: { initial: it.initial, unit: it.unit, reorderAt: it.reorderAt }, after: after, reason: str_(p.reason) });
    return { item: it.name, initial: after.initial, unit: after.unit, reorderAt: after.reorderAt };
  });
}

/** Physical count correction: writes an In/Out "Correction" row so the count matches, keeping full history. */
function apiAdjustStock_(admin, p) {
  return withLock_(function () {
    var it = findItem_(buildCatalog_(), p.item);
    if (!it) fail_('Item not found.');
    var target = amount_(p.actual, 'Actual count', null);
    if (target === null) fail_('Enter the actual count.');
    if (!str_(p.reason)) fail_('Please give a reason for the correction.');
    var delta = round_(target - it.current);
    if (delta === 0) return { item: it.name, current: it.current, changed: false };
    var id = newId_('C');
    sheet_(APP.LOG).appendRow([new Date(), text_(it.name), delta > 0 ? 'In' : 'Out', Math.abs(delta), admin.name,
      'STOCK CORRECTION: ' + str_(p.reason) + ' (was ' + it.current + ', counted ' + target + ')', '', '', '', '', '', id, new Date()]);
    audit_(admin.username, 'adjustStock', { item: it.name, from: it.current, to: target, reason: str_(p.reason), entry: id });
    return { item: it.name, current: target, changed: true, entryId: id };
  });
}

function findEntryRow_(id) {
  var e = readLog_().filter(function (x) { return x.id === id; })[0];
  if (!e) fail_('Entry not found (it may have been changed in the sheet).');
  return e;
}

function apiEditEntry_(admin, p) {
  return withLock_(function () {
    var e = findEntryRow_(p.id);
    var f = p.fields || {};
    var itemName = e.item;
    if (f.item !== undefined && f.item !== e.item) {
      var hit = findItem_(buildCatalog_(), f.item);
      if (!hit) fail_('Item ' + f.item + ' not found.');
      itemName = hit.name;
    }
    var type = f.type === undefined ? e.type : (f.type === 'Out' ? 'Out' : 'In');
    var qty = f.qty === undefined ? e.qty : num_(f.qty);
    if (!(qty > 0)) fail_('Quantity must be more than 0.');
    var row = [
      date_(f.date !== undefined ? f.date : e.date), text_(itemName), type, qty, text_(e.by),
      text_(f.notes !== undefined ? f.notes : e.notes),
      text_(f.billNo !== undefined ? f.billNo : e.billNo),
      date_(f.billDate !== undefined ? f.billDate : e.billDate),
      text_(f.from !== undefined ? f.from : e.from),
      text_(f.to !== undefined ? f.to : e.to)
    ];
    sheet_(APP.LOG).getRange(e.row, 1, 1, 10).setValues([row]);
    audit_(admin.username, 'editEntry', { id: e.id, before: e, after: f, reason: str_(p.reason) });
    return { id: e.id };
  });
}

function apiDeleteEntry_(admin, p) {
  return withLock_(function () {
    var e = findEntryRow_(p.id);
    if (!str_(p.reason)) fail_('Please give a reason for deleting.');
    sheet_(APP.LOG).deleteRow(e.row);
    audit_(admin.username, 'deleteEntry', { entry: e, reason: str_(p.reason) });
    return { id: e.id };
  });
}

function apiAudit_(p) {
  var sh = sheet_(APP.AUDIT, APP.AUDIT_HEADERS);
  var last = sh.getLastRow();
  if (last < 2) return { rows: [] };
  var n = Math.min(Number(p.limit) || 200, last - 1);
  var rows = sh.getRange(last - n + 1, 1, n, 4).getValues().map(function (r) {
    return { when: (r[0] && r[0].toISOString) ? r[0].toISOString() : str_(r[0]), who: str_(r[1]), action: str_(r[2]), details: str_(r[3]) };
  });
  return { rows: rows.reverse() };
}

/* ============================== one-time setup ============================== */

/**
 * Run from the Apps Script editor in a NEW, EMPTY Google Sheet. It:
 *  1. Creates the Daily Log.
 *  2. Creates one tab per category in Catalog.gs, with items, formulas and a history lookup panel.
 *  3. Creates the App Users / Pending Requests / Audit Trail tabs (protected).
 *  4. Creates the Drive folder for bill copies and the token secret.
 * Safe to run again: existing tabs keep their items and stock, and only their formulas are refreshed.
 */
function setupStockSheet() {
  var ss = ss_();

  // 1. Daily Log
  var log = sheet_(APP.LOG, APP.LOG_HEADERS);
  log.getRange(1, 1, 1, APP.LOG_HEADERS.length).setValues([APP.LOG_HEADERS]).setFontWeight('bold');
  log.getRange('A2:A').setNumberFormat('dd/mm/yy');
  log.getRange('H2:H').setNumberFormat('dd/mm/yy');
  log.getRange('M2:M').setNumberFormat('dd/mm/yy hh:mm');
  log.setFrozenRows(1);

  // 2. Category tabs
  CATALOG.forEach(function (c) { if (!ss.getSheetByName(c.category)) createCategory_(c); });
  categorySheets_().forEach(refreshCategory_);
  var blank = ss.getSheetByName('Sheet1');
  if (blank && blank.getLastRow() === 0) ss.deleteSheet(blank);

  // 3. System tabs
  [[APP.USERS, APP.USER_HEADERS], [APP.PENDING, APP.PENDING_HEADERS], [APP.AUDIT, APP.AUDIT_HEADERS]].forEach(function (d) {
    var sh = sheet_(d[0], d[1]);
    sh.getRange(1, 1, 1, d[1].length).setFontWeight('bold');
    sh.setFrozenRows(1);
    var prot = sh.protect().setDescription('Managed by the stock app');
    prot.removeEditors(prot.getEditors());
    if (prot.canDomainEdit()) prot.setDomainEdit(false);
    if (d[0] === APP.USERS) sh.hideSheet();
  });

  // 4. Drive folder + secret
  if (!props_().getProperty('BILLS_FOLDER_ID')) {
    props_().setProperty('BILLS_FOLDER_ID', DriveApp.createFolder('Kirana Stock - Bills').getId());
  }
  tokenSecret_();
  props_().setProperty('SETUP_DONE', 'yes');
  Logger.log('Setup complete. Next: set SETUP_CODE and GEMINI_API_KEY in Script Properties, run testGeminiKey, then Deploy > New deployment > Web app.');
}

function createCategory_(c) {
  var sh = sheet_(c.category, APP.ITEM_HEADERS);
  var rows = [];
  c.groups.forEach(function (g) {
    if (g.section) rows.push([g.section, '', '', '', '', '', '', '']);
    g.items.forEach(function (it) { rows.push(itemRow_(rows.length + 2, it[0], 0, it[1], it[2])); });
  });
  sh.getRange(2, 1, rows.length, 8).setValues(rows);
  sh.getRange(1, 1, 1, 8).setFontWeight('bold').setBackground('#e3f0e8');
  sh.setFrozenRows(1);
  sh.setColumnWidth(1, 220);
}

/** Rewrites the item formulas and the lookup panel (columns J:O) of one category tab. */
function refreshCategory_(sh) {
  var cat = readCategory_(sh);
  cat.sections.forEach(function (s) { sh.getRange(s.row, 1).setFontWeight('bold'); });
  cat.items.forEach(function (it) {
    var f = itemFormulas_(it.row);
    sh.getRange(it.row, 3, 1, 3).setFormulas([f.slice(0, 3)]);
    sh.getRange(it.row, 8).setFormula(f[3]);
  });
  sh.getRange('J1').setValue('🔍 ITEM HISTORY LOOKUP').setFontWeight('bold');
  sh.getRange('J3').setValue('Select item:');
  if (cat.items.length) {
    var pick = sh.getRange('K3');
    if (!str_(pick.getValue())) pick.setValue(cat.items[0].name);
    pick.setDataValidation(SpreadsheetApp.newDataValidation()
      .requireValueInRange(sh.getRange(2, 1, cat.lastItemRow - 1, 1), true).setAllowInvalid(true).build());
  }
  sh.getRange('J5:O5').setValues([['Date', 'Item Name', 'Type (In/Out)', 'Quantity', 'Handled By', 'Notes']]).setFontWeight('bold');
  sh.getRange('J6').setFormula('=IFERROR(FILTER(\'Daily Log\'!A2:F, \'Daily Log\'!B2:B = $K$3), "No entries yet")');
  sh.getRange('J6:J').setNumberFormat('dd/mm/yy');
}

/** Run from the editor: checks GEMINI_API_KEY, lists the Gemini models it can use, and tests the chosen one. */
function testGeminiKey() {
  var key = props_().getProperty('GEMINI_API_KEY');
  if (!key) throw new Error('Set GEMINI_API_KEY in Script Properties first.');
  var res = UrlFetchApp.fetch('https://generativelanguage.googleapis.com/v1beta/models?pageSize=200', {
    headers: { 'x-goog-api-key': key }, muteHttpExceptions: true
  });
  if (res.getResponseCode() !== 200) throw new Error('Key rejected: ' + res.getContentText().slice(0, 300));
  var models = (JSON.parse(res.getContentText()).models || []).filter(function (m) {
    return (m.supportedGenerationMethods || []).indexOf('generateContent') >= 0 && /gemini/i.test(m.name);
  }).map(function (m) { return m.name.replace('models/', ''); });
  Logger.log('Key OK. ' + models.length + ' Gemini models available to this key. Testing the Flash models…');

  // Flash / Flash-Lite text models only (skip speech, image, preview, robotics and paid Pro models).
  var candidates = models.filter(function (m) {
    return /flash/.test(m) && !/tts|image|transcribe|robotics|computer-use|omni|nano|banana|preview|customtools/.test(m);
  });
  var rank = function (m) {
    var v = (m.match(/gemini-(\d+(?:\.\d+)?)/) || [0, 0])[1];
    return (/lite/.test(m) ? 0 : 1000) + (/latest/.test(m) ? 1 : Number(v) * 10);
  };
  candidates.sort(function (a, b) { return rank(b) - rank(a); });

  var working = [], busy = [];
  candidates.forEach(function (model) {
    var t = UrlFetchApp.fetch('https://generativelanguage.googleapis.com/v1beta/models/' + encodeURIComponent(model) + ':generateContent', {
      method: 'post', contentType: 'application/json', headers: { 'x-goog-api-key': key }, muteHttpExceptions: true,
      payload: JSON.stringify({ contents: [{ role: 'user', parts: [{ text: 'Reply with the single word OK.' }] }] })
    });
    var c = t.getResponseCode();
    var verdict = c === 200 ? 'WORKING' : c === 429 ? 'free limit reached / not on free tier' : (c === 503 || c === 500) ? 'busy right now (temporary)' : c === 404 ? 'not available' : 'error';
    if (c === 200) working.push(model);
    if (c === 503 || c === 500) busy.push(model);
    Logger.log((c === 200 ? '✅ ' : '⚠️ ') + model + ': ' + verdict + ' (HTTP ' + c + ')');
  });

  if (working.length) {
    var list = working.concat(busy).join(',');
    props_().setProperty('GEMINI_MODEL', list);
    Logger.log('Saved GEMINI_MODEL = ' + list);
    Logger.log('Bill reading will work. The app tries these in order (busy ones last, in case they recover).');
  } else {
    Logger.log('No Flash model answered right now. Wait 10–15 minutes and run again.');
  }
}

/** Optional: run from the editor to check the AI key works (logs the model's reply). */
function testClaudeKey() {
  var key = props_().getProperty('ANTHROPIC_API_KEY');
  if (!key) throw new Error('Set ANTHROPIC_API_KEY in Script Properties first.');
  var res = UrlFetchApp.fetch('https://api.anthropic.com/v1/messages', {
    method: 'post', contentType: 'application/json', muteHttpExceptions: true,
    headers: { 'x-api-key': key, 'anthropic-version': '2026-10-21' },
    payload: JSON.stringify({ model: prop_('CLAUDE_MODEL', 'claude-opus-5-5'), max_tokens: 1000, output_config: { effort: 'low' }, messages: [{ role: 'user', content: 'Reply with the single word OK.' }] })
  });
  Logger.log(res.getResponseCode() + ' ' + res.getContentText().slice(0, 500));
}
