// End-to-end API tests: starts the local server on a spare port, then calls it like the app does.
const { spawn } = require('child_process');
const path = require('path');
const PORT = 8799;
const BASE = `http://localhost:${PORT}`;
const server = spawn(process.execPath, [path.join(__dirname, 'server.js')], { env: { ...process.env, PORT }, stdio: 'ignore' });
const done = (code) => { server.kill(); process.exit(code); };
async function ready() {
  for (let i = 0; i < 50; i++) { try { await fetch(BASE); return; } catch (e) { await new Promise((r) => setTimeout(r, 100)); } }
  throw new Error('server did not start');
}
let pass = 0, failN = 0;
const ok = (cond, msg) => { if (cond) { pass++; console.log('  ✓', msg); } else { failN++; console.log('  ✗', msg); } };
async function call(action, params = {}, token = '') {
  const r = await fetch(BASE + '/api', { method: 'POST', headers: { 'Content-Type': 'text/plain' }, body: JSON.stringify({ action, token, params }) });
  return r.json();
}
const sheet = async (name, rows = 20) => (await fetch(`${BASE}/debug/sheet?name=${encodeURIComponent(name)}&rows=${rows}`)).json();

(async () => {
  await ready();
  console.log('status / first admin');
  let r = await call('status');
  ok(r.ok && r.data.needsFirstAdmin && r.data.setupDone, 'needs first admin, setup done');
  r = await call('createFirstAdmin', { setupCode: 'wrong', username: 'boss', password: 'secret1', name: 'Boss' });
  ok(!r.ok, 'wrong setup code rejected');
  r = await call('createFirstAdmin', { setupCode: '1234', username: 'boss', password: 'secret1', name: 'Boss Admin' });
  ok(r.ok && r.data.user.role === 'admin', 'first admin created');
  const admin = r.data.token;
  r = await call('createFirstAdmin', { setupCode: '1234', username: 'boss2', password: 'secret1' });
  ok(!r.ok, 'second first-admin blocked');

  console.log('users');
  r = await call('saveUser', { username: 'ravi', name: 'Ravi Kumar', password: 'pass123', role: 'normal' }, admin);
  ok(r.ok && r.data.users.length === 2, 'staff user added');
  r = await call('login', { username: 'ravi', password: 'nope' });
  ok(!r.ok, 'bad password rejected');
  r = await call('login', { username: 'RAVI', password: 'pass123' });
  ok(r.ok && r.data.user.role === 'normal', 'staff login (case-insensitive username)');
  const staff = r.data.token;
  r = await call('catalog', {}, 'garbage.token');
  ok(!r.ok && r.code === 'auth', 'forged token rejected');

  console.log('catalog');
  r = await call('catalog', {}, staff);
  const cat = r.data;
  const find = async (n) => (await call('catalog', {}, admin)).data.items.find((i) => i.name === n);
  ok(r.ok && cat.items.length === 110 && cat.categories.length === 12, `${cat.items.length} items in ${cat.categories.length} categories`);
  ok(new Set(cat.items.map((i) => i.name.toUpperCase().replace(/[^A-Z0-9]/g, ''))).size === 110, 'every item name is unique');
  const st = cat.categories.find((c) => c.name === 'Staples');
  ok(st.sections.length === 2 && cat.items.find((i) => i.name === 'Rajma').section === 'DAL AND PULSES', 'Staples has 2 sections');
  const hing = cat.items.find((i) => i.name === 'Hing (Asafoetida)');
  ok(hing.unit === 'kg' && hing.reorderAt === 0.25 && hing.current === 0 && hing.low, 'unit and reorder level read from the sheet');
  ok((await sheet('Sheet1')) === null, 'empty Sheet1 removed by setup');

  console.log('permissions');
  for (const a of ['addItem', 'adjustStock', 'editItem', 'editEntry', 'deleteEntry', 'listUsers', 'saveUser', 'listPending', 'resolvePending', 'audit']) {
    r = await call(a, {}, staff);
    ok(!r.ok && r.code === 'forbidden', `staff blocked from ${a}`);
  }

  console.log('AI extract');
  const tinyJpeg = '/9j/4AAQSkZJRgABAQEASABIAAD/2wBDAP//////////////////////////////////////////////////////////////////////////////////////wAALCAABAAEBAREA/8QAFAABAAAAAAAAAAAAAAAAAAAAA//EABQQAQAAAAAAAAAAAAAAAAAAAAD/2gAIAQEAAD8AN//Z';
  r = await call('extractBill', { file: { base64: tinyJpeg, mimeType: 'image/jpeg', name: 'b.jpg' }, direction: 'Out' }, staff);
  ok(r.ok && r.data.bill_no === 'DEMO/0427', 'bill no extracted');
  ok(r.ok && r.data.lines[0].catalog_match === 'Wheat Atta' && r.data.lines[0].quantity === 50 && r.data.lines[2].catalog_match === '', 'matches verified against catalog, quantity in kg');
  ok(r.ok && r.data.model === 'gemini-flash-mock', 'Gemini used first (fenced JSON + thought parts handled)');
  let aiReq = await (await fetch(BASE + '/debug/ai-request')).json();
  const gb = aiReq.body;
  ok(aiReq.url.includes('/models/gemini-3.8-flash:generateContent') && gb.contents[0].parts[0].inlineData.mimeType === 'image/jpeg', 'Gemini request: first default model + image part');
  ok(gb.generationConfig.responseSchema.type === 'OBJECT' && !JSON.stringify(gb.generationConfig.responseSchema).includes('additionalProperties'), 'Gemini schema converted (OBJECT, no additionalProperties)');
  ok(gb.contents[0].parts[1].text.includes('Wheat Atta [kg]'), 'catalog and units sent in prompt');

  const setProp = (k, v) => fetch(`${BASE}/debug/prop?k=${k}&v=${v || ''}`);
  await setProp('MOCK_GEMINI', 'noschema');
  r = await call('extractBill', { file: { base64: tinyJpeg, mimeType: 'image/jpeg' } }, staff);
  ok(r.ok && r.data.model === 'gemini-flash-mock', 'Gemini retried without schema after a 400');
  await setProp('MOCK_GEMINI', 'busyfirst');
  r = await call('extractBill', { file: { base64: tinyJpeg, mimeType: 'image/jpeg' } }, staff);
  aiReq = await (await fetch(BASE + '/debug/ai-request')).json();
  ok(r.ok && r.data.model === 'gemini-flash-mock' && aiReq.url.includes('/models/gemini-3.7-flash:'), 'first Gemini model busy (503) -> next Gemini model used');
  await setProp('MOCK_GEMINI', 'quota');
  r = await call('extractBill', { file: { base64: tinyJpeg, mimeType: 'application/pdf' } }, staff);
  aiReq = await (await fetch(BASE + '/debug/ai-request')).json();
  ok(r.ok && r.data.model === 'claude-opus-5-5' && r.data.fallbackNote.includes('limit'), 'Gemini quota hit -> Claude backup used');
  ok(aiReq.body.output_config.format.type === 'json_schema' && aiReq.body.messages[0].content[0].type === 'document', 'Claude request shape (json_schema, PDF document block)');
  await setProp('ANTHROPIC_API_KEY', '');
  r = await call('extractBill', { file: { base64: tinyJpeg, mimeType: 'image/jpeg' } }, staff);
  ok(!r.ok && r.error.includes('enter the details manually'), 'Gemini quota + no Claude key -> clear manual-entry message');
  await setProp('MOCK_GEMINI', '');
  await setProp('GEMINI_API_KEY', '');
  r = await call('extractBill', { file: { base64: tinyJpeg, mimeType: 'image/jpeg' } }, staff);
  ok(!r.ok && r.error.includes('GEMINI_API_KEY'), 'no keys at all -> setup message');
  await setProp('GEMINI_API_KEY', 'mock-gemini');
  await setProp('MOCK_GEMINI', 'keytest');
  const kt = await (await fetch(BASE + '/debug/run?fn=testGeminiKey')).json();
  const saved = (kt.props.GEMINI_MODEL || '').split(',');
  ok(saved[0] === 'gemini-3.7-flash' && saved.includes('gemini-3.5-flash-lite') && !saved.includes('gemini-2.5-flash'), 'testGeminiKey saves working models, newest first, skips 404s');
  ok(saved.slice(-2).join() === 'gemini-3.8-flash,gemini-flash-latest' && !saved.some((m) => /tts|image|preview|pro/.test(m)), 'busy models kept at the end; tts/image/preview/pro excluded');
  await setProp('MOCK_GEMINI', '');
  r = await call('extractBill', { file: { base64: tinyJpeg, mimeType: 'image/jpeg' } }, staff);
  aiReq = await (await fetch(BASE + '/debug/ai-request')).json();
  ok(r.ok && aiReq.url.includes('/models/gemini-3.7-flash:'), 'bill reading uses the saved working model');
  await setProp('GEMINI_MODEL', '');
  r = await call('extractBill', { file: { base64: 'AAAA', mimeType: 'text/plain' } }, staff);
  ok(!r.ok, 'non image/pdf rejected');

  r = await call('catalog', {}, staff);
  ok(r.ok && r.data.requireApproval === true, 'approval for staff entries is ON by default');
  r = await call('saveSettings', { requireApproval: false }, staff);
  ok(!r.ok && r.code === 'forbidden', 'staff cannot change the approval setting');
  r = await call('saveSettings', { requireApproval: false }, admin);
  ok(r.ok && r.data.requireApproval === false, 'admin switched approval OFF (for the direct-entry tests below)');

  console.log('submit entries');
  r = await call('submitEntry', { direction: 'In', date: '2026-08-20', billNo: 'INV-001', from: 'Example Traders', lines: [{ item: 'wheat atta', qty: 20 }, { item: 'Sugar', qty: 5 }], file: { base64: tinyJpeg, mimeType: 'image/jpeg', name: 'x.jpg' } }, staff);
  ok(r.ok && r.data.written.length === 2 && r.data.written[0].item === 'Wheat Atta', 'IN saved, item name normalized to catalog spelling');
  ok(r.ok && r.data.file.startsWith('/uploads/'), 'bill copy stored');
  r = await call('submitEntry', { direction: 'In', billNo: 'inv 001', lines: [{ item: 'Sugar', qty: 1 }] }, staff);
  ok(!r.ok && r.code === 'duplicate', 'duplicate bill detected (normalized bill no)');
  r = await call('submitEntry', { direction: 'Out', date: '2026-08-29', to: 'Counter sales', lines: [{ item: 'Wheat Atta', qty: 7.5 }, { item: 'Quinoa', qty: 2 }] }, staff);
  ok(r.ok && r.data.written[0].after === 12.5 && r.data.written[0].unit === 'kg', 'OUT saved with a fraction, 20 - 7.5 = 12.5 kg');
  ok(r.ok && r.data.pendingId && r.data.pendingLines[0].name === 'Quinoa', 'unknown item became pending request');
  r = await call('submitEntry', { direction: 'Out', lines: [{ item: 'Sugar', qty: 0 }] }, staff);
  ok(!r.ok, 'zero qty rejected');
  await call('submitEntry', { direction: 'In', date: '2026-07-01', lines: [{ item: 'Jeera (Cumin)', qty: 0.1 }, { item: 'Jeera (Cumin)', qty: 0.2 }] }, staff);
  ok((await find('Jeera (Cumin)')).current === 0.3, '0.1 + 0.2 kg shows as 0.3');

  console.log('log report by date');
  r = await call('history', { dateFrom: '2026-08-25', dateTo: '2026-08-31', asc: true, limit: 5000 }, staff);
  ok(r.ok && r.data.entries.length === 1 && r.data.entries[0].type === 'Out' && r.data.entries[0].date === '2026-08-29', 'date range 25–31 Aug returns only the 29 Aug OUT row');
  r = await call('history', { dateFrom: '2026-08-01', dateTo: '2026-08-31', type: 'In', asc: true }, staff);
  ok(r.ok && r.data.entries.length === 2 && r.data.entries.every((e) => e.type === 'In'), 'type filter: only IN rows');
  r = await call('history', { dateFrom: '2026-08-01', dateTo: '2026-08-31', asc: true }, staff);
  ok(r.ok && r.data.entries[0].date <= r.data.entries[r.data.entries.length - 1].date, 'oldest-first ordering for reports');
  r = await call('history', { dateFrom: '2026-09-01', dateTo: '2026-09-30' }, staff);
  ok(r.ok && r.data.entries.length === 0, 'empty period returns nothing');

  let log = await sheet('Daily Log', 6);
  ok(log[0][6] === 'Bill No' && log[0][11] === 'Entry ID', 'Daily Log headers extended');
  ok(log[1][1] === 'Wheat Atta' && log[1][2] === 'In' && log[1][3] === 20 && log[1][4] === 'Ravi Kumar', 'Daily Log row written correctly');

  console.log('admin: pending approval');
  r = await call('listPending', {}, admin);
  ok(r.ok && r.data.requests.length === 1, 'admin sees 1 pending request');
  const reqId = r.data.requests[0].id;
  const logRows = (await call('history', {}, admin)).data.total;
  r = await call('resolvePending', { id: reqId, decision: 'approve', lines: [{ action: 'map', name: 'Quinoa', mapTo: 'Sugar', qty: 1 }, { action: 'map', name: 'x', mapTo: 'No such item', qty: 1 }] }, admin);
  ok(!r.ok && (await call('history', {}, admin)).data.total === logRows, 'one bad line: nothing written at all');
  r = await call('resolvePending', { id: reqId, decision: 'approve', lines: [{ action: 'add', category: 'Pooja Items', section: '', name: 'Quinoa', initial: '0', unit: 'kg', reorderAt: '2', qty: '2' }] }, admin);
  ok(r.ok && r.data.added[0] === 'Quinoa' && r.data.written.length === 1, 'approved: item added + log row written');
  const newIt = await find('Quinoa');
  ok(newIt && newIt.category === 'Pooja Items' && newIt.current === -2 && newIt.unit === 'kg' && newIt.reorderAt === 2, 'new item in the chosen tab with unit and reorder level');
  const tab = await sheet('Pooja Items', 6);
  ok(tab[4][0] === 'Quinoa' && String(tab[4][2]).includes('A5') && String(tab[4][7]).includes('E5<=G5'), 'its formulas refer to its own row');
  r = await call('resolvePending', { id: reqId, decision: 'approve', lines: [] }, admin);
  ok(!r.ok, 'cannot resolve twice');

  console.log('admin: add item into a section');
  const before = await find('Rajma');
  r = await call('addItem', { category: 'Staples', section: 'ATTA, RICE AND GRAINS', name: 'Brown Rice', initial: 3, unit: 'kg', reorderAt: 4 }, admin);
  ok(r.ok, 'added Brown Rice');
  const added = await find('Brown Rice'), after = await find('Rajma');
  ok(added.section === 'ATTA, RICE AND GRAINS' && added.current === 3 && added.low, 'sits in its section, 3 kg, low (reorder at 4)');
  ok(after.row === before.row + 1 && after.section === 'DAL AND PULSES' && after.reorderAt === before.reorderAt && after.unit === 'kg', 'rows below shifted down whole, sections intact');
  r = await call('addItem', { category: 'Beverages', name: 'sugar' }, admin);
  ok(!r.ok, 'duplicate item name rejected');
  r = await call('addItem', { category: 'Beverages', name: '=IMPORTXML("x")' }, admin);
  ok(!r.ok, 'formula as item name rejected');
  r = await call('addItem', { category: 'App Users', name: 'Test' }, admin);
  ok(!r.ok, 'cannot add items to a system tab');

  console.log('admin: corrections');
  r = await call('adjustStock', { item: 'Wheat Atta', actual: 10.25, reason: 'Physical count' }, admin);
  ok(r.ok && r.data.current === 10.25 && r.data.changed, 'stock corrected 12.5 -> 10.25 via correction entry');
  r = await call('adjustStock', { item: 'Wheat Atta', actual: 9 }, admin);
  ok(!r.ok, 'correction without reason rejected');
  r = await call('editItem', { item: 'Sugar', initial: 4, unit: 'kg', reorderAt: 9, reason: 'opening count' }, admin);
  ok(r.ok, 'item edited');
  const sugar = await find('Sugar');
  ok(sugar.current === 9 && sugar.reorderAt === 9 && sugar.low, 'Sugar = 4 initial + 5 in, reorder level 9');
  r = await call('editItem', { item: 'Sugar', initial: -1 }, admin);
  ok(!r.ok, 'negative initial stock rejected');
  r = await call('history', { item: 'Wheat Atta' }, admin);
  const outRow = r.data.entries.find((e) => e.type === 'Out' && e.qty === 7.5);
  r = await call('editEntry', { id: outRow.id, fields: { qty: 6 }, reason: 'typo' }, admin);
  ok(r.ok, 'entry edited');
  ok((await find('Wheat Atta')).current === 11.75, 'after edit: 20 - 6 - 2.25 (correction) = 11.75');
  r = await call('deleteEntry', { id: outRow.id, reason: 'wrong bill' }, admin);
  ok(r.ok, 'entry deleted');
  r = await call('audit', {}, admin);
  ok(r.ok && r.data.rows.length >= 6, `audit trail has ${r.data.rows.length} rows`);

  console.log('approval ON: staff entries wait for admin');
  await call('saveSettings', { requireApproval: true }, admin);
  const stockBefore = (await call('catalog', {}, admin)).data.items.find((i) => i.name === 'Mustard Oil').current;
  r = await call('submitEntry', { direction: 'In', date: '2026-07-10', billNo: 'EX/2041', from: 'Example Traders', notes: '=1+1', lines: [{ item: 'Mustard Oil', qty: 8 }, { item: 'Ghee', qty: 25 }] }, staff);
  ok(r.ok && r.data.needsApproval && r.data.written.length === 0 && r.data.pendingLines.length === 2 && r.data.pendingLines.every((l) => l.known), 'staff IN went to approval, nothing written yet');
  r = await call('catalog', {}, admin);
  ok(r.data.items.find((i) => i.name === 'Mustard Oil').current === stockBefore, 'stock unchanged before approval');
  r = await call('submitEntry', { direction: 'In', billNo: 'ex 2041', lines: [{ item: 'Mustard Oil', qty: 8 }] }, staff);
  ok(!r.ok && r.code === 'duplicate' && r.error.includes('approval'), 'same bill already waiting for approval -> duplicate warning');
  r = await call('listPending', {}, admin);
  const pend = r.data.requests.find((q) => q.payload.entry.billNo === 'EX/2041');
  ok(pend && pend.kind === 'entry', 'request shows up for admin (kind = entry)');
  r = await call('resolvePending', { id: pend.id, decision: 'approve', lines: [{ action: 'record', name: 'Mustard Oil', qty: 7 }, { action: 'skip', name: 'Ghee', qty: 25 }] }, admin);
  ok(r.ok && r.data.written.length === 1 && r.data.written[0].qty === 7, 'admin approved with corrected qty 7 and skipped a line');
  r = await call('history', { item: 'Mustard Oil' }, admin);
  ok(r.data.entries[0].by === 'Ravi Kumar' && r.data.entries[0].date === '2026-07-10' && r.data.entries[0].notes.includes('approved by'), 'log row: handled by staff, form date kept, "approved by" noted');
  r = await call('catalog', {}, admin);
  ok(r.data.items.find((i) => i.name === 'Mustard Oil').current === stockBefore + 7, 'stock updated only after approval');
  r = await call('submitEntry', { direction: 'Out', lines: [{ item: 'Mustard Oil', qty: 1 }] }, admin);
  ok(r.ok && !r.data.needsApproval && r.data.written.length === 1, 'admin entries still save directly');

  console.log('text safety');
  log = await sheet('Daily Log', 60);
  ok(log.some((row) => row[5].startsWith('=1+1 | approved by')), 'a note starting with "=" is kept as text');
  r = await fetch(BASE + '/%2e%2e/backend/Code.gs');
  ok(r.status === 404, 'dev server only serves the frontend folder');

  console.log('running setup again keeps the data');
  const snap = JSON.stringify((await call('catalog', {}, admin)).data.items);
  await fetch(BASE + '/debug/run?fn=setupStockSheet');
  ok(JSON.stringify((await call('catalog', {}, admin)).data.items) === snap, 'items, stock, units and reorder levels unchanged');
  ok(String((await sheet('Beverages', 6))[5][9]).includes('FILTER('), 'lookup panel in place');

  console.log(`\n${pass} passed, ${failN} failed`);
  done(failN ? 1 : 0);
})().catch((e) => { console.error(e); done(1); });
