// SPDX-License-Identifier: GPL-3.0-only
// Copyright (C) 2026 Grene98 and AdParry contributors
// Imitates Twitch's playlists as recorded on 13 Dec 2026: one broadcast, any number of sessions, stitched ads.
const SEGMENT = 2; // seconds
const WINDOW = 15;
const host = 'https://edge.playlist.ttvnw.net';

const VARIANTS = [
  ['1080p60', '1920x1080', 'avc1.4D401F,mp4a.40.2'],
  ['720p60', '1280x720', 'avc1.4D401F,mp4a.40.2'],
  ['360p30', '640x360', 'avc1.4D401F,mp4a.40.2'],
  ['audio_only', null, 'mp4a.40.2'],
];

function master(session, variants = VARIANTS) {
  const lines = ['#EXTM3U', '#EXT-X-SESSION-DATA:DATA-ID="SERVER-TIME",VALUE="1797117281.66"'];
  for (const [id, resolution, codecs] of variants) {
    const size = resolution ? `RESOLUTION=${resolution},` : '';
    lines.push(`#EXT-X-STREAM-INF:BANDWIDTH=1,${size}CODECS="${codecs}",STABLE-VARIANT-ID="${id}"`, `${host}/${session}/${id}.m3u8`);
  }
  return lines.join('\n');
}

// A session's timeline: ads take the place of live segments. `ads` is a list of [from, to) broadcast numbers.
// A session that starts in an ad counts from 0, any other from the broadcast's number, as Twitch does.
function media({ session = 'own', id = '1080p60', head, joined, ads = [], fmp4 = false, prefetch = true }) {
  const isAd = (n) => ads.some(([from, to]) => n >= from && n < to);
  const base = isAd(joined) ? joined : 0;
  let first = Math.max(isAd(joined) ? joined : joined - WINDOW, head - WINDOW + 1);
  // Recorded behaviour: an ad is kept in the window, with the live segments after it, until WINDOW live ones follow.
  const lastAd = ads.filter(([from, to]) => from <= head && head - to + 1 < WINDOW).map(([from]) => from);
  if (lastAd.length) first = Math.min(first, Math.max(lastAd[0], joined - WINDOW));
  const out = ['#EXTM3U', '#EXT-X-VERSION:3', '#EXT-X-TARGETDURATION:6', `#EXT-X-MEDIA-SEQUENCE:${first - base}`];
  if (!isAd(first)) out.push(`#EXT-X-TWITCH-LIVE-SEQUENCE:${first}`);
  out.push(`#EXT-X-TWITCH-ELAPSED-SECS:${(first * SEGMENT).toFixed(3)}`, `#EXT-X-TWITCH-TOTAL-SECS:${((head + 1) * SEGMENT).toFixed(3)}`);
  out.push('#EXT-X-DATERANGE:ID="playlist-session-1",CLASS="twitch-session",START-DATE="2026-12-12T23:14:41.913Z"');
  const map = (kind) => `#EXT-X-MAP:URI="https://cdn.example/${kind}/init.mp4"`;
  const extension = fmp4 ? 'mp4' : 'ts';
  if (fmp4 && !isAd(first)) out.push(map(`live-${id}`));
  for (let n = first; n <= head + (prefetch ? 2 : 0); n++) {
    const ad = isAd(n);
    if (n > head && isAd(head) && ad) break; // recorded: no announcements in the middle of an ad
    const changed = n > first ? isAd(n - 1) !== ad : ad;
    if (changed) {
      if (ad) out.push(`#EXT-X-DATERANGE:ID="stitched-ad-${n}",CLASS="twitch-stitched-ad",START-DATE="2026-12-12T23:14:35.514Z",DURATION=30.235`);
      if (ad) out.push(`#EXT-X-DATERANGE:ID="source-${n}",CLASS="twitch-stream-source",START-DATE="2026-12-12T23:14:35.514Z",X-TV-TWITCH-STREAM-SOURCE="Amazon|1"`);
      out.push('#EXT-X-DISCONTINUITY');
      if (!ad) out.push(`#EXT-X-TWITCH-LIVE-SEQUENCE:${n}`);
      if (fmp4) out.push(map(ad ? 'ad' : `live-${id}`));
    }
    const url = `https://cdn.example/${session}/${ad ? 'ad' : 'live'}-${id}-${n}.${extension}`;
    if (n > head) {
      out.push(`#EXT-X-TWITCH-PREFETCH:${url}`);
      continue;
    }
    out.push(`#EXT-X-PROGRAM-DATE-TIME:${new Date(1.797e12 + n * SEGMENT * 1000).toISOString()}`);
    out.push(`#EXTINF:2.000,${ad ? 'Amazon|1234567890' : 'live'}`);
    out.push(url);
  }
  return out.join('\n') + '\n';
}

// The recording that Twitch makes of a stream while it is live: everything from the start, in pieces of 10 seconds, without
// ads. `behind` is how many seconds its end is behind the live stream.
const PIECE = 5; // live segments in one piece
function recording({ id = '1080p60', head, behind = 4, fmp4 = false }) {
  const pieces = Math.floor(((head + 1) * SEGMENT - behind) / (PIECE * SEGMENT));
  const out = ['#EXTM3U', '#EXT-X-VERSION:6', '#EXT-X-TARGETDURATION:10', '#EXT-X-PLAYLIST-TYPE:EVENT', '#EXT-X-MEDIA-SEQUENCE:0'];
  out.push('#EXT-X-TWITCH-ELAPSED-SECS:0.000', `#EXT-X-TWITCH-TOTAL-SECS:${(pieces * PIECE * SEGMENT).toFixed(3)}`);
  if (fmp4) out.push('#EXT-X-MAP:URI="init-0.mp4"');
  for (let i = 0; i < pieces; i++) out.push('#EXTINF:10.000,', `recording-${id}-${i}.${fmp4 ? 'mp4' : 'ts'}`);
  return out.join('\n') + '\n';
}

module.exports = { master, media, recording, VARIANTS, host, PIECE };
