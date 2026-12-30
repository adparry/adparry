// SPDX-License-Identifier: GPL-3.0-only
// Copyright (C) 2026 Grene98 and AdParry contributors
// Sends a version of AdParry on visits to an imitation of Twitch that follows the rules measured on the real one, on a
// clock of its own. The same number always gives the same visit, so two versions meet exactly the same ads.
'use strict';
const { createHash } = require('node:crypto');
const { master, media, recording, host, PIECE } = require('../tests/fake-twitch.js');
const { createViewer } = require('../tests/viewer.js');
const { loadVersion } = require('./versions.js');

const POLL_MS = 2000; // also the length of a segment
const RECORDING_POLL_MS = 10_000; // the player asks less often for a playlist with pieces of 10 seconds. Measured on 30 Dec 2026
const CLICK_MS = 300; // from the click on a channel to the player asking for the stream, measured on 23 Dec 2026
const JOIN_MS = 60_000; // sessions read for the first time this long after the player's first reading share its break: the strictest
// that was seen, on 14 Dec 2026. On 23 Dec 2026 only sessions like the player's own did.

class Reply {
  constructor(body, { status = 200, headers } = {}) {
    Object.assign(this, { body, status, ok: status < 300, headers: new Headers(headers), statusText: '' });
  }
  async text() {
    return this.body;
  }
  async json() {
    return JSON.parse(this.body);
  }
}

function createClock() {
  let time = 0;
  let last = 0;
  const waiting = new Map(); // id -> { at, run }
  const clock = {
    now: () => time,
    setTimeout(run, ms = 0, ...args) {
      waiting.set(++last, { at: time + ms, run: () => run(...args) });
      return last;
    },
    clearTimeout: (id) => waiting.delete(id),
    sleep: (ms) => new Promise((resolve) => clock.setTimeout(resolve, ms)),
    async run(task) {
      let done = false;
      const result = task.finally(() => (done = true));
      result.catch(() => {});
      for (;;) {
        await new Promise(setImmediate); // everything that can happen now, happens
        if (done) return result;
        const [id, next] = [...waiting].reduce((a, b) => (b[1].at < a[1].at ? b : a));
        waiting.delete(id);
        time = next.at;
        next.run();
      }
    },
  };
  return clock;
}

