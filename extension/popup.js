import {
  TYPES, BUILTIN, F_MIN, F_MAX, G_MAX, Q_MIN, Q_MAX,
  posOf, freqAt, hasGain, hasQ, defaults, clean, cleanBands, sameBands, nodeQ
} from './eq.js';

const $ = id => document.getElementById(id);
const t = (key, ...args) => chrome.i18n.getMessage(key, args.map(String)) || key;
const root = document.documentElement;
const clamp = (v, lo, hi) => Math.min(hi, Math.max(lo, v));

/* ---------- text ---------- */
root.lang = chrome.i18n.getUILanguage();
for (const el of document.querySelectorAll('[data-i18n]')) el.textContent = t(el.dataset.i18n);
for (const el of document.querySelectorAll('[data-i18n-title]')) el.title = t(el.dataset.i18nTitle);
for (const el of document.querySelectorAll('[data-i18n-label]')) el.ariaLabel = t(el.dataset.i18nLabel);
for (const el of document.querySelectorAll('[data-i18n-placeholder]')) el.placeholder = t(el.dataset.i18nPlaceholder);

/* ---------- state ---------- */
const fixedTab = Number(new URLSearchParams(location.search).get('tab')) || null;
if (fixedTab) root.classList.add('window');

let homeTab = null;            // the tab this panel was opened for
let tabId = null;              // the tab being edited
let eq = defaults();
let selected = 0;
let showSpectrum = localStorage.spectrum !== 'off';
let port = null;
let running = [];              // [{tabId, title, eq}] as reported by the engine
let sampleRate = 48000;
let userPresets = [];          // [{name, bands}]
let busy = false;
let scope = 'one';             // 'one': changes go to the edited tab, 'all': to every equalized tab

const entry = (id = tabId) => running.find(r => r.tabId === id);
const isOn = () => !!entry() && !entry().paused;
const send = msg => port?.postMessage({ tabId, ...msg });

/* ---------- formatting ---------- */
const nf = (v, d) => v.toLocaleString(root.lang, { maximumFractionDigits: d, useGrouping: false });
const fmtF = f => f >= 999.5 ? `${nf(f / 1000, 2)} ${t('khz')}` : `${nf(f, 0)} ${t('hz')}`;
const fmtG = g => `${g > 0.049 ? '+' : ''}${nf(Math.abs(g) < 0.05 ? 0 : g, 1)} ${t('db')}`;
const fmtQ = q => nf(q, 2);
const parse = s => {
  const m = /([+\-−]?\d*[.,]?\d+)\s*([kк])?/i.exec(s);
  return m ? parseFloat(m[1].replace('−', '-').replace(',', '.')) * (m[2] ? 1000 : 1) : NaN;
};

/* ---------- graph geometry ---------- */
const graph = $('graph'), canvas = $('canvas'), g2 = canvas.getContext('2d');
const G_VIEW = 30;             // the graph shows ±30 dB, points stop at ±25
let W = 0, H = 0, colors = {};
const xOf = f => W * posOf(f);
const yOf = g => H * (0.5 - g / (2 * G_VIEW));
const gOf = y => (0.5 - y / H) * 2 * G_VIEW;

function fit(c) {
  const r = devicePixelRatio, w = c.clientWidth, h = c.clientHeight;
  if (c.width !== Math.round(w * r) || c.height !== Math.round(h * r)) {
    c.width = Math.round(w * r); c.height = Math.round(h * r);
  }
  c.getContext('2d').setTransform(r, 0, 0, r, 0, 0);
  return [w, h];
}

function readColors() {
  const s = getComputedStyle(root);
  for (const k of ['ink', 'bell', 'shelf']) colors[k] = s.getPropertyValue(`--${k}`).trim();
}

/* ---------- response curve: asks real biquad nodes, so it matches what is heard ---------- */
const CURVE = 360;
let probe = null, probeRate = 0;
const curveF = Float32Array.from({ length: CURVE }, (_, i) => Math.max(freqAt(i / (CURVE - 1)), 1));
const mag = new Float32Array(CURVE), phase = new Float32Array(CURVE);
const total = new Float32Array(CURVE), single = eq.bands.map(() => new Float32Array(CURVE));

