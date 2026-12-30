// SPDX-License-Identifier: GPL-3.0-only
// Copyright (C) 2026 Grene98 and AdParry contributors
// Is this version at least as good as the last release? No dependencies.
//   npm run eval                 an imitation of Twitch: a few seconds, the same result every time
//   npm run eval:replay          real ad breaks that were recorded before (record.js): seconds, the same result every time
//   npm run eval:quick           real channels with real ads, this version only: one minute. Is anything clearly wrong today?
//   npm run eval:live            the same with both versions, in the middle of a stream too: 10 to 25 minutes, until it has met
//                                enough ads. Runs of the same code count together
// Options: --recordings <folder>: where to find more recorded breaks, --old <tag, branch, commit or folder>, --new <the same>, --visits <number>, --rounds <number>, --channels <number>,
//   --minutes <number>: how long to wait at most for ads in the middle of a stream
// Ends with 0 if the new version is not worse, 1 if it is worse, and 2 if there were too few ads to tell.
'use strict';
const { mkdirSync, writeFileSync } = require('node:fs');
const path = require('node:path');
const { parseArgs } = require('node:util');
const { addRun, fingerprint } = require('./runs.js');
const { judge, judgeQuick } = require('./verdict.js');
const { lastRelease, root } = require('./versions.js');

const option = { type: 'string' };
const { values, positionals } = parseArgs({ allowPositionals: true, options: { old: option, new: option, visits: option, rounds: option, channels: option, minutes: option, recordings: option } });
const isLive = positionals[0] === 'live';
const isReplay = positionals[0] === 'replay';
const oldVersion = values.old ?? lastRelease();
const newVersion = values.new ?? root;

// Recordings that are part of the project, and those made on this computer.
function recordings() {
  const folders = [path.join(root, 'eval', 'recordings'), path.join(root, 'dist', 'recordings'), values.recordings].filter(Boolean);
  const found = require('./record.js').loadRecordings(folders);
  return [...new Map(found.map((one) => [one.name, one])).values()];
}

async function simulated() {
  const { simulate } = require('./simulated.js');
  const visits = { old: [], new: [] };
  for (let number = 1; number <= Number(values.visits ?? 600); number++) {
    visits.old.push(await simulate(oldVersion, number));
    visits.new.push(await simulate(newVersion, number));
  }
  return visits;
}

const OLDEST_DAYS = 14; // without a newer recording, nobody knows whether Twitch still does the same
const EXIT = { ok: 0, worse: 1, unsure: 2 };
function save(name, data) {
  mkdirSync(path.join(root, 'dist'), { recursive: true });
  const file = path.join(root, 'dist', `eval-${name}.json`);
  writeFileSync(file, JSON.stringify(data, null, 1));
  console.log(`\nEvery visit: ${path.relative(root, file)}`);
}

async function quickly() {
  console.log(`version: ${newVersion === root ? 'the files in this folder' : newVersion}\n`);
  const at = new Date().toISOString();
  const visits = await require('./live.js').quick(newVersion, { channels: Number(values.channels ?? 20), log: console.log });
  const { result, reasons, breaks, shown } = judgeQuick(visits.new, visits.control);
  console.log(`an ad was shown in ${shown} of ${breaks} breaks at the start of a stream; without AdParry in ${visits.control.filter(({ adPlayed }) => adPlayed > 0).length} of ${visits.control.filter(({ adOffered }) => adOffered > 0).length}`);
  console.log(`\n${{ ok: 'OK: nothing is clearly wrong today', worse: 'WORSE: something is wrong, with this version or with every one', unsure: 'UNSURE: run it again' }[result]}`);
  for (const reason of reasons) console.log(`- ${reason}`);
  save('quick', { at, newVersion, result, reasons, visits });
  process.exitCode = EXIT[result];
}

async function main() {
  if (positionals[0] === 'quick') return quickly();
  // The popup and the page are not part of what these two measure. With the same hook, they would compare it with itself.
  if ((isLive || isReplay) && fingerprint(oldVersion, oldVersion) === fingerprint(oldVersion, newVersion)) {
    console.log(`OK: playlist.js and worker-hook.js are the same as in ${oldVersion}, so there is nothing to compare`);
    return;
  }
  console.log(`old: ${oldVersion}\nnew: ${newVersion === root ? 'the files in this folder' : newVersion}\n`);
  const at = new Date().toISOString();
  const key = isLive && fingerprint(oldVersion, newVersion); // before the run: files may change during it
  let visits = isLive
    ? await require('./live.js').live(oldVersion, newVersion, {
        rounds: Number(values.rounds ?? 8),
        channels: Number(values.channels ?? 20),
        minutes: Number(values.minutes ?? 25),
        log: console.log,
      })
    : isReplay
      ? await require('./replay.js').replayAll(oldVersion, newVersion, recordings())
      : await simulated();
  if (isLive) visits = addRun(path.join(root, 'dist', 'live-runs'), { key, at, visits });
  let { result, reasons, table } = judge(visits.old, visits.new, { inPairs: !isLive, isLive: isLive || isReplay, control: visits.control });
  if (isReplay && visits.unknown.length) {
    const [one] = visits.unknown;
    reasons.push(`in ${visits.unknown.length} recorded breaks, one version asked for something that was not recorded, such as ${one.new ?? one.old}: record new ones, or use the live eval`);
    if (result === 'ok') result = 'unsure';
  }
  if (isReplay) {
    const newest = visits.days.sort().at(-1);
    const age = newest ? Math.floor((Date.now() - Date.parse(newest)) / 86_400_000) : Infinity;
    console.log(newest ? `${visits.days.length} recorded breaks, the newest from ${newest}` : 'no recorded breaks');
    if (age > OLDEST_DAYS) {
      reasons.push(`${newest ? `the newest recorded break is ${age} days old` : 'there are no recorded breaks'}, and Twitch changes: npm run eval:record`);
      if (result === 'ok') result = 'unsure';
    }
  }
  console.log();
  if (isLive) console.log(`runs of this code so far, all counted: ${visits.runs}`);
  if (visits.control) console.log(`without AdParry, an ad was shown in ${visits.control.filter(({ adPlayed }) => adPlayed > 0).length} of ${visits.control.filter(({ adOffered }) => adOffered > 0).length} breaks`);
  for (const { '': name, old, new: now } of table) console.log(`${name.padEnd(44)}${String(old).padEnd(18)}${now}`);
  console.log(`\n${{ ok: 'OK: not worse than the old version', worse: 'WORSE: do not release this', unsure: isReplay ? 'UNSURE: more recorded breaks are needed (npm run eval:record)' : 'UNSURE: run it again with more visits' }[result]}`);
  for (const reason of reasons) console.log(`- ${reason}`);
  if (!isLive && !isReplay) {
    const more = visits.new.filter((visit, i) => visit.adPlayed > visits.old[i].adPlayed);
    const fewer = visits.new.filter((visit, i) => visit.adPlayed < visits.old[i].adPlayed);
    // With requests that fail at random, some visits always differ. One without those that has more ads is worth a look.
    const odd = more.filter(({ flaky }) => !flaky).map(({ number }) => number);
    console.log(`\nMore ads than before in ${more.length} visits, fewer in ${fewer.length}`);
    if (odd.length) console.log(`More although no request failed, so look at these: visit ${odd.slice(0, 20).join(', ')}`);
  }
  save(isLive ? 'live' : isReplay ? 'replay' : 'simulated', { at, oldVersion, newVersion, result, reasons, table, visits });
  process.exitCode = EXIT[result];
}

main();
