// SPDX-License-Identifier: GPL-3.0-only
// Copyright (C) 2026 Grene98 and AdParry contributors
// Runs main-world.js in a stand-in for the page and looks at what it sends to Twitch's player.
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');
const { resolveObjectURL } = require('node:buffer');

const SOURCE = fs.readFileSync(path.join(__dirname, '../extension/src/main-world.js'), 'utf8');
const MASTER = 'https://usher.ttvnw.net/api/v2/channel/hls/somechannel.m3u8?sig=one';
const QUALITIES = [
  { name: '1440p60', variantId: '1440p60', bitrate: 9_700_000 },
  { name: '1080p60', variantId: '1080p60', bitrate: 8_000_000 },
  { name: '360p30', variantId: '360p30', bitrate: 600_000 },
];
const [TOP, SHARED, LOW] = QUALITIES;

// A page with one player. `sent` is what the extension sends to it by itself, without what the page sends.
async function openPage(stored = {}) {
  const all = [];
  let hookPort;
  let source;
  class Worker {
    listeners = [];
    constructor(url) {
      source = resolveObjectURL(url).text();
    }
    addEventListener(type, listener) {
      this.listeners.push(listener);
    }
    postMessage(message, transfer) {
      if (message?.adParry) hookPort = transfer[0];
      else all.push(message);
    }
  }
  class XMLHttpRequest {
    responseText = 'player code';
    open() {}
    send() {}
  }
  const window = {
    Worker, XMLHttpRequest, URL, Blob, MessageChannel, console,
    setTimeout: () => 0,
    location: { origin: 'https://www.twitch.tv' },
    addEventListener() {},
    sessionStorage: { getItem: (key) => stored[key] ?? null, setItem: (key, value) => (stored[key] = value) },
    __adParryParts: { createPlaylistTools() {}, createWorkerHook() {} },
  };
  window.window = window;
  vm.runInNewContext(SOURCE, window);

  const worker = new window.Worker('blob:https://www.twitch.tv/1');
  const fromPage = [];
  const page = (funcName, ...args) => {
    const message = { id: 7, funcName, args };
    fromPage.push(message);
    worker.postMessage(message);
  };
  const qualities = (value = QUALITIES) => worker.listeners.forEach((listener) => listener({ data: { id: 7, arg: { key: 'qualities', value } } }));
  page('load', MASTER);
  qualities();
  return {
    page,
    qualities,
    sent: () => all.filter((message) => !fromPage.includes(message)).map(({ funcName, args }) => [funcName, ...args]),
    async hook(quality) {
      hookPort.postMessage({ quality: { master: MASTER, ...quality } });
      await new Promise((resolve) => setTimeout(resolve, 20));
    },
    async save(session) {
      hookPort.postMessage({ session });
      await new Promise((resolve) => setTimeout(resolve, 20));
    },
    source: () => source,
    close: () => hookPort.close(),
  };
}

function testPage(name, run) {
  test(name, async () => {
    const page = await openPage();
    try {
      await run(page);
    } finally {
      page.close();
    }
  });
}

testPage('on Auto, the player gets a ceiling and never leaves Auto', async ({ page, hook, sent }) => {
  page('setAutoQualityMode', true);
  await hook({ id: '1080p60', how: 'limit' });
  await hook({ id: '1080p60', how: 'smooth' });
  await hook({ id: null });
  assert.deepEqual(sent(), [['setAutoMaxQuality', SHARED], ['setAutoMaxQuality', SHARED], ['setAutoMaxQuality', TOP]]);
});

testPage('a ceiling set by the page comes back after the ad', async ({ page, hook, sent }) => {
  page('setAutoMaxQuality', LOW);
  await hook({ id: '1080p60', how: 'limit' });
  await hook({ id: null });
  assert.deepEqual(sent().at(-1), ['setAutoMaxQuality', LOW]);
});

testPage('on Auto, a player with nothing to play is moved at once, and back to Auto', async ({ page, hook, sent }) => {
  page('setAutoQualityMode', true);
  await hook({ id: '1080p60', how: 'now' });
  await hook({ id: null });
  assert.deepEqual(sent(), [['setQuality', SHARED, false], ['setAutoQualityMode', true]]);
});

testPage('a chosen quality is left alone unless the player has to leave it', async ({ page, hook, sent }) => {
  page('setQuality', TOP, true);
  await hook({ id: '1080p60', how: 'limit' });
  await hook({ id: null });
  assert.deepEqual(sent(), []);
  await hook({ id: '1080p60', how: 'smooth' });
  await hook({ id: null });
  assert.deepEqual(sent(), [['setQuality', SHARED, true], ['setQuality', TOP, true]]);
});

testPage('the ceiling does not follow the viewer to another channel', async ({ page, hook, sent }) => {
  page('setAutoQualityMode', true);
  await hook({ id: '1080p60', how: 'limit' });
  page('load', MASTER.replace('sig=one', 'sig=two'));
  assert.deepEqual(sent().at(-1), ['setAutoMaxQuality', TOP]);
  await hook({ id: '1080p60', how: 'limit' }); // a late message about the old stream
  assert.equal(sent().length, 2);
});

