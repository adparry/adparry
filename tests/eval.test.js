// SPDX-License-Identifier: GPL-3.0-only
// Copyright (C) 2026 Grene98 and AdParry contributors
// The eval decides what may be released, so it has to notice a version that is worse.
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { addRun } = require('../eval/runs.js');
const { judge, judgeQuick } = require('../eval/verdict.js');
const { simulate } = require('../eval/simulated.js');
const { createViewer, readPlaylist } = require('../eval/live.js');
const { clean, loadRecordings, pack, saveRecording } = require('../eval/record.js');
const { replay, replayAll } = require('../eval/replay.js');
const { media } = require('./fake-twitch.js');

const ROOT = path.join(__dirname, '..');
const visits = (count, shown, extra = {}) =>
  Array.from({ length: count }, (_, i) => ({ channel: `channel${i}`, byClick: i % 2 === 0, adOffered: 30, adPlayed: i < shown ? 10 : 0, skipped: 0, stalled: 0, start: 100, requests: 6, ready: 2, broken: null, ...extra }));

test('more ads, holes, a frozen player and a slower start are each worse, and too few ads say nothing', () => {
  assert.equal(judge(visits(80, 4), visits(80, 4)).result, 'ok');
  assert.equal(judge(visits(80, 4), visits(80, 20)).result, 'worse');
  assert.equal(judge(visits(80, 4), visits(80, 4, { skipped: 6 })).result, 'worse');
  assert.equal(judge(visits(80, 4), visits(80, 4, { stalled: 3 })).result, 'worse');
  assert.equal(judge(visits(80, 4), visits(80, 4, { broken: 'sequence went back' })).result, 'worse');
  assert.equal(judge(visits(80, 4), visits(80, 4, { start: 400 })).result, 'worse');
  assert.equal(judge(visits(80, 4), visits(80, 4, { ready: 0 })).result, 'worse');
  assert.equal(judge(visits(8, 0), visits(8, 0)).result, 'unsure');
  assert.equal(judge(visits(80, 0, { adOffered: 0 }), visits(80, 0, { adOffered: 0 })).result, 'unsure', 'no ads at all');
});

test('live, ads in the middle of a stream count too, and so does a check that ads are seen at all', () => {
  const [seen, unseen] = [visits(5, 5), visits(5, 0)];
  const middle = (shown) => [...visits(80, 4), ...visits(40, shown, { middle: true })];
  assert.equal(judge(middle(10), middle(10), { isLive: true, control: seen }).result, 'ok');
  assert.equal(judge(middle(10), middle(10), { isLive: true, control: unseen }).result, 'unsure');
  assert.equal(judge(middle(2), middle(20), { isLive: true, control: seen }).result, 'worse');
  assert.equal(judge(visits(80, 4), visits(80, 4), { isLive: true, control: seen }).result, 'unsure', 'none in the middle');
});

// The files of this folder with one thing changed, as another version.
function changed(t, before, after) {
  const folder = fs.mkdtempSync(path.join(os.tmpdir(), 'adparry-eval-'));
  t.after(() => fs.rmSync(folder, { recursive: true }));
  fs.cpSync(path.join(ROOT, 'extension/src'), path.join(folder, 'extension/src'), { recursive: true });
  const file = path.join(folder, 'extension/src/worker-hook.js');
  const source = fs.readFileSync(file, 'utf8');
  assert.ok(source.includes(before), 'the line that this test breaks is gone');
  fs.writeFileSync(file, source.replace(before, after));
  return folder;
}

async function compare(t, before, after, count = 80) {
  const folder = changed(t, before, after);
  const [old, now] = [[], []];
  for (let number = 1; number <= count; number++) {
    old.push(await simulate(ROOT, number));
    now.push(await simulate(folder, number));
  }
  return judge(old, now, { inPairs: true });
}

test('the simulation notices that the waiting sessions are read too late', async (t) => {
  assert.equal((await compare(t, 'await firstRead;', '')).result, 'worse');
});

test('the simulation notices that the player is given an ad with the live stream behind it', async (t) => {
  assert.equal((await compare(t, 'const RETURN_SEGMENTS = 6;', 'const RETURN_SEGMENTS = 0;')).result, 'worse');
});

