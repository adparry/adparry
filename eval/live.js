// SPDX-License-Identifier: GPL-3.0-only
// Copyright (C) 2026 Grene98 and AdParry contributors
// Sends two versions of AdParry on visits to real channels that are showing ads right now. The hook runs as it does in
// Twitch's player; only the player is a stand-in. It reads playlists every two seconds and downloads no video and no ads.
// What Twitch sent in the player's own playlist is compared with what the hook passed on, so each visit is its own control.
// Two parts run at the same time: ads at the start of a stream, and ads in the middle of one. They are different: on
// 23 Dec 2026 no ad at the start was given to any other kind of session, whenever it was opened, so AdParry had it easy.
// That is why the order of the readings is checked as well: it matters on days when Twitch is stricter, as on 14 Dec 2026.
'use strict';
const { loadVersion } = require('./versions.js');

const CLIENT_ID = 'kimne78kx3ncx6brgo4mv6wki5h1ko'; // Twitch's public website id, as in worker-hook.js
const POLL_MS = 2000;
const RECORDING_POLL_MS = 10_000; // the player asks less often for a playlist with pieces of 10 seconds. Measured on 30 Dec 2026
const CLICK_MS = 300; // from the click on a channel to the player asking for the stream, measured on 23 Dec 2026
const START_MS = 90_000; // an ad that begins later than this is one in the middle of the stream
const WATCH_MS = 45_000; // most ads at the start of a stream last 15 to 30 seconds
const ENOUGH_START = 40; // breaks per version at the start of a stream, and
const ENOUGH_MIDDLE = 20; // in the middle of one: more only cost time and load. The verdict needs at least 17
const REST_MS = 80_000; // a new session shares the break of one that was opened on the channel within the last minute
const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));
const get = (url, init) => fetch(url, { ...init, signal: AbortSignal.timeout(8000) });

async function gql(query, variables = {}) {
  const init = { method: 'POST', headers: { 'Client-ID': CLIENT_ID, 'Content-Type': 'text/plain' }, body: JSON.stringify({ query, variables }) };
  return (await (await get('https://gql.twitch.tv/gql', init)).json()).data;
}

// The address that Twitch's player would ask for, for a new viewer who is not logged in.
async function masterUrl(login, { platform = 'web', playerType = 'site' } = {}) {
  const data = await gql(
    'query($login: String!, $platform: String!, $playerType: String!) { streamPlaybackAccessToken(channelName: $login, params: {platform: $platform, playerBackend: "mediaplayer", playerType: $playerType}) { value signature } }',
    { login, platform, playerType },
  );
  const url = new URL(`https://usher.ttvnw.net/api/v2/channel/hls/${login}.m3u8`);
  const options = {
    allow_source: true, fast_bread: true, include_unavailable: true, p: Math.floor(Math.random() * 1e7), platform: 'web',
    play_session_id: crypto.randomUUID().replaceAll('-', ''), player_backend: 'mediaplayer', playlist_include_framerate: true,
    reassignments_supported: true, supported_codecs: 'av1,h265,h264', transcode_mode: 'cbr_v1',
    sig: data.streamPlaybackAccessToken.signature, token: data.streamPlaybackAccessToken.value,
  };
  for (const [key, value] of Object.entries(options)) url.searchParams.set(key, value);
  return url.href;
}

const firstPlaylist = (master) => master.split('\n').find((line) => line.startsWith('https://'))?.trim();

