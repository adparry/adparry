// SPDX-License-Identifier: GPL-3.0-only
// Copyright (C) 2026 Grene98 and AdParry contributors
// Sends a version of AdParry through a recorded ad break (record.js), on a clock of its own: a break of three minutes takes
// a moment, and every version meets exactly the same one.
// A recording cannot show how Twitch would have answered something else. So when a version asks for a session that was not
// recorded, the visit says so in `unknown`, and it is not counted.
'use strict';
const { createClock, Reply } = require('./simulated.js');
const { createViewer, readPlaylist } = require('./live.js');
const { isInAd } = require('./record.js');
const { loadVersion } = require('./versions.js');

const POLL_MS = 2000;
const TAKES = { token: 200, master: 40, media: 30 }; // ms, as in simulated.js
const STALE_MS = 10_000; // during a break, a reading stands in for the next ones this long
const SOON_MS = 3000;
const CODECS = { h264: 'avc1.4D401F,mp4a.40.2', hevc: 'hvc1.1.6.L120,mp4a.40.2', av1: 'av01.0.08M.08,mp4a.40.2' };
const HOST = 'https://replay.example';

async function replay(version, { name, kind, sessions }) {
  const clock = createClock();
  const create = loadVersion(version, { setTimeout: clock.setTimeout, clearTimeout: clock.clearTimeout, Response: Reply, AbortSignal: { timeout: () => undefined } });
  const own = sessions.find(({ role }) => role === 'own');
  const breakAt = own.readings.find(([, text]) => isInAd(text))[0];
  const endAt = own.readings.at(-1)[0];
  const result = { run: name, channel: '', middle: kind === 'middle', byClick: false, adOffered: 0, requests: 0, ready: 0, start: NaN, notes: [], unknown: null };

  const opened = []; // each session that this version opened: { platform, playerType, recorded }
  let zero = null; // the time at which the player reads for the first time: the recording starts there
  const time = () => (zero === null ? -1 : clock.now() - zero);

  // What counts is when a session is read for the first time: before the break (or before the player), or in it.
  function find(session) {
    const isWaiting = kind === 'start' ? zero === null : time() < breakAt;
    const same = sessions.filter((one) => one.role === (isWaiting ? 'waiting' : 'new') && one.platform === session.platform && one.playerType === session.playerType);
    const free = same.find((one) => !opened.some(({ recorded }) => recorded === one));
    // One new session of a kind is like another in the same break. A waiting one is not: which of them gets the ad is chance.
    return free ?? (isWaiting ? null : same[0]) ?? null;
  }
  const unknown = (what) => {
    result.unknown ??= what;
    return new Reply('', { status: 404 });
  };

  function media(session) {
    const at = time();
    if (session !== own) {
      session.recorded ??= find(session);
      if (!session.recorded) return unknown(`a ${session.platform} ${session.playerType} session, first read ${at < 0 ? 'before the player' : `after ${Math.round(at / 1000)} s`}`);
    }
    const { readings } = session.recorded ?? session;
    let [readAt, text] = readings.findLast((one) => one[0] <= at) ?? readings[0];
    if (at >= breakAt && at - readAt > STALE_MS) {
      // A waiting session was seldom read before the break. Then the first reading in it, a moment later, is the right one.
      [readAt, text] = readings.find((one) => one[0] > at && one[0] - at < SOON_MS) ?? [readAt, text];
    }
    if (at >= breakAt && at < endAt && at - readAt > STALE_MS) return unknown(`a gap in the recording of ${session === own ? 'the player' : session.platform}`);
    return new Reply(text);
  }
  const master = (id, { id: quality, height, codec }) =>
    new Reply(`#EXTM3U\n#EXT-X-STREAM-INF:BANDWIDTH=1,RESOLUTION=${Math.round((height * 16) / 9)}x${height},CODECS="${CODECS[codec] ?? CODECS.h264}",STABLE-VARIANT-ID="${quality}"\n${HOST}/${id}.m3u8`);

  async function fetch(input, init) {
    const url = String(input);
    const byPlayer = init?.credentials !== 'omit';
    const what = url.startsWith('https://gql.') ? 'token' : url.startsWith('https://usher.') ? 'master' : 'media';
    if (!byPlayer) result.requests += 1;
    await clock.sleep(TAKES[what]);
    if (what === 'token') {
      const { query, variables } = JSON.parse(init.body);
      if (query.includes('archiveVideo')) return unknown("the stream's own recording");
      const { platform, playerType } = variables;
      opened.push({ platform, playerType, recorded: null });
      return new Reply(JSON.stringify({ data: { streamPlaybackAccessToken: { value: String(opened.length - 1), signature: 'x' } } }));
    }
    if (what === 'master') {
      if (byPlayer) return master('own', own.variant);
      const id = Number(new URL(url).searchParams.get('token'));
      const { platform, playerType } = opened[id];
      const recorded = sessions.find((one) => one.role !== 'own' && one.platform === platform && one.playerType === playerType);
      return recorded ? master(id, recorded.variant) : unknown(`a ${platform} ${playerType} session`);
    }
    if (byPlayer) {
      if (zero === null) {
        result.ready = opened.filter(({ recorded }) => recorded).length;
        zero = clock.now();
      }
      return media(own);
    }
    return media(opened[Number(url.slice(HOST.length + 1).replace('.m3u8', ''))]);
  }

  const offered = new Map();
  for (const [, text] of own.readings) for (const { at, duration, live } of readPlaylist(text)) if (!live) offered.set(at, duration);
  result.adOffered = [...offered.values()].reduce((a, b) => a + b, 0);
  const viewer = createViewer();
  await clock.run(
    (async () => {
      const hook = create({ fetch, now: clock.now, onBlocked() {}, onNote: ({ at, text }) => result.notes.push(`${Math.round((at - (zero ?? at)) / 1000)} s: ${text}`) });
      const asked = clock.now();
      await hook.fetch('https://usher.ttvnw.net/api/v2/channel/hls/recorded.m3u8?sig=mine&token=mine');
      result.start = clock.now() - asked;
      while (time() < endAt) {
        const next = clock.now() + POLL_MS;
        viewer.watch(readPlaylist(await (await hook.fetch(`${HOST}/own.m3u8`)).text()), clock.now() / 1000);
        await clock.sleep(Math.max(0, next - clock.now()));
      }
    })(),
  );
  return Object.assign(result, viewer.result);
}

// Both versions through every recording, and one more time without AdParry: that has to show the ad.
async function replayAll(oldVersion, newVersion, recordings) {
  const visits = { old: [], new: [], control: [], unknown: [], days: recordings.map(({ day }) => day) };
  for (const recording of recordings) {
    const [old, now, control] = [await replay(oldVersion, recording), await replay(newVersion, recording), await replay('off', recording)];
    if (old.unknown || now.unknown) {
      if (old.unknown && now.unknown) continue; // the recording has a gap: that is not about either version
      visits.unknown.push({ run: recording.name, old: old.unknown, new: now.unknown });
      continue;
    }
    visits.old.push(old);
    visits.new.push(now);
    visits.control.push(control);
  }
  return visits;
}

module.exports = { replay, replayAll };