test('the simulation notices a slower start, and says the same twice', async (t) => {
  const slower = await compare(t, 'const response = await fetch(input, init);', 'if (channel) await atMost(500, new Promise(() => {}));\n    const response = await fetch(input, init);');
  assert.equal(slower.result, 'worse');
  assert.ok(slower.reasons.every((reason) => reason.startsWith('the stream starts')), slower.reasons.join('\n'));
  assert.deepEqual(await simulate(ROOT, 7), await simulate(ROOT, 7));
});

test('the player of the live eval counts ads, holes and pauses', () => {
  const playlist = (options) => readPlaylist(media({ joined: 4900, prefetch: false, ...options }));
  const viewer = createViewer();
  for (let i = 0; i < 20; i++) viewer.watch(playlist({ head: 5000 + i, ads: [[5005, 5010]] }), i * 2);
  assert.deepEqual(viewer.result, { adPlayed: 10, skipped: 0, repeated: 0, recorded: 0, stalled: 0, broken: null, hole: null });
  viewer.watch(playlist({ head: 5019, ads: [[5005, 5010]] }), 60);
  assert.equal(viewer.result.stalled, 16, 'nothing new for 22 seconds, with 6 in hand');
  viewer.watch(readPlaylist(media({ joined: 4900, head: 4990 })), 61);
  assert.match(viewer.result.broken, /went back/);
});

test("the player of the live eval goes by the broadcast's own numbers, not by the times", () => {
  const segments = (first, shift = 0) => Array.from({ length: 6 }, (_, i) => ({ number: first + i, n: 700 + first + i, at: (first + i) * 2 + shift, duration: 2, live: true }));
  const viewer = createViewer();
  viewer.watch(segments(0), 0);
  viewer.watch(segments(2, -1.765), 4); // recorded: another session's clock
  assert.deepEqual(viewer.result, { adPlayed: 0, skipped: 0, repeated: 0, recorded: 0, stalled: 0, broken: null, hole: null });
  viewer.watch(segments(4).map((one) => ({ ...one, n: one.n + (one.number > 7 ? 3 : 0) })), 8);
  assert.equal(viewer.result.skipped, 6);
  viewer.watch(segments(5).map((one) => ({ ...one, n: one.n + 50 })), 10);
  assert.match(viewer.result.broken, /used twice/);
});

test('the player of the live eval counts what the recording shows twice, and a part that is missing after it', () => {
  const live = (from) => [0, 1, 2].map((i) => ({ number: from + i, n: 700 + from + i, at: (from + i) * 2, duration: 2, live: true }));
  const recorded = (number, at) => ({ number, n: null, at, duration: 10, live: true, recorded: true });
  const viewer = createViewer();
  viewer.watch(live(0), 0); // up to second 6
  viewer.watch([recorded(3, -8), recorded(4, 2)], 4); // up to second 12
  assert.deepEqual([viewer.result.repeated, viewer.result.recorded, viewer.result.skipped], [14, 20, 0]);
  viewer.watch(live(5).map((one) => ({ ...one, at: one.at + 10 })), 14); // from second 20
  assert.equal(viewer.result.skipped, 8);
});

test('the player of the live eval counts no ad twice, and goes by the time when a broadcast starts again', () => {
  const at = (number) => ({ number, n: number < 4 ? null : 9000 + number, at: number * 2, duration: 2, live: number >= 4 });
  const viewer = createViewer();
  viewer.watch([0, 1, 2, 3].map(at), 0);
  assert.equal(viewer.result.adPlayed, 8);
  viewer.startCounting();
  viewer.watch([2, 3, 4, 5].map(at), 4); // two ads are still listed
  assert.equal(viewer.result.adPlayed, 0);
  viewer.watch([4, 5, 6, 7].map(at).map((one) => (one.number > 5 ? { ...one, n: one.number - 6 } : one)), 8);
  assert.deepEqual(viewer.result, { adPlayed: 0, skipped: 0, repeated: 0, recorded: 0, stalled: 0, broken: null, hole: null });
});

