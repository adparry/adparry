// SPDX-License-Identifier: GPL-3.0-only
// Copyright (C) 2026 Grene98 and AdParry contributors
// Plays a real Twitch channel in the installed Chrome (own empty profile, sound off), with AdParry's files put in the page,
// and marks every live playlist of every session as an ad for a while. So the real player meets a break that reaches every
// session, at a known time, without waiting for one. No ad is needed and no account is used. One tab at a time.
// node eval/forced.js <channel> [seconds before] [seconds of break] [seconds after] [none|break]
// NO_RECORDING=1: as if the channel had no recording. HOLD=1: keep the picture still instead of playing an ad. OUT: a folder.
'use strict';
const { spawn } = require('node:child_process');
const { mkdtempSync, readFileSync, writeFileSync, existsSync, rmSync } = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const folder = path.join(__dirname, '..');
const [channel, before = 45, length = 60, after = 60, mode = 'break'] = process.argv.slice(2);
const chromes = [process.env.CHROME, '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome', '/opt/pw-browsers/chromium', 'C:\\Program Files\\Google\\Chrome\\Application\\chrome.exe'];
const chrome = chromes.find((one) => one && existsSync(one));
const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

// Runs in the worker, between Twitch and AdParry.
function pretend(fetch, from, to) {
  const t0 = Date.now();
  const [start, end] = [t0 + from * 1000, t0 + to * 1000];
  const seen = {};
  const count = (what) => (seen[what] = (seen[what] ?? 0) + 1);
  setInterval(() => console.log('FORCED fetches', JSON.stringify(seen)), 10_000);
  return async (input, init) => {
    const url = typeof input === 'string' ? input : (input?.url ?? String(input));
    const host = new URL(url, 'https://x').hostname.replace(/^[^.]*\./, '');
    const kind = /\.(m3u8|ts|mp4|m4s)(?:$|\?)/.exec(url)?.[1] ?? 'other';
    count(`${kind} ${host}`);
    let response;
    try { response = await fetch(input, init); } catch (error) { console.log('FORCED failed', kind, host, String(error)); throw error; }
    if (!response.ok) console.log('FORCED status', response.status, kind, host);
    if (kind !== 'm3u8' || !/ttvnw\.net$/.test(host) || /usher/.test(url) || Date.now() < start) return response;
    const text = await response.text();
    const out = [];
    let ad = false, date = null, seq = null, n = 0, index = 0;
    for (const line of text.split(/\r?\n/)) {
      if (line.startsWith('#EXT-X-TWITCH-LIVE-SEQUENCE:')) { seq = Number(line.slice(28)); n = 0; if (!ad) out.push(line); continue; }
      if (line.startsWith('#EXT-X-TWITCH-PREFETCH:')) { if (Date.now() < start - 4000 || Date.now() > end) out.push(line); continue; }
      if (line.startsWith('#EXT-X-PROGRAM-DATE-TIME:')) {
        date = Date.parse(line.slice(25));
        const isAd = date >= start && date < end;
        if (isAd !== ad) {
          if (isAd) out.push(`#EXT-X-DATERANGE:ID="stitched-ad-${start}",CLASS="twitch-stitched-ad",START-DATE="${new Date(start).toISOString()}",DURATION=${(end - start) / 1000},X-TV-TWITCH-AD-ROLL-TYPE="MIDROLL"`);
          out.push('#EXT-X-DISCONTINUITY');
          if (!isAd && seq !== null) out.push(`#EXT-X-TWITCH-LIVE-SEQUENCE:${seq + n}`);
          ad = isAd;
        }
      }
      if (ad && line.startsWith('#EXTINF:')) out.push(line.replace(/,.*/, ',Amazon|1234567890'));
      else out.push(line);
      if (line && !line.startsWith('#')) n += 1, index += 1;
    }
    const answer = new Response(out.join('\n'), { status: response.status, headers: { 'content-type': 'application/vnd.apple.mpegurl' } });
    Object.defineProperty(answer, 'url', { value: response.url });
    return answer;
  };
}

