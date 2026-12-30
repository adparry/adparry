// SPDX-License-Identifier: GPL-3.0-only
// Copyright (C) 2026 Grene98 and AdParry contributors
// Does it matter for ads whether a session is opened with a device id, as Twitch's own page does it, or without one?
//   node eval/device.js [--minutes 25] [--channels 14]
// Reads four sessions side by side on each channel. They are the same but for the id. It downloads no video.
'use strict';
const { mkdirSync, appendFileSync } = require('node:fs');
const path = require('node:path');
const { parseArgs } = require('node:util');
const { findChannels } = require('./live.js');
const { open, read, kind } = require('./leaks.js');

const option = { type: 'string' };
const { values } = parseArgs({ options: { minutes: option, channels: option, out: option } });
const MINUTES = Number(values.minutes ?? 25);
const CHANNELS = Number(values.channels ?? 14);
const OUT = values.out ?? path.join(__dirname, '../dist/leaks');
const POLL_MS = 4000;
const SAME_BREAK = 60; // seconds between the ads of two sessions
const START = 90; // an ad that begins earlier is one at the start of the stream
const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));
const id = () => crypto.randomUUID().replaceAll('-', '');
const shared = id();
const SORTS = {
  'web, no id': () => kind('web', 'site'),
  'web, a new id': () => ({ ...kind('web', 'site'), device: id() }),
  'web, one id for all channels': () => ({ ...kind('web', 'site'), device: shared }),
  'ps4, no id': () => kind('ps4', 'site'),
};
const names = Object.keys(SORTS);
mkdirSync(OUT, { recursive: true });
const file = path.join(OUT, `device-${new Date().toISOString().slice(0, 16).replace(/[:T]/g, '-')}.jsonl`);

// Every stretch of ads in a session, in seconds since the channel was opened.
function stretches({ states }, end) {
  return states.flatMap(({ t, state }, i) => (state === 'ad' ? [{ from: t, to: states[i + 1]?.t ?? end }] : []));
}

async function watch(login, turn, until) {
  const zero = Date.now();
  const sessions = {};
  // In another order on each channel, since the first to open may be treated differently.
  for (const i of names.keys()) {
    const name = names[(i + turn) % names.length];
    sessions[name] = await open(login, SORTS[name]());
  }
  while (Date.now() < until) {
    const next = Date.now() + POLL_MS;
    await Promise.all(Object.values(sessions).map((one) => read(one, zero)));
    if (Object.values(sessions).every(({ url, states }) => !url || typeof states.at(-1)?.state === 'number')) break;
    await sleep(Math.max(0, next - Date.now()));
  }
  const end = (Date.now() - zero) / 1000;
  const ads = names.flatMap((name) => stretches(sessions[name], end).map((one) => ({ name, ...one }))).sort((a, b) => a.from - b.from);
  const breaks = [];
  for (const ad of ads) {
    const last = breaks.at(-1);
    if (last && (ad.from <= last.to || ad.from - last.from < SAME_BREAK)) {
      last.seconds[ad.name] = (last.seconds[ad.name] ?? 0) + ad.to - ad.from;
      last.to = Math.max(last.to, ad.to);
    } else breaks.push({ from: ad.from, to: ad.to, seconds: { [ad.name]: ad.to - ad.from } });
  }
  const problems = Object.fromEntries(names.filter((name) => sessions[name].problem).map((name) => [name, sessions[name].problem]));
  // Only a break that every session was open for can compare them.
  const lost = (name) => sessions[name].states.find(({ state }) => typeof state === 'number')?.t ?? (sessions[name].url ? Infinity : 0);
  const fair = breaks.filter(({ from }) => names.every((name) => lost(name) > from));
  appendFileSync(file, `${JSON.stringify({ login, end, problems, breaks, sessions: names.map((name) => ({ name, states: sessions[name].states })) })}\n`);
  return { login, breaks: fair, problems };
}

(async () => {
  const { withAds, without } = await findChannels();
  const half = Math.ceil(CHANNELS / 2);
  const channels = [...without.slice(0, CHANNELS - Math.min(half, withAds.length)), ...withAds.slice(0, half)];
  console.log(`${withAds.length} of ${withAds.length + without.length} channels start with an ad now; watching ${channels.length} for ${MINUTES} minutes`);
  await sleep(values.out ? 0 : 80_000); // a new session shares the break of one that was opened within the last minute
  const until = Date.now() + MINUTES * 60_000;
  const done = await Promise.all(channels.map(async (login, i) => {
    await sleep(i * 700);
    return watch(login, i, until);
  }));
  const tell = (title, list) => {
    console.log(`\n${title}: ${list.length} breaks in any session`);
    for (const name of names) {
      const hit = list.filter(({ seconds }) => seconds[name]);
      console.log(`  ${name}: an ad in ${hit.length} of ${list.length}, ${Math.round(hit.reduce((sum, { seconds }) => sum + seconds[name], 0))} s in all`);
    }
  };
  const all = done.flatMap(({ breaks }) => breaks);
  tell('At the start of the stream', all.filter(({ from }) => from < START));
  tell('In the middle of the stream', all.filter(({ from }) => from >= START));
  for (const { login, breaks, problems } of done) {
    for (const { from, seconds } of breaks) console.log(`${login} at ${Math.round(from)} s: ${Object.entries(seconds).map(([name, s]) => `${name} ${Math.round(s)} s`).join('; ')}`);
    for (const [name, problem] of Object.entries(problems)) console.log(`${login}, ${name}: ${problem}`);
  }
  console.log(`All readings: ${file}`);
})();