test('after a reload, the new worker gets the sessions of the last one', async () => {
  const stored = {};
  const first = await openPage(stored);
  for (let i = 0; i < 9; i++) await first.save({ channel: `channel${i}`, at: i, variants: [] });
  await first.save({ channel: 'channel5', at: 10, variants: [{ url: 'https://example.com/</script>' }] });
  first.close();
  const second = await openPage(stored);
  second.close();
  const source = await second.source();
  assert.ok(source.includes('"channel":"channel5","at":10'));
  assert.equal(source.match(/"channel":/g).length, 5);
});

test('anything else in that place does no harm', async () => {
  for (const value of ['not json', '{"a":1}', 'null', '"); alert(1); ("']) {
    const page = await openPage({ adParry: value });
    page.close();
    assert.ok((await page.source()).includes(', true, [])'), value);
  }
});

test('notes for the report when a worker cannot be changed, once each', async () => {
  const toBridge = [];
  const { port1, port2 } = new MessageChannel();
  port1.onmessage = ({ data }) => toBridge.push(data);
  let takePort;
  class Worker {
    addEventListener() {}
    postMessage() {}
  }
  class XMLHttpRequest {
    open() {}
    send() {
      throw new Error('blocked by https://usher.example/?token=1');
    }
  }
  const window = {
    Worker, XMLHttpRequest, URL, Blob, MessageChannel,
    console: { warn() {} },
    setTimeout: () => 0,
    location: { origin: 'https://www.twitch.tv', pathname: '/bobross' },
    addEventListener: (type, listener) => (takePort = listener),
    removeEventListener() {},
    sessionStorage: { getItem: () => null, setItem() {} },
    __adParryParts: { createPlaylistTools() {}, createWorkerHook() {} },
  };
  window.window = window;
  vm.runInNewContext(SOURCE, window);
  new window.Worker('blob:https://www.twitch.tv/1');
  new window.Worker('blob:https://www.twitch.tv/2');
  new window.Worker('blob:https://www.twitch.tv/3', { type: 'module' });
  // As the page sees itself: inside the sandbox, `window` is not the object it was made from.
  takePort({ source: vm.runInContext('window', window), data: { adParry: 'bridge' }, ports: [port2], stopImmediatePropagation() {} });
  await new Promise((resolve) => setTimeout(resolve, 20));
  port1.close();
  port2.close();
  assert.deepEqual(toBridge.map(({ note }) => [note.channel, note.text]), [
    ['bobross', 'could not change the player: blocked by an address'],
    ['bobross', 'Twitch started a worker that AdParry cannot change (a module worker)'],
  ]);
});

test("a player's live playlist goes to the page's other workers, not back to its own", async () => {
  const hookPorts = [];
  class Worker {
    addEventListener() {}
    postMessage(message, transfer) {
      if (message?.adParry) hookPorts.push(transfer[0]);
    }
  }
  class XMLHttpRequest {
    responseText = 'player code';
    open() {}
    send() {}
  }
  const window = {
    Worker, XMLHttpRequest, URL, Blob, MessageChannel, console,
    setTimeout: () => 0,
    location: { origin: 'https://www.twitch.tv' },
    addEventListener() {},
    sessionStorage: { getItem: () => null, setItem() {} },
    __adParryParts: { createPlaylistTools() {}, createWorkerHook() {} },
  };
  window.window = window;
  vm.runInNewContext(SOURCE, window);
  new window.Worker('blob:https://www.twitch.tv/1');
  new window.Worker('blob:https://www.twitch.tv/2');
  const got = hookPorts.map(() => []);
  hookPorts.forEach((port, i) => (port.onmessage = ({ data }) => data.liveCopy && got[i].push(data.liveCopy.id)));
  hookPorts[0].postMessage({ liveCopy: { id: 'a', channel: 'somechannel', text: '#EXTM3U' } });
  await new Promise((resolve) => setTimeout(resolve, 20));
  for (const port of hookPorts) port.close();
  assert.deepEqual(got, [[], ['a']]);
});

test('the players hear which channel the page goes to, and of no other page', async () => {
  let hookPort;
  let changed;
  class Worker {
    addEventListener() {}
    postMessage(message, transfer) {
      if (message?.adParry) hookPort = transfer[0];
    }
  }
  class XMLHttpRequest {
    responseText = 'player code';
    open() {}
    send() {}
  }
  const location = { origin: 'https://www.twitch.tv', pathname: '/' };
  const window = {
    Worker, XMLHttpRequest, URL, Blob, MessageChannel, console, location,
    setTimeout: () => 0,
    addEventListener() {},
    navigation: { addEventListener: (type, listener) => (changed = type === 'currententrychange' && listener) },
    sessionStorage: { getItem: () => null, setItem() {} },
    __adParryParts: { createPlaylistTools() {}, createWorkerHook() {} },
  };
  window.window = window;
  vm.runInNewContext(SOURCE, window);
  new window.Worker('blob:https://www.twitch.tv/1');
  const got = [];
  hookPort.onmessage = ({ data }) => data.expect && got.push(data.expect);
  for (const pathname of ['/bobross', '/directory', '/directory/all', '/videos/123', '/bobross/about', '/', '/Other_1/']) {
    location.pathname = pathname;
    changed();
  }
  await new Promise((resolve) => setTimeout(resolve, 20));
  hookPort.close();
  assert.deepEqual(got, ['bobross', 'Other_1']);
});
