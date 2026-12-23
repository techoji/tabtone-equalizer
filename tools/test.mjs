// End-to-end check in real Chrome: real tab audio, real popup, measured output levels.  Run: node tools/test.mjs  (or two halves side by side: test.mjs a, test.mjs b)
import { launch, sleep, silentExtension } from './chrome.mjs';
import { tmpdir } from 'node:os';
import http from 'node:http';
import { writeFileSync } from 'node:fs';
import assert from 'node:assert/strict';

const SR = 48000;
function wav(fn, sec = 40) {
  const n = SR * sec, b = Buffer.alloc(44 + n * 8);                     // 32-bit float: exact even when very quiet
  b.write('RIFF', 0); b.writeUInt32LE(36 + n * 8, 4); b.write('WAVEfmt ', 8); b.writeUInt32LE(16, 16);
  b.writeUInt16LE(3, 20); b.writeUInt16LE(2, 22); b.writeUInt32LE(SR, 24); b.writeUInt32LE(SR * 8, 28);
  b.writeUInt16LE(8, 32); b.writeUInt16LE(32, 34); b.write('data', 36); b.writeUInt32LE(n * 8, 40);
  for (let i = 0; i < n; i++) fn(i / SR).forEach((v, c) => b.writeFloatLE(v, 44 + i * 8 + c * 4));
  return b;
}
const tone = (f, a) => t => a * Math.sin(2 * Math.PI * f * t);
const QUIET = 100;            // tones are sent 40 dB down (inaudible) and scaled back up when measured
const files = {
  '/both.wav': wav(t => [tone(1000, 0.1 / QUIET)(t), tone(1000, 0.1 / QUIET)(t)]),
  '/left.wav': wav(t => [tone(1000, 0.1 / QUIET)(t), 0]),
  '/loud.wav': wav(t => [tone(1000, 0.7)(t), tone(1000, 0.7)(t)])
};
const srv = http.createServer((q, r) => {
  const f = files[q.url];
  r.setHeader('content-type', f ? 'audio/wav' : 'text/html');
  r.end(f || `<title>Demo ${q.url}</title><audio loop></audio>`);
}).listen(0, '127.0.0.1');
await new Promise(r => srv.once('listening', r));
const base = `http://127.0.0.1:${srv.address().port}`;

const b = await launch();
let failed = 0, part = '';
const want = process.argv[2];
const step = async (name, fn) => { if (want && part && part !== want) return; try { const r = await Promise.race([fn(), sleep(9000).then(() => { throw new Error('timed out'); })]); console.log('PASS', name, r ?? ''); } catch (e) { failed++; console.log('FAIL', name, '\n    ', e.message.split('\n').slice(0, 6).join('\n     ')); } };
const near = (x, want, tol, what = '') => assert.ok(Math.abs(x - want) <= tol, `${what} got ${x}, want ${want} ±${tol}`);

const { id } = await b.cdp('Extensions.loadUnpacked', { path: silentExtension() });
await sleep(800);
const find = async (type, url) => (await b.targets()).filter(t => t.type === type && t.url.startsWith(url)).at(-1);
const sw = await b.attach((await find('service_worker', `chrome-extension://${id}`)).targetId);
const logs = [sw.logs];

async function page(path, file) {
  const p = await b.open(base + path);
  await p.ev(`(async () => { const a = document.querySelector('audio'); a.src = '/${file}'; await a.play(); })()`);
  return p;
}
async function popup(p) {
  await b.cdp('Target.activateTarget', { targetId: p.targetId });
  const info = (await b.cdp('Target.getTargetInfo', { targetId: p.targetId })).targetInfo;
  const tab = (await b.targets()).filter(t => t.type === 'tab' && t.url === info.url).at(-1);
  await b.cdp('Extensions.triggerAction', { id, targetId: tab.targetId });
  await sleep(900);
  const t = await find('page', `chrome-extension://${id}/popup.html`);
  assert.ok(t, 'popup did not open');
  const a = await b.attach(t.targetId);
  logs.push(a.logs);
  return a;
}
const closePopup = async pop => { await b.cdp('Target.closeTarget', { targetId: pop.targetId }); await sleep(300); };
// Peak output of the edited tab, asked from the engine over its own link.
const peaks = async (pop, tabId) => {
  await sleep(450);
  return pop.ev(`new Promise(ok => { const p = chrome.runtime.connect({ name: 'panel' });
    p.onMessage.addListener(m => { if (m.t === 'frame') { ok(m.peaks?.map(v => v * ${QUIET}) || null); p.disconnect(); } }); p.postMessage({ t: 'frame', tabId: ${tabId} }); })`);
};
const db = v => 20 * Math.log10(v);
const shot = async (pop, name) => writeFileSync(`${process.env.TT_TMP || tmpdir()}/${name}.png`, Buffer.from((await pop.s('Page.captureScreenshot', {})).data, 'base64'));

