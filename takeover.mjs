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
import dns from 'node:dns';
import https from 'node:https';

export const SESSION_MAX_MS = 360 * 60_000; // v99: no fixed length (the worker ends it on Done, 30 min idle, or the 6 h job limit)
export const ALLOWED_ORIGINS = ['https://plastic-dude.github.io'];
const VNC_PORT = 5900 + Math.floor(Math.random() * 50), BRIDGE_PORT = 6100 + Math.floor(Math.random() * 500);

const rand = (n) => crypto.randomBytes(n).toString('base64url');
const has = (cmd) => spawnSync('sh', ['-c', `command -v ${cmd}`], { stdio: 'ignore' }).status === 0;
// v107: Debian/Ubuntu ship TigerVNC as x0tigervncserver / tigervncpasswd with x0vncserver / vncpasswd as alternatives
// v109: the x0vncserver name is a Perl wrapper that forks the real X0tigervnc into the background, so the process we
// start exits at once and SIGTERM to it stops nothing (seen on a live re-fit: the old server kept the port). The real
// binary is started directly when it exists, and every server on our port is stopped by its command line as well.
const X0 = () => (has('X0tigervnc') ? 'X0tigervnc' : has('x0vncserver') ? 'x0vncserver' : has('x0tigervncserver') ? 'x0tigervncserver' : null);
const VPW = () => (has('vncpasswd') ? 'vncpasswd' : has('tigervncpasswd') ? 'tigervncpasswd' : null);
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

