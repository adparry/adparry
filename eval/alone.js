// SPDX-License-Identifier: GPL-3.0-only
// Copyright (C) 2026 Grene98 and AdParry contributors
// The same question as in device.js, but with one session per channel and nothing beside it. So no other session can have
// taken the ad in its place.
//   node eval/alone.js [--minutes 15] [--channels 40] [--ps4]
// The channels are shared out over the ways to send a device id: none, X-Device-Id with a new one or with one that is kept
// from run to run, Device-ID as in Twitch's own player, and both headers. With --ps4 it asks the same about the kind of session
// that AdParry keeps ready.
'use strict';
const { mkdirSync, appendFileSync, readFileSync, writeFileSync } = require('node:fs');
const path = require('node:path');
const { parseArgs } = require('node:util');
const { findChannels, readPlaylist } = require('./live.js');
const { open, kind } = require('./leaks.js');

const option = { type: 'string' };
const { values } = parseArgs({ options: { minutes: option, channels: option, out: option, ps4: { type: 'boolean' } } });
const MINUTES = Number(values.minutes ?? 15);
const CHANNELS = Number(values.channels ?? 40);
const OUT = values.out ?? path.join(__dirname, '../dist/leaks');
const POLL_MS = 4000;
const START = 90;
const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));
const id = () => crypto.randomUUID().replaceAll('-', '');
mkdirSync(OUT, { recursive: true });
const file = path.join(OUT, `alone-${new Date().toISOString().slice(0, 16).replace(/[:T]/g, '-')}.jsonl`);

// { id, since }: how old it is matters, since Twitch could give no ads to a device that it has only just met.
function kept() {
  const name = path.join(OUT, 'kept-id.json');
  try {
    return JSON.parse(readFileSync(name, 'utf8'));
  } catch {
    const made = { id: id(), since: new Date().toISOString() };
    writeFileSync(name, JSON.stringify(made));
    return made;
  }
}
const keptId = kept();
const ID_SORTS = {
  'no id': () => ({}),
  'X-Device-Id, new': () => ({ device: id() }),
  'X-Device-Id, kept': () => ({ device: keptId.id }),
  'Device-ID, new': () => ({ deviceId: id() }),
  'both, new': () => {
    const one = id();
    return { device: one, deviceId: one };
  },
};
const SORTS = values.ps4
  ? {
      'ps4, no id': () => kind('ps4', 'site'),
      'ps4, new id': () => ({ ...kind('ps4', 'site'), device: id() }),
      'web, no id': () => kind('web', 'site'), // shows how many ads there are to be had
      'web, kept id': () => ({ ...kind('web', 'site'), device: keptId.id }),
    }
  : ID_SORTS;
const names = Object.keys(SORTS);

async function watch(login, name, until) {
  const zero = Date.now();
  const session = await open(login, { ...kind('web', 'site'), ...SORTS[name]() });
  const seen = { login, name, problem: session.problem, device: session.device, breaks: [], live: 0, refused: null, longestStill: 0, seconds: 0 };
  let last = null; // the last segment, and when it was new
  let movedAt = Date.now();
  let first = null;
  let ad = null;
  while (session.url && Date.now() < until) {
    const next = Date.now() + POLL_MS;
    try {
      const response = await fetch(session.url, { signal: AbortSignal.timeout(4000) });
      if (!response.ok) {
        seen.refused = response.status;
        break;
      }
      const end = readPlaylist(await response.text()).at(-1);
      const now = Date.now();
      if (end && end.number !== last) {
        seen.longestStill = Math.max(seen.longestStill, (now - movedAt) / 1000);
        last = end.number;
        movedAt = now;
      }
      if (end?.live) {
        first ??= end.n;
        seen.live = (end.n - first) * 2; // about: segments are 2 seconds, and the numbers go on during an ad
        ad = null;
      } else if (end) {
        if (!ad) seen.breaks.push((ad = { from: (now - zero) / 1000 }));
        ad.to = (now - zero) / 1000;
      }
    } catch {} // a gap: longestStill shows it
    await sleep(Math.max(0, next - Date.now()));
  }
  seen.longestStill = Math.max(seen.longestStill, (Date.now() - movedAt) / 1000);
  seen.seconds = (Date.now() - zero) / 1000;
  appendFileSync(file, `${JSON.stringify(seen)}\n`);
  return seen;
}

(async () => {
  const { withAds, without } = await findChannels();
  const half = Math.min(withAds.length, Math.ceil(CHANNELS / 2));
  const channels = [...withAds.slice(0, half), ...without.slice(0, CHANNELS - half)];
  console.log(`${withAds.length} of ${withAds.length + without.length} channels start with an ad now; the kept id is from ${keptId.since}`);
  await sleep(values.out ? 0 : 80_000);
  const until = Date.now() + MINUTES * 60_000;
  const done = await Promise.all(channels.map(async (login, i) => {
    await sleep(i * 400);
    return watch(login, names[i % names.length], until);
  }));
  for (const name of names) {
    const mine = done.filter((one) => one.name === name && !one.problem);
    const breaks = mine.flatMap((one) => one.breaks);
    const count = (list) => `${list.length} (${Math.round(list.reduce((sum, { from, to }) => sum + to - from, 0))} s)`;
    console.log(`\n${name}: ${mine.length} channels, ${Math.round(mine.reduce((sum, { seconds }) => sum + seconds, 0) / 60)} minutes watched; device id in the token: ${[...new Set(mine.map(({ device }) => device))].join(', ')}`);
    console.log(`  ads at the start: ${count(breaks.filter(({ from }) => from < START))}; in the middle: ${count(breaks.filter(({ from }) => from >= START))}`);
    for (const { login, seconds, live, longestStill, refused, breaks: ads } of mine) console.log(`  ${login}: ${Math.round(seconds)} s, the live stream moved ${live} s, longest standstill ${Math.round(longestStill)} s${refused ? `, refused with ${refused}` : ''}; ads at ${ads.map(({ from }) => Math.round(from)).join(', ') || 'no time'}`);
  }
  for (const { login, name, problem } of done) if (problem) console.log(`${login}, ${name}: ${problem}`);
})();
