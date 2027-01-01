// v93 exit pool, worker side: where this browser leaves the internet from. Alienus sends the allowed exits best-first for
// the task's site (cfg.exits, learned from brain_rewards domain 'exit'); the worker starts on the first, and on a wall it
// tries each untried exit once (inside the same caps) before the one Take over message.
//   actions-direct  the runner's own Azure IP (a new VM every run)
//   actions-warp    Cloudflare WARP: wgcf (anonymous device, no account) + wireproxy -> socks5 127.0.0.1:40000
//   actions-tor     Tor -> socks5 127.0.0.1:9050. Alienus only offers it for reads that sign in nowhere.
// Nothing secret: the WARP profile lives on this VM and dies with it. Setup runs only when an exit is first needed.
import { execFile } from 'node:child_process';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const HERE = path.dirname(fileURLToPath(import.meta.url));
const PORT = { 'actions-warp': 40000, 'actions-tor': 9050 };
const SETUP = { 'actions-warp': 'warp', 'actions-tor': 'tor' };
const ready = new Map(); // id -> Promise<boolean>
const run = (cmd, args, ms) => new Promise((res) => execFile(cmd, args, { timeout: ms, maxBuffer: 1 << 20 }, (e, out) => res(e ? null : String(out ?? '').trim())));

export const KNOWN = ['actions-direct', 'actions-warp', 'actions-tor'];
/** Playwright proxy option for an exit (undefined = direct). */
export const proxyFor = (id) => PORT[id] ? { server: `socks5://127.0.0.1:${PORT[id]}` } : undefined;
/** Bring an exit up once (about 20-60 s for WARP, up to 2 min for Tor). true when it answers. */
export function ensureExit(id) {
  if (!PORT[id]) return Promise.resolve(id === 'actions-direct');
  if (!ready.has(id)) ready.set(id, (async () => {
    if (process.env.BW_NO_EXITS) return false; // local tests
    await run('bash', [path.join(HERE, 'exits.sh'), SETUP[id]], 180_000);
    return !!(await ipOf(id));
  })());
  return ready.get(id);
}
/** The public IP an exit shows (ipify through the exit), or null. */
export async function ipOf(id) {
  const args = ['-s', '-m', '12', 'https://api.ipify.org'];
  if (PORT[id]) args.unshift('--socks5-hostname', `127.0.0.1:${PORT[id]}`);
  const ip = await run('curl', args, 15_000);
  return ip && /^[0-9a-f.:]{3,45}$/i.test(ip) ? ip : null;
}
/** The exits still worth a try on a wall: allowed, known, not yet tried on this check. */
export function untried(allowed, tried) {
  return (allowed ?? []).filter((id) => KNOWN.includes(id) && !tried.includes(id));
}
/** The daily health run: every allowed exit's IP (or why it didn't come up). Browses nothing. */
export async function healthReport(allowed) {
  const out = [];
  for (const id of (allowed?.length ? allowed : KNOWN).filter((x) => KNOWN.includes(x))) {
    const up = await ensureExit(id);
    const ip = up ? await ipOf(id) : null;
    out.push(ip ? { id, ip } : { id, error: up ? 'no IP' : 'did not come up' });
  }
  return out;
}
/** The timezone that matches an exit's IP (so the browser's clock agrees with its network), or null. */
export async function tzOf(id) {
  const args = ['-s', '-m', '8', 'http://ip-api.com/json/?fields=timezone'];
  if (PORT[id]) args.unshift('--socks5-hostname', `127.0.0.1:${PORT[id]}`);
  try { return JSON.parse((await run('curl', args, 10_000)) || '{}').timezone || null; } catch { return null; }
}