// Runs in the page: what the viewer would notice.
function measure() {
  window.__log = [];
  let last = null;
  setInterval(() => {
    const video = [...document.querySelectorAll('video')].sort((a, b) => b.clientWidth - a.clientWidth)[0];
    if (!video) return;
    video.muted = true;
    const ahead = video.buffered.length ? video.buffered.end(video.buffered.length - 1) - video.currentTime : 0;
    const row = { t: Date.now(), at: video.currentTime, ahead: +ahead.toFixed(2), rate: video.playbackRate, paused: video.paused, state: video.readyState, h: video.videoHeight, frames: video.getVideoPlaybackQuality?.().totalVideoFrames, src: video.currentSrc.slice(-8), error: video.error?.message };
    if (last) row.moved = +(row.at - last.at).toFixed(2);
    window.__log.push((last = row));
  }, 500);
}

(async () => {
  const src = (name) => readFileSync(path.join(folder, 'extension/src', name), 'utf8');
  const hookLine = 'fetch: self.fetch.bind(self),';
  const noteLine = 'if (data.note) bridge?.postMessage({ note: data.note });';
  let main = src('main-world.js');
  for (const line of [hookLine, noteLine]) if (main.split(line).length !== 2) throw new Error(`line not found: ${line}`);
  const wrap = mode === 'none' ? hookLine : `fetch: (${pretend})(self.fetch.bind(self), ${Number(before)}, ${Number(before) + Number(length)}),`;
  main = main.replace(hookLine, () => wrap + (process.env.HOLD ? ' holdAds: true,' : '')).replace(noteLine, () => `if (data.note) console.log('NOTE', data.note.text);`);
  const never = (text) => (process.env.NO_RECORDING ? text.replace("!== 'RECORDING'", "!== 'NEVER'") : text); // as if the channel made none
  const inject = `${src('playlist.js')}\n${never(src('worker-hook.js'))}\n${main}\n(${measure})();`;
  const profile = mkdtempSync(path.join(os.tmpdir(), 'forced-'));
  const args = [`--user-data-dir=${profile}`, '--remote-debugging-port=0', '--no-first-run', '--no-default-browser-check', '--mute-audio', '--autoplay-policy=no-user-gesture-required', '--window-size=1400,900'];
  if (process.env.HEADLESS) args.push('--headless=new', '--no-sandbox');
  const browser = spawn(chrome, [...args, 'about:blank'], { stdio: ['ignore', 'ignore', 'pipe'] });
  const began = Date.now();
  const lines = [];
  const log = (text) => { const line = `${((Date.now() - began) / 1000).toFixed(1).padStart(6)} ${text}`; lines.push(line); console.log(line.slice(0, 5000)); };
  try {
    const address = await new Promise((resolve, reject) => {
      let text = '';
      browser.stderr.on('data', (data) => { text += data; const found = /ws:\/\/\S+/.exec(text); if (found) resolve(found[0]); });
      setTimeout(reject, 20_000, new Error('Chrome did not start'));
    });
    const socket = new WebSocket(address);
    await new Promise((resolve) => (socket.onopen = resolve));
    let id = 0;
    const waiting = new Map();
    const send = (method, params = {}, sessionId) => new Promise((resolve) => { waiting.set(++id, resolve); socket.send(JSON.stringify({ id, method, params, sessionId })); });
    socket.onmessage = ({ data }) => {
      const message = JSON.parse(data);
      if (message.id) return waiting.get(message.id)?.(message.result ?? message.error);
      const { method, params, sessionId } = message;
      if (method === 'Target.attachedToTarget') {
        for (const domain of ['Runtime.enable']) send(domain, {}, params.sessionId);
        send('Runtime.runIfWaitingForDebugger', {}, params.sessionId);
      }
      if (method === 'Runtime.consoleAPICalled') {
        const text = params.args.map((arg) => arg.value ?? arg.description ?? '').join(' ');
        if (/^(NOTE|FORCED)|AdParry/.test(text)) log(text);
        else if (params.type === 'error' && /player|media|decode|buffer/i.test(text)) log(`page error: ${text.slice(0, 160)}`);
      }
    };
    const { targetId } = await send('Target.createTarget', { url: 'about:blank' });
    const { sessionId } = await send('Target.attachToTarget', { targetId, flatten: true });
    await send('Page.enable', {}, sessionId);
    await send('Runtime.enable', {}, sessionId);
    await send('Target.setAutoAttach', { autoAttach: true, waitForDebuggerOnStart: false, flatten: true }, sessionId);
    await send('Page.addScriptToEvaluateOnNewDocument', { source: inject }, sessionId);
    await send('Page.navigate', { url: `https://www.twitch.tv/${channel}` }, sessionId);
    await sleep((Number(before) + Number(length) + Number(after) + 10) * 1000);
    const { result } = await send('Runtime.evaluate', { expression: 'JSON.stringify(window.__log)' }, sessionId);
    const rows = JSON.parse(result.value ?? '[]');
    const shot = await send('Page.captureScreenshot', { format: 'jpeg', quality: 60 }, sessionId);
    const name = `forced-${channel}-${mode}${process.env.NO_RECORDING ? '-norecording' : ''}${process.env.HOLD ? '-hold' : ''}-${length}s-${new Date().toISOString().slice(11, 19).replaceAll(':', '')}`;
    const target = path.join(process.env.OUT ?? process.cwd(), name);
    writeFileSync(`${target}.json`, JSON.stringify({ channel, before, length, after, mode, lines, rows }));
    if (shot.data) writeFileSync(`${target}.jpg`, Buffer.from(shot.data, 'base64'));
    const when = (row) => ((row.t - began) / 1000).toFixed(0);
    const events = [];
    rows.forEach((row, i) => {
      const old = rows[i - 1];
      if (!old) return;
      const what = [];
      if (row.moved > 0.1 !== old.moved > 0.1) what.push(row.moved > 0.1 ? 'plays' : 'stands still');
      if (Math.abs(row.moved) > 2) what.push(`jumped ${row.moved} s`);
      for (const key of ['rate', 'h', 'src', 'paused', 'error']) if (row[key] !== old[key]) what.push(`${key} ${old[key]} -> ${row[key]}`);
      if (what.length) events.push(`${when(row)}s ${what.join(', ')} (ahead ${row.ahead})`);
    });
    log(`EVENTS ${events.join(' | ').slice(0, 4000)}`);
    log(`AHEAD every 5 s: ${rows.filter((_, i) => i % 10 === 0).map((row) => `${when(row)}:${row.ahead}`).join(' ')}`);
    let still = 0, worst = 0, total = 0;
    const from = rows.findIndex((row) => row.moved > 0.2);
    for (const row of from < 0 ? [] : rows.slice(from)) { if (!(row.moved > 0.1)) { still += 0.5; total += 0.5; worst = Math.max(worst, still); } else still = 0; }
    log(`RESULT ${channel}: ${rows.length} readings, longest standstill ${worst} s, total ${total} s, buffer at the end ${rows.at(-1)?.ahead} s, ${rows.at(-1)?.h}p, error: ${rows.at(-1)?.error ?? 'none'}`);
    if (!lines.some((line) => line.includes('opened the stream'))) log(`UNUSABLE ${channel}: no live stream was opened. Offline channels play an old video, which says nothing.`);
    await send('Browser.close');
  } finally {
    await sleep(1000);
    browser.kill();
    await sleep(500);
    rmSync(profile, { recursive: true, force: true, maxRetries: 3 });
  }
})().catch((error) => { console.error(error); process.exitCode = 1; });
