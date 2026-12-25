/* Kirana Stock: client app (plain JS, no build step). */
(function () {
  'use strict';

  const CFG = window.APP_CONFIG || { API_URL: '/api' };
  const $ = (sel, root = document) => root.querySelector(sel);
  const $$ = (sel, root = document) => Array.from(root.querySelectorAll(sel));
  const view = $('#view');

  const state = {
    token: localStorage.getItem('ks_token') || '',
    user: JSON.parse(localStorage.getItem('ks_user') || 'null'),
    catalog: null,
    draft: null,          // bill entry in progress
    stockFilter: { q: '', cat: '' }
  };

  /* ---------------- utilities ---------------- */

  const esc = (v) => String(v == null ? '' : v).replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
  const today = () => { const d = new Date(); d.setMinutes(d.getMinutes() - d.getTimezoneOffset()); return d.toISOString().slice(0, 10); };
  const fmtDate = (iso) => { if (!iso) return ''; const m = String(iso).match(/^(\d{4})-(\d{2})-(\d{2})/); return m ? `${m[3]}/${m[2]}/${m[1].slice(2)}` : iso; };
  const norm = (s) => String(s || '').toUpperCase().replace(/[\s\-_.\/]/g, '');
  const qtyU = (q, unit) => `${esc(q)}${unit ? ' <span class="unit">' + esc(unit) + '</span>' : ''}`;
  const sum3 = (n) => Math.round(n * 1000) / 1000;
  const unitOf = (name) => { const it = findItem(name); return it ? it.unit : ''; };
  const UNITS = ['kg', 'litre', 'pack', 'pcs', 'bottle', 'dozen', 'box'];
  const unitList = `<datalist id="unitList">${UNITS.map((u) => `<option value="${u}">`).join('')}</datalist>`;
  const isAdmin = () => state.user && state.user.role === 'admin';

  function toast(msg, bad) {
    const t = $('#toast');
    t.textContent = msg;
    t.className = 'toast' + (bad ? ' bad' : '');
    t.hidden = false;
    clearTimeout(toast._t);
    toast._t = setTimeout(() => { t.hidden = true; }, bad ? 6000 : 3000);
  }

  function modal(html, onMount) {
    const m = $('#modal');
    $('#modalBody').innerHTML = html;
    m.hidden = false;
    const close = () => { m.hidden = true; $('#modalBody').innerHTML = ''; };
    m.onclick = (e) => { if (e.target === m) close(); };
    $$('[data-close]', m).forEach((b) => b.addEventListener('click', close));
    if (onMount) onMount($('#modalBody'), close);
    return close;
  }

  function confirmBox(title, body, okLabel = 'Yes, continue', danger = false) {
    return new Promise((resolve) => {
      let done = false;
      modal(`<h3>${esc(title)}</h3><p class="muted">${body}</p>
        <div class="row" style="justify-content:flex-end;margin-top:14px">
          <button class="ghost" data-close>Cancel</button>
          <button class="${danger ? 'danger' : ''}" id="cbOk">${esc(okLabel)}</button></div>`,
      (root, close) => {
        $('#cbOk', root).onclick = () => { done = true; close(); resolve(true); };
        const m = $('#modal');
        const obs = new MutationObserver(() => { if (m.hidden) { obs.disconnect(); if (!done) resolve(false); } });
        obs.observe(m, { attributes: true });
      });
    });
  }

  async function api(action, params = {}) {
    if (/^PASTE/.test(CFG.API_URL)) throw new Error('The app is not connected yet: put your web app URL in config.js (see SETUP.md, step 6).');
    let res;
    try {
      res = await fetch(CFG.API_URL, {
        method: 'POST',
        headers: { 'Content-Type': 'text/plain;charset=utf-8' }, // avoids CORS preflight with Apps Script
        body: JSON.stringify({ action, token: state.token, params })
      });
    } catch (e) {
      throw new Error('No connection to the server. Check your internet and try again.');
    }
    let j;
    try { j = await res.json(); } catch (e) { throw new Error('Server sent an unexpected reply (HTTP ' + res.status + ').'); }
    if (!j.ok) {
      const err = new Error(j.error || 'Something went wrong');
      err.code = j.code;
      if (j.code === 'auth' && action !== 'login') { logout(true); }
      throw err;
    }
    return j.data;
  }

  async function loadCatalog(force) {
    if (!state.catalog || force) state.catalog = await api('catalog');
    return state.catalog;
  }

  function findItem(name) {
    if (!state.catalog || !name) return null;
    const k = norm(name);
    return state.catalog.items.find((it) => norm(it.name) === k) || null;
  }

  function loading(msg = 'Loading…') { view.innerHTML = `<div class="loadingBlock"><span class="spinner dark"></span><p>${esc(msg)}</p></div>`; }
  function errorView(e) { view.innerHTML = `<div class="notice bad">${esc(e.message || e)}</div><button class="secondary" onclick="location.reload()">Retry</button>`; }

  /* ---------------- auth & shell ---------------- */

  function saveSession(data) {
    state.token = data.token; state.user = data.user;
    localStorage.setItem('ks_token', data.token);
    localStorage.setItem('ks_user', JSON.stringify(data.user));
    markActive(true);
  }

  function logout(expired, msg) {
    state.token = ''; state.user = null; state.catalog = null; state.draft = null;
    localStorage.removeItem('ks_token'); localStorage.removeItem('ks_user'); localStorage.removeItem('ks_last');
    const m = $('#modal'); if (m && !m.hidden) { m.hidden = true; $('#modalBody').innerHTML = ''; }
    if (expired) toast(msg || 'Please sign in again.', true);
    location.hash = '#login';
    render();
  }

  /* ---- auto sign-out after a period without use (default 30 min) ---- */
  const IDLE_MS = (Number(CFG.IDLE_MINUTES) || 30) * 60 * 1000;
  function markActive(force) {
    if (!state.token) return;
    const now = Date.now();
    if (!force && now - (markActive._last || 0) < 10000) return; // write at most every 10 s
    markActive._last = now;
    localStorage.setItem('ks_last', String(now)); // shared by all open tabs/windows
  }
  function checkIdle() {
    if (!state.token) return false;
    const last = Number(localStorage.getItem('ks_last') || 0);
    if (!last) { markActive(true); return false; }
    if (Date.now() - last >= IDLE_MS) {
      logout(true, `Signed out after ${Math.round(IDLE_MS / 60000)} minutes without use. Please sign in again.`);
      return true;
    }
    return false;
  }
  ['pointerdown', 'keydown', 'touchstart', 'scroll', 'wheel', 'mousemove'].forEach((ev) =>
    window.addEventListener(ev, () => { if (!checkIdle()) markActive(false); }, { passive: true, capture: true }));
  document.addEventListener('visibilitychange', () => { if (!document.hidden) checkIdle(); });
  window.addEventListener('focus', checkIdle);
  setInterval(checkIdle, 20000);
  // Signing out in one tab signs out the others too.
  window.addEventListener('storage', (e) => { if (e.key === 'ks_token' && !e.newValue && state.token) logout(false); });

  function shell(on) {
    $('#topbar').hidden = !on;
    $('#tabs').hidden = !on;
    document.body.classList.toggle('noTabs', !on);
    if (on) {
      $('#userChip').textContent = state.user.name + (isAdmin() ? ' · Admin' : '');
      $('#adminTab').hidden = !isAdmin();
      const tab = (location.hash.slice(1).split('/')[0]) || 'home';
      $$('.tabs a').forEach((a) => a.classList.toggle('active', a.dataset.tab === tab || (tab === 'item' && a.dataset.tab === 'stock') || (tab === 'entry' && a.dataset.tab === 'home') || (tab === 'report' && a.dataset.tab === 'history')));
    }
  }

  $('#userChip').addEventListener('click', () => { location.hash = '#account'; });

  async function viewLogin() {
    shell(false);
    loading('Connecting…');
    let st = { needsFirstAdmin: false };
    try { st = await api('status'); } catch (e) { return errorView(e); }
    if (st.needsFirstAdmin) return viewFirstAdmin();
    view.innerHTML = `
      <form class="login card" id="loginForm" autocomplete="on">
        <img class="logo" src="icons/icon-192.png" alt="">
        <h1 class="center">${esc(CFG.APP_NAME || 'Kirana Stock')}</h1>
        <p class="muted center small">Sign in with the username your admin gave you.</p>
        <div class="field"><label for="lu">Username</label><input id="lu" name="username" autocomplete="username" autocapitalize="none" required></div>
        <div class="field"><label for="lp">Password</label><input id="lp" name="password" type="password" autocomplete="current-password" required></div>
        <button class="block" type="submit">Sign in</button>
      </form>`;
    $('#loginForm').onsubmit = async (e) => {
      e.preventDefault();
      const btn = $('button', e.target); btn.disabled = true; btn.innerHTML = '<span class="spinner"></span>';
      try {
        saveSession(await api('login', { username: $('#lu').value, password: $('#lp').value }));
        location.hash = '#home'; render();
      } catch (err) { toast(err.message, true); btn.disabled = false; btn.textContent = 'Sign in'; }
    };
  }

  function viewFirstAdmin() {
    view.innerHTML = `
      <form class="login card" id="faForm">
        <img class="logo" src="icons/icon-192.png" alt="">
        <h1 class="center">First-time setup</h1>
        <p class="muted small">No users exist yet. Create the first <b>admin</b> account. You need the setup code the sheet owner put in the Apps Script settings.</p>
        <div class="field"><label>Setup code</label><input id="fc" required autocomplete="off"></div>
        <div class="field"><label>Your name</label><input id="fn" required></div>
        <div class="field"><label>Username</label><input id="fu" required autocapitalize="none" autocomplete="username"></div>
        <div class="field"><label>Password (min 6)</label><input id="fp" type="password" required minlength="6" autocomplete="new-password"></div>
        <button class="block" type="submit">Create admin</button>
      </form>`;
    $('#faForm').onsubmit = async (e) => {
      e.preventDefault();
      try {
        saveSession(await api('createFirstAdmin', { setupCode: $('#fc').value, name: $('#fn').value, username: $('#fu').value, password: $('#fp').value }));
        toast('Admin created. Welcome!');
        location.hash = '#home'; render();
      } catch (err) { toast(err.message, true); }
    };
  }

  function viewAccount() {
    view.innerHTML = `
      <h1>My account</h1>
      <div class="card"><b>${esc(state.user.name)}</b> <span class="pill">${esc(state.user.username)}</span> <span class="pill ${isAdmin() ? 'warn' : ''}">${isAdmin() ? 'Admin' : 'Staff'}</span>
        <p class="muted small">${isAdmin() ? 'You can upload bills, correct stock, add items and manage users.' : 'You can upload bills for stock received (In) or sent out (Out). Admins handle corrections and new items.'}</p></div>
      <form class="card" id="pwForm"><h3>Change password</h3>
        <div class="field"><label>Current password</label><input type="password" id="op" required autocomplete="current-password"></div>
        <div class="field"><label>New password (min 6)</label><input type="password" id="np" required minlength="6" autocomplete="new-password"></div>
        <button type="submit" class="secondary">Update password</button></form>
      <div class="card"><h3>Install this app</h3><p class="small muted">
        <b>Android (Chrome):</b> menu ⋮ → <i>Add to Home screen / Install app</i>.<br>
        <b>iPhone (Safari):</b> Share ⬆ → <i>Add to Home Screen</i>.<br>
        <b>Windows (Edge/Chrome):</b> click the install icon in the address bar, or menu → <i>Apps → Install</i>.</p></div>
      <button class="danger block" id="logoutBtn">Sign out</button>`;
    $('#pwForm').onsubmit = async (e) => {
      e.preventDefault();
      try { await api('changePassword', { oldPassword: $('#op').value, newPassword: $('#np').value }); toast('Password updated'); e.target.reset(); }
      catch (err) { toast(err.message, true); }
    };
    $('#logoutBtn').onclick = () => logout(false);
  }

  /* ---------------- home ---------------- */

  async function viewHome() {
    loading();
    try {
      const [cat, mine, pend] = await Promise.all([loadCatalog(true), api('history', { mine: true, limit: 8 }), api('myPending')]);
      const low = cat.items.filter((i) => i.low).length;
      const open = pend.requests.filter((r) => r.status === 'Pending');
      let adminNote = '';
      if (isAdmin()) {
        const p = await api('listPending');
        if (p.requests.length) adminNote = `<a class="notice warn" style="display:block;text-decoration:none" href="#admin/requests">⚠ ${p.requests.length} request(s) waiting for your approval →</a>`;
      }
      view.innerHTML = `
        <h1>Hello, ${esc(state.user.name.split(' ')[0])}</h1>
        ${adminNote}
        <div class="bigActions">
          <a class="bigBtn in" href="#entry/In"><span class="arrow">⬇</span><b>Stock IN</b><span>Goods received: upload the bill</span></a>
          <a class="bigBtn out" href="#entry/Out"><span class="arrow">⬆</span><b>Stock OUT</b><span>Goods sold, returned or damaged</span></a>
        </div>
        <div class="card row spread">
          <div><b>${cat.items.length}</b> items in ${cat.categories.length} categories</div>
          <a href="#stock" class="pill ${low ? 'bad' : 'good'}" style="text-decoration:none">${low} to reorder</a>
        </div>
        ${open.length ? `<h2>My requests waiting for admin</h2><div class="card"><ul class="list">${open.map((r) => `<li><div class="grow"><b>${esc((r.payload.lines || []).map((l) => l.name).join(', '))}</b><div class="small muted">${esc(r.payload.entry ? r.payload.entry.direction : '')} · bill ${esc(r.payload.entry && r.payload.entry.billNo || '-')} · ${fmtDate(r.at)}</div></div><span class="pill warn">Pending</span></li>`).join('')}</ul></div>` : ''}
        <h2>My recent entries</h2>
        <div class="card">${mine.entries.length ? entryList(mine.entries) : '<p class="muted small">Nothing yet. Tap Stock IN or Stock OUT to record your first bill.</p>'}</div>`;
    } catch (e) { errorView(e); }
  }

  function entryList(entries, opts = {}) {
    return `<ul class="list">${entries.map((e) => `
      <li>
        <span class="pill ${e.type === 'In' ? 'in' : 'out'}">${esc(e.type)}</span>
        <div class="grow">
          <a href="#item/${encodeURIComponent(e.item)}" style="color:inherit"><b class="mono">${esc(e.item)}</b></a>
          <div class="small muted">${fmtDate(e.date)} · ${esc(e.by)}${e.billNo ? ' · Bill ' + esc(e.billNo) : ''}${e.file ? ` · <a href="${esc(e.file)}" target="_blank" rel="noopener">bill copy</a>` : ''}</div>
          ${e.notes ? `<div class="small muted">${esc(e.notes)}</div>` : ''}
        </div>
        <span class="qty">${e.type === 'In' ? '+' : '−'}${qtyU(e.qty, unitOf(e.item))}</span>
        ${opts.admin ? `<button class="ghost small" data-edit="${esc(e.id)}" aria-label="Edit entry">Edit</button>` : ''}
      </li>`).join('')}</ul>`;
  }

  /* ---------------- bill entry ---------------- */

  function viewEntry(dir) {
    if (dir !== 'In' && dir !== 'Out') { location.hash = '#home'; return; }
    if (!state.draft || state.draft.direction !== dir) state.draft = { direction: dir, step: 'upload' };
    const d = state.draft;
    if (d.step === 'form') return renderEntryForm();
    const cls = dir === 'In' ? 'in' : 'out';
    view.innerHTML = `
      <div class="row spread"><h1>${dir === 'In' ? 'Stock IN' : 'Stock OUT'}</h1><span class="pill ${cls}">${dir === 'In' ? 'Received' : 'Going out'}</span></div>
      <div class="card">
        <h3>Add the bill</h3>
        <p class="small muted">Take a clear photo of the whole bill (flat, good light) or choose a PDF. AI will read the bill no., date, party and items for you to check.${dir === 'Out' ? ' No bill, as with counter sales? Enter the items yourself below.' : ''}</p>
        <div class="dropzone" id="dz">
          ${d.previewUrl ? (d.file.mimeType === 'application/pdf' ? `<p>📄 <b>${esc(d.file.name)}</b></p>` : `<img class="preview" src="${d.previewUrl}" alt="Bill preview">`) : '<p class="muted">No bill selected</p>'}
          <div class="row wrap" style="justify-content:center;margin-top:12px">
            <label class="btn" style="color:#fff;margin:0">📷 Take photo<input type="file" accept="image/*" capture="environment" id="camIn" hidden></label>
            <label class="btn secondary" style="margin:0">📁 Choose file<input type="file" accept="image/*,application/pdf" id="fileIn" hidden></label>
          </div>
        </div>
      </div>
      <button class="block ${cls}" id="readBtn" ${d.file ? '' : 'disabled'}>✨ Read bill with AI</button>
      <p class="center"><button class="ghost" id="manualBtn">Enter details manually instead</button></p>`;
    const onPick = async (ev) => {
      const f = ev.target.files && ev.target.files[0];
      if (!f) return;
      try {
        d.file = await prepareFile(f);
        d.previewUrl = d.file.mimeType === 'application/pdf' ? 'pdf' : 'data:' + d.file.mimeType + ';base64,' + d.file.base64;
        viewEntry(dir);
      } catch (e) { toast(e.message, true); }
    };
    $('#camIn').onchange = onPick;
    $('#fileIn').onchange = onPick;
    $('#manualBtn').onclick = () => { startForm(null); };
    $('#readBtn').onclick = async () => {
      const btn = $('#readBtn');
      btn.disabled = true; btn.innerHTML = '<span class="spinner"></span> Reading bill… (10–40 s)';
      try {
        await loadCatalog();
        const out = await api('extractBill', { file: d.file, direction: dir });
        startForm(out);
      } catch (e) {
        toast(e.message, true);
        btn.disabled = false; btn.textContent = '✨ Read bill with AI';
      }
    };
  }

  /** Shrinks photos (max 2200 px, JPEG) so uploads are quick on mobile data; PDFs pass through. */
  async function prepareFile(file) {
    if (file.type === 'application/pdf') {
      if (file.size > 15 * 1024 * 1024) throw new Error('PDF is larger than 15 MB. Please upload a smaller file.');
      return { name: file.name, mimeType: 'application/pdf', base64: await toBase64(file) };
    }
    if (!file.type.startsWith('image/')) throw new Error('Please choose a photo or a PDF.');
    let bmp;
    try { bmp = await createImageBitmap(file, { imageOrientation: 'from-image' }); }
    catch (e) { bmp = await new Promise((res, rej) => { const i = new Image(); i.onload = () => res(i); i.onerror = () => rej(new Error('Could not open this image.')); i.src = URL.createObjectURL(file); }); }
    const max = 2200;
    const w = bmp.width, h = bmp.height;
    const s = Math.min(1, max / Math.max(w, h));
    const c = document.createElement('canvas');
    c.width = Math.round(w * s); c.height = Math.round(h * s);
    c.getContext('2d').drawImage(bmp, 0, 0, c.width, c.height);
    const dataUrl = c.toDataURL('image/jpeg', 0.85);
    return { name: (file.name || 'bill').replace(/\.\w+$/, '') + '.jpg', mimeType: 'image/jpeg', base64: dataUrl.split(',')[1] };
  }

  function toBase64(file) {
    return new Promise((res, rej) => {
      const r = new FileReader();
      r.onload = () => res(String(r.result).split(',')[1]);
      r.onerror = () => rej(new Error('Could not read file'));
      r.readAsDataURL(file);
    });
  }

  async function startForm(ai) {
    const d = state.draft;
    await loadCatalog();
    d.ai = ai;
    d.step = 'form';
    d.billNo = ai ? ai.bill_no : '';
    d.billDate = ai ? ai.bill_date : '';
    d.from = ai ? ai.seller_name : '';
    d.to = ai ? (ai.consignee_name || ai.buyer_name) : '';
    d.date = today();
    d.notes = '';
    d.lines = ai && ai.lines.length
      ? ai.lines.map((l) => ({ item: l.catalog_match || l.description || '', printed: [l.description, l.quantity_as_printed].filter(Boolean).join(' · '), conf: l.match_confidence, qty: l.quantity || '' }))
      : [{ item: '', qty: '' }];
    renderEntryForm();
  }

  function renderEntryForm() {
    const d = state.draft;
    const ai = d.ai;
    const cls = d.direction === 'In' ? 'in' : 'out';
    view.innerHTML = `
      <div class="row spread"><h1>${d.direction === 'In' ? 'Stock IN' : 'Stock OUT'}: check details</h1></div>
      ${ai ? `<div class="notice">✨ AI filled this in from the bill${ai.document_type ? ' (' + esc(ai.document_type) + ')' : ''}. <b>Please check every field</b>, especially quantities, before saving.${ai.model ? ' <span class="small muted">(read by ' + esc(ai.model) + ')</span>' : ''}${ai.reader_notes ? '<br><span class="small">AI note: ' + esc(ai.reader_notes) + '</span>' : ''}</div>` : ''}
      ${ai && ai.duplicates && ai.duplicates.length ? `<div class="notice bad">⚠ Bill <b>${esc(ai.bill_no)}</b> already has ${ai.duplicates.length} entr${ai.duplicates.length > 1 ? 'ies' : 'y'} in the log (by ${esc(ai.duplicates[0].by)}, ${fmtDate(ai.duplicates[0].recordedAt)}). Make sure you're not entering it twice.</div>` : ''}
      <form id="entryForm" novalidate>
        <div class="card">
          <div class="grid2">
            <div class="field"><label>Bill / Invoice No.</label><input id="fBill" value="${esc(d.billNo)}"></div>
            <div class="field"><label>Bill date</label><input id="fBillDate" type="date" value="${esc(d.billDate)}"></div>
            <div class="field"><label>Supplier / From</label><input id="fFrom" value="${esc(d.from)}"></div>
            <div class="field"><label>${d.direction === 'In' ? 'Billed to' : 'Customer / reason'}</label><input id="fTo" value="${esc(d.to)}"></div>
            <div class="field"><label>${d.direction === 'In' ? 'Received on' : 'Went out on'}</label><input id="fDate" type="date" value="${esc(d.date)}" required></div>
            <div class="field"><label>Notes (optional)</label><input id="fNotes" value="${esc(d.notes)}"></div>
          </div>
        </div>
        <h2>Items</h2>
        <datalist id="itemList">${state.catalog.items.map((i) => `<option value="${esc(i.name)}">${esc(i.category)}</option>`).join('')}</datalist>
        <div id="lines"></div>
        <button type="button" class="secondary block" id="addLine">+ Add another item</button>
        <div style="height:14px"></div>
        <button type="submit" class="block ${cls}" id="saveBtn">${!isAdmin() && state.catalog.requireApproval !== false ? 'Send for admin approval' : 'Save ' + (d.direction === 'In' ? 'Stock IN' : 'Stock OUT')}</button>
        <p class="center"><button type="button" class="ghost" id="cancelBtn">Cancel</button></p>
      </form>`;
    renderLines();
    window.scrollTo(0, 0);
    const sync = () => {
      d.billNo = $('#fBill').value.trim(); d.billDate = $('#fBillDate').value; d.from = $('#fFrom').value.trim();
      d.to = $('#fTo').value.trim(); d.date = $('#fDate').value; d.notes = $('#fNotes').value.trim();
    };
    $('#entryForm').addEventListener('input', sync);
    $('#addLine').onclick = () => { d.lines.push({ item: '', qty: '' }); renderLines(); };
    $('#cancelBtn').onclick = async () => { if (await confirmBox('Discard this entry?', 'Nothing will be saved.', 'Discard', true)) { state.draft = null; location.hash = '#home'; } };
    $('#entryForm').onsubmit = (e) => { e.preventDefault(); sync(); submitEntry(false); };
  }

  function renderLines() {
    const d = state.draft;
    const box = $('#lines');
    box.innerHTML = d.lines.map((l, i) => {
      const hit = findItem(l.item);
      let status = '';
      if (!l.item) status = '<span class="pill">choose an item</span>';
      else if (hit) status = `<span class="pill ${hit.low ? 'warn' : 'good'}">${esc(hit.category)} · in stock: ${esc(hit.current)} ${esc(hit.unit)}</span>` + (l.conf && l.conf !== 'high' ? ` <span class="pill warn">AI unsure: please check</span>` : '');
      else status = `<span class="pill warn">Not in stock list: will go to admin as a new-item request</span>`;
      return `<div class="lineItem" data-i="${i}">
        ${l.printed ? `<div class="printed">On bill: ${esc(l.printed)}</div>` : ''}
        <div class="lineGrid">
          <div><label>Item</label><input class="mono" list="itemList" data-f="item" value="${esc(l.item)}" placeholder="Type to search…" autocapitalize="words"></div>
          <div><label>Qty${hit ? ' (' + esc(hit.unit) + ')' : ''}</label><input type="number" inputmode="decimal" min="0" step="any" data-f="qty" value="${esc(l.qty)}"></div>
          <button type="button" class="ghost x" data-del="${i}" aria-label="Remove item">✕</button>
        </div>
        <div style="margin-top:8px" class="lineStatus">${status}</div>
      </div>`;
    }).join('');
    $$('.lineItem input', box).forEach((inp) => {
      inp.addEventListener('change', () => {
        const i = Number(inp.closest('.lineItem').dataset.i);
        d.lines[i][inp.dataset.f] = inp.value.trim();
        if (inp.dataset.f === 'item') { d.lines[i].conf = 'high'; const hit = findItem(inp.value); if (hit) d.lines[i].item = hit.name; renderLines(); }
      });
    });
    $$('[data-del]', box).forEach((b) => b.onclick = () => {
      d.lines.splice(Number(b.dataset.del), 1);
      if (!d.lines.length) d.lines.push({ item: '', qty: '' });
      renderLines();
    });
  }

  async function submitEntry(force) {
    const d = state.draft;
    const lines = d.lines.filter((l) => l.item || l.qty);
    if (!lines.length) return toast('Add at least one item.', true);
    for (const l of lines) {
      if (!l.item) return toast('Choose the item for every line (or remove empty lines).', true);
      if (!(Number(l.qty) > 0)) return toast('Enter a quantity for ' + l.item + '.', true);
    }
    if (!d.date) return toast('Enter the date.', true);
    const unknown = lines.filter((l) => !findItem(l.item));
    const goesToApproval = !isAdmin() && state.catalog && state.catalog.requireApproval !== false;
    if (unknown.length && !force && !goesToApproval) {
      const ok = await confirmBox('Some items are not in the stock list',
        `${unknown.map((l) => '<b class="mono">' + esc(l.item) + '</b>').join(', ')} will be sent to an admin to add. The other items will be saved now.`, 'OK, send request');
      if (!ok) return;
    }
    if (d.direction === 'Out' && !force) {
      const short = lines.map((l) => ({ l, it: findItem(l.item) })).filter((x) => x.it && Number(x.l.qty) > x.it.current);
      if (short.length) {
        const ok = await confirmBox('Not enough stock on record',
          short.map((x) => `<b class="mono">${esc(x.it.name)}</b>: taking out ${esc(x.l.qty)} ${esc(x.it.unit)}, records show ${esc(x.it.current)} ${esc(x.it.unit)}`).join('<br>') + '<br><br>Save anyway? An admin may need to correct the stock.', 'Save anyway');
        if (!ok) return;
      }
    }
    const btn = $('#saveBtn');
    btn.disabled = true; btn.innerHTML = '<span class="spinner"></span> Saving…';
    try {
      const res = await api('submitEntry', {
        direction: d.direction, date: d.date, billNo: d.billNo, billDate: d.billDate, from: d.from, to: d.to, notes: d.notes,
        file: d.file || null, force: !!force,
        lines: lines.map((l) => ({ item: findItem(l.item) ? findItem(l.item).name : l.item, qty: Number(l.qty) }))
      });
      state.draft = null;
      state.catalog = null;
      showSaved(res, d.direction);
    } catch (e) {
      btn.disabled = false; btn.textContent = 'Save';
      if (e.code === 'duplicate') {
        if (await confirmBox('Possible duplicate', esc(e.message) + '<br><br>Save it again anyway?', 'Save anyway', true)) return submitEntry(true);
      } else toast(e.message, true);
    }
  }

  function showSaved(res, dir) {
    if (res.needsApproval) {
      view.innerHTML = `
        <div class="notice good"><b>✓ Sent to admin for approval.</b> ${res.pendingLines.length} item(s), Stock ${esc(dir).toUpperCase()}.
          The stock will update as soon as an admin approves it.</div>
        <div class="card"><table class="simple"><tr><th>Item</th><th class="right">Qty</th></tr>
          ${res.pendingLines.map((l) => `<tr><td class="mono">${esc(l.name)}${l.known ? '' : ' <span class="pill warn">new item</span>'}</td><td class="right">${dir === 'In' ? '+' : '−'}${qtyU(l.qty, l.unit)}</td></tr>`).join('')}</table>
          <p class="small muted" style="margin-bottom:0">Request ${esc(res.pendingId)}. You can see it under "My requests waiting for admin" on the Home screen.</p></div>
        ${res.file ? '<p class="small muted">A copy of the bill was saved to Google Drive.</p>' : ''}
        <div class="bigActions">
          <a class="bigBtn in" href="#entry/In"><b>Another IN</b></a>
          <a class="bigBtn out" href="#entry/Out"><b>Another OUT</b></a>
        </div>
        <a class="btn secondary" href="#home" style="width:100%">Back to home</a>`;
      return;
    }
    view.innerHTML = `
      <div class="notice good"><b>✓ Saved.</b> ${res.written.length} item(s) recorded as Stock ${esc(dir).toUpperCase()}.</div>
      ${res.written.length ? `<div class="card"><table class="simple"><tr><th>Item</th><th class="right">Qty</th><th class="right">Stock now</th></tr>
        ${res.written.map((w) => `<tr><td class="mono">${esc(w.item)}</td><td class="right">${dir === 'In' ? '+' : '−'}${qtyU(w.qty, w.unit)}</td><td class="right"><b class="${w.negative ? 'qty low' : ''}">${qtyU(w.after, w.unit)}</b></td></tr>`).join('')}</table>
        ${res.written.some((w) => w.negative) ? '<p class="small" style="color:var(--bad)">Stock below zero: an admin should check and correct it.</p>' : ''}</div>` : ''}
      ${res.pendingId ? `<div class="notice warn">${res.pendingLines.length} item(s) sent to admin for approval (request ${esc(res.pendingId)}). They will be added to the log once approved.</div>` : ''}
      ${res.file ? '<p class="small muted">A copy of the bill was saved to Google Drive.</p>' : ''}
      <div class="bigActions">
        <a class="bigBtn in" href="#entry/In"><b>Another IN</b></a>
        <a class="bigBtn out" href="#entry/Out"><b>Another OUT</b></a>
      </div>
      <a class="btn secondary" href="#home" style="width:100%">Back to home</a>`;
  }

  /* ---------------- stock ---------------- */

  async function viewStock() {
    loading();
    try { await loadCatalog(true); } catch (e) { return errorView(e); }
    const cat = state.catalog;
    const f = state.stockFilter;
    view.innerHTML = `
      <h1>Stock</h1>
      <input id="q" type="search" placeholder="Search items…" value="${esc(f.q)}" autocapitalize="words" style="margin-bottom:10px">
      <div class="chips" id="chips">
        <button class="chip ${!f.cat ? 'on' : ''}" data-c="">All</button>
        <button class="chip ${f.cat === '__low' ? 'on' : ''}" data-c="__low">To reorder</button>
        ${cat.categories.map((c) => `<button class="chip ${f.cat === c.name ? 'on' : ''}" data-c="${esc(c.name)}">${esc(c.name)}</button>`).join('')}
      </div>
      <div class="card"><ul class="list" id="stockList"></ul></div>`;
    const draw = () => {
      const q = norm(f.q);
      let items = cat.items;
      if (f.cat === '__low') items = items.filter((i) => i.low);
      else if (f.cat) items = items.filter((i) => i.category === f.cat);
      if (q) items = items.filter((i) => norm(i.name).includes(q));
      $('#stockList').innerHTML = items.length ? items.slice(0, 400).map((i) => `
        <li><a class="rowlink" href="#item/${encodeURIComponent(i.name)}">
          <div class="grow"><b class="mono">${esc(i.name)}</b><div class="small muted">${esc(i.category)}${i.section ? ' · ' + esc(i.section) : ''}</div></div>
          <span class="qty ${i.low ? 'low' : ''}">${qtyU(i.current, i.unit)}</span></a></li>`).join('')
        : '<li class="muted">No items match.</li>';
    };
    draw();
    $('#q').addEventListener('input', (e) => { f.q = e.target.value; draw(); });
    $$('#chips .chip').forEach((b) => b.onclick = () => { f.cat = b.dataset.c; $$('#chips .chip').forEach((x) => x.classList.toggle('on', x === b)); draw(); });
  }

  async function viewItem(name) {
    loading();
    try {
      await loadCatalog(true);
      const it = findItem(name);
      if (!it) { view.innerHTML = `<div class="notice bad">Item "${esc(name)}" not found.</div><a href="#stock">Back to stock</a>`; return; }
      const h = await api('history', { item: it.name, limit: 200 });
      view.innerHTML = `
        <p><a href="#stock">← Stock</a></p>
        <h1 class="mono">${esc(it.name)}</h1>
        <p class="muted small" style="margin-top:-6px">${esc(it.category)}${it.section ? ' · ' + esc(it.section) : ''} · counted in ${esc(it.unit)} · reorder at ${esc(it.reorderAt)}</p>
        <div class="card">
          <div class="stat">
            <div><b>${esc(it.initial)}</b><span>Initial</span></div>
            <div><b style="color:var(--in)">${esc(it.totalIn)}</b><span>Total in</span></div>
            <div><b style="color:var(--out)">${esc(it.totalOut)}</b><span>Total out</span></div>
            <div><b class="${it.low ? 'qty low' : ''}">${esc(it.current)}</b><span>Current</span></div>
          </div>
          ${it.low ? `<p class="small" style="color:var(--bad);margin-bottom:0">${it.current <= 0 ? '❌ Out of stock' : '⚠ Reorder soon: at or below ' + esc(it.reorderAt) + ' ' + esc(it.unit)}</p>` : ''}
        </div>
        ${isAdmin() ? `<div class="row wrap" style="margin-bottom:12px">
          <button class="secondary" id="adjBtn">Correct stock count</button>
          <button class="ghost" id="initBtn">Edit item</button></div>` : ''}
        <h2>History (${h.total})</h2>
        <div class="card">${h.entries.length ? entryList(h.entries, { admin: isAdmin() }) : '<p class="muted small">No movements recorded yet.</p>'}</div>`;
      bindEntryEdit(h.entries, () => viewItem(it.name));
      if (isAdmin()) {
        $('#adjBtn').onclick = () => modal(`
          <h3>Correct stock: <span class="mono">${esc(it.name)}</span></h3>
          <p class="small muted">Records show <b>${esc(it.current)} ${esc(it.unit)}</b>. Enter the actual physical count. A correction entry is added to the Daily Log so the history stays complete.</p>
          <div class="field"><label>Actual count (${esc(it.unit)})</label><input id="aq" type="number" inputmode="decimal" min="0" step="any" value="${esc(it.current)}"></div>
          <div class="field"><label>Reason</label><input id="ar" placeholder="e.g. monthly count, spillage, expired"></div>
          <div class="row" style="justify-content:flex-end"><button class="ghost" data-close>Cancel</button><button id="aok">Save correction</button></div>`,
        (root, close) => {
          $('#aok', root).onclick = async () => {
            try {
              const r = await api('adjustStock', { item: it.name, actual: $('#aq', root).value, reason: $('#ar', root).value });
              close(); toast(r.changed ? 'Stock corrected to ' + r.current : 'No change needed'); viewItem(it.name);
            } catch (e) { toast(e.message, true); }
          };
        });
        $('#initBtn').onclick = () => modal(`
          <h3>Edit item: <span class="mono">${esc(it.name)}</span></h3>
          <p class="small muted">Initial stock is the opening count before any log entries. Use <b>Correct stock count</b> for routine count fixes. Changing the unit doesn't convert past quantities.</p>
          <div class="grid2">
            <div class="field"><label>Initial stock</label><input id="iq" type="number" inputmode="decimal" min="0" step="any" value="${esc(it.initial)}"></div>
            <div class="field"><label>Unit</label><input id="iu" list="unitList" value="${esc(it.unit)}"></div>
            <div class="field"><label>Reorder at</label><input id="irl" type="number" inputmode="decimal" min="0" step="any" value="${esc(it.reorderAt)}"></div>
          </div>${unitList}
          <div class="field"><label>Reason</label><input id="ir"></div>
          <div class="row" style="justify-content:flex-end"><button class="ghost" data-close>Cancel</button><button id="iok">Save</button></div>`,
        (root, close) => {
          $('#iok', root).onclick = async () => {
            try { await api('editItem', { item: it.name, initial: $('#iq', root).value, unit: $('#iu', root).value, reorderAt: $('#irl', root).value, reason: $('#ir', root).value }); close(); toast('Item updated'); viewItem(it.name); }
            catch (e) { toast(e.message, true); }
          };
        });
      }
    } catch (e) { errorView(e); }
  }

  function bindEntryEdit(entries, refresh) {
    $$('[data-edit]').forEach((b) => b.onclick = () => {
      const e = entries.find((x) => x.id === b.dataset.edit);
      if (!e) return;
      if (!e.id) return toast('This row was added directly in the sheet; edit it there.', true);
      modal(`
        <h3>Edit entry</h3>
        <p class="small muted mono">${esc(e.id)} · by ${esc(e.by)}</p>
        <div class="grid2">
          <div class="field"><label>Date</label><input id="ed" type="date" value="${esc(e.date)}"></div>
          <div class="field"><label>Type</label><select id="et"><option ${e.type === 'In' ? 'selected' : ''}>In</option><option ${e.type === 'Out' ? 'selected' : ''}>Out</option></select></div>
          <div class="field"><label>Item</label><input id="ei" class="mono" list="itemListAll" value="${esc(e.item)}"></div>
          <div class="field"><label>Quantity</label><input id="eq" type="number" inputmode="decimal" min="0" step="any" value="${esc(e.qty)}"></div>
          <div class="field"><label>Bill No.</label><input id="eb" value="${esc(e.billNo)}"></div>
          <div class="field"><label>Notes</label><input id="en" value="${esc(e.notes)}"></div>
        </div>
        <datalist id="itemListAll">${state.catalog.items.map((i) => `<option value="${esc(i.name)}">`).join('')}</datalist>
        <div class="field"><label>Reason for change (required to delete)</label><input id="er"></div>
        <div class="row spread"><button class="danger" id="edel">Delete</button>
          <div class="row"><button class="ghost" data-close>Cancel</button><button id="eok">Save</button></div></div>`,
      (root, close) => {
        $('#eok', root).onclick = async () => {
          try {
            await api('editEntry', { id: e.id, reason: $('#er', root).value, fields: { date: $('#ed', root).value, type: $('#et', root).value, item: $('#ei', root).value.trim(), qty: Number($('#eq', root).value), billNo: $('#eb', root).value, notes: $('#en', root).value } });
            close(); toast('Entry updated'); state.catalog = null; refresh();
          } catch (err) { toast(err.message, true); }
        };
        $('#edel', root).onclick = async () => {
          if (!$('#er', root).value.trim()) return toast('Write a reason before deleting.', true);
          const reason = $('#er', root).value;
          close();
          if (!(await confirmBox('Delete this entry?', `${esc(e.type)} ${esc(e.qty)} × <b class="mono">${esc(e.item)}</b> will be removed from the Daily Log. The Audit Trail keeps a record.`, 'Delete', true))) return;
          try { await api('deleteEntry', { id: e.id, reason }); toast('Entry deleted'); state.catalog = null; refresh(); }
          catch (err) { toast(err.message, true); }
        };
      });
    });
  }

  /* ---------------- log ---------------- */

  async function viewHistory() {
    loading();
    try {
      await loadCatalog();
      const h = await api('history', { limit: 150 });
      view.innerHTML = `<div class="row spread"><h1>Daily Log</h1><a class="btn secondary" href="#report" style="min-height:38px;padding:7px 12px">🖨 Print / export by date</a></div>
        <p class="muted small" style="margin-top:-6px">Latest ${h.entries.length} of ${h.total} movements</p>
        <input id="hq" type="search" placeholder="Filter by item, bill no., person…" style="margin-bottom:10px">
        <div class="card" id="hl">${entryList(h.entries, { admin: isAdmin() })}</div>`;
      bindEntryEdit(h.entries, viewHistory);
      $('#hq').addEventListener('input', (ev) => {
        const q = ev.target.value.toLowerCase();
        const list = h.entries.filter((e) => [e.item, e.billNo, e.by, e.notes, e.from, e.to].join(' ').toLowerCase().includes(q));
        $('#hl').innerHTML = list.length ? entryList(list, { admin: isAdmin() }) : '<p class="muted">No matches.</p>';
        bindEntryEdit(list, viewHistory);
      });
    } catch (e) { errorView(e); }
  }

  /* ---------------- report: print / export by date ---------------- */

  function viewReport() {
    const now = today();
    const f = state.reportFilter || (state.reportFilter = { from: now.slice(0, 8) + '01', to: now, type: '', cat: '', item: '' });
    view.innerHTML = `
      <div class="noprint">
        <p><a href="#history">← Log</a></p>
        <h1>Print / export log</h1>
        <form class="card" id="repForm">
          <div class="grid2">
            <div class="field"><label>From date</label><input type="date" id="rFrom" value="${esc(f.from)}" required></div>
            <div class="field"><label>To date</label><input type="date" id="rTo" value="${esc(f.to)}" required></div>
            <div class="field"><label>Type</label><select id="rType">
              <option value="" ${!f.type ? 'selected' : ''}>In and Out</option>
              <option value="In" ${f.type === 'In' ? 'selected' : ''}>Only Stock IN</option>
              <option value="Out" ${f.type === 'Out' ? 'selected' : ''}>Only Stock OUT</option></select></div>
            <div class="field"><label>Category</label><select id="rCat"><option value="">All categories</option>
              ${(state.catalog ? state.catalog.categories : []).map((c) => `<option ${f.cat === c.name ? 'selected' : ''}>${esc(c.name)}</option>`).join('')}</select></div>
          </div>
          <div class="field"><label>Item, bill no. or person contains (optional)</label><input id="rItem" value="${esc(f.item)}"></div>
          <div class="row wrap">
            <button type="button" class="chip" data-range="today">Today</button>
            <button type="button" class="chip" data-range="week">Last 7 days</button>
            <button type="button" class="chip" data-range="month">This month</button>
            <button type="button" class="chip" data-range="lastmonth">Last month</button>
          </div>
          <div style="height:12px"></div>
          <button type="submit" class="block">Show report</button>
        </form>
      </div>
      <div id="repOut"></div>`;
    const readForm = () => {
      f.from = $('#rFrom').value; f.to = $('#rTo').value; f.type = $('#rType').value; f.cat = $('#rCat').value; f.item = $('#rItem').value.trim();
    };
    $$('[data-range]').forEach((b) => b.onclick = () => {
      const d = new Date(); const iso = (x) => { const y = new Date(x); y.setMinutes(y.getMinutes() - y.getTimezoneOffset()); return y.toISOString().slice(0, 10); };
      let from = today(), to = today();
      if (b.dataset.range === 'week') { const s = new Date(d); s.setDate(d.getDate() - 6); from = iso(s); }
      if (b.dataset.range === 'month') { from = today().slice(0, 8) + '01'; }
      if (b.dataset.range === 'lastmonth') { const s = new Date(d.getFullYear(), d.getMonth() - 1, 1); const e = new Date(d.getFullYear(), d.getMonth(), 0); from = iso(s); to = iso(e); }
      $('#rFrom').value = from; $('#rTo').value = to;
      $('#repForm').requestSubmit();
    });
    $('#repForm').onsubmit = (e) => { e.preventDefault(); readForm(); runReport(); };
    if (!state.catalog) loadCatalog().then(() => { if (location.hash === '#report') viewReport(); }).catch(() => {});
  }

  async function runReport() {
    const f = state.reportFilter;
    if (!f.from || !f.to) return toast('Choose both dates.', true);
    if (f.from > f.to) return toast('"From" date is after "To" date.', true);
    const out = $('#repOut');
    out.innerHTML = '<div class="loadingBlock"><span class="spinner dark"></span></div>';
    try {
      await loadCatalog();
      const h = await api('history', { dateFrom: f.from, dateTo: f.to, type: f.type, asc: true, limit: 5000 });
      const catOf = (name) => { const it = findItem(name); return it ? it.category : ''; };
      const q = f.item.toLowerCase();
      const rows = h.entries.filter((e) => (!f.cat || catOf(e.item) === f.cat) &&
        (!q || [e.item, e.billNo, e.by, e.notes, e.from, e.to].join(' ').toLowerCase().includes(q)));
      state.reportRows = rows;
      // Entry counts, not quantities: adding kilos to packets would mean nothing.
      const nIn = rows.filter((e) => e.type === 'In').length;
      const byItem = {};
      rows.forEach((e) => { const t = byItem[e.item] || (byItem[e.item] = { inQ: 0, outQ: 0 }); if (e.type === 'In') t.inQ += e.qty; else t.outQ += e.qty; });
      const filters = [f.type ? 'Stock ' + f.type.toUpperCase() + ' only' : '', f.cat, f.item ? '"' + f.item + '"' : ''].filter(Boolean).join(' · ');
      if (!rows.length) {
        // Explain an empty report instead of leaving greyed-out buttons: entries are dated by when goods moved.
        const latest = await api('history', { limit: 1 });
        const last = latest.entries[0];
        out.innerHTML = `<div class="notice warn"><b>No entries between ${fmtDate(f.from)} and ${fmtDate(f.to)}${filters ? ' (' + esc(filters) + ')' : ''}.</b><br>
          ${last ? `Entries are listed by the date goods were received or went out.
          The most recent entry is dated <b>${fmtDate(last.date)}</b>.` : 'The log is empty: record a Stock IN or OUT first.'}</div>
          ${last ? `<button class="secondary" id="jumpLatest">Show ${esc(monthName(last.date))}</button>` : ''}`;
        if (last) $('#jumpLatest').onclick = () => {
          const [y, m] = last.date.split('-').map(Number);
          const end = new Date(y, m, 0).getDate();
          $('#rFrom').value = `${y}-${String(m).padStart(2, '0')}-01`;
          $('#rTo').value = `${y}-${String(m).padStart(2, '0')}-${String(end).padStart(2, '0')}`;
          $('#repForm').requestSubmit();
        };
        return;
      }
      out.innerHTML = `
        <div class="row wrap noprint" style="margin-bottom:12px">
          <button id="printBtn">🖨 Print / Save as PDF</button>
          <button class="secondary" id="csvBtn">⬇ Download Excel (CSV)</button>
        </div>
        <div class="card report">
          <h2 style="margin-top:0">Stock movement report</h2>
          <p class="small" style="margin:0 0 10px">${fmtDate(f.from)} to ${fmtDate(f.to)}${filters ? ' · ' + esc(filters) : ''}<br>
            <span class="muted">Printed ${fmtDate(today())} by ${esc(state.user.name)}</span></p>
          <div class="stat" style="grid-template-columns:repeat(3,1fr);margin-bottom:14px">
            <div><b>${rows.length}</b><span>Entries</span></div>
            <div><b style="color:var(--in)">${nIn}</b><span>Stock IN</span></div>
            <div><b style="color:var(--out)">${rows.length - nIn}</b><span>Stock OUT</span></div>
          </div>
          ${rows.length ? `
          <div class="tableWrap"><table class="simple report-table">
            <thead><tr><th>Date</th><th>Item</th><th>Type</th><th class="right">Qty</th><th>Bill No</th><th>From / To</th><th>By</th><th>Notes</th></tr></thead>
            <tbody>${rows.map((e) => `<tr>
              <td>${fmtDate(e.date)}</td><td class="mono">${esc(e.item)}</td>
              <td><span class="pill ${e.type === 'In' ? 'in' : 'out'}">${esc(e.type)}</span></td>
              <td class="right">${qtyU(e.qty, unitOf(e.item))}</td><td>${esc(e.billNo)}</td>
              <td>${esc(e.type === 'In' ? e.from : (e.to || e.from))}</td><td>${esc(e.by)}</td><td class="small">${esc(e.notes)}</td></tr>`).join('')}
            </tbody></table></div>
          <h3 style="margin-top:18px">Summary by item</h3>
          <div class="tableWrap"><table class="simple report-table">
            <thead><tr><th>Item</th><th>Category</th><th class="right">In</th><th class="right">Out</th><th class="right">Net</th><th class="right">Stock now</th></tr></thead>
            <tbody>${Object.keys(byItem).sort().map((k) => { const t = byItem[k]; const it = findItem(k); return `<tr>
              <td class="mono">${esc(k)}</td><td>${esc(it ? it.category : '')}</td><td class="right">${sum3(t.inQ)}</td><td class="right">${sum3(t.outQ)}</td>
              <td class="right"><b>${t.inQ - t.outQ > 0 ? '+' : ''}${sum3(t.inQ - t.outQ)}</b></td><td class="right">${it ? qtyU(it.current, it.unit) : ''}</td></tr>`; }).join('')}
            </tbody></table></div>` : '<p class="muted">No movements in this period.</p>'}
        </div>`;
      $('#printBtn').onclick = () => printReport($('#repOut .report'), f);
      $('#csvBtn').onclick = () => downloadCsv(rows, f);
    } catch (e) { out.innerHTML = `<div class="notice bad">${esc(e.message)}</div>`; }
  }

  function monthName(iso) {
    const [y, m] = String(iso).split('-').map(Number);
    return new Date(y, (m || 1) - 1, 1).toLocaleString('en-IN', { month: 'long', year: 'numeric' });
  }

  /** Prints the report from its own clean page (works in installed app windows too); falls back to a download. */
  function printReport(el, f) {
    if (!el) return;
    const css = `
      @page { size: A4 landscape; margin: 12mm; }
      body { font-family: system-ui, "Segoe UI", Arial, sans-serif; color: #17202b; margin: 0; font-size: 12px; }
      h2 { font-size: 18px; margin: 0 0 4px; } h3 { font-size: 14px; margin: 16px 0 6px; }
      p { margin: 0 0 10px; } .muted { color: #5d6b7a; } .mono { font-family: Consolas, monospace; }
      .stat { display: flex; gap: 8px; margin: 10px 0 14px; } .stat div { flex: 1; border: 1px solid #ccd; border-radius: 6px; padding: 6px; text-align: center; }
      .stat b { display: block; font-size: 16px; } .stat span { font-size: 10px; color: #5d6b7a; }
      table { width: 100%; border-collapse: collapse; font-size: 11px; }
      th, td { border-bottom: 1px solid #dde3ea; padding: 4px 5px; text-align: left; vertical-align: top; }
      th { background: #f1f4f8; } .right { text-align: right; }
      thead { display: table-header-group; } tr { break-inside: avoid; }
      .pill { border: 1px solid currentColor; border-radius: 9px; padding: 0 6px; font-size: 10px; font-weight: 700; }
      .pill.in { color: #1d7a46; } .pill.out { color: #b3471d; }
      .bar { padding: 10px; background: #eef4fb; margin-bottom: 12px; font-size: 13px; }
      .bar button { font: inherit; padding: 6px 14px; margin-right: 8px; cursor: pointer; }
      @media print { .bar { display: none; } }`;
    const title = `Stock report ${fmtDate(f.from)} to ${fmtDate(f.to)}`;
    const html = `<!DOCTYPE html><html><head><meta charset="utf-8"><title>${esc(title)}</title><style>${css}</style></head><body>
      <div class="bar"><button onclick="window.print()">🖨 Print / Save as PDF</button><button onclick="window.close()">Close</button>
      Tip: in the print window choose your printer, or "Save as PDF".</div>
      ${el.innerHTML}</body></html>`;
    let w = null;
    try { w = window.open('', '_blank'); } catch (e) { w = null; }
    if (w && w.document) {
      w.document.open();
      w.document.write(html);
      w.document.close();
      w.focus();
      setTimeout(() => { try { w.print(); } catch (e) { /* the page's own Print button still works */ } }, 400);
      return;
    }
    // Pop-up blocked: download the report page instead.
    const blob = new Blob([html], { type: 'text/html;charset=utf-8' });
    const a = document.createElement('a');
    a.href = URL.createObjectURL(blob);
    a.download = `stock-report_${f.from}_to_${f.to}.html`;
    document.body.appendChild(a); a.click(); a.remove();
    setTimeout(() => URL.revokeObjectURL(a.href), 2000);
    toast('Report downloaded: open the file and press Ctrl+P to print.');
  }

  function downloadCsv(rows, f) {
    const cell = (v) => { let s = String(v == null ? '' : v); if (typeof v === 'string' && /^[=+\-@]/.test(s)) s = "'" + s; /* so Excel won't run it */ return /[",\n]/.test(s) ? '"' + s.replace(/"/g, '""') + '"' : s; };
    const head = ['Date', 'Item Name', 'Category', 'Type (In/Out)', 'Quantity', 'Unit', 'Bill No', 'Bill Date', 'Supplier / From', 'Customer / To', 'Handled By', 'Notes', 'Bill File'];
    const lines = [head.join(',')].concat(rows.map((e) => {
      const it = findItem(e.item);
      return [fmtDate(e.date), e.item, it ? it.category : '', e.type, e.qty, it ? it.unit : '', e.billNo, fmtDate(e.billDate), e.from, e.to, e.by, e.notes, e.file].map(cell).join(',');
    }));
    // BOM so Excel opens it as UTF-8
    const blob = new Blob(['﻿' + lines.join('\r\n')], { type: 'text/csv;charset=utf-8' });
    const a = document.createElement('a');
    a.href = URL.createObjectURL(blob);
    a.download = `stock-log_${f.from}_to_${f.to}.csv`;
    document.body.appendChild(a); a.click(); a.remove();
    setTimeout(() => URL.revokeObjectURL(a.href), 2000);
  }

  /* ---------------- admin ---------------- */

  async function viewAdmin(sub) {
    if (!isAdmin()) { location.hash = '#home'; return; }
    sub = sub || 'requests';
    const tabs = [['requests', 'Requests'], ['additem', 'Add item'], ['users', 'Users'], ['audit', 'Audit trail']];
    loading();
    try {
      await loadCatalog(true);
      const pend = await api('listPending');
      const head = `<h1>Admin</h1><div class="subtabs">${tabs.map(([k, l]) => `<a class="chip ${k === sub ? 'on' : ''}" href="#admin/${k}" style="text-decoration:none">${l}${k === 'requests' && pend.requests.length ? `<span class="badge">${pend.requests.length}</span>` : ''}</a>`).join('')}</div>`;
      if (sub === 'requests') return adminRequests(head, pend.requests);
      if (sub === 'additem') return adminAddItem(head);
      if (sub === 'users') return adminUsers(head);
      if (sub === 'audit') return adminAudit(head);
    } catch (e) { errorView(e); }
  }

  function categoryOptions(selected) {
    return state.catalog.categories.map((c) => `<option ${c.name === selected ? 'selected' : ''}>${esc(c.name)}</option>`).join('');
  }
  function sectionOptions(catName) {
    const c = state.catalog.categories.find((x) => x.name === catName);
    if (!c || !c.sections.length) return '';
    return c.sections.map((s) => `<option>${esc(s)}</option>`).join('');
  }
  function guessCategory(name) {
    // The category whose items share the most words with this name ("Moong Dal Chilka" -> Staples).
    const words = String(name).toLowerCase().match(/[a-z]{3,}/g) || [];
    const score = {};
    state.catalog.items.forEach((it) => {
      const n = it.name.toLowerCase();
      words.forEach((w) => { if (n.includes(w)) score[it.category] = (score[it.category] || 0) + 1; });
    });
    const best = Object.keys(score).sort((a, b) => score[b] - score[a])[0];
    if (best) return best;
    return state.catalog.categories[0] ? state.catalog.categories[0].name : '';
  }

  function adminRequests(head, reqs) {
    const on = state.catalog.requireApproval !== false;
    const switchCard = `<div class="card row spread">
        <div class="grow"><b>Staff entries need admin approval</b>
          <div class="small muted">${on ? 'On: Stock IN/OUT from staff waits here until an admin approves it. Admin entries save straight away.' : 'Off: staff entries update stock immediately. Only items not in the stock list come here.'}</div></div>
        <label class="row" style="margin:0;gap:8px;cursor:pointer;color:var(--ink)"><input type="checkbox" id="approvalSwitch" ${on ? 'checked' : ''} style="width:24px;height:24px;min-height:0"> ${on ? 'On' : 'Off'}</label>
      </div>`;
    view.innerHTML = head + switchCard + (reqs.length ? reqs.map((r) => {
      const e = r.payload.entry || {};
      return `<div class="card" data-req="${esc(r.id)}">
        <div class="row spread"><b>${esc(r.by)}</b><span class="pill ${e.direction === 'In' ? 'in' : 'out'}">Stock ${esc(e.direction)}</span></div>
        <p class="small muted">${fmtDate(r.at)} · Date on form ${fmtDate(e.date)} · Bill ${esc(e.billNo || '-')} ${e.billDate ? '(' + fmtDate(e.billDate) + ')' : ''} · ${esc(e.from || '')} ${e.to ? '→ ' + esc(e.to) : ''}${e.file ? ` · <a href="${esc(e.file)}" target="_blank" rel="noopener">bill copy</a>` : ''}${e.notes ? ' · ' + esc(e.notes) : ''}</p>
        ${(r.payload.lines || []).map((l, i) => {
          const cat = guessCategory(l.name);
          const hit = findItem(l.name);
          const actions = hit
            ? '<option value="record">Record as entered</option><option value="map">Record against a different item…</option><option value="skip">Skip this line</option>'
            : '<option value="add">Add as NEW item, then record</option><option value="map">It\'s an existing item (typo): record against…</option><option value="skip">Skip this line</option>';
          return `<div class="lineItem" data-li="${i}">
            <div class="lineGrid" style="grid-template-columns:1fr 96px">
              <div><b class="mono">${esc(l.name)}</b><div class="small muted">${hit ? esc(hit.category) + ' · stock now ' + esc(hit.current) + ' ' + esc(hit.unit) : '<span class="pill warn">not in stock list</span>'}</div></div>
              <div><label>Qty${hit ? ' (' + esc(hit.unit) + ')' : ''}</label><input type="number" min="0" step="any" inputmode="decimal" data-k="qty" value="${esc(l.qty)}"></div>
            </div>
            <div class="field" style="margin-top:8px"><label>What to do</label>
              <select data-k="action">${actions}</select></div>
            <div data-mode="add" class="grid2" ${hit ? 'hidden' : ''}>
              <div class="field"><label>Category</label><select data-k="category">${categoryOptions(cat)}</select></div>
              <div class="field" data-secwrap ${sectionOptions(cat) ? '' : 'hidden'}><label>Section</label><select data-k="section">${sectionOptions(cat)}</select></div>
              <div class="field"><label>Item name</label><input data-k="name" class="mono" value="${esc(l.name)}"></div>
              <div class="field"><label>Initial stock</label><input data-k="initial" type="number" value="0" min="0" step="any"></div>
              <div class="field"><label>Unit</label><input data-k="unit" list="unitList" value="pack"></div>
              <div class="field"><label>Reorder at</label><input data-k="reorderAt" type="number" value="5" min="0" step="any"></div>
            </div>
            <div data-mode="map" class="field" hidden><label>Existing item</label><input data-k="mapTo" class="mono" list="itemListReq" placeholder="Search…"></div>
          </div>`;
        }).join('')}
        <div class="field"><label>Note (optional)</label><input data-note></div>
        <div class="row" style="justify-content:flex-end"><button class="ghost" data-reject>Reject</button><button data-approve>Approve</button></div>
      </div>`;
    }).join('') + `<datalist id="itemListReq">${state.catalog.items.map((i) => `<option value="${esc(i.name)}">`).join('')}</datalist>${unitList}`
      : '<div class="card"><p class="muted">No pending requests. 🎉</p></div>');

    $('#approvalSwitch').onchange = async (ev) => {
      try {
        const r = await api('saveSettings', { requireApproval: ev.target.checked });
        state.catalog.requireApproval = r.requireApproval;
        toast(r.requireApproval ? 'Staff entries now need admin approval' : 'Staff entries now update stock immediately');
        adminRequests(head, reqs);
      } catch (e) { toast(e.message, true); ev.target.checked = !ev.target.checked; }
    };

    $$('[data-li]').forEach((li) => {
      const act = $('[data-k="action"]', li);
      act.onchange = () => { $('[data-mode="add"]', li).hidden = act.value !== 'add'; $('[data-mode="map"]', li).hidden = act.value !== 'map'; };
      const catSel = $('[data-k="category"]', li);
      catSel.onchange = () => { const opts = sectionOptions(catSel.value); $('[data-k="section"]', li).innerHTML = opts; $('[data-secwrap]', li).hidden = !opts; };
    });
    $$('[data-req]').forEach((card) => {
      const id = card.dataset.req;
      const send = async (decision) => {
        const lines = $$('[data-li]', card).map((li) => {
          const o = {}; $$('[data-k]', li).forEach((el) => { o[el.dataset.k] = el.value; });
          if ($('[data-secwrap]', li).hidden) o.section = '';
          return o;
        });
        try {
          const r = await api('resolvePending', { id, decision, note: $('[data-note]', card).value, lines });
          toast(decision === 'approve' ? `Approved: ${r.added.length} item(s) added, ${r.written.length} log row(s) written` : 'Request rejected');
          state.catalog = null; viewAdmin('requests');
        } catch (e) { toast(e.message, true); }
      };
      $('[data-approve]', card).onclick = () => send('approve');
      $('[data-reject]', card).onclick = async () => { if (await confirmBox('Reject this request?', 'Nothing will be added to the stock.', 'Reject', true)) send('reject'); };
    });
  }

  function adminAddItem(head) {
    const first = state.catalog.categories[0] ? state.catalog.categories[0].name : '';
    view.innerHTML = head + `
      <form class="card" id="aiForm">
        <h3>Add a new item to the stock list</h3>
        <p class="small muted">The item is added to the chosen category tab in the sheet, with the same In/Out/Current formulas as the others.</p>
        <div class="field"><label>Item name</label><input id="an" class="mono" required autocapitalize="words"></div>
        <div class="grid2">
          <div class="field"><label>Category (sheet tab)</label><select id="ac">${categoryOptions(first)}</select></div>
          <div class="field" id="asw"><label>Section</label><select id="as"></select></div>
          <div class="field"><label>Initial stock</label><input id="ai" type="number" inputmode="decimal" min="0" step="any" value="0"></div>
          <div class="field"><label>Unit</label><input id="aun" list="unitList" value="kg" required></div>
          <div class="field"><label>Reorder at</label><input id="arl" type="number" inputmode="decimal" min="0" step="any" value="5"></div>
        </div>
        <button type="submit">Add item</button>
      </form>${unitList}`;
    const setSec = () => { const o = sectionOptions($('#ac').value); $('#as').innerHTML = o; $('#asw').hidden = !o; };
    setSec();
    $('#an').addEventListener('change', () => { $('#ac').value = guessCategory($('#an').value); setSec(); });
    $('#ac').onchange = setSec;
    $('#aiForm').onsubmit = async (e) => {
      e.preventDefault();
      try {
        const r = await api('addItem', { name: $('#an').value.trim(), category: $('#ac').value, section: $('#asw').hidden ? '' : $('#as').value, initial: $('#ai').value, unit: $('#aun').value, reorderAt: $('#arl').value });
        toast('Added ' + r.name); state.catalog = null; e.target.reset(); await loadCatalog(true); setSec();
      } catch (err) { toast(err.message, true); }
    };
  }

  async function adminUsers(head) {
    const { users } = await api('listUsers');
    view.innerHTML = head + `
      <div class="card"><ul class="list">${users.map((u) => `
        <li><div class="grow"><b>${esc(u.name)}</b> <span class="small muted">@${esc(u.username)}</span><div>
          <span class="pill ${u.role === 'admin' ? 'warn' : ''}">${u.role === 'admin' ? 'Admin' : 'Staff'}</span> ${u.active ? '' : '<span class="pill bad">Disabled</span>'}</div></div>
          <button class="ghost small" data-u="${esc(u.username)}">Manage</button></li>`).join('')}</ul></div>
      <form class="card" id="nuForm"><h3>Add user</h3>
        <div class="grid2">
          <div class="field"><label>Name</label><input id="nn" required></div>
          <div class="field"><label>Username</label><input id="nu" required autocapitalize="none"></div>
          <div class="field"><label>Temporary password (min 6)</label><input id="np2" required minlength="6"></div>
          <div class="field"><label>Access</label><select id="nr"><option value="normal">Staff: upload bills only</option><option value="admin">Admin: full control</option></select></div>
        </div>
        <button type="submit">Add user</button>
      </form>`;
    $('#nuForm').onsubmit = async (e) => {
      e.preventDefault();
      try { await api('saveUser', { name: $('#nn').value, username: $('#nu').value, password: $('#np2').value, role: $('#nr').value }); toast('User added. Share the username & password with them.'); viewAdmin('users'); }
      catch (err) { toast(err.message, true); }
    };
    $$('[data-u]').forEach((b) => b.onclick = () => {
      const u = users.find((x) => x.username === b.dataset.u);
      modal(`<h3>${esc(u.name)} <span class="small muted">@${esc(u.username)}</span></h3>
        <div class="field"><label>Name</label><input id="mn" value="${esc(u.name)}"></div>
        <div class="grid2">
          <div class="field"><label>Access</label><select id="mr"><option value="normal" ${u.role !== 'admin' ? 'selected' : ''}>Staff</option><option value="admin" ${u.role === 'admin' ? 'selected' : ''}>Admin</option></select></div>
          <div class="field"><label>Status</label><select id="ma"><option value="1" ${u.active ? 'selected' : ''}>Active</option><option value="0" ${!u.active ? 'selected' : ''}>Disabled</option></select></div>
        </div>
        <div class="row" style="justify-content:flex-end"><button class="ghost" data-close>Close</button><button id="msave">Save</button></div>
        <hr style="border:0;border-top:1px solid var(--line);margin:16px 0">
        <div class="field"><label>Set a new password</label><input id="mp" minlength="6"></div>
        <button class="secondary" id="mpw">Reset password</button>`,
      (root, close) => {
        $('#msave', root).onclick = async () => {
          try { await api('saveUser', { username: u.username, name: $('#mn', root).value, role: $('#mr', root).value, active: $('#ma', root).value === '1' }); close(); toast('Saved'); viewAdmin('users'); }
          catch (e) { toast(e.message, true); }
        };
        $('#mpw', root).onclick = async () => {
          try { await api('resetPassword', { username: u.username, password: $('#mp', root).value }); toast('Password reset'); close(); }
          catch (e) { toast(e.message, true); }
        };
      });
    });
  }

  async function adminAudit(head) {
    const { rows } = await api('audit', { limit: 200 });
    view.innerHTML = head + `<div class="card">${rows.length ? `<table class="simple"><tr><th>When</th><th>Who</th><th>Action</th><th>Details</th></tr>${rows.map((r) => `<tr><td class="small">${esc(r.when.replace('T', ' ').slice(0, 16))}</td><td>${esc(r.who)}</td><td>${esc(r.action)}</td><td class="small mono" style="word-break:break-word">${esc(r.details.slice(0, 300))}</td></tr>`).join('')}</table>` : '<p class="muted">No admin actions yet.</p>'}</div>`;
  }

  /* ---------------- router ---------------- */

  function render() {
    const [route, arg] = location.hash.replace(/^#/, '').split('/');
    if (!state.token || !state.user) { if (route !== 'login') history.replaceState(null, '', '#login'); return viewLogin(); }
    shell(true);
    window.scrollTo(0, 0);
    switch (route) {
      case 'entry': return viewEntry(arg);
      case 'stock': return viewStock();
      case 'item': return viewItem(decodeURIComponent(arg || ''));
      case 'history': return viewHistory();
      case 'report': return viewReport();
      case 'admin': return viewAdmin(arg);
      case 'account': return viewAccount();
      case 'login': location.hash = '#home'; return;
      default: return viewHome();
    }
  }

  window.addEventListener('hashchange', render);
  if (!checkIdle()) render(); // reopening the app after 30+ min signs out first

  if ('serviceWorker' in navigator && location.protocol === 'https:') {
    navigator.serviceWorker.register('sw.js').catch(() => {});
  }
})();
