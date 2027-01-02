// SPDX-License-Identifier: GPL-3.0-only
// Copyright (C) 2026 Grene98 and AdParry contributors
// Measures ad breaks that reach every session: which sessions get the ad, and how long after they are first read in the break.
//   node eval/leaks.js [--minutes 360] [--channels 10] [--out dist/leaks] [--first name,name]
// Per channel: the player's own session, two waiting ones, and three that nobody reads in the break until 30 to 120 seconds
// into it. In the first few breaks that reach a waiting session, one new session of many kinds is opened as well, and three
// more questions are asked: does every picture size of one session get the ad at the same time, does a device id help, and does
// a playlist with an ad still announce live video? Of each ad it keeps what Twitch says about it, without tokens and sessions.
// It downloads no video. What it writes stays on this computer.
'use strict';
const { mkdirSync, appendFileSync } = require('node:fs');
const path = require('node:path');
const { parseArgs } = require('node:util');
const { createPlaylistTools } = require('../extension/src/playlist.js');
const { findChannels, readPlaylist } = require('./live.js');

const option = { type: 'string' };
const { values } = parseArgs({ strict: require.main === module, options: { minutes: option, channels: option, out: option, first: option } });
const MINUTES = Number(values.minutes ?? 360);
const CHANNELS = Number(values.channels ?? 10);
const OUT = values.out ?? path.join(__dirname, '../dist/leaks');
const CLIENT_ID = 'kimne78kx3ncx6brgo4mv6wki5h1ko'; // Twitch's public website id
const POLL_MS = 2000;
const QUIET_POLL_MS = 4000; // while there is no break
const PATIENCE_MS = 20 * 60_000; // then another channel gets the place
const IDLE_MS = 30_000;
const STAGES = [30, 60, 120]; // seconds into the break
const WIDE = 4; // leaks in which many kinds are opened
const tools = createPlaylistTools();
const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));
mkdirSync(OUT, { recursive: true });
const file = path.join(OUT, `leaks-${new Date().toISOString().slice(0, 16).replace(/[:T]/g, '-')}.jsonl`);
const tell = (what, data) => appendFileSync(file, `${JSON.stringify({ at: Date.now(), what, ...data })}\n`);

const kind = (platform, playerType, usher = {}, name = `${platform}/${playerType}`) => ({ platform, playerType, usher, name });
const PS4 = kind('ps4', 'site');
const KINDS = [
  ...['site', 'embed', 'popout', 'frontpage', 'mobile_web', 'mobile_player', 'picture-by-picture', 'autoplay', 'thunderdome', 'squad_primary', 'twitch_everywhere', 'pulsar', 'channel_home_live'].map((type) => kind('web', type)),
  ...['ps4', 'ps5', 'xbox_one', 'switch', 'ios', 'android', 'android_tv', 'tvos', 'fire_tv', 'roku', 'samsung_tv', 'lg_tv', 'chromecast', 'mobile_web'].map((platform) => kind(platform, 'site')),
  ...['ios', 'android'].flatMap((platform) => ['mobile_player', 'autoplay', 'frontpage'].map((type) => kind(platform, type))),
  kind('ps4', 'site', { platform: 'ps4' }, 'ps4, usher ps4'),
  kind('ps4', 'site', { fast_bread: 'false' }, 'ps4, no fast bread'),
  kind('ps4', 'site', { supported_codecs: 'h264' }, 'ps4, h264 only'),
  kind('ps4', 'site', { v1: true }, 'ps4, old address'),
  kind('ps4', 'site', { bare: true }, 'ps4, no options'),
];

async function token(login, { platform, playerType, device, deviceId }) {
  const query = 'query($login: String!, $playerType: String!, $platform: String!) { streamPlaybackAccessToken(channelName: $login, params: {platform: $platform, playerBackend: "mediaplayer", playerType: $playerType}) { value signature } }';
  const response = await fetch('https://gql.twitch.tv/gql', { method: 'POST', headers: { 'Client-ID': CLIENT_ID, 'Content-Type': 'text/plain', ...(device && { 'X-Device-Id': device }), ...(deviceId && { 'Device-ID': deviceId }) }, body: JSON.stringify({ query, variables: { login, playerType, platform } }), signal: AbortSignal.timeout(8000) });
  const answer = await response.json();
  return answer.data?.streamPlaybackAccessToken ?? { problem: String(answer.errors?.[0]?.message ?? response.status).slice(0, 80) };
}
// What the token says about ads and rights, without the address of this computer and the ids.
function rights(value) {
  const { user_ip: _ip, user_id: _user, device_id: _device, channel_id: _channel, channel: _name, expires: _expires, ...rest } = JSON.parse(value);
  return rest;
}