test('live runs of the same code are judged together, and channel by channel within each run', (t) => {
  const folder = fs.mkdtempSync(path.join(os.tmpdir(), 'adparry-runs-'));
  t.after(() => fs.rmSync(folder, { recursive: true }));
  const visit = (channel, adPlayed) => ({ channel, middle: true, byClick: true, adOffered: 30, adPlayed, skipped: 0, stalled: 0, ready: 2, start: 100, requests: 9, broken: null });
  const channels = Array.from({ length: 12 }, (_, i) => `channel${i}`);
  // On the first day every version shows the ads, on the second none does.
  const day = (at, seconds, key = 'same') => ({ key, at, visits: { old: [...visits(80, 4), ...channels.map((c) => visit(c, seconds))], new: [...visits(80, 4), ...channels.map((c) => visit(c, seconds))], failed: [], control: [visit('x', 30)] } });
  const judged = (all) => judge(all.old, all.new, { isLive: true, control: all.control });
  addRun(folder, day('2026-12-21T10:00:00Z', 30, 'other'));
  const first = addRun(folder, day('2026-12-22T10:00:00Z', 30));
  assert.equal(first.runs, 1);
  assert.deepEqual(judged(first).reasons.map((reason) => /middle of a stream/.test(reason)), [true]); // only too few of those
  const both = addRun(folder, day('2026-12-23T10:00:00Z', 0));
  assert.equal(both.runs, 2);
  assert.equal(judged(both).result, 'ok');
  // A bad run cannot be undone by a good one of the same code.
  const bad = day('2026-12-24T10:00:00Z', 0);
  bad.visits.new = [...visits(80, 4), ...channels.map((c) => visit(c, 30))];
  assert.equal(judged(addRun(folder, bad)).result, 'worse');
});

// Visit 5409 on a slow network: in 1.2.4, a waiting session that had just been removed was taken for one that is open, and the
// player got its playlist with the ad in it.
test('a waiting session that is gone is opened again, and never leaves a playlist unchanged', async (t) => {
  const warn = t.mock.method(console, 'warn', () => {});
  await simulate(ROOT, 5409);
  assert.equal(warn.mock.callCount(), 0, String(warn.mock.calls[0]?.arguments[1]));
});

test('in the middle of a stream every break counts, and is compared with the same one of the other version', () => {
  const long = (channel, shown) => ({ ...visits(1, 0)[0], channel, middle: true, breaks: [0, 1, 2].map((i) => ({ at: i * 600_000, adOffered: 30, adPlayed: i < shown ? 10 : 0 })) });
  const seen = visits(5, 5);
  const all = (shown) => [...visits(80, 0), ...Array.from({ length: 7 }, (_, i) => long(`long${i}`, shown))];
  const { result, table } = judge(all(0), all(0), { isLive: true, control: seen });
  assert.equal(result, 'ok', '21 breaks on 7 channels');
  assert.equal(table.find((row) => row[''].startsWith('the same in the middle')).new, '0 of 21 (0%)');
  assert.equal(judge(all(0), all(2), { isLive: true, control: seen }).result, 'worse');
});

test('the check of one minute notices ads, and does not pass without enough of them', () => {
  const control = visits(5, 5);
  assert.equal(judgeQuick(visits(20, 0), control).result, 'ok');
  assert.equal(judgeQuick(visits(20, 1), control).result, 'unsure');
  assert.equal(judgeQuick(visits(20, 5), control).result, 'worse');
  assert.equal(judgeQuick(visits(20, 0, { broken: 'sequence went back' }), control).result, 'worse');
  assert.equal(judgeQuick(visits(20, 0, { ready: 1 }), control).result, 'worse');
  assert.equal(judgeQuick(visits(20, 0), visits(5, 0)).result, 'unsure');
  assert.equal(judgeQuick(visits(5, 0), control).result, 'unsure');
});