// `n` is the broadcast's own number of a live segment, the same in every session. The times are not: after an ad of 30.235
// seconds they are 1.765 seconds behind those of another session, for the very same video (compared on 23 Dec 2026).
function readPlaylist(text) {
  let n = null;
  let number = Number(/#EXT-X-MEDIA-SEQUENCE:(\d+)/.exec(text)?.[1]);
  let at = NaN;
  let info = null;
  const segments = [];
  for (const line of text.split(/\r?\n/)) {
    if (line.startsWith('#EXT-X-PROGRAM-DATE-TIME:')) at = Date.parse(line.slice(25)) / 1000;
    else if (line.startsWith('#EXTINF:')) info = /^#EXTINF:([\d.]+),(.*)$/.exec(line);
    else if (line.startsWith('#EXT-X-TWITCH-LIVE-SEQUENCE:')) n = Number(line.slice(28));
    else if (line === '#EXT-X-DISCONTINUITY') n = null;
    else if (line && !line.startsWith('#')) {
      const live = info[2].trim() === 'live';
      segments.push({ number: number++, at, duration: Number(info[1]), live, n: live ? n : null, recorded: /\/\/[^/]*\.cloudfront\.net\//.test(line) });
      if (n !== null) n += 1;
    }
  }
  return segments;
}

function isSame(a, b) {
  if (a.live !== b.live) return false;
  return a.n !== null && b.n !== null ? a.n === b.n : Math.abs(a.at - b.at) < 2;
}

// Stands in for Twitch's player: what it would have played, and what would have gone wrong.
function createViewer() {
  const seen = new Map(); // number -> segment
  const result = { adPlayed: 0, skipped: 0, repeated: 0, recorded: 0, stalled: 0, broken: null, hole: null }; // `hole`: the first one, to look into
  let lastStart = -1;
  let last = null; // the newest segment played
  let buffered = 0;
  let watchedAt = null;
  return {
    result,
    // Counts from here on. What was played before is still known, so an ad that is still listed is not counted again.
    startCounting() {
      Object.assign(result, { adPlayed: 0, skipped: 0, repeated: 0, recorded: 0, stalled: 0, hole: null });
    },
    watch(segments, now) {
      if (!segments.length) return;
      if (watchedAt !== null) buffered -= now - watchedAt;
      watchedAt = now;
      if (buffered < 0) {
        result.stalled -= buffered;
        buffered = 0;
      }
      if (segments[0].number < lastStart) result.broken ??= `sequence went back from ${lastStart} to ${segments[0].number}`;
      lastStart = segments[0].number;
      for (const segment of last ? segments : segments.slice(segments[0].live ? -3 : 0)) {
        const known = seen.get(segment.number);
        if (known && !isSame(known, segment)) result.broken ??= `number ${segment.number} was used twice`;
        seen.set(segment.number, segment);
        if (last && segment.number <= last.number) continue;
        if (last?.live && segment.live) {
          // The numbers start again at 0 when the streamer's broadcast does, seen on 23 Dec 2026. Then only the time tells.
          const numbered = segment.n !== null && last.n !== null && Math.abs(segment.n - last.n) < 100;
          const hole = numbered ? (segment.n - last.n - 1) * segment.duration : segment.at - last.at - last.duration;
          const viaRecording = last.recorded || segment.recorded;
          if (viaRecording && hole < 0) {
            result.repeated -= hole; // it begins with a part that was played already
          } else if (Math.abs(hole) > (viaRecording ? 2 : 0.5)) { // the times of two sources are up to 2 seconds apart
            result.skipped += Math.abs(hole); // a repeat is as bad as a hole
            result.hole ??= { after: last, next: segment };
          }
        }
        if (!segment.live) result.adPlayed += segment.duration;
        if (segment.recorded) result.recorded += segment.duration;
        buffered += segment.duration;
        last = segment;
      }
    },
  };
}

// With `middle`, only what happens after the first 90 seconds counts, and not the rest of a break that is running then.
// `breaks` then holds each break by itself. The visit ends early once `isEnough` says so, but never in the middle of a break.
async function visit(version, { channel, from, watch = WATCH_MS, middle = false, isEnough = () => false, onBreak = () => {} }) {
  const result = { channel, middle, byClick: Boolean(from), adOffered: 0, requests: 0, ready: 0, start: NaN, notes: [], failed: null };
  const offered = new Map(); // the ads in the player's own playlist: time -> seconds
  const isRead = new Set(); // the sessions that were read before the player's own
  let ownRead = false;
  let ownHasAd = false;
  const viewer = createViewer();
  const secondsOffered = () => [...offered.values()].reduce((a, b) => a + b, 0);
  const breaks = [];
  let current = null; // the break that is running
  let before = { offered: 0, played: 0 };
  function countBreaks() {
    if (ownHasAd && !current) breaks.push((current = { at: Date.now(), adOffered: 0, adPlayed: 0 }));
    const one = breaks.at(-1);
    const counted = { offered: secondsOffered(), played: viewer.result.adPlayed };
    if (one) {
      one.adOffered += counted.offered - before.offered;
      one.adPlayed += counted.played - before.played;
    }
    before = counted;
    if (current && !ownHasAd) {
      current.isOver = true;
      current = null;
      onBreak();
    }
  }
  try {
    const twitch = async (input, init) => {
      const byPlayer = init?.credentials !== 'omit';
      const isPlaylist = !/\/\/(?:usher|gql)\./.test(String(input));
      if (!byPlayer) result.requests += 1;
      if (byPlayer && isPlaylist) ownRead = true;
      const response = await fetch(input, init);
      if (!byPlayer && isPlaylist && !ownRead && response.ok) isRead.add(String(input));
      if (byPlayer && isPlaylist && response.ok) {
        const ads = readPlaylist(await response.clone().text()).filter(({ live }) => !live);
        ownHasAd = ads.length > 0;
        for (const { at, duration } of ads) offered.set(at, duration);
      }
      return response;
    };
    const hook = loadVersion(version)({ fetch: twitch, onBlocked() {}, onNote: ({ text, channel: of }) => of === channel && result.notes.push(text) });
    if (from) {
      await hook.fetch(await masterUrl(from));
      await sleep(3000);
      result.requests = 0;
      isRead.clear();
    }
    const url = masterUrl(channel);
    hook.expect?.(channel); // what main-world.js does when the page goes to another channel
    if (from) await sleep(CLICK_MS);
    const address = await url;
    const asked = performance.now();
    const master = await hook.fetch(address, { signal: AbortSignal.timeout(15_000) });
    result.start = performance.now() - asked;
    const playlist = firstPlaylist(await master.text());
    if (!playlist) throw new Error('the channel is not live');
    result.ready = isRead.size;
    const began = performance.now();
    let starting = middle;
    let next = began;
    while (performance.now() - began < watch && !(isEnough() && !ownHasAd)) {
      if (starting && performance.now() - began > START_MS && !ownHasAd) {
        starting = false;
        offered.clear();
        viewer.startCounting();
      }
      const reply = await hook.fetch(playlist, { signal: AbortSignal.timeout(15_000) });
      if (!reply.ok) throw new Error(`Twitch answered ${reply.status}`);
      const segments = readPlaylist(await reply.text());
      viewer.watch(segments, performance.now() / 1000);
      if (middle && !starting) countBreaks();
      next += segments.length && segments.every(({ recorded }) => recorded) ? RECORDING_POLL_MS : POLL_MS;
      await sleep(Math.max(0, next - performance.now()));
    }
  } catch (error) {
    result.failed = String(error?.message ?? error);
  }
  result.adOffered = secondsOffered();
  if (middle) result.breaks = breaks;
  return Object.assign(result, viewer.result);
}

async function inGroups(list, size, run) {
  const results = [];
  for (let i = 0; i < list.length; i += size) results.push(...(await Promise.all(list.slice(i, i + size).map(run))));
  return results;
}

// Live channels, the largest of each language first. Twitch lists at most 30 at a time, so this asks for several languages.
async function listChannels(languages = ['EN', 'DE', 'FR', 'ES', 'PT', 'IT', 'PL', 'RU']) {
  const lists = await Promise.all(
    languages.map(async (language) => {
      const { streams } = await gql(`query { streams(first: 30, options: { broadcasterLanguages: [${language}] }) { edges { node { broadcaster { login } } } } }`);
      return streams?.edges.map(({ node }) => node.broadcaster?.login).filter(Boolean) ?? [];
    }),
  );
  return [...new Set(Array.from({ length: 30 }, (_, i) => lists.map((list) => list[i])).flat().filter(Boolean))];
}

// Sorts live channels into those that start with an ad for a new viewer now, and those that do not.
async function findChannels() {
  const withAds = [];
  const without = [];
  await inGroups(await listChannels(), 10, async (login) => {
    try {
      const playlist = firstPlaylist(await (await get(await masterUrl(login))).text());
      const segments = playlist ? readPlaylist(await (await get(playlist)).text()) : [];
      if (segments.length) (segments.some(({ live }) => !live) ? withAds : without).push(login);
    } catch {} // not a channel to use
  });
  return { withAds, without };
}

// Each channel gets, in turn, both versions by a click and both on a new page. So neither has the better channels or times.
async function atTheStart(versions, channels, others, { rounds, log }) {
  const visits = [];
  for (let round = 0; round < rounds; round++) {
    await sleep(REST_MS);
    const done = await Promise.all(
      channels.map(async (channel, i) => {
        await sleep(i * 400);
        const turn = (i + round) % 4;
        const which = turn % 2 ? 'new' : 'old';
        return { which, ...(await visit(versions[which], { channel, from: turn < 2 ? others[(i + round) % others.length] : null })) };
      }),
    );
    visits.push(...done);
    log(`start of the stream, round ${round + 1} of at most ${rounds}: ${tellShown(visits)}`);
    const count = (which) => visits.filter((one) => one.which === which && !one.failed && one.adOffered > 0).length;
    if (Math.min(count('old'), count('new')) >= ENOUGH_START) break;
  }
  return visits;
}

// An ad in the middle of a stream reaches everyone who watches, so both versions watch the same channels at the same time.
// It ends when enough breaks are over, whatever happened in them: that way, stopping early cannot favour a version.
async function inTheMiddle(versions, channels, others, { minutes, log }) {
  const over = channels.map(() => ({ old: 0, new: 0 }));
  const isEnough = () => over.reduce((sum, one) => sum + Math.min(one.old, one.new), 0) >= ENOUGH_MIDDLE;
  const began = Date.now();
  const visits = await Promise.all(
    channels.flatMap((channel, i) =>
      ['old', 'new'].map(async (which) => {
        await sleep(i * 700);
        return { which, ...(await visit(versions[which], { channel, from: others[i % others.length], watch: minutes * 60_000, middle: true, isEnough, onBreak: () => (over[i][which] += 1) })) };
      }),
    ),
  );
  log(`middle of the stream, ${Math.round((Date.now() - began) / 60_000)} minutes: ${tellShown(visits)}`);
  const isFine = (one) => !visits.some(({ channel, failed }) => channel === one.channel && failed); // only whole pairs
  return visits.map((one) => ({ ...one, failed: one.failed ?? (isFine(one) ? null : 'the other version failed') }));
}

function tellShown(visits) {
  const shown = (which) => {
    const breaks = visits.filter((one) => one.which === which && !one.failed && one.adOffered > 0);
    return `${breaks.filter(({ adPlayed }) => adPlayed > 0).length} of ${breaks.length}`;
  };
  return `breaks with an ad shown: old ${shown('old')}, new ${shown('new')}; failed visits: ${visits.filter(({ failed }) => failed).length}`;
}

async function live(oldVersion, newVersion, { rounds, channels, minutes, log }) {
  const versions = { old: oldVersion, new: newVersion };
  const { withAds, without } = await findChannels();
  log(`${withAds.length} of ${withAds.length + without.length} channels start with an ad now`);
  // Channels that do not start with an ad often have more of them in the middle: that is how a streamer turns the first off.
  const others = without.slice(-20);
  const [start, middle, control] = await Promise.all([
    atTheStart(versions, withAds.slice(0, channels), others, { rounds, log }),
    inTheMiddle(versions, without.slice(0, -20).slice(0, channels), others, { minutes, log }),
    // Without AdParry, to see that an ad that is shown is counted.
    sleep(REST_MS).then(() => Promise.all(withAds.slice(channels, channels + 5).map((channel) => visit('off', { channel })))),
  ]);
  const all = [...start, ...middle];
  const of = (which) => all.filter((one) => one.which === which && !one.failed);
  return { old: of('old'), new: of('new'), failed: all.filter(({ failed }) => failed), control };
}

// One minute: does this version block ads on the real Twitch right now? It compares nothing, eval/replay.js does that.
// These channels were not opened before, so there is nothing to wait for.
async function quick(version, { channels, log }) {
  const logins = (await listChannels()).slice(0, channels + 5);
  const visits = await Promise.all(
    logins.map(async (channel, i) => {
      await sleep(i * 300);
      return visit(i % 5 === 4 && i < 25 ? 'off' : version, { channel }).then((one) => ({ ...one, isControl: i % 5 === 4 && i < 25 }));
    }),
  );
  const [control, own] = [true, false].map((isControl) => visits.filter((one) => one.isControl === isControl && !one.failed));
  log(`${visits.filter(({ failed }) => failed).length} of ${visits.length} visits failed`);
  return { new: own, control, failed: visits.filter(({ failed }) => failed) };
}

module.exports = { live, quick, visit, findChannels, masterUrl, firstPlaylist, readPlaylist, createViewer };