function responseOf(bands, sum = new Float32Array(CURVE), each) {
  if (probeRate !== sampleRate) {
    probe = new OfflineAudioContext(1, 1, sampleRate).createBiquadFilter();
    probeRate = sampleRate;
  }
  sum.fill(0);
  bands.forEach((b, i) => {
    probe.type = b.type;
    probe.frequency.value = Math.min(b.f, sampleRate / 2 - 1);
    probe.gain.value = b.g;
    probe.Q.value = nodeQ(b);
    probe.getFrequencyResponse(curveF, mag, phase);
    for (let k = 0; k < CURVE; k++) {
      const db = 20 * Math.log10(Math.max(mag[k], 1e-6));
      sum[k] += db;
      if (each) each[i][k] = db;
    }
  });
  return sum;
}
const computeCurve = () => responseOf(eq.bands, total, single);

/* ---------- drawing ---------- */
let bins = null, level = 0;
const OCTAVES = Array.from({ length: 13 }, (_, i) => 5 * 2 ** i);      // 5, 10, 20 … 20480 Hz

function trace(values) {
  g2.beginPath();
  for (let k = 0; k < CURVE; k++) {
    const x = W * k / (CURVE - 1), y = clamp(yOf(values[k]), -20, H + 20);
    k ? g2.lineTo(x, y) : g2.moveTo(x, y);
  }
}
const tick = (x0, y0, x1, y1) => { g2.moveTo(x0, y0); g2.lineTo(x1, y1); };

function draw() {
  [W, H] = fit(canvas);
  if (!W) return;
  g2.clearRect(0, 0, W, H);
  g2.font = '12px Arial, Helvetica, sans-serif';
  g2.fillStyle = g2.strokeStyle = colors.ink;
  g2.lineWidth = 1;

  // scales: ticks on the frame, labels just inside it
  g2.beginPath();
  g2.textBaseline = 'middle'; g2.textAlign = 'left';
  for (let g = -25; g <= 25; g += 5) {
    const y = Math.round(yOf(g)) + 0.5;
    tick(0, y, 5, y);
    g2.fillText(String(g).replace('-', '−'), 8, y);
  }
  g2.textAlign = 'center';
  for (const f of OCTAVES) {
    const x = Math.round(xOf(f)) + 0.5;
    tick(x, 0, x, 17); tick(x, H, x, H - 16);
    g2.fillText(f, Math.min(x, W - 19), H - 25);
  }
  g2.stroke();
  g2.globalAlpha = 0.3;
  g2.beginPath();
  for (const f of OCTAVES) { const x = Math.round(xOf(f)) + 0.5; tick(x, yOf(2), x, yOf(-2)); }
  g2.stroke();

  // live spectrum
  if (bins && showSpectrum) {
    const x0 = xOf(12);
    g2.globalAlpha = 0.9;
    g2.beginPath();
    let pen = false;
    bins.forEach((v, i) => {
      const x = W * i / (bins.length - 1);
      if (x < x0) return;
      const y = Math.min(yOf((v + 48) * 0.55), H + 2);
      pen ? g2.lineTo(x, y) : g2.moveTo(x, y);
      pen = true;
    });
    g2.lineJoin = 'round';
    g2.stroke();
  }

  // each band's own curve, bright where it acts and fading out where it does not
  g2.lineWidth = 1.4;
  eq.bands.forEach((b, i) => {
    if (hasGain(b.type) && Math.abs(b.g) < 0.05) return;
    const c = b.type === 'peaking' ? colors.bell : colors.shelf;
    const fade = g2.createLinearGradient(0, 0, W, 0);
    const top = Math.max(...single[i].map(Math.abs), 1);
    for (let k = 0; k < CURVE; k += 9) {
      const a = Math.min(Math.abs(single[i][k]) / top * 1.5, 1);
      fade.addColorStop(k / (CURVE - 1), `color-mix(in srgb, ${c} ${Math.round(a * 90 + 10)}%, transparent)`);
    }
    g2.globalAlpha = isOn() ? 0.9 : 0.6;
    g2.strokeStyle = fade;
    trace(single[i]);
    g2.stroke();
  });
  g2.globalAlpha = 1;
}

const drawLevel = () => {
  $('level').style.transform = `scaleY(${clamp(1 + 20 * Math.log10(Math.max(level, 1e-5)) / 54, 0, 1)})`;
};

