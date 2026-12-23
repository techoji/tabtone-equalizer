import { launch } from './chrome.mjs';
import { readFileSync, writeFileSync } from 'node:fs';
const svg = readFileSync(new URL('icon.svg', import.meta.url), 'utf8');
const b = await launch(), t = await b.open('about:blank');
for (const n of [16, 32, 48, 128]) {
  // The store icon needs a transparent margin; toolbar sizes fill the whole slot.
  const src = n === 128 ? svg.replace('0 0 128 128', '-14 -14 156 156') : svg;
  const data = await t.ev(`(async () => { const i = new Image(); i.src = 'data:image/svg+xml;base64,${Buffer.from(src).toString('base64')}';
    await i.decode(); const c = document.createElement('canvas'); c.width = c.height = ${n}; c.getContext('2d').drawImage(i, 0, 0, ${n}, ${n});
    return c.toDataURL('image/png').split(',')[1]; })()`);
  writeFileSync(new URL(`../extension/icons/${n}.png`, import.meta.url), Buffer.from(data, 'base64'));
}
await b.close(); console.log('icons ok');
