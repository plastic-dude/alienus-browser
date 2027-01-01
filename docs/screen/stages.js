// v102 launch stages, the Mini App side (mirror of agent/desk_stages_core.ts; test/stages.test.mjs). Only real events:
// every stamp comes from the worker, GitHub's API or this app's own websocket. "Usual" = the server's measured history.
export const STAGES = ['queued', 'machine', 'exit', 'browser', 'screen', 'connecting', 'live'];
export const EVENT = { queued: 'dispatched', machine: 'machine', exit: 'exit', browser: 'browser', screen: 'screen', connecting: 'connecting', live: 'live' };
export const LABEL = { queued: 'Queued', machine: 'Machine started', exit: 'Exit connected', browser: 'Browser starting', screen: 'Screen server up', connecting: 'Connecting', live: 'Live' };
const WAIT = { queued: 'GitHub to assign a machine', machine: 'the machine to set up (container, tools)', exit: 'the network exit', browser: 'the browser and screen server to start', screen: 'your phone to get the screen keys', connecting: 'your phone to reach the screen' };
const ms = (v) => { const n = Date.parse(String(v ?? '')); return Number.isFinite(n) ? n : null; };
export const fmtDur = (x) => { const s = Math.max(0, Math.round(x / 1000)); return s < 60 ? `${s}s` : `${Math.floor(s / 60)}m ${String(s % 60).padStart(2, '0')}s`; };
export const usualText = (u) => !u ? null : u.p90 >= 60000 ? `under ${Math.ceil(u.p90 / 60000)}m` : `under ${Math.max(5, Math.ceil(u.p90 / 5000) * 5)}s`;
/** Rows to draw, at server time `now` (ms). Each: stage, label, state done|current|pending, ms (its own duration/elapsed), note. */
export function bootRows(st, now, usual = {}) {
  const rows = []; let cur = -1;
  STAGES.forEach((s, i) => { if (ms(st[EVENT[s]]) != null) cur = i; });
  STAGES.forEach((s, i) => {
    const a = ms(st[EVENT[s]]), nextAt = i + 1 < STAGES.length ? ms(st[EVENT[STAGES[i + 1]]]) : null;
    const state = i < cur ? 'done' : i === cur ? (s === 'live' ? 'done' : 'current') : 'pending';
    const d = a == null ? null : state === 'done' ? (nextAt ?? a) - a : now - a;
    let note = '';
    if (s === 'exit') note = [st.exit_ip, st.exit_error].filter(Boolean).join(' · '); // v103: a fallback is said
    if (s === 'queued' && st.run_url) note = 'run';
    rows.push({ stage: s, label: LABEL[s], state, ms: s === 'live' ? null : d, note });
  });
  return rows;
}
/** The plain stall line, only once the current stage ran past its measured 90th percentile (no history: nothing). */
export function stallLine(st, now, usual = {}) {
  const cur = [...STAGES].reverse().find((s) => ms(st[EVENT[s]]) != null);
  if (!cur || cur === 'live') return null;
  const u = usual[cur], el = now - ms(st[EVENT[cur]]);
  if (!u || el <= u.p90) return null;
  return `Still waiting for ${WAIT[cur]}, ${fmtDur(el)}; usual is ${usualText(u)}.`;
}