/* ---------- points ---------- */
const pointEls = eq.bands.map((_, i) => {
  const b = document.createElement('button');
  b.type = 'button';
  $('points').append(b);
  b.addEventListener('focus', () => { if (selected !== i) { $('band').hidden = true; select(i); } });
  b.addEventListener('pointerdown', e => grab(e, i));
  b.addEventListener('dblclick', () => { eq.bands[i].g = 0; $('band').hidden = true; changed(); });
  b.addEventListener('keydown', e => nudge(e, i));
  b.addEventListener('wheel', e => { select(i); turnQ(e); }, { passive: false });
  b.addEventListener('pointerenter', () => showTip(i));
  b.addEventListener('pointerleave', () => { if (!b.classList.contains('drag')) $('tip').hidden = true; });
  return b;
});

const pointY = b => yOf(hasGain(b.type) ? b.g : 0);

function placePoints() {
  eq.bands.forEach((b, i) => {
    const el = pointEls[i];
    el.style.left = `${xOf(b.f)}px`;
    el.style.top = `${pointY(b)}px`;
    el.classList.toggle('shelf', b.type !== 'peaking');
    el.setAttribute('aria-current', i === selected);
    el.ariaLabel = `${t('band')} ${i + 1}: ${fmtF(b.f)}, ${hasGain(b.type) ? fmtG(b.g) : t(b.type)}`;
  });
}

function showTip(i) {
  const b = eq.bands[i], tip = $('tip');
  tip.textContent = hasGain(b.type) ? `${fmtF(b.f)}  ·  ${fmtG(b.g)}` : `${fmtF(b.f)}  ·  Q ${fmtQ(b.q)}`;
  tip.hidden = false;
  if (!$('band').hidden) { tip.hidden = true; return; }
  const y = pointY(b), below = y < 40;
  tip.style.left = `${clamp(xOf(b.f), 70, W - 70)}px`;
  tip.style.top = `${below ? y + 40 : y - 13}px`;
}

function grab(e, i) {
  if (e.button) return;
  const el = pointEls[i], b = eq.bands[i];
  select(i);
  el.setPointerCapture(e.pointerId);
  el.classList.add('drag');
  let px = e.clientX, py = e.clientY, x = xOf(b.f), y = pointY(b), far = 0;
  const wasOpen = !$('band').hidden;
  const move = ev => {
    const k = ev.shiftKey ? 0.2 : 1;               // Shift = fine movement
    x += (ev.clientX - px) * k; y += (ev.clientY - py) * k;
    far += Math.abs(ev.clientX - px) + Math.abs(ev.clientY - py);
    px = ev.clientX; py = ev.clientY;
    if (far < 3) return;                           // still a click, not a drag
    $('band').hidden = true;
    b.f = clamp(freqAt(Math.max(x, 0) / W), F_MIN, F_MAX);
    if (hasGain(b.type)) {
      b.g = clamp(gOf(y), -G_MAX, G_MAX);
      if (!ev.shiftKey && Math.abs(b.g) < 0.35) b.g = 0;   // settles on the zero line
    }
    changed();
    showTip(i);
  };
  const drop = () => {
    el.removeEventListener('pointermove', move);
    el.classList.remove('drag');
    if (far < 3) wasOpen ? $('band').hidden = true : openBand();
    if (!el.matches(':hover')) $('tip').hidden = true;
  };
  el.addEventListener('pointermove', move);
  el.addEventListener('lostpointercapture', drop, { once: true });
}

function nudge(e, i) {
  const b = eq.bands[i], fine = e.shiftKey;
  const dx = { ArrowLeft: -1, ArrowRight: 1 }[e.key], dy = { ArrowUp: 1, ArrowDown: -1 }[e.key];
  if (dx) b.f = clamp(b.f * 2 ** (dx / (fine ? 48 : 12)), F_MIN, F_MAX);
  else if (dy && hasGain(b.type)) b.g = clamp(b.g + dy * (fine ? 0.1 : 0.5), -G_MAX, G_MAX);
  else if (e.key === 'Delete' || e.key === 'Backspace') b.g = 0;
  else if (e.key === 'Enter') { openBand(); $('fF').focus(); }
  else return;
  e.preventDefault();
  changed();
}

function turnQ(e) {
  e.preventDefault();
  const b = eq.bands[selected];
  if (!hasQ(b.type)) return;
  b.q = clamp(b.q * Math.exp(-Math.sign(e.deltaY) * 0.1), Q_MIN, Q_MAX);
  changed();
}

function select(i) { selected = i; render(); }

