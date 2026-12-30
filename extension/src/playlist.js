// SPDX-License-Identifier: GPL-3.0-only
// Copyright (C) 2026 Grene98 and AdParry contributors
// Pure playlist logic: reads Twitch's HLS playlists, spots ads, and joins two sessions of one stream.
// createPlaylistTools is also sent to the worker as source text, so it must not use anything outside itself.
function createPlaylistTools() {
  'use strict';
  const JOIN_SEGMENTS = 3; // how much to keep when joining a stream at a point the player has never seen
  const REMEMBERED = 200;
  const RESTART_MS = 30_000; // how far apart in time one number can be before it is one of a new broadcast
  const AD_RANGE = /CLASS="twitch-(?:stitched-ad|ad-)|X-TV-TWITCH-STREAM-SOURCE="(?!live")/;

  function attribute(line, name) {
    const match = new RegExp(`[:,]${name}=(?:"([^"]*)"|([^,]*))`).exec(line);
    return match ? (match[1] ?? match[2]) : '';
  }

  function codecFamily(codecs) {
    if (/\b(?:hvc1|hev1)/.test(codecs)) return 'hevc';
    if (/\bav01/.test(codecs)) return 'av1';
    return /\bavc\d/.test(codecs) ? 'h264' : 'audio';
  }

  function parseMaster(text) {
    const lines = text.split(/\r?\n/);
    const variants = [];
    lines.forEach((line, i) => {
      const url = lines[i + 1]?.trim();
      if (!line.startsWith('#EXT-X-STREAM-INF:') || !url || url.startsWith('#')) return;
      variants.push({
        url,
        id: attribute(line, 'STABLE-VARIANT-ID') || attribute(line, 'IVS-NAME'),
        height: Number(attribute(line, 'RESOLUTION').split('x')[1]) || 0,
        codec: codecFamily(attribute(line, 'CODECS')),
      });
    });
    return variants;
  }

  // Same codec only: a player cannot change codec in the middle of a playlist.
  function pickVariant(variants, wanted) {
    const usable = variants.filter((variant) => variant.codec === wanted.codec);
    const distance = (variant) => Math.abs(variant.height - wanted.height);
    return (
      usable.find((variant) => variant.id === wanted.id && variant.height === wanted.height) ??
      usable.sort((a, b) => distance(a) - distance(b))[0] ??
      null
    );
  }

  // `source` names the session, because segments without a broadcast number only have a place within their own session.
  function parseMedia(text, source = 'own') {
    // `announced` are the segments Twitch lists ahead of time (prefetch); `tail` is every line after the last segment.
    const model = { text, source, header: [], ranges: [], segments: [], announced: [], tail: [], mediaSeq: 0, elapsed: null };
    const nextKey = () =>
      seq === null ? `${source}:${model.mediaSeq + model.segments.length + model.announced.length}` : `live:${seq}`;
    let pending = []; // lines that belong to the next segment
    let discontinuity = false;
    let map = null;
    let seq = null; // the broadcast's own number for the next segment, the same in every session
    let title = '';
    let duration = 0;
    let time = NaN; // of the next segment, by the session's own clock

    for (const line of text.split(/\r?\n/)) {
      if (!line) continue;
      const value = line.slice(line.indexOf(':') + 1);
      if (!line.startsWith('#')) {
        const live = title === 'live';
        if (!live) seq = null;
        model.segments.push({ key: nextKey(), time, live, seq, duration, discontinuity, map, lines: [...pending, line] });
        pending = [];
        model.tail = [];
        discontinuity = false;
        title = '';
        if (seq !== null) seq += 1;
        continue;
      }
      if (model.segments.length && !line.startsWith('#EXT-X-DATERANGE:')) model.tail.push(line);
      if (line.startsWith('#EXT-X-PROGRAM-DATE-TIME:')) time = Date.parse(value);
      if (line.startsWith('#EXT-X-MEDIA-SEQUENCE:')) model.mediaSeq = Number(value);
      else if (line.startsWith('#EXT-X-TWITCH-LIVE-SEQUENCE:')) seq = Number(value);
      else if (line.startsWith('#EXT-X-TWITCH-ELAPSED-SECS:')) model.elapsed = Number(value);
      else if (line.startsWith('#EXT-X-DATERANGE:')) model.ranges.push(line);
      else if (line === '#EXT-X-DISCONTINUITY') {
        discontinuity = true;
        seq = null;
      } else if (line.startsWith('#EXT-X-MAP:')) map = line;
      else if (line.startsWith('#EXT-X-TWITCH-PREFETCH:')) {
        model.announced.push({ key: nextKey(), discontinuity });
        discontinuity = false;
        if (seq !== null) seq += 1;
      } else if (line === '#EXT-X-ENDLIST') continue;
      else if (line.startsWith('#EXTINF:')) {
        duration = Number.parseFloat(value);
        title = value.slice(value.indexOf(',') + 1).trim();
        pending.push(line);
      } else if (model.segments.length || pending.length || line.startsWith('#EXT-X-PROGRAM-DATE-TIME:')) pending.push(line);
      else model.header.push(line);
    }
    return model;
  }

  const hasAd = (model) => model.ranges.some((line) => AD_RANGE.test(line));

  // Index of the first segment after the last ad: 0 without ads, segments.length if the playlist ends in an ad.
  function liveTailStart(model) {
    return model.segments.findLastIndex((segment) => !segment.live) + 1;
  }

  // One track per player. It remembers the number each segment was given, so the player sees a single stream
  // whose numbers never go back, whichever session a playlist came from. (Going back freezes Twitch's player.)
  function createTrack() {
    const served = new Map(); // segment key -> { number, discontinuity, time }
    const keyAt = new Map(); // number -> segment key
    let lastStart = -1;
    let next = null; // the number after the newest segment served

    const remember = (key, number, discontinuity, time = NaN) => {
      const known = served.get(key);
      if (known) {
        if (Number.isNaN(known.time)) known.time = time;
        return;
      }
      served.set(key, { number, discontinuity, time });
      keyAt.set(number, key);
    };

    // When the streamer's broadcast starts again, so do its numbers, at 0. If the old ones are still remembered, the new
    // segments look like old ones and the player would get nothing new. Only the time tells them apart, and only within
    // one session: the clocks of two sessions drift apart with every ad.
    const isOther = ({ key, time }) => Math.abs(served.get(key)?.time - time) > RESTART_MS;
    function forgetOldBroadcast(segments) {
      if (!segments.some(isOther)) return;
      const listed = new Set(segments.filter((segment) => !isOther(segment)).map(({ key }) => key));
      for (const [key, { number }] of served) {
        if (listed.has(key)) continue;
        served.delete(key);
        keyAt.delete(number);
      }
    }

    // Returns the playlist text for the player, or null if this playlist is too old to be of use. With `hideAds`, a
    // playlist of live segments also loses the first signs of the ad that comes after them. With `keepAll`, segments that
    // the player has never seen all follow what it has, not only those close to the live edge.
    return function serve(model, from = 0, hideAds = false, keepAll = false) {
      let segments = model.segments.slice(from);
      if (!segments.length) return null;
      const ownTime = (segment) => (model.source === 'own' ? segment.time : NaN);
      if (model.source === 'own') forgetOldBroadcast(segments);

      // Line up with what the player has, going by the newest segment it knows.
      const known = segments.findLastIndex(({ key }) => served.has(key));
      let start = known >= 0 ? served.get(segments[known].key).number - known : (segments[0].seq ?? model.mediaSeq + from);
      let jump = known < 0 && next !== null && served.get(`live:${segments[0].seq - 1}`)?.number !== start - 1;

      // A number means one segment for good. The live stream and an ad can compete for the same numbers when the
      // player moves from one session to another in the middle of an ad.
      const fits = (key, number) => (served.has(key) ? served.get(key).number === number : !keyAt.has(number));
      const clash = segments.findLastIndex(({ key }, i) => !fits(key, start + i));
      if (clash > known || (known < 0 && next !== null && start < next)) {
        // The new segments do not fit: continue after the newest number, close to the live edge.
        segments = segments.slice(Math.max(known + 1, keepAll ? 0 : segments.length - JOIN_SEGMENTS));
        start = next;
        jump = true;
      } else if (clash >= 0) {
        segments = segments.slice(clash + 1);
        start += clash + 1;
      }
      if (start < lastStart) {
        segments = segments.slice(lastStart - start);
        start = lastStart;
      }
      if (!segments.length) return null;

      const isFirst = next === null;
      segments = segments.map((segment, i) => {
        remember(segment.key, start + i, i > 0 || isFirst ? segment.discontinuity : jump, ownTime(segment));
        return { ...segment, discontinuity: served.get(segment.key).discontinuity };
      });
      // The player loads announced segments right away, so their numbers are taken too. An ad is announced behind a
      // discontinuity: the player must never load one that the next playlist will not have.
      const end = start + segments.length;
      const endsLive = segments.at(-1).live;
      const stop = model.announced.findIndex(
        ({ key, discontinuity }, i) => (hideAds && endsLive && discontinuity) || !fits(key, end + i),
      );
      const announced = stop < 0 ? model.announced : model.announced.slice(0, stop);
      announced.forEach(({ key, discontinuity }, i) => remember(key, end + i, discontinuity));

      lastStart = start;
      next = Math.max(next ?? 0, end + announced.length);
      for (const [number, key] of keyAt) {
        if (number >= start - REMEMBERED) break; // oldest first
        keyAt.delete(number);
        served.delete(key);
      }

      return write(model, segments, start, announced.length, hideAds);
    };
  }

  function write(model, segments, start, announcedCount, hideAds) {
    const dropped = model.segments.length - segments.length;
    const clean = hideAds && segments.every((segment) => segment.live);
    const ranges = clean ? model.ranges.filter((line) => !AD_RANGE.test(line)) : model.ranges;
    let left = announcedCount;
    const tail =
      left === model.announced.length
        ? model.tail
        : model.tail.filter((line) => left > 0 && (!line.startsWith('#EXT-X-TWITCH-PREFETCH:') || left-- > 0));
    const unchanged =
      !dropped &&
      start === model.mediaSeq &&
      ranges.length === model.ranges.length &&
      tail.length === model.tail.length &&
      segments.every((segment, i) => segment.discontinuity === model.segments[i].discontinuity);
    if (unchanged && model.text) return model.text;

    const out = [...model.header, `#EXT-X-MEDIA-SEQUENCE:${start}`];
    if (model.elapsed !== null) {
      // This tag holds the stream time at the first segment, so it moves along when segments are dropped.
      const skipped = model.segments.slice(0, dropped).reduce((sum, segment) => sum + segment.duration, 0);
      out.push(`#EXT-X-TWITCH-ELAPSED-SECS:${(model.elapsed + skipped).toFixed(3)}`);
    }
    out.push(...ranges);
    segments.forEach((segment, i) => {
      const previous = segments[i - 1];
      if (segment.discontinuity) out.push('#EXT-X-DISCONTINUITY');
      if (segment.seq !== null && (segment.discontinuity || segment.seq - 1 !== previous?.seq)) {
        out.push(`#EXT-X-TWITCH-LIVE-SEQUENCE:${segment.seq}`);
      }
      if (segment.map && (segment.discontinuity || segment.map !== previous?.map)) out.push(segment.map);
      out.push(...segment.lines);
    });
    out.push(...tail);
    return out.join('\n') + '\n';
  }

  // The playlist of a recording, such as the one Twitch makes of a stream while it is live. It lists everything from the
  // start, so a segment's place in the broadcast is the sum of what comes before it. Returns null if there is an ad in it.
  function parseRecording(text, address) {
    if (AD_RANGE.test(text)) return null;
    const segments = [];
    let at = Number(/#EXT-X-TWITCH-ELAPSED-SECS:([\d.]+)/.exec(text)?.[1] ?? 0);
    let duration = 0;
    let map = null;
    let discontinuity = false;
    for (const line of text.split(/\r?\n/)) {
      if (line.startsWith('#EXTINF:')) duration = Number.parseFloat(line.slice(8));
      else if (line === '#EXT-X-DISCONTINUITY') discontinuity = true;
      else if (line.startsWith('#EXT-X-MAP:')) map = line.replace(/URI="([^"]*)"/, (_, uri) => `URI="${new URL(uri, address)}"`);
      else if (line && !line.startsWith('#')) {
        segments.push({ url: new URL(line, address).href, at, duration, map, discontinuity });
        at += duration;
        discontinuity = false;
      }
    }
    return { segments, end: at };
  }

  // The same as a playlist for a player that watches live. `live` is what it was given last, see livePoint.
  function recordingAsLive({ segments, end }, first, live) {
    const chosen = segments.slice(first);
    const longest = Math.ceil(Math.max(...chosen.map(({ duration }) => duration)));
    const header = live.header
      .filter((line) => !line.startsWith('#EXT-X-TWITCH-TOTAL-SECS:'))
      .map((line) => (line.startsWith('#EXT-X-TARGETDURATION:') ? `#EXT-X-TARGETDURATION:${Math.max(longest, Number(line.slice(22)))}` : line));
    return {
      text: null,
      source: 'recording',
      header: [...header, `#EXT-X-TWITCH-TOTAL-SECS:${end.toFixed(3)}`],
      ranges: [],
      segments: chosen.map(({ url, at, duration, map, discontinuity }, i) => {
        const date = new Date(live.time + (at - live.at) * 1000);
        const lines = [...(Number.isNaN(date.getTime()) ? [] : [`#EXT-X-PROGRAM-DATE-TIME:${date.toISOString()}`]), `#EXTINF:${duration.toFixed(3)},live`, url];
        return { key: `recording:${first + i}`, time: NaN, live: true, seq: null, duration, discontinuity, map, lines };
      }),
      announced: [],
      tail: [],
      mediaSeq: 0,
      elapsed: chosen[0].at,
    };
  }

  // Where in the broadcast a live playlist ends: its newest segment has number `seq`, starts at second `at` and lasts
  // `duration`. Null for a playlist with an ad in it, because then the seconds may not be right.
  function livePoint(model) {
    const last = model.segments.at(-1);
    if (!last || last.seq === null || model.source === 'recording' || model.elapsed === null || liveTailStart(model) > 0) return null;
    const total = model.segments.reduce((sum, segment) => sum + segment.duration, 0);
    const duration = total / model.segments.length;
    return { seq: last.seq, at: model.elapsed + total - last.duration, duration, time: last.time, map: last.map, header: model.header };
  }

  return { hasAd, parseRecording, recordingAsLive, livePoint, parseMaster, pickVariant, parseMedia, liveTailStart, createTrack };
}

if (typeof module === 'object') module.exports = { createPlaylistTools };
else (globalThis.__adParryParts ??= {}).createPlaylistTools = createPlaylistTools;
