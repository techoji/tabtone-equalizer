<p align="center"><img src="tools/icon.svg" width="112" alt=""></p>

<h1 align="center">TabTone Equalizer</h1>

<p align="center">An equalizer for any Chrome tab. Drag the curve and hear the change at once.</p>

<p align="center">
  <a href="https://chromewebstore.google.com/detail/lcmblfacaefgeomkfngghkeohcoollej"><img src="https://img.shields.io/badge/Add_to_Chrome-Chrome_Web_Store-1f6feb?style=for-the-badge&labelColor=30363d&logo=googlechrome&logoColor=white" height="40" alt="Add to Chrome from the Chrome Web Store"></a>
</p>

<p align="center">
  <a href="https://github.com/techoji/tabtone-equalizer/releases/latest"><img src="https://img.shields.io/github/v/release/techoji/tabtone-equalizer?style=for-the-badge&labelColor=30363d&color=1f6feb&label=release&cacheSeconds=300" alt="Latest release"></a>
  <a href="https://github.com/techoji/tabtone-equalizer#install"><img src="https://img.shields.io/badge/Chrome-116%2B-1a7f37?style=for-the-badge&labelColor=30363d&logo=googlechrome&logoColor=white" alt="Chrome 116+"></a>
  <a href="https://developer.chrome.com/docs/extensions/develop/migrate/what-is-mv3"><img src="https://img.shields.io/badge/Manifest-V3-1a7f37?style=for-the-badge&labelColor=30363d" alt="Manifest V3"></a>
  <a href="https://github.com/techoji/tabtone-equalizer/blob/main/LICENSE"><img src="https://img.shields.io/badge/license-MIT-1f6feb?style=for-the-badge&labelColor=30363d" alt="MIT"></a>
  <a href="https://techoji.github.io/tabtone-equalizer/privacy.html"><img src="https://img.shields.io/badge/tracking-none-8250df?style=for-the-badge&labelColor=30363d" alt="No tracking"></a>
  <a href="https://claude.com/claude-code"><img src="https://img.shields.io/badge/generated_with-Claude_Code-B5532F?style=for-the-badge&labelColor=30363d&logo=claude&logoColor=white" alt="Generated with Claude Code"></a>
</p>

<p align="center">
  <a href="https://github.com/techoji/tabtone-equalizer/releases/latest"><b>Download</b></a> ·
  <a href="#install">Install</a> ·
  <a href="https://techoji.github.io/tabtone-equalizer/privacy.html">Privacy</a> ·
  <a href="https://github.com/techoji/tabtone-equalizer/issues">Report a problem</a>
</p>

<p align="center"><img src="docs/images/v1.1.0-curve.png" width="860" alt="The TabTone panel: an equalizer curve over a live spectrum"></p>

## Features

- **11 movable points** with six filter types: bell, low and high shelf, low and high cut, notch
- **Volume from 0 to 300%**, with a limiter that holds back distortion
- **Live spectrum** of what you hear
- **Presets** in one menu, each drawn as a small curve: seven built in, plus your own, synced by Chrome
- **One tab or all tabs**: tune a single tab, or give every equalized tab the same sound
- **A switch for each tab**, so any of them can be turned off and back on from one list
- **Night mode**, which raises quiet speech and softens loud scenes, and **mono**
- **Hold for original** to compare with the untouched sound
- **Light and dark themes**

<table>
  <tr>
    <td><img src="docs/images/v1.1.0-presets.png" alt="Light theme with saved presets"></td>
    <td><img src="docs/images/v1.1.0-all-tabs.png" alt="Voice preset applied to all tabs, with night mode on"></td>
  </tr>
</table>

## Install

Get it from the [Chrome Web Store](https://chromewebstore.google.com/detail/lcmblfacaefgeomkfngghkeohcoollej). Then open a tab with sound, click the TabTone icon and press **Equalize this tab**.

A new version can reach GitHub before the store finishes its review. To install it by hand:

1. Download the `tabtone` zip from the [latest release](https://github.com/techoji/tabtone-equalizer/releases/latest) and unzip it.
2. Open `chrome://extensions` and turn on **Developer mode**.
3. Press **Load unpacked** and choose the unzipped folder.

You can close the panel: the sound stays tuned until you stop it or close the tab. Chrome asks for one click on the icon in each new tab; in **All tabs** mode that click is enough to turn TabTone on.

## Controls

| Action | Result |
| --- | --- |
| Drag a point | Left and right: frequency. Up and down: gain |
| Scroll over a point | Wider or narrower band |
| Click a point | Exact values and filter type |
| Double-click a point | Back to 0 dB |
| Hold <kbd>Shift</kbd> while dragging | Fine movement |
| Arrow keys on a selected point | Move it from the keyboard |
| <kbd>Alt</kbd>+<kbd>Shift</kbd>+<kbd>E</kbd> | Open the panel |

## Privacy

Audio is processed in your computer's memory. It is never recorded, stored or sent anywhere, and the extension makes no network requests of its own. Read the [privacy policy](https://techoji.github.io/tabtone-equalizer/privacy.html).

| Permission | Why |
| --- | --- |
| `tabCapture` | Receive the audio of the tab you turned the equalizer on for |
| `offscreen` | Keep processing the sound after the panel is closed |
| `activeTab` | Know which tab you clicked on and show its title |
| `storage` | Save your presets and last settings |

## How it works

```mermaid
flowchart LR
  tab([Tab audio]) -->|tabCapture| eq[11 filters] --> night[Night mode] --> vol[Volume] --> lim[Limiter] --> out([Speakers])
  panel[Panel] <-.-> eq
```

Plain JavaScript and the Web Audio API: no frameworks, no dependencies, no build step.

| File | Role |
| --- | --- |
| [`extension/offscreen.js`](extension/offscreen.js) | Audio engine |
| [`extension/popup.js`](extension/popup.js) | Panel: graph, points, presets |
| [`extension/sw.js`](extension/sw.js) | Starts and stops the engine, keeps the badge right |
| [`extension/eq.js`](extension/eq.js) | Bands, limits and built-in presets |

## Development

You need Node.js 22 or later and Python 3. The tools use the installed Chrome with a throwaway profile; set `CHROME` if it is not in the default Windows location.

```sh
node tools/test.mjs          # end-to-end checks: real tab audio, measured levels, no audible sound
python tools/locales.py      # rebuild translations
node tools/shots.mjs en      # store screenshots
python tools/pack.py         # zip for the Chrome Web Store
```

**Releasing:** raise `version` in [`extension/manifest.json`](extension/manifest.json) and push to `main`. [GitHub Actions](.github/workflows/release.yml) packs the extension, makes a release and sends the same zip to the Chrome Web Store for review.

## Made with Claude Code

The code, tests, icon and texts in this repository were generated with [Claude Code](https://claude.com/claude-code), Anthropic's coding agent, under the direction of [techoji](https://github.com/techoji).

## License

[MIT](LICENSE)