/* ---------- band card: exact values for one point ---------- */
function openBand() {
  const card = $('band'), b = eq.bands[selected];
  card.hidden = false; $('tip').hidden = true;
  const x = xOf(b.f), w = card.offsetWidth;
  card.style.left = `${x + 18 + w < W ? x + 18 : x - 18 - w}px`;
  card.style.top = `${clamp(pointY(b) - card.offsetHeight / 2, 4, H - card.offsetHeight - 4)}px`;
}
addEventListener('pointerdown', e => {
  if (!e.target.closest('#band, #points button')) $('band').hidden = true;
}, true);
$('band').onkeydown = e => {
  if (e.key === 'Escape') { e.preventDefault(); $('band').hidden = true; pointEls[selected].focus(); }
};

const ICONS = {
  lowshelf: 'M1 3h5c4 0 4 8 8 8h5', peaking: 'M1 11c6 0 6-9 9-9s3 9 9 9', highshelf: 'M1 11h5c4 0 4-8 8-8h5',
  highpass: 'M2 13C5 5 7 3 11 3h8', lowpass: 'M1 3h8c4 0 6 2 9 10', notch: 'M1 2h5c3 0 3 10 4 10s1-10 4-10h5'
};
for (const type of TYPES) {
  const b = document.createElement('button');
  b.type = 'button';
  b.setAttribute('role', 'radio');
  b.dataset.type = type;
  b.title = b.ariaLabel = t(type);
  b.innerHTML = `<svg viewBox="0 0 20 14" aria-hidden="true"><path d="${ICONS[type]}"/></svg>`;
  b.onclick = () => { eq.bands[selected].type = type; changed(); };
  $('types').append(b);
}

const FIELDS = {
  fF: { key: 'f', lo: F_MIN, hi: F_MAX, fmt: fmtF, step: (v, d) => v * 2 ** (d / 12) },
  fG: { key: 'g', lo: -G_MAX, hi: G_MAX, fmt: fmtG, step: (v, d) => v + d * 0.5, off: b => !hasGain(b.type) },
  fQ: { key: 'q', lo: Q_MIN, hi: Q_MAX, fmt: fmtQ, step: (v, d) => v * Math.exp(d * 0.1), off: b => !hasQ(b.type) }
};
for (const [id, F] of Object.entries(FIELDS)) {
  const el = $(id);
  const put = v => { eq.bands[selected][F.key] = clamp(v, F.lo, F.hi); changed(); el.value = F.fmt(eq.bands[selected][F.key]); };
  el.onfocus = () => el.select();
  el.onchange = () => { const v = parse(el.value); Number.isFinite(v) ? put(v) : render(); };
  el.onkeydown = e => {
    const d = { ArrowUp: 1, ArrowDown: -1 }[e.key];
    if (d) { e.preventDefault(); put(F.step(eq.bands[selected][F.key], d)); }
    if (e.key === 'Enter') el.blur();
  };
}

/* ---------- render ---------- */
function render() {
  [W, H] = fit(canvas);
  computeCurve();
  placePoints();
  const b = eq.bands[selected];
  for (const el of $('types').children) el.ariaChecked = el.dataset.type === b.type;
  for (const [id, F] of Object.entries(FIELDS)) {
    if (document.activeElement !== $(id)) $(id).value = F.fmt(b[F.key]);
    $(id).disabled = !!F.off?.(b);
  }
  $('vol').value = eq.vol <= 1 ? (eq.vol - 1) * 100 : (eq.vol - 1) * 50;   // 100% sits in the middle
  $('volOut').textContent = `${Math.round(eq.vol * 100)}%`;
  $('mono').checked = eq.mono;
  $('night').checked = eq.night;
  $('spectrum').ariaPressed = showSpectrum;
  let current = '';
  for (const c of document.querySelectorAll('.tiles button')) {
    if (c.classList.toggle('on', sameBands(c.bands, eq.bands))) current = c.title;
  }
  $('pick').querySelector('span').textContent = current || t('presets');
  $('pick').querySelector('.now path').setAttribute('d', sketchOf(total));
  $('delete').disabled = !mine();
  $('theme').textContent = t(root.dataset.theme === 'dark' ? 'toLight' : 'toDark');

  const on = isOn();
  $('power').setAttribute('aria-pressed', on);
  $('power').textContent = t(on ? 'turnOff' : 'turnOn');
  $('power').disabled = busy;
  $('compare').disabled = !on;
  for (const b of $('scope').children) b.ariaChecked = b.dataset.scope === scope;
  draw();
  drawLevel();
}

