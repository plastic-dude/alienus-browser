// Live takeover: David sees (and, unless watch-only, drives) this browser's screen from a Telegram Mini App.
// x11vnc on the job's virtual display (localhost only) -> a tiny WebSocket bridge that answers ONE secret path
// (256-bit random, new for every session) and only the Mini App's origin -> a free cloudflared quick tunnel (HTTPS/WSS).
// Nothing here is ever printed: the tunnel address, path and VNC passwords go to Alienus over the signed channel only,
// and Alienus hands them to David's Mini App only after it validates Telegram initData for David's user id.
import crypto from 'node:crypto';
import fs from 'node:fs';
import net from 'node:net';
import http from 'node:http';
import { spawn, spawnSync } from 'node:child_process';

export const SESSION_MAX_MS = 360 * 60_000; // v99: no fixed length (the worker ends it on Done, 30 min idle, or the 6 h job limit)
export const ALLOWED_ORIGINS = ['https://plastic-dude.github.io'];
const VNC_PORT = 5900 + Math.floor(Math.random() * 50), BRIDGE_PORT = 6100 + Math.floor(Math.random() * 500);

const rand = (n) => crypto.randomBytes(n).toString('base64url');
const has = (cmd) => spawnSync('sh', ['-c', `command -v ${cmd}`], { stdio: 'ignore' }).status === 0;
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

/** The tools come from the workflow's background install; wait for them, or install here as a last resort. */
async function ensureTools(timeoutMs = 120_000) {
  const until = Date.now() + timeoutMs;
  while (Date.now() < until && !(has('x11vnc') && has('cloudflared'))) await sleep(2000);
  if (!has('x11vnc') && process.getuid?.() === 0) spawnSync('sh', ['-c', 'apt-get install -y -qq x11vnc >/dev/null 2>&1 || (apt-get update -qq >/dev/null 2>&1 && apt-get install -y -qq x11vnc >/dev/null 2>&1)'], { stdio: 'ignore', timeout: 180_000 });
  if (!has('cloudflared')) {
    const arch = process.arch === 'arm64' ? 'arm64' : 'amd64';
    spawnSync('sh', ['-c', `curl -sL -o /tmp/cloudflared https://github.com/cloudflare/cloudflared/releases/latest/download/cloudflared-linux-${arch} && chmod +x /tmp/cloudflared`], { stdio: 'ignore', timeout: 120_000 });
  }
  return { x11vnc: has('x11vnc'), cloudflared: has('cloudflared') ? 'cloudflared' : (fs.existsSync('/tmp/cloudflared') ? '/tmp/cloudflared' : null) };
}

/** A minimal WebSocket -> TCP bridge on 127.0.0.1 that only serves /<path> for an allowed Origin. */
async function bridge(path, state) {
  const { WebSocketServer } = await import('ws');
  const server = http.createServer((req, res) => { res.writeHead(404, { 'cache-control': 'no-store' }); res.end(); });
  const wss = new WebSocketServer({ noServer: true, maxPayload: 4 << 20 });
  server.on('upgrade', (req, sock, head) => {
    const ok = req.url === `/${path}` && ALLOWED_ORIGINS.includes(String(req.headers.origin ?? '')) && !state.closed && state.conns < 3;
    if (!ok) { sock.write('HTTP/1.1 404 Not Found\r\n\r\n'); return sock.destroy(); }
    wss.handleUpgrade(req, sock, head, (ws) => {
      state.conns++; state.everConnected = true; state.lastConn = Date.now();
      const tcp = net.connect(VNC_PORT, '127.0.0.1');
      tcp.on('data', (d) => { if (ws.readyState === 1) ws.send(d); });
      ws.on('message', (d) => tcp.write(d));
      const end = () => { state.conns = Math.max(0, state.conns - 1); tcp.destroy(); try { ws.close(); } catch { /* closed */ } };
      ws.on('close', end); ws.on('error', end); tcp.on('close', () => { try { ws.close(); } catch { /* closed */ } }); tcp.on('error', end);
    });
  });
  await new Promise((r) => server.listen(BRIDGE_PORT, '127.0.0.1', r));
  return { close: () => { try { wss.close(); server.close(); } catch { /* closed */ } } };
}

