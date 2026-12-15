// SPDX-License-Identifier: GPL-3.0-only
// Watches one Twitch channel in a new Chrome for a long time and prints, as it happens, whether an ad is on screen and
// what the extension did. usage: node check/watch.js <none|adparry> <channel> <minutes>
const { spawn } = require('node:child_process');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');

const [mode, channel, minutes] = process.argv.slice(2);
const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));
const clock = (ms = Date.now()) => new Date(ms).toISOString().slice(11, 19);
let lastLine = '';
let repeats = 0;
function print(line) {
  if (line === lastLine) return void repeats++;
  if (repeats) console.log(`           (same line ${repeats} more times)`);
  repeats = 0;
  lastLine = line;
  console.log(line);
}

(async () => {
  const where = await fetch('https://ipinfo.io/json').then((r) => r.json()).then((r) => `${r.country} ${r.region}`).catch(() => 'unknown');
  console.log(`computer in: ${where}; ${mode} on ${channel} for ${minutes} minutes`);
  const profile = fs.mkdtempSync(path.join(os.tmpdir(), 'profile-'));
  // BROWSER: another Chromium browser, such as Opera GX. LOAD_FLAG=1 loads the extension with a switch instead of the pipe.
  const browser = process.env.BROWSER || 'google-chrome';
  const flagLoad = mode === 'adparry' && process.env.LOAD_FLAG === '1';
  const args = [`--user-data-dir=${profile}`, '--remote-debugging-pipe', '--enable-unsafe-extension-debugging', '--no-first-run', '--no-default-browser-check', '--mute-audio', '--autoplay-policy=no-user-gesture-required', '--window-size=1600,900'];
  if (flagLoad) args.push(`--load-extension=${path.resolve('ext-diag')}`, '--disable-features=DisableLoadExtensionCommandLineSwitch');
  console.log(`browser: ${browser}`);
  const chrome = spawn(browser, [...args, 'about:blank'], { stdio: ['ignore', 'ignore', 'ignore', 'pipe', 'pipe'] });
  const waiting = new Map();
  let buffer = '';
  let id = 0;
  let ownInAd = false;
  chrome.stdio[3].on('error', () => {});
  const send = (method, params = {}, sessionId) =>
    new Promise((resolve, reject) => {
      const number = ++id;
      const timer = setTimeout(reject, 15_000, new Error(`${method}: no answer`));
      waiting.set(number, (answer) => {
        clearTimeout(timer);
        answer.error ? reject(new Error(`${method}: ${answer.error.message}`)) : resolve(answer.result);
      });
      chrome.stdio[3].write(JSON.stringify({ id: number, method, params, sessionId }) + '\0');
    });
  chrome.stdio[4].on('data', (data) => {
    buffer += data;
    for (let end; (end = buffer.indexOf('\0')) >= 0; ) {
      const message = JSON.parse(buffer.slice(0, end));
      buffer = buffer.slice(end + 1);
      if (message.id) waiting.get(message.id)?.(message);
      if (message.method === 'Target.attachedToTarget') send('Runtime.enable', {}, message.params.sessionId).catch(() => {});
      if (message.method === 'Runtime.consoleAPICalled') {
        const text = message.params.args.map((arg) => arg.value ?? arg.description).join(' ').replace(/\s+/g, ' ');
        if (!/\[diag\]|\[AdParry\]/.test(text)) continue;
        const line = text.replace('[diag] ', '');
        // The player's own playlist is read every two seconds: only show it while it has an ad, and the first one after.
        if (line.startsWith('own ') && / live from \d+/.test(line)) {
          const inAd = !/ live from 0\b/.test(line) || / ad announced/.test(line);
          if (!inAd && !ownInAd) continue;
          ownInAd = inAd;
        }
        print(`${clock(message.params.timestamp)} log: ${line.slice(0, 220)}`);
      }
    }
  });
  try {
    console.log('browser version:', (await send('Browser.getVersion')).product);
    if (mode === 'adparry' && !flagLoad) await send('Extensions.loadUnpacked', { path: path.resolve('ext-diag') });
    const { targetId } = await send('Target.createTarget', { url: 'about:blank' });
    const { sessionId } = await send('Target.attachToTarget', { targetId, flatten: true });
    await send('Page.enable', {}, sessionId);
    await send('Target.setAutoAttach', { autoAttach: true, waitForDebuggerOnStart: false, flatten: true }, sessionId);
    await sleep(3000);
    await send('Page.navigate', { url: `https://www.twitch.tv/${channel}` }, sessionId);
    const look = `(() => {
      const v = document.querySelector('video');
      const box = document.querySelector('[data-a-target="video-player"]') ?? document.body;
      const text = box.innerText ?? '';
      const label = !!document.querySelector('[data-a-target="video-ad-label"],[data-a-target="video-ad-countdown"]');
      return { time: v?.currentTime ?? 0, height: v?.videoHeight ?? 0, ad: label || /taking an ad break|\\bAd \\(\\d+:\\d\\d\\)/.test(text),
        adText: (text.match(/[^\\n]*(taking an ad break|\\bAd \\(\\d+:\\d\\d\\))[^\\n]*/) ?? [''])[0].slice(0, 120) };
    })()`;
    const end = Date.now() + Number(minutes) * 60_000;
    let before = 0;
    let state = '';
    const totals = { ad: 0, playing: 0, still: 0, none: 0 };
    while (Date.now() < end) {
      await sleep(1000);
      const seen = (await send('Runtime.evaluate', { expression: look, returnByValue: true }, sessionId).catch(() => null))?.result?.value;
      if (!seen) continue;
      const now = seen.ad ? 'ad' : seen.time > before ? 'playing' : seen.time ? 'still' : 'none';
      totals[now]++;
      before = seen.time;
      if (now !== state) print(`${clock()} SCREEN: ${{ ad: 'AD ON SCREEN', playing: 'stream playing', still: 'picture standing still', none: 'no picture' }[now]} ${seen.height}p ${seen.adText}`);
      state = now;
    }
    console.log(`RESULT ${mode} ${channel} seconds ${JSON.stringify(totals)}`);
  } finally {
    await send('Browser.close').catch(() => {});
    await sleep(500);
    chrome.kill('SIGKILL');
  }
})();