/** The tools come from the workflow's background install; wait for them, or install here as a last resort. */
async function ensureTools(timeoutMs = 120_000) {
  const until = Date.now() + timeoutMs;
  const vncOk = () => has('x11vnc') || (X0() && VPW());
  // v107: the background install puts TigerVNC and x11vnc in together; wait for TigerVNC a little longer when only x11vnc is there
  while (Date.now() < until && !(vncOk() && has('cloudflared') && (X0() || fs.existsSync('/tmp/.tools-done') || Date.now() > until - timeoutMs + 20_000))) await sleep(1000);
  if (!has('x11vnc') && process.getuid?.() === 0) spawnSync('sh', ['-c', 'apt-get install -y -qq x11vnc >/dev/null 2>&1 || (apt-get update -qq >/dev/null 2>&1 && apt-get install -y -qq x11vnc >/dev/null 2>&1)'], { stdio: 'ignore', timeout: 180_000 });
  if (!has('cloudflared')) {
    const arch = process.arch === 'arm64' ? 'arm64' : 'amd64';
    spawnSync('sh', ['-c', `curl -sL -o /tmp/cloudflared https://github.com/cloudflare/cloudflared/releases/latest/download/cloudflared-linux-${arch} && chmod +x /tmp/cloudflared`], { stdio: 'ignore', timeout: 120_000 });
  }
  return { x11vnc: has('x11vnc'), tiger: process.env.BW_VNC !== 'x11vnc' && X0() && VPW() ? { server: X0(), passwd: VPW() } : null, cloudflared: has('cloudflared') ? 'cloudflared' : (fs.existsSync('/tmp/cloudflared') ? '/tmp/cloudflared' : null) };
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
  const t0 = Date.now();
  const tools = await ensureTools();
  const timing = { tools_ms: Date.now() - t0 };
  if (!(tools.x11vnc || tools.tiger) || !tools.cloudflared || !display) throw new Error(`takeover tools missing (vnc ${tools.x11vnc || tools.tiger ? 'ok' : 'no'}, cloudflared ${tools.cloudflared ? 'ok' : 'no'}, display ${display ? 'ok' : 'no'})`);
  const path = crypto.randomBytes(32).toString('hex');
  const full = rand(6).slice(0, 8), view = rand(6).slice(0, 8); // VNC auth uses 8 chars; the 256-bit path is the real key
  const pf = `/tmp/.vncpw-${rand(6)}`;
  const procs = [];
  const vncUp = async () => { for (let i = 0; i < 40; i++) { if (await new Promise((r) => { const s = net.connect(VNC_PORT, '127.0.0.1', () => { s.destroy(); r(true); }); s.on('error', () => r(false)); })) return true; await sleep(250); } return false; };
  // v107: TigerVNC's scraping server first. It speaks Continuous Updates + Fence (noVNC asks for both), so frames stream
  // without a round trip each: in a controlled test (real Chromium on Xvfb, 240 ms RTT) scrolling went from 0.4-2.7 fps
  // on x11vnc to 5.5 fps at 3 Mbit/s and 32 fps at 20 Mbit/s, and a keystroke came back in RTT+15 ms instead of RTT+40-60.
  // Its password file holds the full and the view-only password (vncpasswd -f); it is re-read on every (re)connect, so it
  // stays until the session ends. x11vnc stays as the fallback.
  // v109: the screen server can move to another X screen (a phone desktop re-fitted live): same port, same passwords,
  // so the Mini App's reconnect lands on the new screen. The password file is rewritten each start (x11vnc deletes it).
  let vncProc = null;
  const startVnc = async (disp) => {
    if (tools.tiger) {
      const r = spawnSync(tools.tiger.passwd, ['-f'], { input: `${full}\n${view}\n`, timeout: 10_000 });
      if (r.status === 0 && r.stdout?.length >= 16) {
        fs.writeFileSync(pf, r.stdout, { mode: 0o600 });
        const v = spawn(tools.tiger.server, ['-display', disp, '-rfbport', String(VNC_PORT), '-localhost', '-SecurityTypes', 'VncAuth', '-PasswordFile', pf, '-AlwaysShared', '-FrameRate', '60', '-PollingCycle', '20'], { stdio: 'ignore' });
        if (await vncUp() && v.exitCode === null) { vncProc = v; return 'tigervnc'; }
        try { v.kill('SIGTERM'); } catch { /* gone */ }
      }
    }
    if (!tools.x11vnc) throw new Error('the screen server did not start (TigerVNC failed and x11vnc is missing)');
    fs.writeFileSync(pf, `${full}\n__BEGIN_VIEWONLY__\n${view}\n`, { mode: 0o600 });
    const vnc = spawn('x11vnc', ['-display', disp, '-rfbport', String(VNC_PORT), '-localhost', '-forever', '-shared', '-passwdfile', `rm:${pf}`, '-quiet', '-xkb', '-ncache', '0', '-cursor', 'most', '-wait', '5', '-defer', '5', '-nonap'], { stdio: 'ignore' });
    vncProc = vnc; await vncUp(); return 'x11vnc';
  };
  const portFree = () => new Promise((r) => { const s = net.connect(VNC_PORT, '127.0.0.1', () => { s.destroy(); r(false); }); s.on('error', () => r(true)); });
  const vncDown = async () => {
    const v = vncProc; vncProc = null; if (!v) return 'none';
    try { v.kill('SIGTERM'); } catch { /* gone */ }
    for (let i = 0; i < 30 && v.exitCode === null && v.signalCode === null; i++) await sleep(100);
    if (v.exitCode === null && v.signalCode === null) { try { v.kill('SIGKILL'); } catch { /* gone */ } await sleep(200); }
    if (!(await portFree())) { spawnSync('sh', ['-c', `pkill -TERM -f -- 'rfbport[ =]${VNC_PORT}( |$)' ; sleep 0.5; pkill -KILL -f -- 'rfbport[ =]${VNC_PORT}( |$)'`], { stdio: 'ignore', timeout: 5000 }); } // a forked wrapper child
    for (let i = 0; i < 30 && !(await portFree()); i++) await sleep(100); // the new server must get the port, not find the old one answering
    return (await portFree()) ? 'down' : 'port still busy';
  };
  const server = await startVnc(display);
  timing.vnc_ms = Date.now() - t0; timing.server = server;
  const state = { conns: 0, closed: false, everConnected: false, lastConn: 0 };
  const br = await bridge(path, state);
  // v103: the quick tunnel is asked for up to twice: QUIC first, then HTTP/2 (UDP to Cloudflare's edge can be refused on a
  // runner). The reason cloudflared gave (URLs stripped, nothing secret) goes into the error so a failure is explained.
  const stop = () => { state.closed = true; br.close(); for (const p of [...procs, vncProc]) { try { p?.kill('SIGTERM'); } catch { /* gone */ } } try { spawnSync('sh', ['-c', `pkill -TERM -f -- 'rfbport[ =]${VNC_PORT}( |$)'`], { stdio: 'ignore', timeout: 3000 }); } catch { /* none */ } try { fs.rmSync(pf, { force: true }); } catch { /* gone */ } };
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
  timing.tunnel_ms = Date.now() - t0; timing.tunnel_tries = why.length + (host ? 1 : 0);
  if (!host) { stop(); throw new Error(`the free tunnel did not come up (${why.join('; ')})`); }
  // the quick tunnel needs a few seconds before its DNS name answers. v116: checked through public resolvers, not the
  // runner's own (see waitTunnel).
  const w = await waitTunnel(host);
  timing.dns_ms = w.ms; timing.tunnel_check = w.how;
  timing.ready_ms = Date.now() - t0;
  const vncPs = () => { try { return String(spawnSync('sh', ['-c', "ps -eo pid,ppid,args | grep -E 'vnc' | grep -v grep | cut -c1-90"], { encoding: 'utf8', timeout: 3000 }).stdout ?? '').trim().split('\n').slice(0, 6); } catch { return []; } };
  const rebind = async (disp) => { const t = Date.now(); const before = vncPs(); const pid = vncProc?.pid ?? null; const down = await vncDown(); const mid = vncPs(); timing.server = await startVnc(disp); return { server: timing.server, down, display: disp, alive: vncProc ? vncProc.exitCode === null : false, ms: Date.now() - t, pid, ...(down !== 'down' ? { before, mid, after: vncPs() } : {}) }; }; // v109
  return { secrets: { wss: `wss://${host}/${path}`, full, view }, state, stop, timing, rebind };
}