async function open(login, wanted) {
  const session = { name: wanted.name, url: null, problem: null, rights: null, at: Date.now(), states: [], ads: new Map(), lastAt: 0 };
  try {
    const got = await token(login, wanted);
    if (got.problem) throw new Error(got.problem);
    session.rights = rights(got.value);
    const { device_id: said } = JSON.parse(got.value);
    session.device = !said ? 'none' : [wanted.device, wanted.deviceId].includes(said) ? 'the one that was sent' : 'another one';
    const { v1, bare, ...usher } = wanted.usher;
    const url = new URL(`https://usher.ttvnw.net/api/${v1 ? '' : 'v2/'}channel/hls/${login}.m3u8`);
    const options = bare ? { allow_source: true } : { allow_source: true, fast_bread: true, include_unavailable: true, p: Math.floor(Math.random() * 1e7), platform: 'web', play_session_id: wanted.play ?? crypto.randomUUID().replaceAll('-', ''), player_backend: 'mediaplayer', playlist_include_framerate: true, reassignments_supported: true, supported_codecs: 'av1,h265,h264', transcode_mode: 'cbr_v1' };
    for (const [key, value] of Object.entries({ ...options, ...usher, sig: got.signature, token: got.value })) url.searchParams.set(key, value);
    const master = await fetch(url, { signal: AbortSignal.timeout(8000) });
    if (!master.ok) throw new Error(`master ${master.status}`);
    const variants = tools.parseMaster(await master.text());
    if (!variants.length) throw new Error('no variants');
    session.heights = variants.map(({ height }) => height);
    session.url = variants[0].url;
    session.variants = variants;
  } catch (error) {
    session.problem = String(error?.message ?? error).replace(/\S*:\/\/\S*/g, 'an address').slice(0, 80);
  }
  return session;
}

