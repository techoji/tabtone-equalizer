// Service worker: hands a tab's audio to the offscreen engine and keeps the toolbar badge right.

const BADGE = '#7a4ff0';

// Starts and stops run one after another, so the engine is never closed under a tab being added.
let queue = Promise.resolve();
const serial = job => (queue = queue.then(job, job));

const hasEngine = async () =>
  (await chrome.runtime.getContexts({ contextTypes: ['OFFSCREEN_DOCUMENT'] })).length > 0;
const engine = msg => chrome.runtime.sendMessage({ target: 'engine', ...msg });

async function badge(tabId, on) {
  try {
    await chrome.action.setBadgeBackgroundColor({ tabId, color: BADGE });
    await chrome.action.setBadgeTextColor({ tabId, color: '#ffffff' });
    await chrome.action.setBadgeText({ tabId, text: on ? 'EQ' : '' });
  } catch { /* the tab is already gone */ }
}

async function closeIfIdle() {
  if (await hasEngine() && (await engine({ type: 'count' })) === 0) await chrome.offscreen.closeDocument();
}

async function start({ tabId, title, eq }) {
  try {
    if (!await hasEngine()) {
      await chrome.offscreen.createDocument({
        url: 'offscreen.html',
        reasons: ['USER_MEDIA'],
        justification: 'Equalize the audio of tabs the user turned the equalizer on for.'
      });
    }
    const streamId = await chrome.tabCapture.getMediaStreamId({ targetTabId: tabId });
    const res = await engine({ type: 'start', tabId, title, eq, streamId });
    if (!res?.ok) throw new Error(res?.error || 'Engine did not start');
    await chrome.storage.session.set({ [`on:${tabId}`]: true });
    await chrome.storage.session.remove(`skip:${tabId}`);
    await badge(tabId, true);
    return { ok: true };
  } catch (e) {
    await closeIfIdle().catch(() => {});
    return { ok: false, error: String(e?.message || e) };
  }
}

async function ended({ tabId }) {
  await chrome.storage.session.remove(`on:${tabId}`);
  await badge(tabId, false);
  await closeIfIdle();
}

// A tab switched off in the list keeps its place there but loses the badge.
async function mark({ tabId, on }) {
  await chrome.storage.session.set({ [`on:${tabId}`]: on });
  await badge(tabId, on);
}

chrome.runtime.onMessage.addListener((msg, _sender, reply) => {
  if (msg?.target !== 'sw') return;
  if (msg.type === 'start') { serial(() => start(msg)).then(reply); return true; }
  if (msg.type === 'ended') { serial(() => ended(msg)); return; }
  if (msg.type === 'mark') { serial(() => mark(msg)); return; }
  if (msg.type === 'hasEngine') { serial(hasEngine).then(reply); return true; }
});

chrome.tabs.onRemoved.addListener(tabId => chrome.storage.session.remove(`skip:${tabId}`));

// Chrome clears a per-tab badge when the tab navigates; the equalizer itself keeps running.
chrome.tabs.onUpdated.addListener(async (tabId, info) => {
  if (!info.status) return;
  const key = `on:${tabId}`;
  if ((await chrome.storage.session.get(key))[key]) badge(tabId, true);
});
