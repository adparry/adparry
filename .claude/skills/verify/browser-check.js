// SPDX-License-Identifier: GPL-3.0-only
// Copyright (C) 2026 Grene98 and AdParry contributors
// Loads the real extension in a real Chromium, on an imitation of Twitch, and uses it: watches a stream with ads, opens the
// popup, switches AdParry off and on. This covers what the evals do not: main-world.js, bridge.js, background.js, the popup.
// It proves nothing about Twitch itself: every request is answered here, and none reaches the internet.
//   node .claude/skills/verify/browser-check.js [extension folder]
// Needs Playwright on the computer. It is not a dependency of AdParry, so do not add it to package.json.
// Ends with 0 if all is well, 1 if something is wrong, and 2 if it could not run.
'use strict';
const { mkdirSync, mkdtempSync, rmSync } = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const root = path.join(__dirname, '../../..');
const { master, media, host } = require(path.join(root, 'tests/fake-twitch.js'));
const { createViewer } = require(path.join(root, 'tests/viewer.js'));

const extension = path.resolve(process.argv[2] ?? path.join(root, 'extension'));
const pictures = path.join(root, 'dist', 'verify');
const SEGMENT_MS = 250; // eight times as fast as Twitch
const PRE_ROLL = 10; // segments
const MID_ROLL = [36, 46]; // segments after the start
const LONG = 70; // segments to watch: past both ads
const SHORT = 30; // past the first ad

let failed = 0;
function check(ok, what, details = '') {
  if (!ok) failed += 1;
  console.log(`${ok ? 'ok  ' : 'FAIL'}  ${what}${details === '' ? '' : `: ${details}`}`);
}

// Stands in for Twitch's page and player: the player downloads its playlists in a worker that is made from a blob.
function page(polls) {
  const player = `onmessage = async ({ data }) => {
    if (data.funcName !== 'load') return;
    const list = await (await fetch(data.args[0])).text();
    const url = list.split('\\n').find((line) => line.endsWith('/1080p60.m3u8'));
    for (let i = 0; i < ${polls}; i++) {
      postMessage({ playlist: await (await fetch(url)).text() });
      await new Promise((resolve) => setTimeout(resolve, ${SEGMENT_MS}));
    }
    postMessage({ done: true });
  };`;
  return `<!doctype html><title>Imitation of Twitch</title><button data-a-target="user-menu-toggle">Menu</button><script>
    window.playlists = [];
    const worker = new Worker(URL.createObjectURL(new Blob([${JSON.stringify(player)}])));
    worker.onmessage = ({ data }) => {
      if (data.playlist) playlists.push(data.playlist);
      if (data.done) window.done = true;
    };
    const token = 'own' + Date.now();
    worker.postMessage({ id: 1, funcName: 'load', args: ['https://usher.ttvnw.net/api/v2/channel/hls/somechannel.m3u8?sig=mine&token=' + token] });
  </script>`;
}

// Only the player's own sessions get ads.
function createTwitch() {
  const sessions = new Map(); // name -> the segment it was first read at
  const head = () => 5000 + Math.floor((Date.now() - started) / SEGMENT_MS);
  const started = Date.now();
  let tokens = 0;
  return async (route) => {
    const url = new URL(route.request().url());
    const answer = (contentType, body) => route.fulfill({ contentType, body, headers: { 'access-control-allow-origin': '*', 'access-control-allow-headers': '*' } });
    if (url.hostname === 'www.twitch.tv') return url.pathname === '/somechannel' ? answer('text/html', page(Number(url.searchParams.get('polls')))) : route.fulfill({ status: 404 });
    if (url.hostname === 'gql.twitch.tv') return answer('application/json', JSON.stringify({ data: { streamPlaybackAccessToken: { value: `second${++tokens}`, signature: 'x' } } }));
    if (url.hostname === 'usher.ttvnw.net') return answer('application/vnd.apple.mpegurl', master(url.searchParams.get('token')));
    if (url.origin !== host) return route.abort();
    const [, session, file] = url.pathname.split('/');
    if (!sessions.has(session)) sessions.set(session, head());
    const joined = sessions.get(session);
    const ads = session.startsWith('own') ? [[joined, joined + PRE_ROLL], MID_ROLL.map((n) => joined + n)] : [];
    return answer('application/vnd.apple.mpegurl', media({ session, id: file.replace('.m3u8', ''), head: head(), joined, ads }));
  };
}

// Opens the channel, watches it to the end, and tells what a viewer would have seen.
async function watch(tab, polls = SHORT) {
  await tab.goto(`https://www.twitch.tv/somechannel?polls=${polls}`);
  await tab.waitForFunction('window.done', null, { timeout: 60_000 });
  const viewer = createViewer();
  let broken = null;
  try {
    for (const text of await tab.evaluate('playlists')) viewer.watch(text);
  } catch (error) {
    broken = error.message.split('\n')[0];
  }
  const live = viewer.played.filter(({ kind }) => kind === 'live');
  const holes = live.filter((segment, i) => i && segment.n !== live[i - 1].n + 1).length;
  return { ads: viewer.played.length - live.length, live: live.length, holes, broken };
}