const RANGE = /^#EXT-X-DATERANGE:.*CLASS="(twitch-[\w-]+)"/;
async function read(session, zero = Date.now()) {
  if (!session?.url) return null;
  try {
    const response = await fetch(session.url, { signal: AbortSignal.timeout(4000) });
    const now = Date.now();
    if (!response.ok) {
      if (session.states.at(-1)?.state !== response.status) session.states.push({ t: (now - zero) / 1000, state: response.status });
      return null;
    }
    const text = await response.text();
    for (const line of text.split(/\r?\n/)) {
      const name = RANGE.exec(line)?.[1];
      if (!name || name === 'twitch-ad-quartile' || name === 'twitch-session' || name === 'twitch-stream-source' || name === 'twitch-assignment') continue;
      const attributes = Object.fromEntries([...line.slice(17).matchAll(/([A-Z0-9-]+)=("[^"]*"|[^,]*)/g)].filter(([, key, value]) => !/:\/\//.test(value) && !/TOKEN|SESSION|TRACKING|DEVICE|USER/.test(key)).map(([, key, value]) => [key, value.replaceAll('"', '').slice(0, 80)]));
      if (!session.ads.has(attributes.ID)) session.ads.set(attributes.ID, { t: (now - zero) / 1000, hasAddress: /:\/\//.test(line), ...attributes });
    }
    const segments = readPlaylist(text);
    // Video that Twitch announces ahead, seen while the playlist shows an ad: whether it comes from where the live video does.
    if (segments.at(-1)?.live === false) {
      const ahead = [...text.matchAll(/^#EXT-X-TWITCH-PREFETCH:(\S+)/gm)].map(([, url]) => new URL(url).host);
      session.ahead = Math.max(session.ahead ?? 0, ahead.length);
      session.sameHost = ahead.length > 0 && ahead.every((host) => session.liveHosts?.has(host));
    } else {
      session.liveHosts ??= new Set();
      for (const [url] of text.matchAll(/^https:\S+$/gm)) session.liveHosts.add(new URL(url).host);
    }
    const inAd = segments.at(-1)?.live === false;
    const liveAtEnd = segments.length - 1 - segments.findLastIndex(({ live }) => !live);
    session.lastAt = now;
    if (session.states.at(-1)?.state !== (inAd ? 'ad' : 'live')) session.states.push({ t: (now - zero) / 1000, state: inAd ? 'ad' : 'live', liveAtEnd });
    return { inAd, liveAtEnd, segments: segments.length };
  } catch {
    return null; // a gap
  }
}

const counts = { breaks: 0, leaks: 0, wide: 0 };
const leaks = [];
let lastWide = 0;

// Reads each until it has an ad, or until the break is over.
async function readUntilAd(list, zero, over) {
  while (!over() && (Date.now() - zero) / 1000 < 480) {
    const left = list.filter((one) => one.url && !one.states.some(({ state }) => state !== 'live'));
    if (!left.length) break;
    await Promise.all(left.map((one) => read(one, zero)));
    await sleep(2500);
  }
}

const newId = () => crypto.randomUUID().replaceAll('-', '');
async function widen(login, zero, spare, over) {
  const more = [
    { ...PS4, device: newId(), name: 'ps4, a new id' },
    { ...kind('web', 'site'), device: newId(), name: 'web, a new id' },
    { ...kind('web', 'embed'), device: newId(), name: 'embed, a new id' },
  ];
  // The other picture sizes of a session of which nothing was read since the break began: one more every 15 seconds.
  const sizes = (spare.variants ?? []).map((variant, i) => ({ name: `size ${variant.height} of one session, first read ${i * 15} s later`, url: variant.url, problem: null, states: [], ads: new Map() }));
  const later = Promise.all(sizes.map(async (one, i) => {
    await sleep(i * 15_000);
    if (!over()) await readUntilAd([one], zero, over);
  }));
  const made = [];
  const kinds = [...more, ...KINDS];
  for (let i = 0; i < kinds.length; i += 8) {
    const group = await Promise.all(kinds.slice(i, i + 8).map((one) => open(login, one)));
    await Promise.all(group.map((one) => read(one, zero)));
    made.push(...group);
  }
  await Promise.all([readUntilAd(made, zero, over), later]);
  return [...sizes, ...made];
}

async function watch(login, until) {
  const own = await open(login, kind('web', 'site')); // without a device id: with one it would get no ads
  if (!own.url) throw new Error(own.problem);
  const waiting = await Promise.all([1, 2].map(() => open(login, PS4)));
  let idle = await Promise.all(STAGES.map(() => open(login, PS4)));
  let cold = await open(login, PS4); // its playlist is not read at all before the break
  let spare = await open(login, PS4); // the same, for its picture sizes
  await Promise.all([...waiting, ...idle].map((one) => read(one)));
  let since = null; // { zero, over, leaked, used: Set, wide }
  let idleAt = Date.now();
  let was = true; // a break that runs already does not count
  let failures = 0;
  let quietSince = Date.now();
  while (Date.now() < until || since) {
    if (!since && Date.now() - quietSince > PATIENCE_MS) return;
    const next = Date.now() + (since ? POLL_MS : QUIET_POLL_MS);
    const zero = since?.zero ?? Date.now();
    const seen = await read(own, zero);
    failures = seen ? 0 : failures + 1;
    if (failures > 10) throw new Error('the stream has ended');
    if (seen) {
      if (seen.inAd && !was && !since) {
        since = { zero: Date.now(), over: 0, leaked: null, wide: null };
        counts.breaks += 1;
        for (const one of [own, ...waiting, ...idle, cold]) {
          one.states = [];
          one.ads = new Map([...one.ads].filter(([, { CLASS }]) => CLASS === 'twitch-trigger'));
        }
        await read(own, since.zero);
      }
      was = seen.inAd;
    }
    if (since) {
      const t = (Date.now() - since.zero) / 1000;
      const answers = await Promise.all(waiting.map((one) => read(one, since.zero)));
      if (since.leaked === null && answers.some((one) => one?.inAd)) {
        since.leaked = t;
        counts.leaks += 1;
        console.log(`${new Date().toISOString().slice(11, 19)} ${login}: the ad reached a waiting session ${Math.round(t)} s into the break`);
        // Not in every break: these are some 40 sessions at once.
        if (counts.wide < WIDE && Date.now() - lastWide > 6 * 60_000) {
          lastWide = Date.now();
          counts.wide += 1;
          const now = since;
          since.wide = widen(login, since.zero, spare, () => now.ended);
        }
      }
      if (since.leaked !== null) await Promise.all([...idle.filter((_, i) => t >= STAGES[i]), ...(t >= 30 ? [cold] : [])].map((one) => read(one, since.zero)));
      since.over = seen && !seen.inAd ? since.over + 1 : 0;
      if (since.over >= 5 || t > 480) {
        since.ended = true;
        const brief = ({ name, problem, rights: allowed, states, ads, heights, ahead, sameHost }) => ({ name, problem, rights: allowed, heights, ahead, sameHost, states, ads: [...ads.values()].slice(-20) });
        const wide = since.wide ? (await since.wide).map(brief) : null;
        const entry = { login, seconds: Math.round(t), leaked: since.leaked, own: brief(own), waiting: waiting.map(brief), idle: idle.map((one, i) => ({ stage: STAGES[i], ...brief(one) })), cold: brief(cold), wide };
        tell('break', entry);
        if (since.leaked !== null) {
          leaks.push(entry);
          idle = await Promise.all(STAGES.map(() => open(login, PS4)));
          cold = await open(login, PS4);
          spare = await open(login, PS4);
          await Promise.all(idle.map((one) => read(one)));
        }
        for (const one of [own, ...waiting, ...idle, cold]) one.states = [];
        since = null;
        quietSince = Date.now();
        idleAt = Date.now();
      }
    } else if (Date.now() - idleAt > IDLE_MS) {
      idleAt = Date.now();
      await Promise.all([...waiting, ...idle].map((one) => read(one)));
      // A session that Twitch has closed, or that never opened, would look as if it stayed free of ads.
      for (const list of [waiting, idle]) {
        for (const [i, one] of list.entries()) if (!one.url || typeof one.states.at(-1)?.state === 'number') list[i] = await open(login, PS4);
      }
    }
    await sleep(Math.max(0, next - Date.now()));
  }
}

// For each session: when it was first read in the break, and for how long it was without the ad.
function clean({ states }) {
  if (!states.length) return 'not read';
  const [first] = states;
  const ad = states.find(({ state }) => state === 'ad');
  return first.state !== 'live' ? `${first.state} at ${Math.round(first.t)} s` : `live from ${Math.round(first.t)} s${ad ? `, ad after ${Math.round(ad.t - first.t)} s` : ', never an ad'}`;
}

if (require.main === module) (async () => {
  const until = Date.now() + MINUTES * 60_000;
  const { withAds, without } = await findChannels();
  const chosen = [...new Set([...(values.first?.split(',') ?? []), ...without, ...withAds])];
  // What each kind of session is told about ads, on one channel.
  const table = await (async () => {
    const list = [];
    for (let i = 0; i < KINDS.length; i += 8) list.push(...(await Promise.all(KINDS.slice(i, i + 8).filter(({ usher }) => !Object.keys(usher).length).map(async (one) => { const got = await token(without[0], one).catch((error) => ({ problem: error.message })); return { name: one.name, ...(got.problem ? { problem: got.problem } : rights(got.value)) }; }))));
    return list;
  })();
  tell('tokens', { table });
  const usual = table.find(({ problem }) => !problem) ?? {};
  console.log(`tokens: ${JSON.stringify(usual)}`);
  for (const { name, ...rest } of table) console.log(`  ${name}: ${JSON.stringify(Object.fromEntries(Object.entries(rest).filter(([key, value]) => JSON.stringify(value) !== JSON.stringify(usual[key]))))}`);
  let place = 0;
  const seats = Array.from({ length: CHANNELS }, async (_, i) => {
    await sleep(i * 1500);
    while (Date.now() < until - 60_000 && place < chosen.length) {
      const login = chosen[place++];
      await watch(login, until).catch((error) => console.log(`${login} was left: ${String(error?.message ?? error).replace(/\S*:\/\/\S*/g, 'an address').slice(0, 80)}`));
    }
  });
  await Promise.all(seats);
  console.log(`\n${counts.breaks} breaks in the middle of a stream, ${counts.leaks} reached a waiting session. All readings: ${file}`);
  for (const { login, seconds, leaked, own, waiting, idle, cold, wide } of leaks) {
    console.log(`\n${login}: break of ${seconds} s, leaked after ${Math.round(leaked)} s; own ${own.states.map(({ t, state }) => `${state} ${Math.round(t)}`).join(' ')}`);
    console.log(`  live video announced during the ad: ${own.ahead ?? 0} pieces${own.ahead ? `, from the host of the live video: ${own.sameHost}` : ''}`);
    waiting.forEach((one) => console.log(`  waiting: ${clean(one)}`));
    idle.forEach((one) => console.log(`  first read at ${one.stage} s: ${clean(one)}`));
    console.log(`  playlist never read before: ${clean(cold)}`);
    for (const one of wide ?? []) console.log(`  new ${one.name}: ${one.problem ?? clean(one)}`);
  }
})();

module.exports = { open, read, kind };