/** v116: wait until a fresh quick tunnel answers (two 404s from our bridge in a row). Launches took 45 s longer now and
 * then (2 of 17 on 2027-01-01/02, one of them the "slow Firefox" at 103 s): the old check fetched the host through the
 * runner's resolver, whose first lookup came before the name existed, so every retry hit the cached "no such host" and
 * the loop ran out all 30 tries x 1.5 s = 45 s (the screen then worked at once: the phone's resolver had no stale answer).
 * Now the name is looked up through public resolvers (1.1.1.1 / 8.8.8.8) and the check connects to that address with the
 * tunnel's name as SNI/Host, so no local cache is involved; the system path stays as a fallback. Capped at 30 s. */
export async function waitTunnel(host, o = {}) {
  const t0 = Date.now(), cap = o.capMs ?? 30_000;
  const resolve = o.resolve ?? publicResolve, probe = o.probe ?? probeVia, sys = o.system ?? systemProbe, nap = o.sleep ?? sleep;
  let okN = 0, ip = null, how = 'none', i = 0, last = '';
  for (; okN < 2 && Date.now() - t0 < cap; i++) {
    if (!ip) ip = await resolve(host).catch(() => null);
    let st = ip ? await probe(ip, host).catch(() => 0) : 0;
    if (st === 404) how = 'public';
    else { // v116b: the public path failing must not reset a working system path (first staging run: every check timed out)
      const s2 = await sys(host).catch(() => 0);
      last = `p${st || (ip ? 'x' : 'nodns')}/s${s2 || 'x'}`;
      if (s2 === 404) { st = 404; how = 'system'; }
    }
    okN = st === 404 ? okN + 1 : 0;
    if (okN < 2) await nap(okN ? 400 : (ip ? 700 : 1000));
  }
  return { ok: okN >= 2, ms: Date.now() - t0, how: okN >= 2 ? how : `timeout ${last}`.slice(0, 24), tries: i };
}
async function publicResolve(host) {
  const r = new dns.promises.Resolver({ timeout: 2000, tries: 1 });
  r.setServers(['1.1.1.1', '8.8.8.8', '1.0.0.1']);
  const a = await r.resolve4(host); return a[0] ?? null;
}
function probeVia(ip, host) {
  return new Promise((res) => {
    const q = https.request({ host: ip, servername: host, port: 443, path: '/', method: 'GET', headers: { host }, timeout: 4000 }, (r) => { r.resume(); res(r.statusCode ?? 0); });
    q.on('timeout', () => { q.destroy(); res(0); }); q.on('error', () => res(0)); q.end();
  });
}
async function systemProbe(host) { const r = await fetch(`https://${host}/`, { signal: AbortSignal.timeout(4000) }); await r.body?.cancel().catch(() => {}); return r.status; }
