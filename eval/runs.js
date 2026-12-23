// SPDX-License-Identifier: GPL-3.0-only
// Copyright (C) 2026 Grene98 and AdParry contributors
// One live run seldom meets enough ads in the middle of a stream to tell. So a live run is judged together with every
// earlier one of the very same code, measured in the very same way: all of them, not only the ones that went well.
'use strict';
const { createHash } = require('node:crypto');
const { mkdirSync, readdirSync, readFileSync, writeFileSync } = require('node:fs');
const path = require('node:path');
const { readVersion, root } = require('./versions.js');

const MEASURING = ['eval/live.js'];
const MEASURED = ['extension/src/playlist.js', 'extension/src/worker-hook.js'];

// Changes with any change to either version or to how they are measured.
function fingerprint(oldVersion, newVersion) {
  const hash = createHash('sha256');
  for (const from of [oldVersion, newVersion]) for (const file of MEASURED) hash.update(from === 'off' ? 'off' : readVersion(from, file)).update('\0');
  for (const file of MEASURING) hash.update(readFileSync(path.join(root, file))).update('\0');
  return hash.digest('hex').slice(0, 16);
}

// Keeps this run, and returns the visits of all runs with the same key: { old, new, failed, control, runs }.
function addRun(folder, { key, at, visits }) {
  mkdirSync(folder, { recursive: true });
  writeFileSync(path.join(folder, `${key}-${at.replaceAll(':', '.')}.json`), JSON.stringify({ key, at, visits }, null, 1));
  const files = readdirSync(folder).filter((name) => name.startsWith(`${key}-`)).sort();
  const runs = files.map((name) => JSON.parse(readFileSync(path.join(folder, name), 'utf8')));
  const all = (kind) => runs.flatMap((run) => run.visits[kind].map((visit) => ({ ...visit, run: run.at })));
  return { old: all('old'), new: all('new'), failed: all('failed'), control: all('control'), runs: runs.length };
}

module.exports = { fingerprint, addRun };
