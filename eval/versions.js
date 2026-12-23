// SPDX-License-Identifier: GPL-3.0-only
// Copyright (C) 2026 Grene98 and AdParry contributors
// Loads the hook of any version of AdParry: from a folder, or from a git tag, branch or commit.
'use strict';
const { execFileSync } = require('node:child_process');
const { existsSync, readFileSync } = require('node:fs');
const path = require('node:path');

const root = path.join(__dirname, '..');
const git = (...args) => execFileSync('git', args, { cwd: root, encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] });

// The release to compare with. On the commit of a release itself, that is the one before it.
function lastRelease() {
  const before = (commit) => git('describe', '--tags', '--abbrev=0', '--match', 'v*', commit).trim();
  const tag = before('HEAD');
  const isThisVersion = !git('diff', '--stat', tag, '--', 'extension').trim();
  return isThisVersion ? before(`${tag}^`) : tag;
}

function readVersion(from, file) {
  if (existsSync(path.join(from, 'extension/src/worker-hook.js'))) return readFileSync(path.join(from, file), 'utf8');
  return git('show', `${from}:${file}`);
}

// Read once: a change to the files in the middle of a run must not mix two versions.
const sources = new Map();
function sourcesOf(from) {
  if (!sources.has(from)) {
    sources.set(from, ['playlist.js', 'worker-hook.js'].map((name) => readVersion(from, `extension/src/${name}`)));
  }
  return sources.get(from);
}

// `stand-ins` take the place of globals such as setTimeout, so that a simulation can run on its own clock.
function loadVersion(from, standIns = {}) {
  if (from === 'off') return ({ fetch }) => ({ fetch }); // no AdParry at all
  const [{ createPlaylistTools }, { createWorkerHook }] = sourcesOf(from).map((source) => {
    const module = {};
    new Function('module', ...Object.keys(standIns), source)(module, ...Object.values(standIns));
    return module.exports;
  });
  return (options) => createWorkerHook({ tools: createPlaylistTools(), ...options });
}

module.exports = { loadVersion, readVersion, lastRelease, root };