// A recording of a break as record.js makes it. `ads` says from which to which reading each role has the ad.
function recorded({ kind = 'middle', ads = {} } = {}) {
  const breakAt = kind === 'middle' ? 15 : 0;
  const session = (platform, playerType, role) => {
    const [from, to] = ads[role] ?? [breakAt, breakAt + 15];
    const joined = role === 'new' ? 5000 + breakAt : 4900;
    const readings = [];
    for (let i = role === 'waiting' ? -1 : role === 'new' ? breakAt : 0; i < 60; i++) {
      readings.push([i * 2000, clean(media({ session: 'secret', head: 5000 + i, joined, ads: to > from ? [[5000 + from, 5000 + to]] : [] }))]);
    }
    return { platform, playerType, role, variant: { id: '1080p60', height: 1080, codec: 'h264' }, readings };
  };
  const others = [['ps4', 'site'], ['ps5', 'site'], ['web', 'embed'], ['web', 'popout'], ['android', 'autoplay']];
  return pack({ kind, sessions: [session('web', 'site', 'own'), session('ps4', 'site', 'waiting'), session('ps4', 'site', 'waiting'), ...others.map(([platform, type]) => session(platform, type, 'new'))] });
}

test('a recorded break is replayed: free waiting sessions block it, and one that reaches every session is shown', async () => {
  for (const kind of ['start', 'middle']) {
    const free = recorded({ kind, ads: { waiting: [0, 0] } });
    const blocked = await replay(ROOT, free);
    assert.deepEqual([blocked.adOffered, blocked.adPlayed, blocked.skipped, blocked.unknown, blocked.broken, blocked.ready], [30, 0, 0, null, null, 2], kind);
    assert.equal((await replay('off', free)).adPlayed, 30, kind);
    assert.deepEqual(await replay(ROOT, free), blocked, 'the same twice');
  }
  const everywhere = await replay(ROOT, recorded());
  assert.ok(everywhere.adPlayed > 0);
  assert.match(everywhere.unknown, /own recording/, 'what was not recorded must not count');
});

test('a replay does not guess: a session that was not recorded is told, and not counted', async (t) => {
  const free = recorded({ ads: { waiting: [0, 0] } });
  free.sessions = free.sessions.filter(({ role }) => role !== 'waiting');
  assert.match((await replay(ROOT, free)).unknown, /ps4 site session/);
  const folder = changed(t, "{ name: 'ps4', playerType: 'site', platform: 'ps4' }", "{ name: 'tv', playerType: 'site', platform: 'tv' }");
  const { old, unknown } = await replayAll(ROOT, folder, [recorded({ ads: { waiting: [0, 0] } })]);
  assert.deepEqual([old.length, unknown.length], [0, 1]);
});

test('a replay notices a version that is worse', async (t) => {
  const list = Array.from({ length: 20 }, (_, i) => ({ name: `break ${i}`, ...recorded({ kind: i % 2 ? 'start' : 'middle', ads: { waiting: [0, 0] } }) }));
  const result = async (folder) => {
    const visits = await replayAll(ROOT, folder, [...list, ...list.map((one) => ({ ...one, name: `${one.name} again` }))]);
    return judge(visits.old, visits.new, { inPairs: true, isLive: true, control: visits.control }).result;
  };
  assert.equal(await result(ROOT), 'ok');
  assert.equal(await result(changed(t, 'await firstRead;', '')), 'worse');
  assert.equal(await result(changed(t, 'const inAd = tailStart > 0 && !liveAgain;', 'const inAd = false;')), 'worse');
});

test('a recording keeps no address, token or name', (t) => {
  const text = media({ session: 'secret', head: 5010, joined: 4900, ads: [[5000, 5005]], fmp4: true }) + '#EXT-X-NEW-TAG:secret=1\n#EXT-X-DATERANGE:ID="secret",CLASS="twitch-ad-quartile",X-TV-TWITCH-AD-URL="https://secret",DURATION=2.0\n';
  const cleaned = clean(text);
  assert.doesNotMatch(cleaned, /secret|cdn\.example|Amazon|\bID=/);
  const shape = (one) => readPlaylist(one).map(({ number, at, duration, live, n }) => ({ number, at, duration, live, n }));
  assert.deepEqual(shape(cleaned), shape(text));
  const folder = fs.mkdtempSync(path.join(os.tmpdir(), 'adparry-recordings-'));
  t.after(() => fs.rmSync(folder, { recursive: true }));
  const name = saveRecording(folder, recorded());
  assert.deepEqual(loadRecordings([folder, path.join(folder, 'none')]), [{ name: name.replace('.json.br', ''), ...recorded() }]);
});
