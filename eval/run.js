// SPDX-License-Identifier: GPL-3.0-only
// Copyright (C) 2026 Grene98 and AdParry contributors
// Is this version at least as good as the last release? No dependencies.
//   npm run eval                 an imitation of Twitch: a few seconds, the same result every time
//   npm run eval:live            real channels with real ads: about 20 minutes. Runs of the same code count together
// Options: --old <tag, branch, commit or folder>, --new <the same>, --visits <number>, --rounds <number>, --channels <number>,
//   --minutes <number>: how long to wait for ads in the middle of a stream
// Ends with 0 if the new version is not worse, 1 if it is worse, and 2 if there were too few ads to tell.
'use strict';
const { mkdirSync, writeFileSync } = require('node:fs');
const path = require('node:path');
const { parseArgs } = require('node:util');
const { addRun, fingerprint } = require('./runs.js');
const { judge } = require('./verdict.js');
const { lastRelease, root } = require('./versions.js');

const option = { type: 'string' };
const { values, positionals } = parseArgs({ allowPositionals: true, options: { old: option, new: option, visits: option, rounds: option, channels: option, minutes: option } });
const isLive = positionals[0] === 'live';
const oldVersion = values.old ?? lastRelease();
const newVersion = values.new ?? root;

async function simulated() {
  const { simulate } = require('./simulated.js');
  const visits = { old: [], new: [] };
  for (let number = 1; number <= Number(values.visits ?? 600); number++) {
    visits.old.push(await simulate(oldVersion, number));
    visits.new.push(await simulate(newVersion, number));
  }
  return visits;
}

async function main() {
  console.log(`old: ${oldVersion}\nnew: ${newVersion === root ? 'the files in this folder' : newVersion}\n`);
  const at = new Date().toISOString();
  const key = isLive && fingerprint(oldVersion, newVersion); // before the run: files may change during it
  let visits = isLive
    ? await require('./live.js').live(oldVersion, newVersion, {
        rounds: Number(values.rounds ?? 8),
        channels: Number(values.channels ?? 20),
        minutes: Number(values.minutes ?? 17),
        log: console.log,
      })
    : await simulated();
  if (isLive) visits = addRun(path.join(root, 'dist', 'live-runs'), { key, at, visits });
  const { result, reasons, table } = judge(visits.old, visits.new, { inPairs: !isLive, isLive, control: visits.control });
  console.log();
  if (isLive) console.log(`runs of this code so far, all counted: ${visits.runs}`);
  if (isLive) console.log(`without AdParry, an ad was shown in ${visits.control.filter(({ adPlayed }) => adPlayed > 0).length} of ${visits.control.filter(({ adOffered }) => adOffered > 0).length} breaks`);
  for (const { '': name, old, new: now } of table) console.log(`${name.padEnd(44)}${String(old).padEnd(18)}${now}`);
  console.log(`\n${{ ok: 'OK: not worse than the old version', worse: 'WORSE: do not release this', unsure: 'UNSURE: run it again with more visits' }[result]}`);
  for (const reason of reasons) console.log(`- ${reason}`);
  if (!isLive) {
    const more = visits.new.filter((visit, i) => visit.adPlayed > visits.old[i].adPlayed);
    const fewer = visits.new.filter((visit, i) => visit.adPlayed < visits.old[i].adPlayed);
    // With requests that fail at random, some visits always differ. One without those that has more ads is worth a look.
    const odd = more.filter(({ flaky }) => !flaky).map(({ number }) => number);
    console.log(`\nMore ads than before in ${more.length} visits, fewer in ${fewer.length}`);
    if (odd.length) console.log(`More although no request failed, so look at these: visit ${odd.slice(0, 20).join(', ')}`);
  }
  mkdirSync(path.join(root, 'dist'), { recursive: true });
  const file = path.join(root, 'dist', `eval-${isLive ? 'live' : 'simulated'}.json`);
  writeFileSync(file, JSON.stringify({ at, oldVersion, newVersion, result, reasons, table, visits }, null, 1));
  console.log(`\nEvery visit: ${path.relative(root, file)}`);
  process.exitCode = { ok: 0, worse: 1, unsure: 2 }[result];
}

main();
