// SPDX-License-Identifier: GPL-3.0-only
// Copyright (C) 2026 Grene98 and AdParry contributors
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const { ratePage } = require('../extension/popup/rate.js');

const read = (file) => fs.readFileSync(path.join(__dirname, '..', file), 'utf8');
const CHROME = 'gggjhpejkjbcfhngoigcodooimgcmijm';
const EDGE = 'ahijmbhajnjhhbibkflohflcnendgham';
const FIREFOX = JSON.parse(read('extension/manifest.json')).browser_specific_settings.gecko.id;

test('the link to rate AdParry comes after 10 blocked ad breaks', () => {
  assert.equal(ratePage(CHROME, 0), null);
  assert.equal(ratePage(CHROME, 9), null);
  assert.ok(ratePage(CHROME, 10));
});

test('the link goes to the store that this copy came from, as in the README', () => {
  const inReadme = [...read('README.md').matchAll(/\| \[[^\]]+\]\((https:[^)]+)\) \|/g)].map((match) => match[1]);
  assert.equal(inReadme.length, 3);
  for (const [i, id] of [CHROME, FIREFOX, EDGE].entries()) assert.ok(ratePage(id, 10).startsWith(inReadme[i]), id);
});

test('a copy that was installed by hand has no link', () => {
  assert.equal(ratePage('abcdefghijklmnopabcdefghijklmnop', 500), null);
  assert.equal(ratePage('constructor', 500), null);
});
