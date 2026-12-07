#!/usr/bin/env node
// Per-core gate in browsers: headless Chromium (playwright-core, /usr/bin/chromium) and
// headless Firefox (system /usr/bin/firefox, plain process + result POST). Local only.
//   node core/libretro/gate/browser.mjs --core sameboy [--cart gbgate] [--browser chromium|firefox]
//        [--rom roms/dist/homebrew-gb/x.gb] [--throttle 4]   (Chromium CPU throttling as a phone stand-in)
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import http from 'node:http';
import { spawn } from 'node:child_process';
import { fileURLToPath } from 'node:url';

const here = path.dirname(fileURLToPath(import.meta.url));
const root = path.resolve(here, '../../..');
const args = Object.fromEntries(process.argv.slice(2).reduce((acc, a, i, all) => {
  if (a.startsWith('--')) acc.push([a.slice(2), all[i + 1] && !all[i + 1].startsWith('--') ? all[i + 1] : true]);
  return acc;
}, []));
const core = args.core ?? 'sameboy';
const rom = typeof args.rom === 'string' ? args.rom : '';
const cart = rom ? path.basename(rom).replace(/\.[^.]+$/, '') : args.cart ?? '';
const browser = args.browser ?? 'chromium';
const throttle = +(args.throttle ?? 1);
const frames = args.frames ?? ""; // empty: the cart's own frames or 3600 (page.html)
const costFrames = args['cost-frames'] ?? 600;
const csp = !!args.csp; // serve with the app's production headers (web/Caddyfile)
const types = { '.html': 'text/html', '.mjs': 'text/javascript', '.js': 'text/javascript', '.wasm': 'application/wasm', '.json': 'application/json' };

let resolveResult;
const result = new Promise((r) => (resolveResult = r));
const server = http.createServer((req, res) => {
  const url = new URL(req.url, 'http://x');
  if (req.method === 'POST' && url.pathname === '/result') {
    let body = '';
    req.on('data', (d) => (body += d));
    req.on('end', () => { res.end('ok'); resolveResult(JSON.parse(body)); });
    return;
  }
  const file = path.join(root, path.normalize(decodeURIComponent(url.pathname)).replace(/^([/\\])+/, ''));
  if (!file.startsWith(root) || !fs.existsSync(file) || fs.statSync(file).isDirectory()) { res.statusCode = 404; return res.end(); }
  res.setHeader('content-type', types[path.extname(file)] ?? 'application/octet-stream');
  if (csp) {
    res.setHeader('Cross-Origin-Opener-Policy', 'same-origin');
    res.setHeader('Cross-Origin-Embedder-Policy', 'require-corp');
    res.setHeader('Cross-Origin-Resource-Policy', 'same-origin');
    res.setHeader('Content-Security-Policy', "default-src 'self'; script-src 'self' 'wasm-unsafe-eval'; style-src 'self' 'unsafe-inline'; img-src 'self' data: blob:; font-src 'self'; connect-src 'self'; media-src 'self' blob:; worker-src 'self' blob:; frame-ancestors 'none'; base-uri 'self'; form-action 'self'");
  }
  fs.createReadStream(file).pipe(res);
});
await new Promise((r) => server.listen(0, '127.0.0.1', r));
const port = server.address().port;
const pageUrl = `http://127.0.0.1:${port}/core/libretro/gate/${csp ? 'page-csp' : 'page'}.html?core=${core}&cart=${rom ? '' : cart}&rom=${encodeURIComponent(rom)}&frames=${frames}&costFrames=${costFrames}`;
const timeout = setTimeout(() => resolveResult({ error: 'timeout' }), 20 * 60 * 1000);

let cleanup = async () => {};
if (browser === 'chromium') {
  const { chromium } = await import('playwright-core');
  const b = await chromium.launch({ executablePath: process.env.CHROMIUM || '/usr/bin/chromium', headless: true, args: ['--mute-audio'] });
  const page = await b.newPage();
  if (throttle > 1) {
    const cdp = await page.context().newCDPSession(page);
    await cdp.send('Emulation.setCPUThrottlingRate', { rate: throttle });
  }
  page.on('console', (m) => process.stderr.write(`[page] ${m.text()}\n`));
  if (csp) page.on('load', async () => process.stderr.write(`[page] crossOriginIsolated=${await page.evaluate(() => crossOriginIsolated)}\n`));
  await page.goto(pageUrl);
  cleanup = () => b.close();
} else {
  const prof = fs.mkdtempSync(path.join(os.tmpdir(), 'mm-backend-ff-'));
  fs.writeFileSync(path.join(prof, 'user.js'), [
    'user_pref("browser.shell.checkDefaultBrowser", false);',
    'user_pref("datareporting.policy.dataSubmissionEnabled", false);',
    'user_pref("toolkit.telemetry.reportingpolicy.firstRun", false);',
    'user_pref("app.update.enabled", false);',
    'user_pref("browser.startup.homepage_override.mstone", "ignore");',
    'user_pref("media.volume_scale", "0.0");',
  ].join('\n'));
  const ff = spawn('/usr/bin/firefox', ['--headless', '--no-remote', '--profile', prof, pageUrl], { stdio: 'ignore' });
  cleanup = async () => { ff.kill('SIGTERM'); fs.rmSync(prof, { recursive: true, force: true }); };
}
const res = await result;
clearTimeout(timeout);
await cleanup();
server.close();
res.core = core; res.cart = cart || undefined; res.browser = browser; res.throttle = throttle;
const out = path.join(here, '..', 'results');
fs.mkdirSync(out, { recursive: true });
fs.writeFileSync(path.join(out, `${core}-${cart || 'default'}-${browser}${throttle > 1 ? '-x' + throttle : ''}${csp ? '-csp' : ''}.json`), JSON.stringify(res, null, 2));
console.log(JSON.stringify(res, null, 2));
process.exit(res.error || !res.pass ? 1 : 0);
