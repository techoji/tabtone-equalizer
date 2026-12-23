// Audio engine. Audio is processed live in memory: it is never recorded, stored or sent anywhere.
import { clean, defaults, freqAt, nodeQ } from './eq.js';

const BINS = 300;              // spectrum points, evenly spaced across the graph
const RAMP = 0.015;           // seconds: smooths parameter changes so dragging does not click
const ctx = new AudioContext();
const tabs = new Map();       // tabId -> chain
const ports = new Set();

const LIMIT = { threshold: -1.5, ratio: 20 };
// DynamicsCompressor always adds make-up gain, (1 / gain at full scale) ^ 0.6. This takes it back out.
const LIMIT_TRIM = 10 ** (0.6 * LIMIT.threshold * (1 - 1 / LIMIT.ratio) / 20);

function build(stream) {
  const src = ctx.createMediaStreamSource(stream);
  const input = ctx.createGain();
  const filters = defaults().bands.map(() => ctx.createBiquadFilter());
  const night = new DynamicsCompressorNode(ctx, { threshold: 0, ratio: 1, knee: 0, attack: 0.01, release: 0.3 });
  const vol = ctx.createGain();
  const limiter = new DynamicsCompressorNode(ctx, { ...LIMIT, knee: 0, attack: 0.002, release: 0.12 });
  const trim = new GainNode(ctx, { gain: LIMIT_TRIM });
  const wet = ctx.createGain();
  const dry = new GainNode(ctx, { gain: 0 });
  const out = ctx.createGain();

  [src, input, ...filters, night, vol, limiter, trim, wet, out].reduce((a, b) => a.connect(b));
  src.connect(dry).connect(out);
  out.connect(ctx.destination);

  const spectrum = new AnalyserNode(ctx, { fftSize: 8192, smoothingTimeConstant: 0.78, minDecibels: -120 });
  out.connect(spectrum);
  const split = ctx.createChannelSplitter(2);
  // Force stereo first, so a mono signal shows on both meters.
  const stereo = new GainNode(ctx, { channelCount: 2, channelCountMode: 'explicit' });
  out.connect(stereo).connect(split);
  const meters = [0, 1].map(ch => {
    const a = new AnalyserNode(ctx, { fftSize: 2048 });
    split.connect(a, ch);
    return a;
  });
  return { stream, src, input, filters, night, vol, wet, dry, out, spectrum, meters };
}

function apply(c, eq, now) {
  const set = (param, v) => now ? (param.value = v) : param.setTargetAtTime(v, ctx.currentTime, RAMP);
  c.eq = eq;
  eq.bands.forEach((b, i) => {
    const n = c.filters[i];
    if (n.type !== b.type) n.type = b.type;
    set(n.frequency, Math.min(b.f, ctx.sampleRate / 2 - 1));
    set(n.gain, b.g);
    set(n.Q, nodeQ(b));
  });
  set(c.vol.gain, eq.vol);
  c.input.channelCount = eq.mono ? 1 : 2;
  c.input.channelCountMode = eq.mono ? 'explicit' : 'max';
  set(c.night.threshold, eq.night ? -32 : 0);
  set(c.night.ratio, eq.night ? 4 : 1);
  set(c.night.knee, eq.night ? 20 : 0);
}

// A tab plays its original sound while it is switched off in the list, or while a panel holds "original".
function refreshBypass(c) {
  const on = c.paused || c.held;
  c.wet.gain.setTargetAtTime(on ? 0 : 1, ctx.currentTime, RAMP);
  c.dry.gain.setTargetAtTime(on ? 1 : 0, ctx.currentTime, RAMP);
}

