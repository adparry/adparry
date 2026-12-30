// SPDX-License-Identifier: GPL-3.0-only
// Copyright (C) 2026 Grene98 and AdParry contributors
// Records real ad breaks, so that any version of AdParry can be sent through them later, in seconds: see replay.js.
//   npm run eval:record                about 15 minutes, on a computer that reaches Twitch
// Options: --minutes <number>, --channels <number>, --out <folder>
// It watches channels as AdParry does: two PS4 sessions are read before the player's own. When a break begins, it also opens
// one new session of every kind, and reads all of them every two seconds until the break is over.
// A recording holds no address, no token and no name of a channel. It downloads no video and no ads.
'use strict';
// A one-time probe made from eval/record.js, with more readings. Usage: node record-probe.js <AdParry folder> --out <folder>
const REPO = require('node:path').resolve(process.argv.splice(2, 1)[0]);
const { mkdirSync, readdirSync, readFileSync, writeFileSync } = require('node:fs');
const path = require('node:path');
const { parseArgs } = require('node:util');
const zlib = require('node:zlib');
const { createPlaylistTools } = require(path.join(REPO, 'extension/src/playlist.js'));
const { findChannels, masterUrl, readPlaylist } = require(path.join(REPO, 'eval/live.js'));
const { root } = require(path.join(REPO, 'eval/versions.js'));

