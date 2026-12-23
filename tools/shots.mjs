// Store pictures from the real popup.  Run: node tools/shots.mjs en|ru|uk
import { launch, sleep, silentExtension } from './chrome.mjs';
import http from 'node:http';
import { fileURLToPath } from 'node:url';
import { writeFileSync, mkdirSync } from 'node:fs';

const lang = process.argv[2] || 'en', L = ['en', 'ru', 'uk'].indexOf(lang);
const T = {
  s1: ['Shape the sound of any tab', 'Настройте звук любой вкладки', 'Налаштуйте звук будь-якої вкладки'],
  d1: ['Drag points on the curve and hear the change at once', 'Тяните точки на кривой и сразу слышите разницу', 'Тягніть точки на кривій і одразу чуєте різницю'],
  s2: ['Save your own presets', 'Сохраняйте свои пресеты', 'Зберігайте власні пресети'],
  d2: ['Light and dark themes, seven presets to start from', 'Светлая и тёмная темы, семь готовых пресетов', 'Світла й темна теми, сім готових пресетів'],
  s3: ['One tab or all of them at once', 'Одна вкладка или сразу все', 'Одна вкладка або відразу всі'],
  d3: ['Volume up to 300%, night mode and mono', 'Громкость до 300%, ночной режим и моно', 'Гучність до 300%, нічний режим і моно'],
  tabs: [['Evening jazz', 'History podcast'], ['Вечерний джаз', 'Подкаст об истории'], ['Вечірній джаз', 'Подкаст про історію']],
  mine: [['Headphones', 'Kitchen speaker', 'Late films'], ['Наушники', 'Колонка на кухне', 'Ночное кино'], ['Навушники', 'Колонка на кухні', 'Нічне кіно']]
};
const SR = 48000, n = SR * 8, wav = Buffer.alloc(44 + n * 2);
wav.write('RIFF', 0); wav.writeUInt32LE(36 + n * 2, 4); wav.write('WAVEfmt ', 8); wav.writeUInt32LE(16, 16); wav.writeUInt16LE(1, 20);
wav.writeUInt16LE(1, 22); wav.writeUInt32LE(SR, 24); wav.writeUInt32LE(SR * 2, 28); wav.writeUInt16LE(2, 32); wav.writeUInt16LE(16, 34); wav.write('data', 36); wav.writeUInt32LE(n * 2, 40);
let b0 = 0, b1 = 0, b2 = 0;
for (let i = 0; i < n; i++) {                      // pink noise plus a chord: a music-like spectrum
  const w = Math.random() * 2 - 1, t = i / SR;
  b0 = 0.99765 * b0 + w * 0.099; b1 = 0.963 * b1 + w * 0.2965; b2 = 0.57 * b2 + w * 1.0527;
  let v = (b0 + b1 + b2 + w * 0.1848) * 0.07;
  for (const f of [55, 110, 165, 220, 277, 330, 440, 660, 880, 1320]) v += 0.012 * (110 / f) ** 0.5 * Math.sin(2 * Math.PI * f * t);
  wav.writeInt16LE(Math.round(Math.max(-1, Math.min(1, v * 0.9)) * 32767), 44 + i * 2);
}
const srv = http.createServer((q, r) => {
  if (q.url === '/a.wav') { r.setHeader('content-type', 'audio/wav'); return r.end(wav); }
  r.setHeader('content-type', 'text/html; charset=utf-8');
  r.end(`<title>${T.tabs[L][+q.url.slice(1)] || ''}</title><audio loop src="/a.wav"></audio>`);
}).listen(0, '127.0.0.1');
await new Promise(r => srv.once('listening', r));
const base = `http://127.0.0.1:${srv.address().port}`;
const out = fileURLToPath(new URL(`../store/${lang}/`, import.meta.url));
mkdirSync(out, { recursive: true });

const b = await launch([`--lang=${lang}`]);
const { id } = await b.cdp('Extensions.loadUnpacked', { path: silentExtension() });
await sleep(800);
const grab = async t => (await t.s('Page.captureScreenshot', { format: 'png' })).data;