/** Start a session. Returns the secrets for Alienus (never printed) and a stop() handle. */
/** The last meaningful cloudflared line, with every URL/host removed (safe to store). */
export function tunnelReason(buf) {
  const lines = String(buf ?? '').split('\n').map((l) => l.replace(/https?:\/\/\S+/g, '<url>').replace(/[a-z0-9-]+\.trycloudflare\.com/g, '<host>').replace(/^\S+\s+(INF|ERR|WRN|DBG)\s+/, '$1 ').trim()).filter(Boolean);
  const bad = lines.filter((l) => /^(ERR|WRN)|error|fail|429|refused|timeout|exit /i.test(l));
  return ((bad.length ? bad : lines).slice(-2).join(' | ') || 'no output').slice(0, 180);
}

export async function startTakeover({ display = process.env.DISPLAY } = {}) {
  const tools = await ensureTools();
  if (!tools.x11vnc || !tools.cloudflared || !display) throw new Error(`takeover tools missing (x11vnc ${tools.x11vnc ? 'ok' : 'no'}, cloudflared ${tools.cloudflared ? 'ok' : 'no'}, display ${display ? 'ok' : 'no'})`);
  const path = crypto.randomBytes(32).toString('hex');
  const full = rand(6).slice(0, 8), view = rand(6).slice(0, 8); // VNC auth uses 8 chars; the 256-bit path is the real key
  const pf = `/tmp/.vncpw-${rand(6)}`;
  fs.writeFileSync(pf, `${full}\n__BEGIN_VIEWONLY__\n${view}\n`, { mode: 0o600 });
  const procs = [];
  const vnc = spawn('x11vnc', ['-display', display, '-rfbport', String(VNC_PORT), '-localhost', '-forever', '-shared', '-passwdfile', `rm:${pf}`, '-noxdamage', '-quiet', '-xkb', '-ncache', '0', '-cursor', 'most'], { stdio: 'ignore' });
  procs.push(vnc);
  for (let i = 0; i < 40; i++) { if (await new Promise((r) => { const s = net.connect(VNC_PORT, '127.0.0.1', () => { s.destroy(); r(true); }); s.on('error', () => r(false)); })) break; await sleep(250); }
  const state = { conns: 0, closed: false, everConnected: false, lastConn: 0 };
  const br = await bridge(path, state);
  // v103: the quick tunnel is asked for up to twice: QUIC first, then HTTP/2 (UDP to Cloudflare's edge can be refused on a
  // runner). The reason cloudflared gave (URLs stripped, nothing secret) goes into the error so a failure is explained.
  const stop = () => { state.closed = true; br.close(); for (const p of procs) { try { p.kill('SIGTERM'); } catch { /* gone */ } } try { fs.rmSync(pf, { force: true }); } catch { /* gone */ } };
  let host = null; const why = [];
  for (const proto of ['quic', 'http2']) {
    const cf = spawn(tools.cloudflared, ['tunnel', '--no-autoupdate', '--protocol', proto, '--url', `http://127.0.0.1:${BRIDGE_PORT}`], { stdio: ['ignore', 'pipe', 'pipe'] });
    procs.push(cf);
    const r = await new Promise((resolve) => {
      let buf = ''; const t = setTimeout(() => resolve({ host: null, buf }), proto === 'quic' ? 40_000 : 45_000);
      const on = (d) => { buf += d.toString(); const m = buf.match(/https:\/\/([a-z0-9-]+\.trycloudflare\.com)/); if (m) { clearTimeout(t); resolve({ host: m[1], buf }); } if (buf.length > 20000) buf = buf.slice(-4000); };
      cf.stdout.on('data', on); cf.stderr.on('data', on); cf.on('exit', (c) => { clearTimeout(t); resolve({ host: null, buf: buf + `\nexit ${c}` }); });
    });
    if (r.host) { host = r.host; break; }
    try { cf.kill('SIGTERM'); } catch { /* gone */ }
    why.push(`${proto}: ${tunnelReason(r.buf)}`);
  }
  if (!host) { stop(); throw new Error(`the free tunnel did not come up (${why.join('; ')})`); }
  // the quick tunnel needs a few seconds before its DNS name answers
  let okN = 0; for (let i = 0; i < 30 && okN < 2; i++) { try { const r = await fetch(`https://${host}/`, { signal: AbortSignal.timeout(4000) }); okN = r.status === 404 ? okN + 1 : 0; } catch { okN = 0; } if (okN < 2) await sleep(okN ? 700 : 1500); } // v102: two answers in a row (a fresh quick tunnel flaps at first)
  return { secrets: { wss: `wss://${host}/${path}`, full, view }, state, stop };
}