async function open(chromium, folder) {
  const profile = mkdtempSync(path.join(os.tmpdir(), 'adparry-verify-'));
  const args = folder ? [`--disable-extensions-except=${folder}`, `--load-extension=${folder}`] : [];
  args.push('--no-proxy-server', '--host-resolver-rules=MAP * ~NOTFOUND'); // so that nothing gets out, not even a preconnect
  const context = await chromium.launchPersistentContext(profile, { channel: 'chromium', headless: true, deviceScaleFactor: 2, args });
  await context.route(/^https?:/, createTwitch()); // not the extension's own files
  const problems = [];
  context.on('weberror', (error) => problems.push(error.error().message));
  context.on('console', (message) => {
    if (message.type() === 'error' || message.text().includes('[AdParry]')) problems.push(message.text());
  });
  const close = async () => {
    await context.close();
    rmSync(profile, { recursive: true, force: true });
  };
  return { context, problems, close };
}

async function main() {
  let chromium;
  try {
    ({ chromium } = require('playwright'));
  } catch {
    console.log('Playwright is not on this computer, so nothing was checked in a browser. Say so in your report.');
    process.exitCode = 2;
    return;
  }
  mkdirSync(pictures, { recursive: true });

  // An imitation that shows no ads by itself would prove nothing.
  const without = await open(chromium, null);
  const watchingBare = (async () => watch(await without.context.newPage()))().finally(without.close);
  watchingBare.catch(() => {}); // told below

  const { context, problems, close } = await open(chromium, extension);
  try {
    const background = context.serviceWorkers()[0] ?? (await context.waitForEvent('serviceworker', { timeout: 10_000 }));
    background.on('console', (message) => message.type() === 'error' && problems.push(message.text()));
    const tab = await context.newPage();
    const popup = await context.newPage();
    await popup.setViewportSize({ width: 300, height: 420 });
    await popup.goto(`chrome-extension://${new URL(background.url()).host}/popup/popup.html`);
    const text = (id) => popup.locator(`#${id}`).textContent();

    const seen = async (what, wantsAds, polls) => {
      const { ads, live, holes, broken } = await watch(tab, polls);
      check(wantsAds ? ads > 0 : ads === 0, `${what}, ${wantsAds ? 'the ads are shown' : 'no ad is shown'}`, `${ads} ad segments, ${live} live`);
      check(!broken, `${what}, every playlist can be played`, broken ?? '');
      if (!wantsAds) check(live > 0 && holes === 0, `${what}, the stream has no holes`, holes);
    };

    await seen('with AdParry', false, LONG);
    const bare = await watchingBare;
    check(bare.ads > 0, 'without AdParry, the ads are shown', `${bare.ads} segments`);
    const tells = () => popup.locator('#reload').isVisible();
    await tab.bringToFront();
    await popup.reload();
    await popup.waitForFunction("document.getElementById('notes').textContent");
    check(!(await tells()), 'the popup asks for no reload on a tab where AdParry runs');
    await popup.bringToFront(); // a tab without AdParry, like one from before the installation
    await popup.reload();
    await popup.waitForFunction("document.getElementById('notes').textContent");
    check(await tells(), 'the popup says so on a tab where AdParry does not run');
    const counted = Number(await text('blocked'));
    check(counted >= 1, 'the popup counts the ad break', `${counted} ${await text('unit')}`);
    await popup.locator('#noted summary').click();
    const notes = await popup.locator('#notes').innerText();
    check(/ad break at 1080p60/.test(notes), 'the popup has notes on the ad break');
    check(!/https?:|sig=|token=|second\d|own\d/.test(notes), 'the notes hold no address and no token');
    await popup.screenshot({ path: path.join(pictures, 'popup-on.png'), fullPage: true });

    await popup.locator('#enabled').click();
    await popup.locator('#state', { hasText: 'Off: Twitch plays its ads' }).waitFor({ timeout: 5000 });
    await popup.screenshot({ path: path.join(pictures, 'popup-off.png'), fullPage: true });
    await seen('switched off in the popup', true);
    check(Number(await text('blocked')) === counted, 'nothing is counted while it is off');

    await popup.locator('#enabled').click();
    await popup.locator('#state', { hasText: /^On$/ }).waitFor({ timeout: 5000 });
    await seen('switched on again', false);
    check(problems.length === 0, 'no errors in the page, the player or the background script', problems.slice(0, 5).join(' | '));
  } finally {
    await close();
  }
  console.log(`\n${failed ? `${failed} checks FAILED` : 'All checks passed'}. Pictures of the popup, to look at: ${path.relative(process.cwd(), pictures)}`);
  process.exitCode = failed ? 1 : 0;
}

main().catch((error) => {
  console.log(`FAIL  the check stopped: ${error.message}`);
  process.exitCode = 1;
});
