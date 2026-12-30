// SPDX-License-Identifier: GPL-3.0-only
// Copyright (C) 2026 Grene98 and AdParry contributors
// Stands in for Twitch's player: takes every playlist it is served and fails on anything that would break playback.
const assert = require('node:assert/strict');

function createViewer() {
  const segmentAt = new Map(); // number -> what was played under that number
  let lastStart = -1;
  let next = null;
  return {
    played: [],
    watch(text) {
      const lines = text.split('\n');
      const start = Number(/#EXT-X-MEDIA-SEQUENCE:(\d+)/.exec(text)[1]);
      assert.ok(start >= lastStart, `sequence went back from ${lastStart} to ${start}`);
      lastStart = start;
      let number = start;
      let discontinuity = false;
      let map = null;
      let lastKind = null;
      const fresh = [];
      for (const line of lines) {
        if (line === '#EXT-X-DISCONTINUITY') discontinuity = true;
        if (line.startsWith('#EXT-X-MAP')) map = line;
        const announced = line.startsWith('#EXT-X-TWITCH-PREFETCH:');
        if (!line || (line.startsWith('#') && !announced)) continue;
        const [, kind, quality, n] = /\/(live|ad|recording)-(.+)-(\d+)\.\w+$/.exec(line);
        const name = `${kind}-${n}`;
        assert.equal(/\.mp4$/.test(line), map !== null, 'fMP4 segments need an EXT-X-MAP, TS segments must not have one');
        if (segmentAt.has(number)) assert.equal(segmentAt.get(number), name, `number ${number} was reused`);
        segmentAt.set(number, name);
        if (kind !== lastKind && lastKind) assert.ok(discontinuity, `${lastKind} runs into ${kind} at ${number} without a discontinuity`);
        lastKind = kind;
        if (next === null || number >= next) {
          fresh.push({ kind, n: Number(n), number, discontinuity, quality });
          next = number + 1;
        }
        discontinuity = false;
        number += 1;
      }
      assert.ok(number > start, 'empty playlist');
      this.played.push(...fresh);
      return fresh;
    },
    // The broadcast moments played, in order, must have no hole, no repeat and no ad.
    assertSeamless() {
      for (const [i, segment] of this.played.entries()) {
        assert.equal(segment.kind, 'live', `an ad was played at ${segment.n}`);
        if (i) assert.equal(segment.n, this.played[i - 1].n + 1, 'the stream skipped or repeated');
      }
    },
  };
}

module.exports = { createViewer };
