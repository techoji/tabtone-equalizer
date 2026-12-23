// Talks to the Chrome Web Store API (v2) with a Google service account. No dependencies.
//   node tools/publish.mjs status
//   node tools/publish.mjs submit store/tabtone-1.2.0.zip     upload the zip and send it for review
// Environment: CWS_KEY (the service account's JSON key), CWS_PUBLISHER, CWS_ITEM.
import { createSign } from 'node:crypto';
import { readFileSync } from 'node:fs';

const { CWS_KEY, CWS_PUBLISHER, CWS_ITEM, CWS_API = 'https://chromewebstore.googleapis.com' } = process.env;
const [action, zip] = process.argv.slice(2);
if (!CWS_KEY || !CWS_PUBLISHER || !CWS_ITEM) throw new Error('Set CWS_KEY, CWS_PUBLISHER and CWS_ITEM');
if (action !== 'status' && !(action === 'submit' && zip)) throw new Error('Usage: publish.mjs status | submit <zip>');

const item = `publishers/${CWS_PUBLISHER}/items/${CWS_ITEM}`;

async function call(url, options) {
  const res = await fetch(url, options), text = await res.text();
  let body = {};
  try { body = JSON.parse(text); } catch { /* not JSON: reported below */ }
  if (!res.ok) throw new Error(`${res.status} ${body.error?.message || body.error_description || text.slice(0, 300)}`);
  return body;
}

async function login() {
  const key = JSON.parse(CWS_KEY), now = Math.floor(Date.now() / 1000);
  const enc = o => Buffer.from(JSON.stringify(o)).toString('base64url');
  const head = `${enc({ alg: 'RS256', typ: 'JWT' })}.${enc({
    iss: key.client_email, aud: key.token_uri, iat: now, exp: now + 1800,
    scope: 'https://www.googleapis.com/auth/chromewebstore'
  })}`;
  const assertion = `${head}.${createSign('RSA-SHA256').update(head).sign(key.private_key, 'base64url')}`;
  const { access_token } = await call(key.token_uri, {
    method: 'POST', body: new URLSearchParams({ grant_type: 'urn:ietf:params:oauth:grant-type:jwt-bearer', assertion })
  });
  return { Authorization: `Bearer ${access_token}` };
}

const headers = await login();
const status = () => call(`${CWS_API}/v2/${item}:fetchStatus`, { headers });
const line = (name, r) => r?.state && console.log(`${name}: ${r.state} ${(r.distributionChannels || []).map(c => c.crxVersion).join(', ')}`);

if (action === 'submit') {
  let state = (await call(`${CWS_API}/upload/v2/${item}:upload`, { method: 'POST', headers, body: readFileSync(zip) })).uploadState;
  for (let i = 0; state === 'IN_PROGRESS' && i < 60; i++) {
    await new Promise(r => setTimeout(r, 5000));
    state = (await status()).lastAsyncUploadState;
  }
  if (state !== 'SUCCEEDED') throw new Error(`Upload ended as ${state}`);
  console.log('Uploaded', zip);
  const sent = await call(`${CWS_API}/v2/${item}:publish`, {
    method: 'POST', headers: { ...headers, 'Content-Type': 'application/json' }, body: '{}'
  });
  console.log('Sent for review:', sent.state);
  for (const w of sent.warningInfo?.warnings || []) console.log(`Warning: ${w.description || w.reason}`);
}
const now = await status();
line('In the store', now.publishedItemRevisionStatus);
line('In review', now.submittedItemRevisionStatus);
if (now.takenDown || now.warned) console.log('The store has flagged this item: check the Developer Dashboard.');