let saveTimer = 0;
const flush = () => { clearTimeout(saveTimer); saveTimer = 0; chrome.storage.local.set({ last: eq }); };
function changed() {
  const all = scope === 'all';
  send({ t: 'set', eq, all });
  for (const r of running) if (all || r.tabId === tabId) r.eq = structuredClone(eq);
  render();
  saveTimer ||= setTimeout(flush, 200);
}
addEventListener('pagehide', () => { if (saveTimer) flush(); });

/* ---------- presets ---------- */
const PREFIX = 'preset:';

async function loadPresets() {
  const all = await chrome.storage.sync.get(null);
  userPresets = Object.entries(all).filter(([k]) => k.startsWith(PREFIX))
    .map(([k, v]) => ({ name: k.slice(PREFIX.length), bands: cleanBands(v?.bands) }))
    .sort((a, b) => a.name.localeCompare(b.name));
  $('presets').replaceChildren(...BUILTIN.map(p => tile(t(`p_${p.id}`), p.bands)));
  $('chips').replaceChildren(...userPresets.map(p => tile(p.name, p.bands, true)));
  $('chips').hidden = $('chips').previousElementSibling.hidden = !userPresets.length;
}

// A real response curve, drawn small: 20 Hz to 20 kHz, ±10 dB.
const TILE = { w: 42, h: 24, db: 10 };
function sketchOf(sum) {
  const from = Math.round(posOf(20) * (CURVE - 1));
  let d = '';
  for (let k = from; k < CURVE; k += 6) {
    const y = TILE.h / 2 * (1 - clamp(sum[k] / TILE.db, -1, 1));
    d += `${d ? 'L' : 'M'}${(TILE.w * (k - from) / (CURVE - 1 - from)).toFixed(1)} ${y.toFixed(1)}`;
  }
  return d;
}

// The user preset named in the name field, if there is one.
const mine = () => userPresets.find(p => p.name === $('saveName').value.trim());

function tile(label, bands, own) {
  const el = document.createElement('button');
  el.type = 'button'; el.title = label; el.bands = bands;
  el.innerHTML = `<svg viewBox="0 0 ${TILE.w} ${TILE.h}" aria-hidden="true"><path d="M0 ${TILE.h / 2}H${TILE.w}"/><path d="${sketchOf(responseOf(bands))}"/></svg><span></span>`;
  el.lastElementChild.textContent = label;
  if (own) el.dataset.own = '';
  el.onclick = () => {
    eq.bands = structuredClone(bands);
    $('saveName').value = own ? label : '';
    changed();
  };
  return el;
}

async function storePreset(name, bands) {
  try {
    await chrome.storage.sync.set({ [PREFIX + name]: { bands } });
    await loadPresets();
    render();
    return true;
  } catch { toast(t('errSave')); return false; }
}
$('saveName').oninput = () => { $('delete').disabled = !mine(); };
$('reset').onclick = () => { eq.bands = defaults().bands; $('saveName').value = ''; changed(); };
$('delete').onclick = async () => {
  const p = mine();
  if (!p) return;
  $('saveName').value = '';
  await chrome.storage.sync.remove(PREFIX + p.name);
  await loadPresets();
  render();
  toast(t('deleted', p.name), t('undo'), () => storePreset(p.name, p.bands));
};
$('save').onsubmit = async e => {
  e.preventDefault();
  const name = $('saveName').value.trim();
  if (!name) return $('saveName').focus();
  const existed = !!mine();
  const bands = eq.bands.map(b => ({ ...b, f: +b.f.toFixed(1), g: +b.g.toFixed(2), q: +b.q.toFixed(3) }));
  if (!await storePreset(name, bands)) return;
  toast(t(existed ? 'updated' : 'saved', name));
};

/* ---------- toast ---------- */
let toastTimer = 0;
function toast(text, action, fn) {
  const el = $('toast'), btn = el.lastElementChild;
  el.firstElementChild.textContent = text;
  btn.hidden = !action;
  btn.textContent = action || '';
  btn.onclick = () => { el.hidden = true; fn(); };
  el.hidden = false;
  clearTimeout(toastTimer);
  toastTimer = setTimeout(() => { el.hidden = true; }, action ? 6000 : 3500);
}

