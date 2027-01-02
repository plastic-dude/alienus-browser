// Alienus devices (v98): Telegram Mini App to link an iPhone / Android / Windows laptop. Telegram's signed initData proves
// it's David; the per-device key is created server-side and shown here once (only its hash is stored).
const tg = window.Telegram?.WebApp;
const $ = (id) => document.getElementById(id);
const q = new URLSearchParams(location.search);
const FN = /^agent(-staging)?$/.test(q.get('fn') ?? '') ? q.get('fn') : 'agent';
const API = `https://gzcszxeuwnzvdsojbuqc.supabase.co/functions/v1/${FN}`;
const esc = (s) => String(s ?? '').replace(/[&<>"]/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' }[c]));
const haptic = (k) => { try { k === 'success' || k === 'error' ? tg?.HapticFeedback?.notificationOccurred(k) : tg?.HapticFeedback?.impactOccurred('light'); } catch { /* old */ } };
let noteT; function note(t, err = false) { const n = $('note'); n.textContent = t; n.className = `note${err ? ' err' : ''}`; n.hidden = false; clearTimeout(noteT); noteT = setTimeout(() => { n.hidden = true; }, 3500); }
async function post(route, body = {}) { const r = await fetch(`${API}?route=${route}`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ initData: tg?.initData || '', ...body }) }); const j = await r.json().catch(() => ({})); if (!r.ok) throw new Error(j.error || `error ${r.status}`); return j; }
const ago = (t) => { if (!t) return 'never used'; const m = Math.round((Date.now() - Date.parse(t)) / 60000); return m < 60 ? `used ${m} min ago` : m < 1440 ? `used ${Math.round(m / 60)} h ago` : `used ${Math.round(m / 1440)} d ago`; };
async function load() {
  $('listView').hidden = false; $('setupView').hidden = true;
  let j; try { j = await post('dev-list'); } catch (e) { note(e.message, true); return; }
  const L = $('devs'); L.innerHTML = j.devices.length ? '' : '<div class="empty">Nothing linked yet.</div>';
  for (const d of j.devices) {
    const el = document.createElement('div'); el.className = 'item';
    el.innerHTML = `<div class="t"><b>${esc(d.name)}</b><span>${esc(d.platform)} · ${ago(d.last_seen)}${d.last_op ? ` (${esc(d.last_op)})` : ''}</span></div><button type="button" class="del">Revoke</button>`;
    el.querySelector('button').addEventListener('click', () => { const go = async (ok) => { if (!ok) return; await post('dev-revoke', { id: d.id }); haptic('success'); load(); }; try { tg.showConfirm(`Revoke ${d.name}? Its shortcut stops working.`, go); } catch { go(confirm('Revoke?')); } });
    L.appendChild(el);
  }
  $('ctxLine').textContent = j.phone_context_at ? `Last calendar/reminders push from your iPhone: ${new Date(j.phone_context_at).toLocaleString()}` : '';
}
for (const b of document.querySelectorAll('#plats button')) b.addEventListener('click', async () => {
  haptic();
  try {
    const j = await post('dev-add', { platform: b.dataset.p });
    $('listView').hidden = true; $('setupView').hidden = false; window.scrollTo(0, 0);
    $('setupTitle').textContent = `Set up ${j.name}`;
    $('key').textContent = j.auth || `Bearer ${j.key}`; $('inbox').textContent = j.inbox;
    const keyed = /[?&]key=/.test(j.inbox || ''); $('inboxHint').hidden = !keyed; $('hdrBox').open = !keyed;
    $('backupBox').hidden = !j.inbox_backup; if (j.inbox_backup) $('inboxBackup').textContent = j.inbox_backup;
    $('checkLine').hidden = !j.check; if (j.check) $('checkLine').innerHTML = `Quick check: open <a href="${esc(j.check)}" target="_blank" rel="noopener">${esc(j.check)}</a> in Safari. It should say “Alienus inbox reachable ✓”.`;
    if (j.check) $('checkLine').querySelector('a').onclick = (e) => { try { tg.openLink(j.check); e.preventDefault(); } catch { /* plain link */ } };
    $('more').innerHTML = j.platform === 'iphone' ? `<h3>Calendar push URL</h3><div class="copy"><code id="ctx">${esc(j.context)}</code><button type="button" data-copy="ctx">Copy</button></div><h3>Reminders-to-iPhone URL</h3><div class="copy"><code id="out">${esc(j.outbox)}</code><button type="button" data-copy="out">Copy</button></div>` : '';
    $('steps').innerHTML = j.steps.map((s) => `<h3>${esc(s.title)}</h3><ol>${s.steps.map((x) => `<li>${esc(x)}</li>`).join('')}</ol>`).join('');
    $('scriptBox').hidden = !j.script; if (j.script) $('script').textContent = j.script;
    wireCopy(); haptic('success');
  } catch (e) { haptic('error'); note(e.message, true); }
});
function wireCopy() {
  for (const b of document.querySelectorAll('[data-copy]')) b.onclick = async () => {
    const t = $(b.dataset.copy).textContent;
    try { await navigator.clipboard.writeText(t); note('Copied'); haptic('success'); }
    catch { const r = document.createRange(); r.selectNodeContents($(b.dataset.copy)); const s = getSelection(); s.removeAllRanges(); s.addRange(r); note('Selected: tap Copy in the menu'); }
  };
}
$('doneSetup').addEventListener('click', () => { $('key').textContent = ''; $('script').textContent = ''; load(); });
try { tg?.BackButton?.onClick(() => { if (!$('setupView').hidden) load(); else tg.close(); }); tg?.BackButton?.show(); } catch { /* old */ }
(function start() {
  if (tg) { tg.ready(); tg.expand(); try { tg.setHeaderColor?.('bg_color'); } catch { /* old */ } }
  const p = tg?.themeParams ?? {}, st = document.documentElement.style;
  for (const [k, v] of Object.entries({ bg_color: '--tg-theme-bg-color', text_color: '--tg-theme-text-color', hint_color: '--tg-theme-hint-color', button_color: '--tg-theme-button-color', button_text_color: '--tg-theme-button-text-color', secondary_bg_color: '--tg-theme-secondary-bg-color' })) if (p[k]) st.setProperty(v, p[k]);
  if (!tg?.initData) { note('Open this from your Alienus chat (/phone).', true); return; }
  load();
})();
