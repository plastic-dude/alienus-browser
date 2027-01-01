// Exit probe: real IP per exit (ipify) + itch.io/login in the worker's real browser (patchright, headful Chrome under xvfb).
import { chromium } from 'patchright';
import { execSync } from 'child_process';
import fs from 'fs';
const exits = [{ id: 'actions-direct', proxy: null }, { id: 'actions-warp', proxy: 'socks5://127.0.0.1:40000' }, { id: 'actions-tor', proxy: 'socks5://127.0.0.1:9050' }];
for (const e of exits) {
  let ip = null;
  try { ip = execSync(`curl -s -m 20 ${e.proxy ? `--socks5-hostname ${e.proxy.replace('socks5://', '')}` : ''} https://api.ipify.org`).toString().trim(); } catch {}
  let verdict = 'not-run', title = '';
  if (ip) {
    const dir = fs.mkdtempSync('/tmp/p-');
    const opts = { headless: false, viewport: null, proxy: e.proxy ? { server: e.proxy } : undefined };
    let ctx = fs.existsSync('/opt/google/chrome/chrome') ? await chromium.launchPersistentContext(dir, { ...opts, channel: 'chrome' }).catch(() => null) : null;
    if (!ctx) ctx = await chromium.launchPersistentContext(dir, opts);
    const pg = ctx.pages()[0] ?? await ctx.newPage();
    try {
      await pg.goto('https://itch.io/login', { timeout: 60000 });
      for (let i = 0; i < 25; i++) { await pg.waitForTimeout(1000); if (await pg.locator('input[name="username"]').count()) break; }
      title = await pg.title();
      verdict = (await pg.locator('input[name="username"]').count()) ? 'PASS login-form' : (/just a moment|attention required/i.test(title) ? 'FAIL cloudflare' : `FAIL other`);
    } catch (err) { verdict = 'ERROR ' + String(err).slice(0, 80); }
    await ctx.close().catch(() => {});
  }
  console.log('EXIT ' + JSON.stringify({ exit: e.id, ip, itch_login: verdict, title: title.slice(0, 40) }));
}