/* ---------- controls ---------- */
$('vol').oninput = e => {
  const v = Math.abs(+e.target.value) < 4 ? 0 : +e.target.value;      // settles on 100%
  eq.vol = v <= 0 ? 1 + v / 100 : 1 + v / 50;
  changed();
};
$('vol').ondblclick = () => { eq.vol = 1; changed(); };
$('vol').addEventListener('wheel', e => {
  e.preventDefault();
  eq.vol = clamp(Math.round(eq.vol * 100 - Math.sign(e.deltaY) * 5) / 100, 0, 3); changed();
}, { passive: false });
$('spectrum').onclick = () => {
  showSpectrum = !showSpectrum;
  localStorage.spectrum = showSpectrum ? 'on' : 'off';
  render();
};
for (const b of document.querySelectorAll('.tabs button')) b.onclick = () => view(b.dataset.view);
function view(name) {
  // Other views take the same height as the controls, so the popup does not jump.
  if (!$('controls').hidden) $('guide').style.height = $('active').style.height = fixedTab ? '' : `${$('controls').offsetHeight + $('under').offsetHeight + 6}px`;
  for (const b of document.querySelectorAll('.tabs button')) b.ariaSelected = b.dataset.view === name;
  $('controls').hidden = $('under').hidden = name !== 'controls';
  $('guide').hidden = name !== 'guide';
  $('active').hidden = name !== 'active';
}
// The menu stays open while presets are tried out; a click elsewhere or Esc closes it.
const openMenu = on => { $('menu').hidden = !on; $('pick').ariaExpanded = on; };
$('pick').onclick = () => openMenu($('menu').hidden);
$('picker').onkeydown = e => {
  if (e.key === 'Escape' && !$('menu').hidden) { e.preventDefault(); openMenu(false); $('pick').focus(); }
};
addEventListener('pointerdown', e => { if (!e.target.closest('#picker')) openMenu(false); }, true);
for (const b of $('scope').children) b.onclick = () => {
  if (scope === b.dataset.scope) return;
  scope = b.dataset.scope;
  chrome.storage.local.set({ scope });
  const before = running.map(r => ({ tabId: r.tabId, eq: r.eq }));
  const differ = scope === 'all' && before.some(r => r.tabId !== tabId && JSON.stringify(clean(r.eq)) !== JSON.stringify(clean(eq)));
  if (scope === 'one') return render();
  changed();
  // Other tabs just lost their own settings: say so, and offer them back.
  if (differ) toast(t('sameSound'), t('undo'), () => {
    scope = 'one';
    chrome.storage.local.set({ scope });
    for (const r of before) { send({ t: 'set', ...r }); if (entry(r.tabId)) entry(r.tabId).eq = r.eq; }
    if (entry()) eq = clean(entry().eq);
    render();
  });
};
$('mono').onchange = e => { eq.mono = e.target.checked; changed(); };
$('night').onchange = e => { eq.night = e.target.checked; changed(); };

const hold = on => { $('compare').classList.toggle('held', on); send({ t: 'bypass', on }); };
$('compare').onpointerdown = e => { $('compare').setPointerCapture(e.pointerId); hold(true); };
$('compare').onlostpointercapture = () => hold(false);
$('compare').onkeydown = e => { if ((e.key === ' ' || e.key === 'Enter') && !e.repeat) hold(true); };
$('compare').onkeyup = $('compare').onblur = () => { if ($('compare').classList.contains('held')) hold(false); };

$('theme').onclick = () => {
  root.dataset.theme = localStorage.theme = root.dataset.theme === 'dark' ? 'light' : 'dark';
  readColors(); render();
};
$('detach').onclick = async () => {
  if (saveTimer) flush();
  await chrome.windows.create({ url: `popup.html?tab=${tabId}`, type: 'popup', width: 940, height: 700 });
  close();
};

/* ---------- engine link ---------- */
function connect() {
  if (port) return;
  port = chrome.runtime.connect({ name: 'panel' });
  port.onMessage.addListener(m => m.t === 'frame' ? onFrame(m) : onState(m));
  port.onDisconnect.addListener(() => { void chrome.runtime.lastError; port = null; onState({ tabs: [] }); });
}

function onFrame(m) {
  waiting = false;
  bins = m.bins || null;
  level = m.peaks ? Math.max(...m.peaks, level * 0.86) : 0;
}