const p1 = await page('/one', 'both.wav');
const tabId = await sw.ev(`chrome.tabs.query({}).then(t => t.find(x => (x.url || x.pendingUrl || '').includes('/one') || x.active)?.id)`);
let pop = await popup(p1);
const $ = s => `document.querySelector(${JSON.stringify(s)})`;
const field = (sel, v) => pop.ev(`(() => { const e = ${$(sel)}; e.value = ${JSON.stringify(String(v))}; e.dispatchEvent(new Event('change')); })()`);
const mouse = (type, x, y, more = {}) => pop.s('Input.dispatchMouseEvent', { type, x, y, button: 'left', buttons: type === 'mouseReleased' ? 0 : 1, clickCount: 1, ...more });
const click = async sel => { const r = await pop.ev(`(() => { const r = ${$(sel)}.getBoundingClientRect(); return [r.x + r.width / 2, r.y + r.height / 2]; })()`); await mouse('mousePressed', ...r); await mouse('mouseReleased', ...r); await sleep(200); };

await step('popup opens, right size, all text translated', async () => {
  const r = await pop.ev(`({ w: innerWidth, h: innerHeight, sw: document.documentElement.scrollWidth, sh: document.documentElement.scrollHeight, title: ${$('#tabTitle')}.textContent, power: ${$('#power')}.innerText, raw: [...document.querySelectorAll('[data-i18n]')].filter(e => !e.textContent || e.textContent === e.dataset.i18n && e.textContent !== 'q').length })`);
  assert.equal(r.title, 'Demo /one'); assert.equal(r.raw, 0);
  assert.ok(r.sh <= r.h + 1 && r.sw <= r.w && r.h <= 600, JSON.stringify(r));
  await shot(pop, 'off');
  return JSON.stringify(r);
});
await step('turn on', async () => {
  await click('#power'); await sleep(1500);
  assert.equal(await pop.ev(`${$('#power')}.getAttribute('aria-pressed')`), 'true', await pop.ev(`${$('#toast')}.textContent`));
  assert.equal(await sw.ev(`chrome.action.getBadgeText({ tabId: ${tabId} })`), 'EQ');
});
if (failed) { await b.close(); process.exit(1); }
await step('flat curve leaves the level unchanged', async () => { const p = await peaks(pop, tabId); near(db(p[0]), -20, 0.15); near(db(p[1]), -20, 0.15); return p.map(db).map(x => x.toFixed(2)).join(' / ') + ' dBFS'; });
part = 'a';
await pop.ev(`document.querySelectorAll('#points button')[6].focus()`); await field('#fF', '1k');
await step('dragging a point on the graph changes the sound', async () => {
  const r = await pop.ev(`(() => { const e = document.querySelectorAll('#points button')[6].getBoundingClientRect(); return [e.x + 15, e.y + 15]; })()`);
  await mouse('mousePressed', ...r);
  for (let k = 1; k <= 10; k++) await mouse('mouseMoved', r[0], r[1] - k * 8);
  await shot(pop, 'drag');
  await mouse('mouseReleased', r[0], r[1] - 80);
  const g = await pop.ev(`parseFloat(${$('#fG')}.value.replace(',', '.'))`);
  assert.ok(g > 8, `gain ${g}`); assert.equal(await pop.ev(`${$('#band')}.hidden`), true);
  const p = await peaks(pop, tabId); near(db(p[0]), -20 + g, 0.3); return `gain ${g} dB, output ${db(p[0]).toFixed(2)} dBFS`;
});
await step('horizontal drag changes frequency', async () => {
  const r = await pop.ev(`(() => { const e = document.querySelectorAll('#points button')[6].getBoundingClientRect(); return [e.x + 15, e.y + 15]; })()`);
  await mouse('mousePressed', ...r); for (let k = 1; k <= 6; k++) await mouse('mouseMoved', r[0] + k * 10, r[1]); await mouse('mouseReleased', r[0] + 60, r[1]);
  const f = await pop.ev(`${$('#fF')}.value`); assert.ok(parseFloat(f.replace(',', '.')) > 1.5, f); return f;
});
await step('clicking a point opens its card, clicking away closes it', async () => {
  await click('#points button:nth-child(7)'); await shot(pop, 'card'); assert.equal(await pop.ev(`${$('#band')}.hidden`), false);
  await click('h1'); assert.equal(await pop.ev(`${$('#band')}.hidden`), true);
});
await step('typed values', async () => { await pop.ev(`document.querySelectorAll('#points button')[6].focus()`); await field('#fF', '1k'); await field('#fG', '-12'); near(db((await peaks(pop, tabId))[0]), -32, 0.3); });
await step('hold Original = untouched sound, release = back', async () => {
  const r = await pop.ev(`(() => { const r = ${$('#compare')}.getBoundingClientRect(); return [r.x + 9, r.y + 9]; })()`);
  await mouse('mousePressed', ...r); near(db((await peaks(pop, tabId))[0]), -20, 0.2);
  await mouse('mouseReleased', ...r); near(db((await peaks(pop, tabId))[0]), -32, 0.3);
});
await step('save, apply, overwrite, delete, undo a preset', async () => {
  const names = () => pop.ev(`[...document.querySelectorAll('#chips [data-own]')].map(e => e.textContent)`);
  const save = async n => { await pop.ev(`${$('#saveName')}.value = ${JSON.stringify(n)}; ${$('#save')}.requestSubmit()`); await sleep(500); };
  await save('Мой <b>"тест"'); assert.deepEqual(await names(), ['Мой <b>"тест"']);
  await pop.ev(`${$('#reset')}.click()`); near(db((await peaks(pop, tabId))[0]), -20, 0.2);
  await pop.ev(`${$('#chips [data-own]')}.click()`); near(db((await peaks(pop, tabId))[0]), -32, 0.3);
  assert.equal(await pop.ev(`document.querySelectorAll('#chips .on').length`), 1);
  await save('Мой <b>"тест"'); assert.equal((await names()).length, 1);
  await click('#delete'); await sleep(500); assert.equal((await names()).length, 0);
  await click('#toast button'); await sleep(400); assert.equal((await names()).length, 1);
});
await step('preset menu: opens, applies, names the choice, closes', async () => {
  const label = () => pop.ev(`${$('#pick span')}.textContent`), hidden = () => pop.ev(`${$('#menu')}.hidden`);
  await click('#pick'); assert.equal(await hidden(), false); await shot(pop, 'menu');
  await click('#presets button:nth-child(2)'); assert.equal(await label(), 'Voice'); assert.equal(await hidden(), false);
  near(db((await peaks(pop, tabId))[0]), -20, 6);
  await click('#chips button'); assert.equal(await label(), 'Мой <b>"тест"');
  await click('h1'); assert.equal(await hidden(), true);
});
await step('closing and reopening the popup keeps sound and settings', async () => {
  await closePopup(pop); pop = await popup(p1);
  assert.equal(await pop.ev(`${$('#power')}.getAttribute('aria-pressed')`), 'true');
  near(db((await peaks(pop, tabId))[0]), -32, 0.3);
  assert.equal(await pop.ev(`document.querySelectorAll('#chips [data-own]').length`), 1);
});
await step('mono puts a left-only sound in both ears', async () => {
  await pop.ev(`${$('#reset')}.click()`);
  await p1.ev(`(async () => { const a = document.querySelector('audio'); a.src = '/left.wav'; await a.play(); })()`);
  let p = await peaks(pop, tabId); assert.ok(p[1] < 0.001, `right ${p[1]}`);
  await click('label:has(#mono)'); p = await peaks(pop, tabId); near(db(p[0]), -26, 0.3); near(db(p[1]), -26, 0.3);
  await click('label:has(#mono)');
});
await step('300% volume on a loud tab stays below clipping', async () => {
  assert.ok((await peaks(pop, tabId))[0] > 0.01, 'the tab must be captured before anything loud plays');
  await p1.ev(`(async () => { const a = document.querySelector('audio'); a.src = '/loud.wav'; await a.play(); })()`);
  await pop.ev(`(() => { const e = ${$('#vol')}; e.value = 100; e.dispatchEvent(new Event('input')); })()`);
  await sleep(500); const p = (await peaks(pop, tabId)).map(v => v / QUIET); assert.ok(p[0] <= 1 && p[0] > 0.8, p[0]); 
  await pop.ev(`(() => { const e = ${$('#vol')}; e.value = 0; e.dispatchEvent(new Event('input')); })()`);
  return p[0].toFixed(3);
});
await step('volume slider: higher on screen is louder, middle is 100%', async () => {
  const r = await pop.ev(`(() => { const r = ${$('.fader')}.getBoundingClientRect(); return [r.x + r.width / 2, r.y, r.height]; })()`), out = [];
  for (const k of [0.1, 0.9, 0.5]) { await mouse('mousePressed', r[0], r[1] + r[2] * k); await mouse('mouseReleased', r[0], r[1] + r[2] * k); await sleep(100); out.push(parseInt(await pop.ev(`${$('#volOut')}.textContent`))); }
  assert.ok(out[0] > 230 && out[1] < 25 && out[2] === 100, out.join()); return out.join('%, ') + '%';
});
await step('night mode lifts quiet more than loud', async () => {
  await click('label:has(#night)'); await sleep(600); const loud = db((await peaks(pop, tabId))[0] / QUIET) - db(0.7);
  await p1.ev(`(async () => { const a = document.querySelector('audio'); a.src = '/both.wav'; await a.play(); })()`);
  await sleep(1200); const quiet = db((await peaks(pop, tabId))[0]) + 20;
  assert.ok(quiet > loud + 3, `${quiet} vs ${loud}`); await click('label:has(#night)'); return `quiet ${quiet.toFixed(1)} dB, loud ${loud.toFixed(1)} dB`;
});
await step('light theme', async () => { await click('#theme'); await shot(pop, 'light'); await click('#theme'); });
// Whatever happened above, nothing loud may be playing when the tab is released.
await p1.ev(`document.querySelector('audio').src = '/both.wav'; document.querySelector('audio').play()`);
part = 'b';
await step('survives navigation, badge comes back', async () => {
  await closePopup(pop);
  await p1.s('Page.navigate', { url: base + '/moved' }); await sleep(1200);
  await p1.ev(`(async () => { const a = document.querySelector('audio'); a.src = '/both.wav'; await a.play(); })()`);
  assert.equal(await sw.ev(`chrome.action.getBadgeText({ tabId: ${tabId} })`), 'EQ');
  pop = await popup(p1); near(db((await peaks(pop, tabId))[0]), -20, 0.2);
});
let p2, tab2;
await step('second tab has its own settings; both listed', async () => {
  await closePopup(pop); p2 = await page('/two', 'both.wav'); pop = await popup(p2);
  await click('#power'); await sleep(1200);
  await pop.ev(`document.querySelectorAll('#points button')[6].focus()`); await field('#fF', '1k'); await field('#fG', '10');
  tab2 = await sw.ev(`chrome.storage.session.get().then(s => +Object.keys(s).map(k => k.slice(3)).find(k => k != ${tabId}))`);
  near(db((await peaks(pop, tab2))[0]), -10, 0.3); near(db((await peaks(pop, tabId))[0]), -20, 0.2);
  assert.equal(await pop.ev(`document.querySelectorAll('#tabs div').length`), 2);
  await click('[data-view=active]'); await shot(pop, 'two'); await click('[data-view=guide]'); await shot(pop, 'guide'); await click('[data-view=controls]');
});
const row = (n, sel) => `#tabs div:nth-child(${n}) ${sel}`;
await step('switching a tab off in the list and on again', async () => {
  await click('[data-view=active]'); await shot(pop, 'list');
  await click(row(2, '.switch')); near(db((await peaks(pop, tab2))[0]), -20, 0.2);
  assert.equal(await sw.ev(`chrome.action.getBadgeText({ tabId: ${tab2} })`), '');
  assert.equal(await pop.ev(`${$('#power')}.getAttribute('aria-pressed')`), 'false');
  await click(row(2, '.switch')); near(db((await peaks(pop, tab2))[0]), -10, 0.3);
  assert.equal(await sw.ev(`chrome.action.getBadgeText({ tabId: ${tab2} })`), 'EQ');
});
await step('looking at another tab and back keeps the latest settings', async () => {
  await click(row(1, '.link')); assert.match(await pop.ev(`${$('#fG')}.value`), /^0/);
  await click('[data-view=active]'); await click(row(2, '.link')); await pop.ev(`document.querySelectorAll('#points button')[6].focus()`);
  assert.match(await pop.ev(`${$('#fG')}.value`), /^\+10/);
});
await step('All tabs: same sound everywhere, undo gives the old one back', async () => {
  await click('[data-scope=all]'); await shot(pop, 'all');
  near(db((await peaks(pop, tabId))[0]), -10, 0.3); near(db((await peaks(pop, tab2))[0]), -10, 0.3);
  await click('#toast button'); near(db((await peaks(pop, tabId))[0]), -20, 0.2); near(db((await peaks(pop, tab2))[0]), -10, 0.3);
  await click('[data-scope=all]'); await pop.ev(`document.querySelectorAll('#points button')[6].focus()`); await field('#fG', '6');
  near(db((await peaks(pop, tabId))[0]), -14, 0.3); near(db((await peaks(pop, tab2))[0]), -14, 0.3);
});
await step('All tabs: a new tab turns on from one icon click, a stopped one stays off', async () => {
  await closePopup(pop); const p4 = await page('/four', 'both.wav'); pop = await popup(p4); await sleep(900);
  assert.equal(await pop.ev(`${$('#power')}.getAttribute('aria-pressed')`), 'true');
  const tab4 = await pop.ev(`chrome.tabs.query({ active: true, currentWindow: true }).then(t => t[0].id)`);
  near(db((await peaks(pop, tab4))[0]), -14, 0.3);
  await click('#power'); await closePopup(pop); pop = await popup(p4); await sleep(900);
  assert.equal(await pop.ev(`${$('#power')}.getAttribute('aria-pressed')`), 'false');
  await closePopup(pop); await b.cdp('Target.closeTarget', { targetId: p4.targetId }); await sleep(300);
});
await step('This tab only: a change stays in one tab', async () => {
  pop = await popup(p2); await click('[data-scope=one]'); await pop.ev(`document.querySelectorAll('#points button')[6].focus()`); await field('#fG', '10');
  near(db((await peaks(pop, tab2))[0]), -10, 0.3); near(db((await peaks(pop, tabId))[0]), -14, 0.3);
});
await step('closing a tab, then turning the other off, shuts the engine down', async () => {
  await b.cdp('Target.closeTarget', { targetId: p1.targetId }); await sleep(800);
  assert.equal(await sw.ev(`chrome.storage.session.get().then(s => Object.keys(s).filter(k => k.startsWith('on:')).length)`), 1);
  await click('#power'); await sleep(900);
  assert.equal(await pop.ev(`${$('#power')}.getAttribute('aria-pressed')`), 'false');
  assert.equal(await sw.ev(`chrome.runtime.getContexts({ contextTypes: ['OFFSCREEN_DOCUMENT'] }).then(c => c.length)`), 0);
  assert.equal(await sw.ev(`chrome.action.getBadgeText({ tabId: ${tab2} })`), '');
});
await step('can be turned on again', async () => { await click('#power'); await sleep(1200); near(db((await peaks(pop, tab2))[0]), -10, 0.3); });
await step('a tab TabTone was never opened on gives a clear message', async () => {
  await closePopup(pop); const c = await page('/three', 'both.wav');
  const t3 = await sw.ev(`chrome.tabs.query({ active: true }).then(t => t[0].id)`);
  pop = await b.open(`chrome-extension://${id}/popup.html?tab=${t3}`); await pop.ev(`${$('#power')}.click()`); await sleep(700);
  const msg = await pop.ev(`${$('#toast')}.hidden ? '' : ${$('#toast span')}.textContent`); assert.match(msg, /toolbar/); await shot(pop, 'window'); return msg;
});
part = '';
await step('no errors in any console', () => { const bad = logs.flat().filter(l => /^(EXC|error)/.test(l)); assert.deepEqual(bad, []); });

await b.close(); srv.close();
console.log(failed ? `${failed} FAILED` : 'ALL PASSED');
process.exit(failed ? 1 : 0);
