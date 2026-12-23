// Shared equalizer model: used by the popup (drawing, editing) and the audio engine.

export const TYPES = ['lowshelf', 'peaking', 'highshelf', 'highpass', 'lowpass', 'notch'];
export const F_MIN = 5, F_MAX = 22000, G_MAX = 25, Q_MIN = 0.1, Q_MAX = 12, VOL_MAX = 3;

// Frequency scale of the graph: position 0..1 is the fourth root of frequency. Compared with a
// plain logarithmic scale it squeezes the inaudible bottom and gives mids and highs more room.
export const posOf = f => (f / F_MAX) ** 0.25;
export const freqAt = p => F_MAX * p ** 4;

const FREQS = [20, 40, 80, 160, 320, 640, 1280, 2560, 5120, 10240, 14000];

export const hasGain = t => t === 'lowshelf' || t === 'peaking' || t === 'highshelf';
export const hasQ = t => t !== 'lowshelf' && t !== 'highshelf';

const typeAt = i => i === 0 ? 'lowshelf' : i === FREQS.length - 1 ? 'highshelf' : 'peaking';
// Each entry is a gain in dB, or [frequency, gain] to move that band as well.
const curve = (...list) => FREQS.map((f, i) => {
  const [freq, g] = Array.isArray(list[i]) ? list[i] : [f, list[i] || 0];
  return { type: typeAt(i), f: freq, g, q: 1 };
});

export const defaultBand = i => curve()[i];
export const defaults = () => ({ bands: curve(), vol: 1, mono: false, night: false });

export const BUILTIN = [
  { id: 'bass',   bands: curve([90, 6], 3, 3, 2, 0, -1) },
  { id: 'voice',  bands: curve([110, -9], 0, 0, -1, -1, 0, 2, 4, 3, 1) },
  { id: 'air',    bands: curve(0, 0, 0, 0, -1, -1, 0, 1, 2.5, 3, [9000, 4]) },
  { id: 'warm',   bands: curve([150, 3], 0, 0, 2, 1, 0, 0, -1, -2, 0, [7000, -4]) },
  { id: 'cinema', bands: curve([80, 5], 0, 1, 0, -1.5, -1, 1, 2.5, 2, 0, [9000, 3]) },
  { id: 'laptop', bands: curve([50, -12], 0, -2, 4, 3, 1, -1, 1, 2, 1) },
  { id: 'gentle', bands: curve(0, 0, 0, 0, 0, 0, 0, -2, -5, -2, [9000, -3]) }
];

const num = (v, lo, hi, d) => Number.isFinite(+v) && v !== null ? Math.min(hi, Math.max(lo, +v)) : d;

export const cleanBand = (b, i) => {
  const d = defaultBand(i);
  return {
    type: TYPES.includes(b?.type) ? b.type : d.type,
    f: num(b?.f, F_MIN, F_MAX, d.f),
    g: num(b?.g, -G_MAX, G_MAX, 0),
    q: num(b?.q, Q_MIN, Q_MAX, 1)
  };
};
export const cleanBands = bands => FREQS.map((_, i) => cleanBand(bands?.[i], i));
export const clean = eq => ({
  bands: cleanBands(eq?.bands),
  vol: num(eq?.vol, 0, VOL_MAX, 1),
  mono: !!eq?.mono,
  night: !!eq?.night
});

export const sameBands = (a, b) => a.every((x, i) => {
  const y = b[i];
  return x.type === y.type && Math.abs(x.f - y.f) < 0.5 && Math.abs(x.g - y.g) < 0.05 && Math.abs(x.q - y.q) < 0.005;
});

// Web Audio reads Q in decibels for low-pass and high-pass, and as a plain ratio elsewhere.
export const nodeQ = b => b.type === 'lowpass' || b.type === 'highpass' ? 20 * Math.log10(b.q) : b.q;
