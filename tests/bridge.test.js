// SPDX-License-Identifier: GPL-3.0-only
// Copyright (C) 2026 Grene98 and AdParry contributors
// Runs bridge.js with a stand-in for the page and the extension.
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');

const SOURCE = fs.readFileSync(path.join(__dirname, '../extension/src/bridge.js'), 'utf8');

function startBridge({ readyState = 'loading' } = {}) {
  const sent = [];
  const page = { adLabel: false, loggedIn: true, clock: 1_000_000 };
  let tick;
  let pagePort;
  let onMessage;
  const context = {
    MessageChannel,
    performance: { now: () => page.clock },
    Date: { now: () => page.clock },
    setInterval: (callback) => (tick = callback),
    location: { origin: 'https://www.twitch.tv', pathname: '/bobross' },
    window: { postMessage: (message, origin, ports) => (pagePort = ports[0]) },
    document: {
      readyState,
      querySelector(selector) {
        if (selector.includes('video-ad')) return page.adLabel ? {} : null;
        if (selector.includes('user-menu-toggle')) return {}; // there either way
        if (selector.includes('login-button')) return page.loggedIn ? null : {};
        return null;
      },
    },
    chrome: {
      runtime: { sendMessage: async (message) => sent.push(message), onMessage: { addListener: (listener) => (onMessage = listener) } },
      storage: { local: { get: async (defaults) => defaults }, onChanged: { addListener() {} } },
    },
  };
  vm.runInNewContext(SOURCE, context);
  return {
    page,
    sent,
    tick: () => tick(),
    async fromPage(message) {
      pagePort.postMessage(message);
      await new Promise((resolve) => setTimeout(resolve, 20));
    },
    ask(message) {
      let answer;
      onMessage(message, {}, (value) => (answer = value));
      return answer;
    },
    close: () => pagePort.close(),
  };
}

test('notes when Twitch shows an ad on screen, and for how long', () => {
  const bridge = startBridge();
  bridge.tick();
  bridge.page.adLabel = true;
  bridge.tick();
  bridge.page.clock += 30_000;
  bridge.tick();
  bridge.page.adLabel = false;
  bridge.page.loggedIn = false;
  bridge.tick();
  bridge.tick();
  bridge.close();
  assert.deepEqual(JSON.parse(JSON.stringify(bridge.sent)), [
    { note: { at: 1_000_000, channel: 'bobross', text: 'Twitch shows an ad on screen', login: true } },
    { note: { at: 1_030_000, channel: 'bobross', text: "Twitch's ad left the screen after 30 s", login: false } },
  ]);
});

test('passes the page\'s notes on, and counts a break once', async () => {
  const bridge = startBridge();
  await bridge.fromPage({ note: { at: 5, channel: 'bobross', text: 'ad break at 1080p60' } });
  await bridge.fromPage('blocked');
  await bridge.fromPage('blocked');
  await bridge.fromPage('something else');
  bridge.close();
  assert.deepEqual(JSON.parse(JSON.stringify(bridge.sent)), [{ note: { at: 5, channel: 'bobross', text: 'ad break at 1080p60', login: true } }, 'blocked']);
});

test('tells the popup whether AdParry runs in this tab', () => {
  const inTime = startBridge();
  const late = startBridge({ readyState: 'complete' });
  inTime.close();
  late.close();
  assert.equal(inTime.ask('running?'), true);
  assert.equal(late.ask('running?'), false, 'the page was loaded before AdParry');
  assert.equal(inTime.ask('something else'), undefined);
});
