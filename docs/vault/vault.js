// Alienus vault (v97): a Telegram Mini App form. Logins and API keys go straight to Alienus over HTTPS with Telegram's
// signed initData (only David's user id passes), are stored AES-256-GCM encrypted, and are never sent back: the list shows
// masked previews only. ?site=itch.io opens the login form for that site; ?code=1&task=<id> is the 2FA code form.
const tg = window.Telegram?.WebApp;
const $ = (id) => document.getElementById(id);
const q = new URLSearchParams(location.search);
const FN = /^agent(-staging)?$/.test(q.get('fn') ?? '') ? q.get('fn') : 'agent';
const API = `https://gzcszxeuwnzvdsojbuqc.supabase.co/functions/v1/${FN}`;
const haptic = (k) => { try { k === 'success' || k === 'error' ? tg?.HapticFeedback?.notificationOccurred(k) : tg?.HapticFeedback?.impactOccurred(k || 'light'); } catch { /* old */ } };
const esc = (s) => String(s ?? '').replace(/[&<>"]/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' }[c]));
let noteT;
function note(t, err = false, ms = 3500) { const n = $('note'); n.textContent = t; n.className = `note${err ? ' err' : ''}`; n.hidden = false; clearTimeout(noteT); noteT = setTimeout(() => { n.hidden = true; }, ms); }
async function post(route, body = {}) {
  const r = await fetch(`${API}?route=${route}`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ initData: tg?.initData || '', ...body }) });
  const j = await r.json().catch(() => ({}));
  if (!r.ok) throw new Error(j.error || `error ${r.status}`);
  return j;
}
const views = ['codeView', 'listView', 'loginView', 'keyView'];
function view(v) { for (const x of views) $(x).hidden = x !== v; try { v === 'listView' ? tg?.BackButton?.hide() : tg?.BackButton?.show(); } catch { /* old */ } window.scrollTo(0, 0); }
let editing = null;
async function loadList() {
  view('listView');
  let j; try { j = await post('vault-list'); } catch (e) { note(e.message, true, 6000); return; }
  const L = $('logins'); L.innerHTML = '';
  if (!j.logins.length) L.innerHTML = '<div class="empty">No logins yet.</div>';
  for (const l of j.logins) {
    const d = document.createElement('div'); d.className = 'item';
    d.innerHTML = `<div class="t"><b>${esc(l.site)}${l.brand ? ' · brand' : ''}</b><span>${esc(l.user_masked)} · ${esc(l.password)}${l.alt ? ' · 2nd password' : ''}</span></div><button type="button">Edit</button><button type="button" class="del">Delete</button>`;
    const [eb, db] = d.querySelectorAll('button');
    eb.addEventListener('click', () => openLogin(l));
    db.addEventListener('click', () => confirmDo(`Delete your ${l.site} login?`, async () => { await post('vault-delete', { site: l.site, kind: 'login' }); haptic('success'); loadList(); }));
    L.appendChild(d);
  }
  const K = $('keys'); K.innerHTML = '';
  if (!j.keys.length) K.innerHTML = '<div class="empty">No keys yet.</div>';
  for (const k of j.keys) {
    const d = document.createElement('div'); d.className = 'item';
    d.innerHTML = `<div class="t"><b>${esc(k.name)}</b><span>${esc(k.value)}</span></div><button type="button" class="del">Delete</button>`;
    d.querySelector('button').addEventListener('click', () => confirmDo(`Delete ${k.name}?`, async () => { await post('vault-delete', { name: k.name, kind: 'secret' }); haptic('success'); loadList(); }));
    K.appendChild(d);
  }
  $('signed').textContent = j.signed.length ? `Signed in (kept from your desktop or a /session): ${j.signed.join(', ')}` : '';
}
function confirmDo(text, fn) {
  const go = async (ok) => { if (!ok) return; try { await fn(); } catch (e) { note(e.message, true); } };
  try { if (tg?.showConfirm && tg.isVersionAtLeast?.('6.2')) return tg.showConfirm(text, go); } catch { /* old */ }
  go(window.confirm(text));
}
function openLogin(l = null, site = '') {
  editing = l;
  $('loginTitle').textContent = l ? `Edit ${l.site}` : site ? `Sign in to ${site}` : 'Add a login';
  $('site').value = l?.site ?? site; $('site').readOnly = !!l;
  $('username').value = l?.username ?? ''; $('password').value = ''; $('alt').value = ''; $('brand').checked = !!l?.brand;
  $('keepHint').hidden = !l;
  view('loginView');
  setTimeout(() => (($('site').value ? ($('username').value ? $('password') : $('username')) : $('site')).focus()), 250);
}
$('eye').addEventListener('click', () => { const p = $('password'); p.type = p.type === 'password' ? 'text' : 'password'; });
$('loginForm').addEventListener('submit', async (e) => {
  e.preventDefault();
  const body = { site: $('site').value, username: $('username').value, password: $('password').value || (editing ? '__keep__' : ''), alt: $('alt').value, brand: $('brand').checked, quiet: true };
  try {
    const j = await post('vault-save', body);
    $('password').value = ''; $('alt').value = ''; haptic('success');
    note(j.text.replace(/\*\*/g, ''), false, 5000);
    if (q.get('site') && !editing) setTimeout(() => { try { tg?.close(); } catch { loadList(); } }, 1600); else loadList();
  } catch (err) { haptic('error'); note(err.message, true); }
});
$('keyForm').addEventListener('submit', async (e) => {
  e.preventDefault();
  try { const j = await post('vault-save', { kind: 'secret', name: $('kname').value, value: $('kvalue').value }); $('kvalue').value = ''; haptic('success'); note(j.text); loadList(); }
  catch (err) { haptic('error'); note(err.message, true); }
});
$('codeForm').addEventListener('submit', async (e) => {
  e.preventDefault();
  try { const j = await post('vault-code', { task: q.get('task') || '', code: $('code').value }); $('code').value = ''; haptic('success'); note(j.text); setTimeout(() => { try { tg?.close(); } catch { /* */ } }, 1200); }
  catch (err) { haptic('error'); note(err.message, true); }
});
$('addLogin').addEventListener('click', () => openLogin());
$('addKey').addEventListener('click', () => { view('keyView'); setTimeout(() => $('kname').focus(), 250); });
$('cancelLogin').addEventListener('click', () => loadList());
$('cancelKey').addEventListener('click', () => loadList());
try { tg?.BackButton?.onClick(() => { if (!$('listView').hidden || !$('codeView').hidden) { try { tg.close(); } catch { /* */ } } else loadList(); }); } catch { /* old */ }
function start() {
  if (tg) { tg.ready(); tg.expand(); try { tg.setHeaderColor?.('bg_color'); } catch { /* old */ } }
  const p = tg?.themeParams ?? {}, st = document.documentElement.style;
  for (const [k, v] of Object.entries({ bg_color: '--tg-theme-bg-color', text_color: '--tg-theme-text-color', hint_color: '--tg-theme-hint-color', button_color: '--tg-theme-button-color', button_text_color: '--tg-theme-button-text-color', secondary_bg_color: '--tg-theme-secondary-bg-color' })) if (p[k]) st.setProperty(v, p[k]);
  if (!tg?.initData) { note('Open this from your Alienus chat (/vault).', true, 60000); return; }
  if (q.get('code')) { view('codeView'); if (q.get('site')) $('codeTitle').textContent = `Code for ${q.get('site')}`; setTimeout(() => $('code').focus(), 300); return; }
  if (q.get('site')) { openLogin(null, q.get('site')); return; }
  loadList();
}
start();
