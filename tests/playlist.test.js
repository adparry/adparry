// SPDX-License-Identifier: GPL-3.0-only
// Copyright (C) 2026 Grene98 and AdParry contributors
const test = require('node:test');
const assert = require('node:assert/strict');
const { createPlaylistTools } = require('../extension/src/playlist.js');
const { master, media, VARIANTS } = require('./fake-twitch.js');
const { createViewer } = require('./viewer.js');
const tools = createPlaylistTools();

test('reads the qualities from a master playlist', () => {
  const variants = tools.parseMaster(master('own'));
  assert.deepEqual(variants.map(({ id, height, codec }) => [id, height, codec]), [
    ['1080p60', 1080, 'h264'],
    ['720p60', 720, 'h264'],
    ['360p30', 360, 'h264'],
    ['audio_only', 0, 'audio'],
  ]);
});

test('picks the same quality, else the nearest, and never another codec', () => {
  const variants = tools.parseMaster(master('own'));
  const pick = (wanted, list = variants) => tools.pickVariant(list, wanted)?.id;
  assert.equal(pick(variants[1]), '720p60');
  assert.equal(pick(variants[3]), 'audio_only');
  assert.equal(pick(variants[0], variants.slice(2)), '360p30');
  const [source] = tools.parseMaster(master('own', [['1440p60', '2560x1440', 'hev1.1.2.L123,mp4a.40.2'], ...VARIANTS]));
  assert.equal(source.codec, 'hevc');
  assert.equal(pick(source), undefined);
});

test('finds where the live part starts after an ad', () => {
  const start = (options) => tools.liveTailStart(tools.parseMedia(media(options)));
  assert.equal(start({ head: 5000, joined: 4900 }), 0);
  assert.equal(start({ head: 4903, joined: 4900, ads: [[4900, 4916]] }), 4); // nothing but ad
  assert.equal(start({ head: 4920, joined: 4900, ads: [[4900, 4916]] }), 16); // ad, then live
});

test('leaves an ordinary playlist untouched, byte for byte', () => {
  const serve = tools.createTrack();
  for (const head of [5000, 5001, 5003]) {
    const text = media({ head, joined: 4900, fmp4: true });
    assert.equal(serve(tools.parseMedia(text)), text);
  }
});

test('does not go back when the other session is a little behind', () => {
  const serve = tools.createTrack();
  const viewer = createViewer();
  viewer.watch(serve(tools.parseMedia(media({ head: 5000, joined: 4900 }))));
  viewer.watch(serve(tools.parseMedia(media({ session: 'ps4', head: 4998, joined: 4900 }))));
  viewer.watch(serve(tools.parseMedia(media({ session: 'ps4', head: 5001, joined: 4900 }))));
  viewer.assertSeamless();
});

test('removes the ad details Twitch uses to show its ad overlay', () => {
  const own = tools.parseMedia(media({ head: 4925, joined: 4900, ads: [[4900, 4916]] }));
  const text = tools.createTrack()(own, tools.liveTailStart(own), true);
  assert.doesNotMatch(text, /stitched-ad|Amazon/);
  assert.match(text, /twitch-session/);
  assert.match(text, /#EXT-X-MEDIA-SEQUENCE:4916\n/);
  assert.match(text, /#EXT-X-TWITCH-LIVE-SEQUENCE:4916\n/);
  assert.match(text, /#EXT-X-TWITCH-ELAPSED-SECS:9832.000\n/); // 4916 segments of 2 s
});

test('hides an ad that Twitch announces ahead of time, and only that', () => {
  for (const fmp4 of [false, true]) {
    const text = media({ head: 5008, joined: 4900, ads: [[5010, 5026]], fmp4 }); // 5009 is live, 5010 is the ad
    const own = tools.parseMedia(text);
    const hidden = tools.createTrack()(own, 0, true);
    assert.match(hidden, /PREFETCH:\S+live-1080p60-5009/);
    assert.doesNotMatch(hidden, /ad-1080p60|stitched-ad|DISCONTINUITY/);
    assert.equal(tools.createTrack()(own), text, 'switched off, the playlist stays as it is');
  }
});
