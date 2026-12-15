// SPDX-License-Identifier: GPL-3.0-only
// Copyright (C) 2026 Grene98 and AdParry contributors
// Runs background.js with a stand-in for the browser's extension storage.
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');

const SOURCE = fs.readFileSync(path.join(__dirname, '../extension/src/background.js'), 'utf8');
const TAB = { id: 1, incognito: false };

function startBackground() {
  const stored = { local: {}, session: {} };
  const onMessage = [];
  const onChanged = [];
  const area = (name) => ({
    async get(defaults) {
      return structuredClone({ ...defaults, ...stored[name] });
    },
    async set(values) {
      const changes = Object.fromEntries(Object.entries(values).map(([key, value]) => [key, { oldValue: stored[name][key], newValue: value }]));
      Object.assign(stored[name], structuredClone(values));
      for (const listener of onChanged) listener(changes, name);
    },
  });
  const chrome = {
    runtime: { id: 'adparry', onMessage: { addListener: (listener) => onMessage.push(listener) } },
    storage: { local: area('local'), session: area('session'), onChanged: { addListener: (listener) => onChanged.push(listener) } },
  };
  vm.runInNewContext(SOURCE, { chrome, console });
  return {
    stored,
    async send(message, sender = { id: 'adparry', tab: TAB }) {
      for (const listener of onMessage) listener(message, sender);
      await new Promise((resolve) => setTimeout(resolve, 10));
    },
    async switchTo(enabled) {
      await chrome.storage.local.set({ enabled });
      await new Promise((resolve) => setTimeout(resolve, 10));
    },
    notes: () => stored.session.notes ?? [],
  };
}

test('counts blocked ad breaks', async () => {
  const background = startBackground();
  await background.send('blocked');
  await background.send('blocked');
  assert.equal(background.stored.local.blocked, 2);
});

test('keeps notes, and counts the same note instead of repeating it', async () => {
  const background = startBackground();
  await background.send({ note: { at: 1000, channel: 'bobross', text: 'ad break at 1080p60', login: true } });
  await background.send({ note: { at: 2000, channel: 'bobross', text: 'playing the ad: no stream without it', login: true } });
  await background.send({ note: { at: 4000, channel: 'bobross', text: 'playing the ad: no stream without it', login: true } });
  assert.deepEqual(background.notes(), [
    { at: 1000, channel: 'bobross', text: 'ad break at 1080p60', login: true },
    { at: 2000, channel: 'bobross', text: 'playing the ad: no stream without it', login: true, times: 2, until: 4000 },
  ]);
});

test('keeps only short plain notes, whatever the page sends', async () => {
  const background = startBackground();
  await background.send({ note: { at: 'soon', channel: '../x', text: 'see https://usher.ttvnw.net/a.m3u8?sig=1 and token=abc', login: 'maybe', extra: 1 } });
  await background.send({ note: { text: 'x'.repeat(500) } });
  await background.send({ note: { text: '   ' } });
  await background.send({ note: 'not a note' });
  const [first, second, ...rest] = background.notes();
  assert.equal(first.text, 'see … and …');
  assert.equal(first.channel, '');
  assert.equal(typeof first.at, 'number');
  assert.equal('login' in first || 'extra' in first, false);
  assert.equal(second.text.length, 160);
  assert.deepEqual(rest, []);
});

test('keeps the last 60 notes', async () => {
  const background = startBackground();
  for (let i = 0; i < 70; i++) await background.send({ note: { at: i, channel: 'a', text: `note ${i}` } });
  assert.equal(background.notes().length, 60);
  assert.equal(background.notes()[0].text, 'note 10');
});

test('keeps nothing from private windows, and nothing from elsewhere', async () => {
  const background = startBackground();
  await background.send({ note: { text: 'ad break at 1080p60' } }, { id: 'adparry', tab: { id: 2, incognito: true } });
  await background.send({ note: { text: 'ad break at 1080p60' } }, { id: 'someone-else', tab: TAB });
  await background.send('blocked', { id: 'someone-else' });
  assert.deepEqual(background.notes(), []);
  assert.equal(background.stored.local.blocked, undefined);
});

test('notes when AdParry is switched off and on', async () => {
  const background = startBackground();
  await background.switchTo(false);
  await background.switchTo(true);
  assert.deepEqual(background.notes().map(({ text, channel }) => [text, channel]), [['switched off', ''], ['switched on', '']]);
});