async function popup(p) {
  await b.cdp('Target.activateTarget', { targetId: p.targetId });
  const url = await p.ev('location.href');
  const tab = (await b.targets()).filter(t => t.type === 'tab' && t.url === url).at(-1);
  await b.cdp('Extensions.triggerAction', { id, targetId: tab.targetId });
  await sleep(900);
  return b.attach((await b.targets()).filter(t => t.type === 'page' && t.url.includes('popup.html')).at(-1).targetId);
}
// Turns the equalizer on from the real popup, then shows the same panel as a page, which can be captured at 2x.
async function panel(p) {
  const pop = await popup(p);
  const tabId = await pop.ev(`chrome.tabs.query({ active: true, currentWindow: true }).then(t => t[0].id)`);
  await click(pop, '#power'); await sleep(1000);
  if (await pop.ev(`document.getElementById('power').ariaPressed`) !== 'true') throw new Error('not captured, so no sound');
  await p.ev(`document.querySelector('audio').play()`);       // captured by now, so it cannot be heard
  await b.cdp('Target.closeTarget', { targetId: pop.targetId }).catch(() => {});
  const t = await b.open('about:blank');
  await t.s('Emulation.setDeviceMetricsOverride', { width: 780, height: 562, deviceScaleFactor: 2, mobile: false });
  await t.s('Page.navigate', { url: `chrome-extension://${id}/popup.html?tab=${tabId}` });
  await sleep(1000);
  await t.ev(`document.documentElement.classList.remove('window')`);
  // Match the real popup, which is exactly as tall as its content.
  t.height = await t.ev('document.body.offsetHeight');
  await t.s('Emulation.setDeviceMetricsOverride', { width: 780, height: t.height, deviceScaleFactor: 2, mobile: false });
  return t;
}
const page = async i => { return b.open(`${base}/${i}`); };
const use = async (pop, gains, sel) => {
  await pop.ev(`(async () => { const g = ${JSON.stringify(gains)}, F = document.querySelectorAll('#points button');
    for (let i = 0; i < g.length; i++) { F[i].focus(); const [f, v] = g[i]; for (const [id, x] of [['fF', f], ['fG', v]]) { const e = document.getElementById(id); e.value = x; e.dispatchEvent(new Event('change')); } }
    F[${sel}].focus(); F[${sel}].blur(); })()`);
};
const snap = async (pop, name, title, text, light) => {
  await sleep(1400);
  await b.cdp('Target.activateTarget', { targetId: pop.targetId }); await sleep(500);
  const [w, h] = [780, pop.height];
  const img = await grab(pop);
  const t = await b.open('about:blank');
  await t.s('Emulation.setDeviceMetricsOverride', { width: 1280, height: 800, deviceScaleFactor: 1, mobile: false });
  await t.ev(`document.documentElement.innerHTML = ${JSON.stringify(`<style>*{margin:0;box-sizing:border-box}body{width:1280px;height:800px;display:flex;flex-direction:column;align-items:center;justify-content:center;gap:34px;overflow:hidden;
    font-family:Arial,Helvetica,sans-serif;color:${light ? '#2a3050' : '#f3dcae'};background:${light ? '#dcd0b6' : '#161a2c'}}
    h1{font-size:46px;font-weight:700;letter-spacing:-.01em;text-align:center;line-height:1.15}p{font-size:22px;margin-top:8px;text-align:center;opacity:.78}
    img{width:${Math.min(820, Math.round(590 * w / h))}px;border-radius:6px;box-shadow:0 24px 60px #0006,0 0 0 1px ${light ? '#0002' : '#fff2'}}</style>
    <body><div><h1>${title}</h1><p>${text}</p></div><img src="data:image/png;base64,${img}"></body>`)}`);
  await sleep(400);
  writeFileSync(`${out}${name}.png`, Buffer.from(await grab(t), 'base64'));
  await b.cdp('Target.closeTarget', { targetId: t.targetId });
};
const click = (pop, s) => pop.ev(`document.querySelector('${s}').click()`);

const p0 = await page(0);
let pop = await panel(p0);
await use(pop, [[60, 5], [40, 0], [85, 3], [170, 0], [300, -5], [640, 0], [1200, 4], [2560, -3], [5000, 7], [10240, 0], [14000, 3]], 8);
await snap(pop, 'screenshot-1', T.s1[L], T.d1[L]);
const save = async name => { await pop.ev(`(() => { document.getElementById('saveName').value = ${JSON.stringify(name)}; document.getElementById('save').requestSubmit(); })()`); await sleep(400); };
await save(T.mine[L][1]);

await use(pop, [[70, 7], [40, 0], [95, 4], [180, 0], [330, -4], [640, 0], [1500, 2], [3400, -8], [6500, 5], [10240, 0], [14000, 4]], 7); await save(T.mine[L][0]);
await click(pop, '#theme'); await click(pop, '#pick'); await sleep(4000);
await snap(pop, 'screenshot-2', T.s2[L], T.d2[L], true);
await click(pop, '#pick');
await click(pop, '#theme');
await b.cdp('Target.closeTarget', { targetId: pop.targetId }); await sleep(300);
const p1 = await page(1);
pop = await panel(p1);
await pop.ev(`document.querySelectorAll('#presets button')[1].click()`);
await click(pop, '#night'); await click(pop, '[data-scope=all]'); await pop.ev(`document.getElementById('toast').hidden = true`);
await pop.ev(`(() => { const e = document.getElementById('vol'); e.value = 30; e.dispatchEvent(new Event('input')); document.querySelectorAll('#points button')[7].focus(); document.activeElement.blur(); })()`);
await snap(pop, 'screenshot-3', T.s3[L], T.d3[L]);

if (lang === 'en') {
  const t = await b.open('about:blank');
  await t.s('Emulation.setDeviceMetricsOverride', { width: 440, height: 280, deviceScaleFactor: 1, mobile: false });
  await t.ev(`document.documentElement.innerHTML = ${JSON.stringify(`<style>*{margin:0}body{width:440px;height:280px;overflow:hidden;position:relative;font-family:Arial,sans-serif;color:#f3dcae;background:#252a42}
    h1{position:absolute;left:0;right:0;top:40px;text-align:center;font-size:52px;letter-spacing:-.02em}svg{position:absolute;left:0;top:104px}</style>
    <h1>TabTone</h1><svg width="440" height="176" viewBox="0 0 440 176"><path d="M-10 128C130 128 140 48 220 48s90 80 230 80" fill="none" stroke="#b4f0df" stroke-width="7"/>
    <circle cx="220" cy="48" r="13" fill="#b4f0df"/><circle cx="74" cy="122" r="13" fill="#a87fd1"/><circle cx="366" cy="122" r="13" fill="#a87fd1"/></svg>`)}`);
  await sleep(300);
  writeFileSync(`${out}../promo-440x280.png`, Buffer.from(await grab(t), 'base64'));
}
for (const p of [p0, p1]) await p.ev(`document.querySelector('audio').pause()`);
await b.close(); srv.close(); console.log(lang, 'done'); process.exit(0);