const POLL_MS = 2000;
const IDLE_MS = 30_000; // how often the waiting sessions are read between breaks, as in worker-hook.js
const BEFORE_MS = 30_000; // how much is kept from before a break
const AFTER_POLLS = 8; // readings after the last ad has left the player's own playlist
const LONGEST_MS = 8 * 60_000;
const AT_ONCE = 4; // breaks recorded at the same time, to ask Twitch for little
const REST_MS = 80_000; // as in live.js
const WAITING = { platform: 'ps4', playerType: 'site' };
const NEW = [
  WAITING,
  { platform: 'ps5', playerType: 'site' },
  { platform: 'web', playerType: 'embed' },
  { platform: 'web', playerType: 'popout' },
  { platform: 'android', playerType: 'autoplay' },
  { platform: 'web', playerType: 'picture-by-picture' },
  { platform: 'ios', playerType: 'site' },
];
const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));
const tools = createPlaylistTools();
const FIRST = ['metashi12', 'chesscomes', 'ache', 'pesh', 'rakin', 'reventxz', 'amalatv'];
const CLIENT_ID = 'kimne78kx3ncx6brgo4mv6wki5h1ko'; // Twitch's public website id
let OUT = null;
const tell = (channel, what, data) => { mkdirSync(OUT, { recursive: true }); require('node:fs').appendFileSync(path.join(OUT, 'probe.jsonl'), JSON.stringify({ at: Date.now(), channel, what, ...data }) + '\n'); };
async function gql(query, variables) {
  const response = await fetch('https://gql.twitch.tv/gql', { method: 'POST', headers: { 'Client-ID': CLIENT_ID, 'Content-Type': 'text/plain' }, body: JSON.stringify({ query, variables }), signal: AbortSignal.timeout(8000) });
  return (await response.json()).data;
}
// The channel's own recording: { url } or null.
async function openVod(channel, height) {
  const video = (await gql('query($login: String!) { user(login: $login) { stream { archiveVideo { id status } } } }', { login: channel }))?.user?.stream?.archiveVideo;
  tell(channel, 'archive', { status: video?.status ?? null });
  if (!video) return null;
  const token = (await gql('query($id: ID!) { videoPlaybackAccessToken(id: $id, params: {platform: "web", playerBackend: "mediaplayer", playerType: "site"}) { value signature } }', { id: video.id }))?.videoPlaybackAccessToken;
  const url = new URL(`https://usher.ttvnw.net/vod/${video.id}.m3u8`);
  for (const [key, value] of Object.entries({ allow_source: true, supported_codecs: 'av1,h265,h264', player_backend: 'mediaplayer', sig: token.signature, token: token.value })) url.searchParams.set(key, value);
  const master = await fetch(url, { signal: AbortSignal.timeout(8000) });
  const list = master.ok ? tools.parseMaster(await master.text()) : [];
  tell(channel, 'archive list', { status: master.status, variants: list.map(({ id, height: h, codec }) => ({ id, height: h, codec })) });
  const best = list.sort((a, b) => Math.abs(a.height - height) - Math.abs(b.height - height))[0];
  return best ? { url: best.url, codec: best.codec, height: best.height } : null;
}
async function readVod(channel, vod, own) {
  const asked = Date.now();
  const response = await fetch(vod.url, { signal: AbortSignal.timeout(8000) });
  const live = own.lastRaw ?? '';
  const first = Number(/#EXT-X-TWITCH-LIVE-SEQUENCE:(\d+)/.exec(live)?.[1]);
  const near = { liveElapsed: Number(/#EXT-X-TWITCH-ELAPSED-SECS:([\d.]+)/.exec(live)?.[1]), liveTotal: Number(/#EXT-X-TWITCH-TOTAL-SECS:([\d.]+)/.exec(live)?.[1]), liveSequenceFirst: first, liveSequenceLast: readPlaylist(live).at(-1)?.n ?? null, liveReadAt: own.lastAt };
  if (!response.ok) { tell(channel, 'archive reading', { status: response.status, ...near }); return response.status !== 403; }
  const lines = (await response.text()).split(/\r?\n/).filter(Boolean);
  const starts = lines.flatMap((line, i) => (line.startsWith('#EXTINF:') ? [i] : []));
  const total = starts.reduce((sum, i) => sum + Number.parseFloat(lines[i].slice(8)), 0);
  const hide = (line) => (line.startsWith('#') ? line.replace(/URI="[^"]*?(\.\w+)?"/g, 'URI="hidden$1"').replace(/https?:\S+/g, 'hidden') : `hidden${/(?:-(?:un)?muted)?\.\w+$/.exec(line.split('?')[0])?.[0] ?? ''}`);
  const from = starts.length > 6 ? starts.at(-6) : 0;
  const header = lines.slice(0, starts[0] ?? 0).map((line) => hide(line).slice(0, 120));
  const odd = lines.filter((line) => /DATERANGE|stitched|twitch-ad|SCTE|CUE|DISCONTINUITY/i.test(line)).map((line) => line.split(':')[0]);
  tell(channel, 'archive reading', { status: 200, took: Date.now() - asked, codec: vod.codec, height: vod.height, segments: starts.length, total, header, tail: lines.slice(from).map(hide), oddTags: [...new Set(odd)], oddCount: odd.length, ...near });
  return true;
}
const AD = { roll: 'X-TV-TWITCH-AD-ROLL-TYPE', pod: 'X-TV-TWITCH-AD-POD-LENGTH', id: 'X-TV-TWITCH-AD-COMMERCIAL-ID' };
function noteAds(session, text) {
  for (const line of text.split('\n')) if (line.startsWith('#EXT-X-DATERANGE:') && line.includes('stitched-ad')) {
    const one = Object.fromEntries(Object.entries(AD).map(([key, name]) => [key, new RegExp(`[:,]${name}=(?:"([^"]*)"|([^,]*))`).exec(line)?.slice(1).find(Boolean) ?? null]));
    (session.ads ??= new Map()).set(JSON.stringify(one), one);
  }
}

// Keeps only what is listed here. A tag that nobody knows yet keeps its name, not its value.
const PLAIN = /^#(?:EXTM3U|EXT-X-(?:VERSION|TARGETDURATION|MEDIA-SEQUENCE|DISCONTINUITY|DISCONTINUITY-SEQUENCE|PROGRAM-DATE-TIME|TWITCH-LIVE-SEQUENCE|TWITCH-ELAPSED-SECS|TWITCH-TOTAL-SECS|ENDLIST))(?::[\w.:+-]*)?$/;
const RANGE = ['CLASS', 'START-DATE', 'DURATION', 'X-TV-TWITCH-AD-ROLL-TYPE', 'X-TV-TWITCH-AD-POD-LENGTH', 'X-TV-TWITCH-AD-POD-POSITION', 'X-TV-TWITCH-AD-POD-FILLED-DURATION'];
const HOST = 'https://recorded.example';
function clean(text) {
  let live = false;
  const out = [];
  for (const line of text.split(/\r?\n/)) {
    if (!line) continue;
    if (!line.startsWith('#')) out.push(`${HOST}/${live ? 'live' : 'ad'}.ts`);
    else if (line.startsWith('#EXTINF:')) {
      const [, seconds, title] = /^#EXTINF:([\d.]+),?(.*)$/.exec(line) ?? [null, '2.000', ''];
      live = title.trim() === 'live';
      out.push(`#EXTINF:${seconds},${live ? 'live' : 'ad'}`);
    } else if (line.startsWith('#EXT-X-TWITCH-PREFETCH:')) out.push(`#EXT-X-TWITCH-PREFETCH:${HOST}/next.ts`);
    else if (line.startsWith('#EXT-X-MAP:')) out.push(`#EXT-X-MAP:URI="${HOST}/init.mp4"`);
    else if (line.startsWith('#EXT-X-DATERANGE:')) {
      const pairs = [...line.slice(17).matchAll(/([A-Z0-9-]+)=("[^"]*"|[^,]*)/g)].map(([, key, value]) => {
        if (key === 'X-TV-TWITCH-STREAM-SOURCE') return `${key}=${value === '"live"' ? value : '"ad"'}`;
        return RANGE.includes(key) && /^"?[\w.:+-]*"?$/.test(value) ? `${key}=${value}` : null;
      });
      out.push(`#EXT-X-DATERANGE:${pairs.filter(Boolean).join(',')}`);
    } else out.push(PLAIN.test(line) ? line : line.split(':')[0].slice(0, 60));
  }
  return `${out.join('\n')}\n`;
}

const isInAd = (text) => readPlaylist(text).at(-1)?.live === false;
const listsAd = (text) => readPlaylist(text).some(({ live }) => !live);

// A session: { platform, playerType, role: 'own' | 'waiting' | 'new', variant, readings: [[ms, text]] }
async function open(login, kind, role, wanted) {
  const response = await fetch(await masterUrl(login, kind), { signal: AbortSignal.timeout(8000) });
  const variants = response.ok ? tools.parseMaster(await response.text()) : [];
  const variant = wanted ? tools.pickVariant(variants, wanted) : variants[0];
  if (!variant) throw new Error('no such stream');
  const { url, ...rest } = variant;
  return { ...kind, role, url, variant: rest, readings: [] };
}

async function read(session) {
  try {
    const response = await fetch(session.url, { signal: AbortSignal.timeout(4000) });
    if (response.ok) {
      const text = await response.text();
      [session.lastRaw, session.lastAt] = [text, Date.now()];
      noteAds(session, text);
      session.readings.push([Date.now(), clean(text)]);
    }
  } catch {} // a gap: replay.js knows how long a reading may stand in for the next one
}

// Watches a channel until `until`, and hands every break to `save`. With `onlyStart`, only an ad at the start of the stream.
async function watch(login, { until, onlyStart = false, busy, save }) {
  const own = await open(login, { platform: 'web', playerType: 'site' }, 'own');
  const waiting = await Promise.all([1, 2].map(() => open(login, WAITING, 'waiting', own.variant)));
  const [used, idle] = onlyStart ? [] : await Promise.all(['used', 'idle'].map((role) => open(login, WAITING, role, own.variant)));
  const spare = [used, idle].filter(Boolean);
  const vod = onlyStart ? null : await openVod(login, own.variant.height).catch((error) => (tell(login, 'archive failed', { error: String(error.message).replace(/\S*:\/\/\S*/g, 'an address') }), null));
  let vodAt = 0;
  let vodOk = Boolean(vod);
  await Promise.all([...waiting, ...spare].map(read)); // before the player's own: that is what keeps them free of its ads
  let extra = [];
  let recording = null; // { kind, began, after }
  let idleAt = Date.now();
  let wasInAd = false; // a break that is running already is of no use: how it began is what matters
  const opened = Date.now();
  for (let i = 0; Date.now() < until || recording; i++) {
    const all = recording || Date.now() - idleAt >= IDLE_MS;
    if (all) idleAt = Date.now();
    const idleNow = idle && recording && Date.now() - recording.began >= 40_000;
    await Promise.all([own, ...(used ? [used] : []), ...(idleNow ? [idle] : []), ...(all ? [...waiting, ...extra] : [])].map(read));
    if (vodOk && Date.now() - vodAt >= (recording ? 4000 : 10_000)) {
      vodAt = Date.now();
      readVod(login, vod, own).then((ok) => (vodOk &&= ok), () => {});
    }
    const text = own.readings.at(-1)?.[1];
    if (!text) throw new Error('nothing to read');
    if (Date.now() - own.readings.at(-1)[0] > 20_000) throw new Error('the stream has ended');
    const now = Date.now();
    const begins = isInAd(text) && !wasInAd;
    wasInAd = isInAd(text);
    if (!recording && begins && (i === 0 || now - opened > BEFORE_MS)) {
      if (busy.size < AT_ONCE) {
        busy.add(login);
        for (const one of [own, ...waiting, ...spare]) one.ads = null;
        noteAds(own, own.lastRaw);
        tell(login, 'break begins', { kind: i === 0 ? 'start' : 'middle' });
        const lines = own.lastRaw.split(/\r?\n/);
        const liveAt = lines.findLastIndex((line) => /^#EXTINF:[\d.]+,live/.test(line));
        const segment = liveAt < 0 ? null : lines.slice(liveAt).find((line) => line && !line.startsWith('#'));
        const picked = Date.now();
        if (segment) for (const after of [90, 230]) setTimeout(async () => {
          const response = await fetch(segment, { headers: { Range: 'bytes=0-0' }, signal: AbortSignal.timeout(8000) }).catch(() => null);
          response?.body?.cancel();
          tell(login, 'old segment', { secondsAfterPick: Math.round((Date.now() - picked) / 1000), status: response?.status ?? 'no answer' });
        }, after * 1000);
        recording = { kind: i === 0 ? 'start' : 'middle', began: now, after: 0 };
        const made = await Promise.all([...waiting.map(read), ...NEW.map((kind) => open(login, kind, 'new', own.variant).catch(() => null))]);
        extra = made.filter(Boolean);
        await Promise.all(extra.map(read));
      }
    } else if (recording) {
      recording.after = listsAd(text) ? 0 : recording.after + 1;
      if (recording.after >= AFTER_POLLS || now - recording.began > LONGEST_MS) {
        busy.delete(login);
        const file = save({ kind: recording.kind, sessions: [own, ...waiting, ...spare, ...extra] });
        const ids = (session) => [...(session.ads?.values() ?? [])].map(({ id }) => id);
        tell(login, 'break over', {
          file, began: recording.began,
          kind: recording.kind,
          sessions: [own, ...waiting, ...spare, ...extra].map((one) => ({
            session: `${one.role} ${one.platform} ${one.playerType}`,
            ads: [...(one.ads?.values() ?? [])].map(({ roll, pod }) => ({ roll, pod })),
            sameCommercialsAsOwn: ids(one).length ? ids(one).every((id) => id !== null && ids(own).includes(id)) : null,
            changes: one.readings.reduce((list, [at, text]) => (list.at(-1)?.inAd === isInAd(text) ? list : [...list, { at, inAd: isInAd(text), liveAtEnd: readPlaylist(text).length - 1 - readPlaylist(text).findLastIndex(({ live }) => !live) }]), []),
          })),
        });
        if (idle) idle.readings = idle.readings.slice(-1);
        for (const session of [own, ...waiting, ...(used ? [used] : [])]) session.readings = session.readings.slice(-1);
        [recording, extra] = [null, []];
      }
    }
    if (onlyStart && !recording) return;
    if (!recording) for (const { readings } of [own, ...waiting, ...(used ? [used] : [])]) while (readings.length > 1 && readings[1][0] < now - BEFORE_MS) readings.shift();
    await sleep(Math.max(0, opened + (i + 1) * POLL_MS - Date.now()));
  }
}

function pack({ kind, sessions }) {
  const zero = sessions[0].readings[0][0];
  const kept = sessions.map(({ platform, playerType, role, variant, readings }) => ({ platform, playerType, role, variant, readings: readings.map(([at, text]) => [at - zero, text]) }));
  return { kind, day: new Date(zero).toISOString().slice(0, 10), sessions: kept };
}

function saveRecording(folder, recording) {
  mkdirSync(folder, { recursive: true });
  const body = JSON.stringify(recording);
  const name = `${recording.day}-${recording.kind}-${require('node:crypto').createHash('sha256').update(body).digest('hex').slice(0, 8)}.json.br`;
  const params = { [zlib.constants.BROTLI_PARAM_QUALITY]: 9, [zlib.constants.BROTLI_PARAM_LGWIN]: 24 };
  writeFileSync(path.join(folder, name), zlib.brotliCompressSync(body, { params }));
  return name;
}

function loadRecordings(folders) {
  return folders.flatMap((folder) => {
    let names = [];
    try {
      names = readdirSync(folder).filter((name) => name.endsWith('.json.br')).sort();
    } catch {} // no such folder
    return names.map((name) => ({ name: name.replace('.json.br', ''), ...JSON.parse(zlib.brotliDecompressSync(readFileSync(path.join(folder, name)))) }));
  });
}

async function record({ minutes, channels, out, log }) {
  OUT = out;
  const until = Date.now() + minutes * 60_000;
  const { withAds, without } = await findChannels();
  log(`${withAds.length} of ${withAds.length + without.length} channels start with an ad now`);
  const counts = { start: 0, middle: 0 };
  const busy = new Set(); // in the middle of a stream
  const save = (recording) => {
    counts[recording.kind] += 1;
    const name = saveRecording(out, pack(recording));
    log(`${new Date().toISOString().slice(11, 19)} ${name}: ${counts.start} at the start of a stream and ${counts.middle} in the middle so far`);
    return name;
  };
  const quietly = (login, options) => watch(login, { save, ...options }).catch((error) => log(`a channel was left: ${String(error?.message ?? error).replace(/\S*:\/\/\S*/g, 'an address').slice(0, 60)}`)).finally(() => options.busy.delete(login));
  const chosen = [...FIRST, ...without.filter((login) => !FIRST.includes(login))].slice(0, channels);
  const middle = chosen.map(async (login, i) => {
    await sleep(i * 700);
    return quietly(login, { until, busy });
  });
  // Two at a time, each channel once.
  const queue = [...withAds];
  const start = [1, 2].map(async (seat) => {
    await sleep(REST_MS + seat * 1000);
    while (queue.length && Date.now() < until - 60_000) await quietly(queue.shift(), { until, onlyStart: true, busy: new Set() });
  });
  // AdParry itself on the same channels, to compare what really happened with what a replay says.
  const real = chosen.map(async (login, i) => {
    await sleep(2000 + i * 700);
    const { breaks, adPlayed, skipped, stalled, broken, failed, notes } = await require(path.join(REPO, 'eval/live.js')).visit(REPO, { channel: login, middle: true, watch: minutes * 60_000 - 20_000 });
    tell(login, 'AdParry itself', { breaks, adPlayed, skipped, stalled, broken, failed: failed && String(failed).slice(0, 80), notes });
  });
  await Promise.all([...middle, ...start, ...real]);
  return counts;
}

module.exports = { record, clean, pack, saveRecording, loadRecordings, isInAd };

if (require.main === module) {
  const option = { type: 'string' };
  const { values } = parseArgs({ options: { minutes: option, channels: option, out: option } });
  const out = values.out ?? path.join(root, 'dist', 'recordings');
  record({ minutes: Number(values.minutes ?? 15), channels: Number(values.channels ?? 20), out, log: console.log }).then(({ start, middle }) => {
    console.log(`\nRecorded ${start} breaks at the start of a stream and ${middle} in the middle, in ${out}`);
    process.exitCode = start + middle ? 0 : 2;
  });
}