async function start({ tabId, title, eq, streamId }) {
  if (tabs.has(tabId)) return;
  const stream = await navigator.mediaDevices.getUserMedia({
    audio: { mandatory: { chromeMediaSource: 'tab', chromeMediaSourceId: streamId } }
  });
  await ctx.resume();
  const c = build(stream);
  c.title = title;
  c.paused = c.held = false;
  apply(c, clean(eq), true);
  tabs.set(tabId, c);
  stream.getAudioTracks()[0].onended = () => stop(tabId);   // tab closed
  broadcast();
}

function stop(tabId) {
  const c = tabs.get(tabId);
  if (!c) return;
  tabs.delete(tabId);
  c.stream.getTracks().forEach(t => { t.onended = null; t.stop(); });
  c.src.disconnect();
  c.out.disconnect();
  broadcast();
  chrome.runtime.sendMessage({ target: 'sw', type: 'ended', tabId }).catch(() => {});
}

const state = () => ({
  t: 'state', sampleRate: ctx.sampleRate,
  tabs: [...tabs].map(([tabId, c]) => ({ tabId, title: c.title, eq: c.eq, paused: c.paused }))
});
const broadcast = () => ports.forEach(p => p.postMessage(state()));

const fft = new Float32Array(4096), wave = new Float32Array(2048);

function frame(c) {
  c.spectrum.getFloatFrequencyData(fft);
  const hz = ctx.sampleRate / c.spectrum.fftSize, last = fft.length - 1;
  const at = i => freqAt(Math.max(i, 0) / (BINS - 1)) / hz;
  const bins = [];
  for (let i = 0; i < BINS; i++) {
    const lo = at(i - 0.5), hi = Math.min(at(i + 0.5), last);
    let v = -120;
    if (hi - lo < 1.5) {                       // low end: several points share one FFT bin, interpolate
      const x = Math.min(at(i), last), k = Math.floor(x);
      v = fft[k] + (fft[Math.min(k + 1, last)] - fft[k]) * (x - k);
    } else {
      for (let k = Math.ceil(lo); k <= hi; k++) if (fft[k] > v) v = fft[k];
    }
    bins.push(Number.isFinite(v) ? Math.round(Math.max(v, -120) * 10) / 10 : -120);
  }
  const peaks = c.meters.map(a => {
    a.getFloatTimeDomainData(wave);
    let m = 0;
    for (const s of wave) m = Math.max(m, Math.abs(s));
    return m;
  });
  return { t: 'frame', bins, peaks };
}

chrome.runtime.onConnect.addListener(port => {
  if (port.name !== 'panel') return;
  ports.add(port);
  let held = null;                             // tab whose original sound this panel is previewing
  const hold = (tabId, on) => { const c = tabs.get(tabId); if (c) { c.held = on; refreshBypass(c); } };
  const release = () => { if (held) hold(held, false); held = null; };
  port.onDisconnect.addListener(() => { ports.delete(port); release(); });
  port.onMessage.addListener(m => {
    const c = tabs.get(m.tabId);
    if (m.t === 'frame') port.postMessage(c ? frame(c) : { t: 'frame' });
    else if (m.t === 'set' && m.all) tabs.forEach(x => apply(x, clean(m.eq)));
    else if (!c) return;
    else if (m.t === 'set') apply(c, clean(m.eq));
    else if (m.t === 'stop') stop(m.tabId);
    else if (m.t === 'pause') {
      c.paused = !!m.on;
      refreshBypass(c);
      broadcast();
      chrome.runtime.sendMessage({ target: 'sw', type: 'mark', tabId: m.tabId, on: !c.paused }).catch(() => {});
    }
    else if (m.t === 'bypass') { release(); if (m.on) { held = m.tabId; hold(held, true); } }
  });
  port.postMessage(state());
});

chrome.runtime.onMessage.addListener((msg, _sender, reply) => {
  if (msg?.target !== 'engine') return;
  if (msg.type === 'count') { reply(tabs.size); return; }
  if (msg.type === 'start') {
    start(msg).then(() => reply({ ok: true }), e => reply({ ok: false, error: String(e?.message || e) }));
    return true;
  }
});
