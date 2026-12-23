// Drives a throwaway Chrome profile over the DevTools pipe: no dependencies, never touches the user's own profile.
import { spawn } from 'node:child_process';
import { mkdtempSync, cpSync, readFileSync, writeFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { tmpdir } from 'node:os';
import path from 'node:path';

// Nothing in these tools may be heard. Chrome's own mute flags also silence tab capture, so instead:
//  1. this copy of the extension plays into a null device;
//  2. pages play test signals at -60 dBFS, and louder ones only while captured, when Chrome
//     itself keeps the tab's sound away from the speakers.
export function silentExtension() {
  const dir = mkdtempSync(path.join(process.env.TT_TMP || tmpdir(), 'tabtone-ext-'));
  cpSync(fileURLToPath(new URL('../extension', import.meta.url)), dir, { recursive: true });
  const file = path.join(dir, 'offscreen.js'), code = readFileSync(file, 'utf8');
  const silent = code.replace('new AudioContext()', "new AudioContext({ sinkId: { type: 'none' } })");
  if (silent === code) throw new Error('could not silence the engine');
  writeFileSync(file, silent);
  return dir;
}

export async function launch(extra = []) {
  const profile = mkdtempSync(path.join(process.env.TT_TMP || tmpdir(), 'tabtone-'));
  const p = spawn(process.env.CHROME || 'C:/Program Files/Google/Chrome/Application/chrome.exe',
    ['--headless=new', '--remote-debugging-pipe', '--enable-unsafe-extension-debugging', '--no-first-run', '--window-size=1400,900', '--screen-info={1600x1000}',
     '--no-default-browser-check', `--user-data-dir=${profile}`, ...extra, 'about:blank'],
    { stdio: ['ignore', 'ignore', 'ignore', 'pipe', 'pipe'] });
  let id = 0, buf = '';
  const wait = new Map(), listeners = [];
  p.stdio[4].setEncoding('utf8').on('data', d => {
    buf += d;
    const parts = buf.split('\0'); buf = parts.pop();
    for (const s of parts) {
      const m = JSON.parse(s);
      if (m.id) { const w = wait.get(m.id); wait.delete(m.id); m.error ? w.no(new Error(w.method + ': ' + m.error.message)) : w.ok(m.result); }
      else listeners.forEach(l => l(m));
    }
  });
  const cdp = (method, params = {}, sessionId) => new Promise((ok, no) => {
    wait.set(++id, { ok, no, method });
    p.stdio[3].write(JSON.stringify({ id, method, params, sessionId }) + '\0');
  });
  const targets = async () => (await cdp('Target.getTargets', { filter: [{}] })).targetInfos;
  async function attach(targetId) {
    const { sessionId } = await cdp('Target.attachToTarget', { targetId, flatten: true });
    const s = (m, a) => cdp(m, a, sessionId);
    const logs = [];
    listeners.push(m => {
      if (m.sessionId !== sessionId) return;
      if (m.method === 'Runtime.exceptionThrown') logs.push('EXC ' + (m.params.exceptionDetails.exception?.description || m.params.exceptionDetails.text));
      if (m.method === 'Runtime.consoleAPICalled') logs.push(m.params.type + ' ' + m.params.args.map(a => a.value ?? a.description).join(' '));
    });
    await s('Runtime.enable');
    const ev = async (expression, userGesture = true) => {
      const r = await s('Runtime.evaluate', { expression, awaitPromise: true, returnByValue: true, userGesture });
      if (r.exceptionDetails) throw new Error(r.exceptionDetails.exception?.description || r.exceptionDetails.text);
      return r.result.value;
    };
    return { s, ev, logs, targetId };
  }
  async function open(url) {
    const { targetId } = await cdp('Target.createTarget', { url });
    const t = await attach(targetId);
    await new Promise(r => setTimeout(r, 700));
    return t;
  }
  return { cdp, targets, attach, open, close: () => cdp('Browser.close').catch(() => {}) };
}
export const sleep = ms => new Promise(r => setTimeout(r, ms));