function onState(m) {
  const known = !!entry();
  running = m.tabs;
  if (m.sampleRate) sampleRate = m.sampleRate;
  if (!isOn()) { bins = null; level = 0; }
  if (!entry() && known && tabId !== homeTab) return edit(homeTab);
  // Take the engine's settings on first contact; after that this panel is the one changing them.
  if (entry() && !known) eq = clean(entry().eq);
  renderTabs();
  render();
}

function edit(id) {
  tabId = id;
  if (entry()) eq = clean(entry().eq);
  bins = null; level = 0;
  showTitle(); renderTabs(); render();
}

const titleOf = async id => {
  const tab = await chrome.tabs.get(id).catch(() => null);
  return tab?.title || entry(id)?.title || '';
};
async function showTitle() { $('tabTitle').textContent = await titleOf(tabId); }

function renderTabs() {
  $('count').textContent = running.length || '';
  $('active').firstElementChild.hidden = running.length > 0;
  $('tabs').replaceChildren(...running.map(r => {
    const row = document.createElement('div');
    row.className = `${r.tabId === tabId ? 'on' : ''} ${r.paused ? 'off' : ''}`;
    const sw = document.createElement('input');
    sw.type = 'checkbox'; sw.className = 'switch'; sw.checked = !r.paused;
    sw.onchange = () => port?.postMessage({ t: 'pause', tabId: r.tabId, on: !sw.checked });
    const go = document.createElement('button');
    go.className = 'link';
    go.textContent = sw.ariaLabel = r.title || t('tab');
    titleOf(r.tabId).then(s => { if (s) go.textContent = go.title = sw.ariaLabel = s; });
    go.onclick = () => { edit(r.tabId); view('controls'); };
    const x = document.createElement('button');
    x.className = 'x'; x.textContent = '×'; x.title = x.ariaLabel = t('release');
    x.onclick = () => stop(r.tabId);
    row.append(sw, go, x);
    return row;
  }));
}

const reason = msg =>
  /active stream/i.test(msg) ? t('errBusy') :
  // Same Chrome error for two cases. The toolbar popup always has access, so there it means a protected page.
  /not been invoked|cannot be captured/i.test(msg) ? t(fixedTab ? 'errInvoke' : 'errPage') : t('errStart');

async function start(quiet) {
  busy = true; render();
  const res = await chrome.runtime.sendMessage({ target: 'sw', type: 'start', tabId, title: await titleOf(tabId), eq })
    .catch(e => ({ ok: false, error: String(e) }));
  busy = false;
  if (res?.ok) connect();
  else if (!quiet) { console.warn('TabTone:', res?.error); toast(reason(res?.error || '')); }
  render();
}
// Remembered until the tab closes, so "All tabs" does not switch it back on by itself.
function stop(id) {
  chrome.storage.session.set({ [`skip:${id}`]: true });
  port?.postMessage({ t: 'stop', tabId: id });
}
$('power').onclick = () => {
  if (isOn()) stop(tabId);
  else if (entry()) send({ t: 'pause', on: false });
  else start();
};

/* ---------- frame loop ---------- */
let waiting = false, askedAt = 0;
function loop(now) {
  if (isOn()) {
    if (!waiting || now - askedAt > 500) { waiting = true; askedAt = now; send({ t: 'frame' }); }
    draw(); drawLevel();
  }
  requestAnimationFrame(loop);
}

/* ---------- go ---------- */
homeTab = tabId = fixedTab || (await chrome.tabs.query({ active: true, currentWindow: true }))[0]?.id;
const saved = await chrome.storage.local.get(['last', 'scope']);
if (saved.last) eq = clean(saved.last);
if (saved.scope === 'all') scope = 'all';
readColors();
await loadPresets();
showTitle();
new ResizeObserver(render).observe(graph);
render();
if (await chrome.runtime.sendMessage({ target: 'sw', type: 'hasEngine' })) connect();
// In "All tabs" mode opening the panel is enough to add the tab. Chrome allows no way around that one click.
if (scope === 'all' && !fixedTab) {
  const skip = `skip:${tabId}`, on = `on:${tabId}`, seen = await chrome.storage.session.get([skip, on]);
  if (!seen[skip] && !(on in seen)) await start(true);
}
chrome.storage.onChanged.addListener((_c, area) => { if (area === 'sync') loadPresets().then(render); });
requestAnimationFrame(loop);