async function simulate(version, number) {
  // Chance by name, not by order: a version that asks for things in another order still meets the same Twitch.
  const chance = (name) => createHash('sha256').update(`${number} ${name}`).digest().readUInt32BE() / 2 ** 32;
  const between = (name, from, to) => from + chance(name) * (to - from);
  const clock = createClock();
  const create = loadVersion(version, { setTimeout: clock.setTimeout, clearTimeout: clock.clearTimeout, Response: Reply, AbortSignal: { timeout: () => undefined } });

  const speed = chance('network') < 0.7 ? 1 : 3;
  const flaky = chance('flaky') < 0.15;
  const byClick = chance('click') < 0.6;
  const preRoll = chance('pre-roll') < 0.6 ? Math.round(between('pre-roll length', 7, 16)) : 0;
  const midRoll = chance('mid-roll') < 0.5 ? { after: Math.round(between('mid-roll at', 45, 60)), length: Math.round(between('mid-roll length', 7, 24)), reachesAll: chance('reaches all') < 0.4 } : null;

  // Other projects found a recording of the running stream on 57% of 217 large channels, 2 seconds ahead of the live playlist
  // to 10 behind it, and no ads in it (10 Dec 2026). Not measured by us yet.
  const isRecorded = chance('recorded') < 0.57;
  const recordedBehind = between('recorded behind', -2, 10);

  const firstHead = 5000;
  const head = () => firstHead + Math.floor(clock.now() / POLL_MS);
  const sessions = new Map(); // name -> { at, head } of its first reading
  const counts = {};
  const result = { number, byClick, flaky, slow: speed > 1, adOffered: 0, adPlayed: 0, skipped: 0, repeated: 0, stalled: 0, start: NaN, requests: 0, ready: 0, broken: null };

  function adsOf(session) {
    const own = sessions.get('own');
    const { at, head: joined } = sessions.get(session);
    const ads = [];
    const shares = session === 'own' || (own && at >= own.at && at < own.at + JOIN_MS);
    if (preRoll && shares && joined < own.head + preRoll) ads.push([own.head, own.head + preRoll]);
    else if (session !== 'own' && chance(`own ad of ${session}`) < 0.03) ads.push([joined, joined + 7]);
    if (midRoll && own) {
      const from = own.head + midRoll.after;
      const late = Math.round(between(`delay ${session}`, 0, 4));
      if (session === 'own' || joined >= from) ads.push([from, from + midRoll.length]);
      else if (midRoll.reachesAll) ads.push([from + late, from + midRoll.length]);
    }
    return ads.filter(([, to]) => to > joined);
  }

  async function fetch(input, init) {
    const url = String(input);
    const byPlayer = init?.credentials !== 'omit';
    const kind = url.startsWith('https://gql.') ? 'token' : url.startsWith('https://usher.') ? 'master' : 'media';
    if (!byPlayer) result.requests += 1;
    const [session, file] = kind === 'media' ? url.slice(host.length + 1).split('/') : [];
    const isFirst = kind === 'media' && !sessions.has(session);
    const asks = kind === 'token' ? JSON.parse(init.body) : null;
    // Counted apart, so that a version that asks for it meets the same sessions as one that does not.
    const forRecording = asks?.query.includes('archiveVideo') || asks?.variables.isVod || url.includes('/vod/') || session === 'recording';
    const who = `${byPlayer ? 'player' : 'adparry'} ${forRecording ? 'recording ' : ''}${kind}`;
    const count = (counts[who] = (counts[who] ?? 0) + 1);
    const name = `${who} ${count}`;
    const [from, to] = { token: [150, 250], master: [20, 60], media: isFirst ? [150, 250] : [20, 40] }[kind];
    const takes = speed * between(name, from, to);
    if (!byPlayer && flaky && chance(`fails ${name}`) < 0.2) {
      await clock.sleep(chance(`hangs ${name}`) < 0.4 ? 3000 : takes);
      throw new TypeError('network down');
    }
    await clock.sleep(takes / 4); // on its way to Twitch
    let body;
    if (asks?.query.includes('archiveVideo')) body = JSON.stringify({ data: { user: { stream: { archiveVideo: isRecorded ? { id: '7', status: 'RECORDING' } : null } } } });
    else if (asks?.variables.isVod) body = JSON.stringify({ data: { videoPlaybackAccessToken: { value: 'recording', signature: 'x' } } });
    else if (session === 'recording') body = recording({ id: file.replace('.m3u8', ''), head: head(), behind: recordedBehind });
    else if (kind === 'token') body = JSON.stringify({ data: { streamPlaybackAccessToken: { value: `s${count}`, signature: 'x' } } });
    else if (kind === 'master') body = master(byPlayer ? (url.includes('/second.') ? 'own' : 'first') : new URL(url).searchParams.get('token') + (/\/second\.|\/vod\//.test(url) ? '' : 'first'));
    else {
      if (isFirst) sessions.set(session, { at: clock.now(), head: head() });
      const first = sessions.get(session);
      body = media({ session, id: file.replace('.m3u8', ''), head: head(), joined: first.head, ads: session.endsWith('first') ? [] : adsOf(session) });
    }
    await clock.sleep((takes * 3) / 4);
    return new Reply(body);
  }

  await clock.run(
    (async () => {
      const hook = create({ fetch, now: clock.now, onBlocked() {} });
      const masterOf = (channel) => `https://usher.ttvnw.net/api/v2/channel/hls/${channel}.m3u8?sig=mine&token=mine`;
      if (byClick) {
        await hook.fetch(masterOf('first'));
        await clock.sleep(20_000);
        result.requests = 0;
        hook.expect?.('second'); // what main-world.js does when the page goes to another channel
        await clock.sleep(CLICK_MS);
      }
      const asked = clock.now();
      await hook.fetch(masterOf('second'));
      result.start = clock.now() - asked;
      result.ready = [...sessions.keys()].filter((name) => !name.endsWith('first')).length;
      const viewer = createViewer();
      const end = clock.now() + 100 * POLL_MS;
      while (clock.now() < end) {
        let next = clock.now() + POLL_MS;
        const text = await (await hook.fetch(`${host}/own/1080p60.m3u8`)).text();
        if (!result.broken) {
          try {
            viewer.watch(text);
          } catch (error) {
            result.broken = error.message.split('\n')[0];
          }
        }
        if (text.includes('recording-') && !text.includes('live-')) next += RECORDING_POLL_MS - POLL_MS;
        await clock.sleep(Math.max(0, next - clock.now()));
      }
      const played = viewer.played;
      result.adPlayed = played.filter(({ kind }) => kind === 'ad').length * 2;
      result.adOffered = (preRoll + (midRoll?.length ?? 0)) * 2;
      const covered = played.filter(({ kind }) => kind !== 'ad').flatMap(({ kind, n }) => (kind === 'recording' ? Array.from({ length: PIECE }, (_, i) => n * PIECE + i) : n));
      const live = [...new Set(covered)].sort((a, b) => a - b).map((n) => ({ n }));
      result.repeated = (covered.length - live.length) * 2; // the recording begins with a part that was played already
      // What an ad covered is missing from the stream, but that is the ad's doing: only holes beyond that count.
      const missing = live.length ? live.at(-1).n - live[0].n + 1 - live.length : 0;
      result.skipped = Math.max(0, missing * 2 - result.adPlayed);
    })(),
  );
  return result;
}

module.exports = { simulate, createClock, Reply };
