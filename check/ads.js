// SPDX-License-Identifier: GPL-3.0-only
// Opens Twitch channels in a brand-new Chrome each time and notes every second whether an ad is on screen.
// usage: node check/ads.js <none|adparry|twice> <rounds>      twice: the same channel was opened 15 seconds before
const { spawn } = require('node:child_process');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');

const [mode, rounds] = process.argv.slice(2);
const CHANNELS = ['bobross', 'jynxzi', 'lirik', 'stableronaldo', 'joe_bartolozzi', 'tfue'];
const WATCH_S = 45;
const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

async function open(channel, withAdParry, seconds) {
  const profile = fs.mkdtempSync(path.join(os.tmpdir(), 'profile-'));
  const chrome = spawn('google-chrome', [`--user-data-dir=${profile}`, '--remote-debugging-pipe', '--enable-unsafe-extension-debugging', '--no-first-run', '--no-default-browser-check', '--mute-audio', '--autoplay-policy=no-user-gesture-required', '--window-size=1600,900', 'about:blank'], { stdio: ['ignore', 'ignore', 'ignore', 'pipe', 'pipe'] });
  const waiting = new Map();
  const logs = [];
  let opened = Date.now();
  let buffer = '';
  let id = 0;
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
        const text = message.params.args.map((arg) => arg.value ?? arg.description).join(' ');
        if (/\[diag\]|\[AdParry\]/.test(text)) logs.push(`${((message.params.timestamp - opened) / 1000).toFixed(1)}s ${text.replace('[diag] ', '')}`);
      }
    }
  });
  try {
    if (withAdParry) await send('Extensions.loadUnpacked', { path: path.resolve('ext-diag') });
    const { targetId } = await send('Target.createTarget', { url: 'about:blank' });
    const { sessionId } = await send('Target.attachToTarget', { targetId, flatten: true });
    await send('Page.enable', {}, sessionId);
    await send('Target.setAutoAttach', { autoAttach: true, waitForDebuggerOnStart: false, flatten: true }, sessionId);
    await sleep(3000);
    opened = Date.now();
    await send('Page.navigate', { url: `https://www.twitch.tv/${channel}` }, sessionId);
    const look = `(() => { const v = document.querySelector('video'); return { time: v?.currentTime ?? 0, height: v?.videoHeight ?? 0, ad: !!document.querySelector('[data-a-target="video-ad-label"],[data-a-target="video-ad-countdown"]'), hooked: String(window.Worker).includes('OriginalWorker'), offline: /is offline|offline/i.test(document.querySelector('[class*="channel-status-info--offline"], .home-carousel-info')?.innerText ?? '') } })()`;
    let timeline = '';
    let before = 0;
    let seen = {};
    for (let i = 0; i < seconds; i++) {
      await sleep(1000);
      seen = (await send('Runtime.evaluate', { expression: look, returnByValue: true }, sessionId)).result.value;
      timeline += seen.ad ? 'A' : seen.time > before ? '.' : seen.time ? 's' : '_';
      before = seen.time;
    }
    return { timeline, height: seen.height, hooked: seen.hooked, offline: seen.offline, logs };
  } finally {
    await send('Browser.close').catch(() => {});
    await sleep(500);
    chrome.kill('SIGKILL');
    try {
      fs.rmSync(profile, { recursive: true, force: true, maxRetries: 5, retryDelay: 300 });
    } catch {}
  }
}

(async () => {
  const where = await fetch('https://ipinfo.io/json').then((r) => r.json()).then((r) => `${r.country} ${r.region}`).catch(() => 'unknown');
  console.log(`computer in: ${where}   (_ no picture, A ad label on screen, . playing, s standing still; one sign a second)`);
  const count = {};
  for (let round = 0; round < Number(rounds); round++) {
    for (const channel of mode === 'twice' ? CHANNELS.slice(0, 3) : CHANNELS) {
      const sum = (count[channel] ??= { starts: 0, withAd: 0, adSeconds: 0, noPicture: 0, failed: 0 });
      try {
        if (mode === 'twice') {
          await open(channel, false, 12);
        }
        const { timeline, height, hooked, logs } = await open(channel, mode !== 'none', WATCH_S);
        const adSeconds = timeline.split('A').length - 1;
        if (!/[.A]/.test(timeline)) sum.noPicture += 1;
        else {
          sum.starts += 1;
          sum.adSeconds += adSeconds;
          if (adSeconds) sum.withAd += 1;
        }
        console.log(`${channel.padEnd(11)} ${timeline}  ${height}p${mode === 'none' ? '' : hooked ? ' hooked' : ' NOT HOOKED'}`);
        if (mode !== 'none') console.log(logs.slice(0, logs.some((line) => /own .* live from [1-9]/.test(line)) ? 110 : 6).map((line) => `      ${line}`).join('\n'));
      } catch (error) {
        sum.failed += 1;
        console.log(`${channel}: test failed: ${error.message}`);
      }
    }
  }
  for (const [channel, sum] of Object.entries(count)) console.log(`RESULT ${mode} ${channel} ${JSON.stringify(sum)}`);
})();
