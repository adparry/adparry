// SPDX-License-Identifier: GPL-3.0-only
// Copyright (C) 2026 Grene98 and AdParry contributors
const test = require('node:test');
const { describe } = test;
const assert = require('node:assert/strict');
const { createPlaylistTools } = require('../extension/src/playlist.js');
const { createWorkerHook } = require('../extension/src/worker-hook.js');
const { master, media, recording, VARIANTS, host, PIECE } = require('./fake-twitch.js');
const { createViewer } = require('./viewer.js');

const MASTER = 'https://usher.ttvnw.net/api/v2/channel/hls/somechannel.m3u8?sig=mine&token=mine&supported_codecs=h264&parent_domains=x';

// Twitch with one viewer. `ads` are the viewer's own ads, `backupAds` what each backup platform gets, or one session of it:
// they are numbered, so `ps4-1` is the first PS4 session that was opened. With `freshAds`, every
// backup session starts with an ad of that many segments, counted from the first time its playlist is read. With
// `joinsBreak`, a backup session gets the viewer's ads unless it was read before the viewer's own session was. One that was
// read in time still gets its `backupAds`.
// `before` is the outcome of an earlier visit: the page was loaded again, and Twitch still remembers that visit.
async function watch({ ads = [], backupAds = {}, freshAds = 0, joinsBreak = false, from = 5000, polls = 60, fmp4 = false, down = () => false, slow = () => false, expired = () => false, at = {}, ownVariants, quality = () => '1080p60', enabled = true, page, before, master: masterUrl = MASTER, noteFails = false, recorded = null, holdAds = false, step = () => 1 }) {
  // `page` stands in for the page's side of a quality change: the viewer watches `page.quality`.
  // With `page.auto` it starts at 360p and goes to 1440p at once, or as high as `page.ceiling`. As recorded, Auto only
  // looks at its ceiling between two requests: one that is not answered keeps it waiting.
  const state = { head: from, clock: before?.clock ?? 0, blocked: 0, notes: [], requests: [], moves: [], hows: [], firstRead: { ...before?.firstRead }, ownRead: Boolean(before), saved: before?.saved ?? [], opened: { ...before?.opened } };
  let moved = () => {};
  const setQuality = ({ master: url, id, how }) => {
    assert.equal(url, masterUrl);
    state.moves.push(id);
    state.hows.push(how);
    if (!page || page.ignores) return;
    if (page.auto && how !== 'now') {
      if (!page.ignoresCeiling || id === null) page.ceiling = id;
      return;
    }
    if (how === 'limit') return;
    if (page.auto) page.ceiling = id;
    page.quality = id ?? page.wish;
    moved();
  };
  if (page) page.quality = page.wish;
  const fetch = async (input, init = {}) => {
    const url = String(input);
    state.requests.push({ url, init });
    if (down(url, state)) throw new TypeError('network down');
    if (slow(url, { init })) return new Promise((_, reject) => setTimeout(reject, 3000, new Error('timed out')));
    if (expired(url, state)) return new Response('gone', { status: 404 });
    if (url.startsWith('https://gql.twitch.tv/')) {
      const { query, variables } = JSON.parse(init.body);
      // `recorded` is the recording of the channel: { behind, status, fmp4 }, each of which can be left out.
      if (query.includes('archiveVideo')) return Response.json({ data: { user: { stream: { archiveVideo: recorded && { id: '77', status: recorded.status ?? 'RECORDING' } } } } });
      if (variables.isVod) return Response.json({ data: { videoPlaybackAccessToken: { value: 'recording', signature: 's' } } });
      const platform = variables.platform === 'web' ? variables.playerType : variables.platform;
      state.opened[platform] = (state.opened[platform] ?? 0) + 1;
      const name = `${platform}-${state.opened[platform]}`;
      return Response.json({ data: { streamPlaybackAccessToken: { value: name, signature: 's' } } });
    }
    if (url.startsWith('https://usher.')) {
      const token = new URL(url).searchParams.get('token');
      if (token === 'recording' && recorded.answer) return new Response('', { status: recorded.answer });
      if (token.startsWith('android')) return new Response(master(token, VARIANTS.filter(([id]) => id === '360p30')));
      return new Response(master(token === 'mine' ? 'own' : token, token === 'mine' ? ownVariants : undefined));
    }
    const [session, file] = url.slice(host.length + 1).split('/');
    if (session === 'recording') {
      const text = recording({ fmp4, ...recorded, id: file.replace('.m3u8', ''), head: Math.min(state.head, recorded.stopsAt ?? Infinity) });
      return new Response(recorded.change?.(text, state) ?? text);
    }
    let joined = session === 'own' ? from : from - 40;
    const itsAds = backupAds[session] ?? backupAds[session.split('-')[0]] ?? [];
    let sessionAds = session === 'own' ? ads : itsAds;
    if (freshAds && session !== 'own') {
      state.firstRead[session] ??= state.head;
      joined = state.firstRead[session];
      sessionAds = [[joined, joined + freshAds]];
    }
    if (session === 'own') state.ownRead = true;
    else if (joinsBreak) sessionAds = (state.firstRead[session] ??= state.ownRead ? 'late' : 'early') === 'late' ? ads : itsAds;
    return new Response(media({ session, id: file.replace('.m3u8', ''), head: state.head, joined, ads: sessionAds, fmp4 }));
  };
  const onSession = (session) => (state.saved = JSON.parse(JSON.stringify([session])));
  const onNote = (note) => {
    if (noteFails) throw new Error('port closed');
    state.notes.push(note);
  };
  const hook = createWorkerHook({ tools: createPlaylistTools(), fetch, enabled, holdAds, saved: state.saved, onSession, onNote, now: () => state.clock, onBlocked: () => state.blocked++, setQuality });
  const viewer = createViewer();
  let served = '';
  const asked = performance.now();
  await hook.fetch(masterUrl);
  const startedAfter = performance.now() - asked;
  for (let i = 0; i < polls; i++) {
    at[i]?.(hook, state);
    if (page?.auto) page.quality = i === 0 ? '360p30' : (page.ceiling ?? '1440p60');
    for (let asked; asked !== (page?.quality ?? quality(i)); ) {
      asked = page?.quality ?? quality(i);
      const left = new Promise((resolve) => (moved = () => page.quality !== asked && resolve(null)));
      const reply = hook.fetch(`${host}/own/${asked}.m3u8`).then((response) => response.text());
      const text = await Promise.race([reply, left]);
      if (text !== null) viewer.watch((served = text));
    }
    const segments = step(served); // how long the player waits before it asks again
    state.head += segments;
    state.clock += segments * 2000;
  }
  return { viewer, state, startedAfter, adsPlayed: viewer.played.filter(({ kind }) => kind === 'ad').length };
}

const PRE_ROLL = [[5000, 5016]];
const MID_ROLL = [[5010, 5026]];

for (const fmp4 of [false, true]) {
  const kind = fmp4 ? 'fMP4' : 'TS';
  test(`a pre-roll is replaced by the live stream (${kind})`, async () => {
    const { viewer, state } = await watch({ ads: PRE_ROLL, fmp4 });
    viewer.assertSeamless();
    assert.equal(state.blocked, 1);
  });
  test(`a mid-roll is replaced without a hole, a repeat or a discontinuity (${kind})`, async () => {
    const { viewer, state } = await watch({ ads: MID_ROLL, fmp4 });
    viewer.assertSeamless();
    assert.ok(viewer.played.every(({ discontinuity }) => !discontinuity));
    assert.equal(state.blocked, 1);
  });
}

test('several ads in a row are one break, and a later break counts again', async () => {
  const { viewer, state } = await watch({ ads: [[5000, 5048], [5100, 5116]], polls: 150 });
  viewer.assertSeamless();
  assert.equal(state.blocked, 2);
});

test('survives a quality change in the middle of an ad', async () => {
  const { viewer } = await watch({ ads: MID_ROLL, quality: (i) => (i < 18 ? '1080p60' : '720p60') });
  viewer.assertSeamless();
  assert.deepEqual([...new Set(viewer.played.map(({ quality }) => quality))], ['1080p60', '720p60']);
});

// Recorded on 14 Dec 2026: after a while Twitch starts every new session with an ad, whatever its type. A session that
// was read all along had none, not even while the player's own session was in a break.
test('a mid-roll is replaced when every new session starts with an ad of its own', async () => {
  const { viewer, state } = await watch({ ads: [[5030, 5046]], freshAds: 10, polls: 80 });
  viewer.assertSeamless();
  assert.equal(state.blocked, 1);
});

// Measured on 14 Dec 2026: the first time the player reads its playlist, Twitch starts a break for this viewer. For a
// minute, every session read for the first time gets that break too. One that was read just before stays free of it.
test('a pre-roll is replaced when sessions that are read too late get the same ad', async () => {
  for (const extra of [{}, { ownVariants: WITH_1440P, page: { wish: '1440p60' }, fmp4: true }, { ownVariants: WITH_1440P, page: { auto: true }, fmp4: true }]) {
    const { viewer, state, adsPlayed } = await watch({ ads: PRE_ROLL, joinsBreak: true, ...extra });
    assert.equal(adsPlayed, 0);
    viewer.assertSeamless();
    assert.equal(state.blocked, 1);
  }
});

// Recorded on 14 Dec 2026: PS4 was read in time and had no ad, until a break of its own began 13 seconds into the pre-roll.
// By then every session that was read for the first time had an ad as well.
test('a pre-roll is replaced when the second session gets an ad halfway through', async () => {
  const { viewer, state, adsPlayed } = await watch({ ads: PRE_ROLL, joinsBreak: true, backupAds: { 'ps4-1': [[5007, 5023]] } });
  assert.equal(adsPlayed, 0);
  viewer.assertSeamless();
  assert.equal(state.blocked, 1);
});

// Recorded on 14 Dec 2026: an ad break that begins in the first seconds of a stream can reach every session already opened.
test('a mid-roll that both waiting sessions get is replaced by a new session', async () => {
  const { viewer, state, adsPlayed } = await watch({ ads: MID_ROLL, backupAds: { 'ps4-1': MID_ROLL, 'ps4-2': MID_ROLL } });
  assert.equal(adsPlayed, 0);
  viewer.assertSeamless();
  assert.equal(state.blocked, 1);
  assert.ok(!state.requests.some(({ url }) => url.includes('/ps5-')), 'no need for another type');
});

// Twitch links the requests of one viewing session by this id.
test('the second session has a play session id of its own', async () => {
  const { state } = await watch({ ads: MID_ROLL, master: `${MASTER}&play_session_id=mine0000` });
  const opened = state.requests.filter(({ url }) => url.startsWith('https://usher.') && !url.includes('token=mine'));
  assert.ok(opened.length >= 2);
  for (const { url } of opened) assert.match(new URL(url).searchParams.get('play_session_id'), /^(?!mine0000)[0-9a-f]{32}$/);
});

test('a page that is loaded again goes on with the sessions it had', async () => {
  const { state: before } = await watch({ ads: PRE_ROLL, joinsBreak: true, polls: 5 });
  const { viewer, state } = await watch({ ads: PRE_ROLL, joinsBreak: true, before });
  viewer.assertSeamless();
  assert.equal(state.blocked, 1);
  assert.ok(!state.requests.some(({ url }) => url.startsWith('https://gql.')));
});

test('a session from minutes ago is not used again', async () => {
  const { state: before } = await watch({ polls: 5 });
  before.clock += 10 * 60_000;
  const { state } = await watch({ before, polls: 5 });
  assert.equal(state.requests.filter(({ url }) => url.startsWith('https://gql.')).length, 2);
});

test('the stream starts without delay when ads are not blocked', async () => {
  const { state, startedAfter } = await watch({ enabled: false, slow: (url) => url.startsWith('https://gql.'), polls: 5 });
  assert.ok(startedAfter < 200, `${startedAfter} ms`);
  assert.ok(!state.requests.some(({ url }) => url.startsWith('https://gql.')));
});

test('the waiting sessions are kept from one break to the next', async () => {
  const { viewer, state } = await watch({ ads: [[5030, 5046], [5100, 5116]], freshAds: 10, polls: 140 });
  viewer.assertSeamless();
  assert.equal(state.blocked, 2);
  assert.equal(state.requests.filter(({ url }) => url.startsWith('https://gql.')).length, 2);
});

test('between breaks, the waiting sessions are read now and then, not all the time', async () => {
  const { state } = await watch({ polls: 100 }); // 200 seconds
  for (const name of ['ps4-1', 'ps4-2']) {
    const reads = state.requests.filter(({ url }) => url.includes(`/${name}/`)).length;
    assert.ok(reads >= 3 && reads <= 35, `${reads} reads of ${name}`);
  }
});

test('uses another session type when PS4 has the ad too', async () => {
  const { viewer } = await watch({ ads: MID_ROLL, backupAds: { ps4: MID_ROLL } });
  viewer.assertSeamless();
});

test('plays the ad, and recovers, when every session has it', async () => {
  const everywhere = { ps4: MID_ROLL, ps5: MID_ROLL, embed: MID_ROLL, popout: MID_ROLL, android: MID_ROLL };
  const { viewer, state, adsPlayed } = await watch({ ads: MID_ROLL, backupAds: everywhere });
  assert.equal(adsPlayed, 16);
  assert.equal(state.blocked, 0);
  assert.equal(viewer.played.at(-1).n, 5061);
});

const EVERYWHERE = (ads) => ({ ps4: ads, ps5: ads, embed: ads, popout: ads, android: ads });
// The seconds of the broadcast that were played, in order, as [from, to) in live segments.
const spans = (viewer) => viewer.played.map(({ kind, n }) => (kind === 'recording' ? [n * PIECE, (n + 1) * PIECE] : [n, n + 1]));

for (const fmp4 of [false, true]) {
  for (const behind of [0, 4, 10]) {
    test(`when every session has the ad, the recording is played (${behind} s behind, ${fmp4 ? 'fMP4' : 'TS'})`, async () => {
      const ads = [[5030, 5075]];
      const { viewer, state, adsPlayed } = await watch({ ads, backupAds: EVERYWHERE(ads), recorded: { behind }, fmp4, polls: 100 });
      assert.equal(adsPlayed, 0);
      assert.equal(state.blocked, 1);
      const played = spans(viewer);
      let repeated = 0;
      for (let i = 1; i < played.length; i++) {
        assert.ok(played[i][0] <= played[i - 1][1], `a part is missing between ${played[i - 1]} and ${played[i]}`);
        repeated += played[i - 1][1] - played[i][0];
      }
      assert.ok(repeated <= 17, `${repeated} segments were played twice`);
      assert.equal(viewer.played.at(-1).kind, 'live');
      assert.equal(viewer.played.at(-1).n, 5101);
    });
  }
}

// Measured on 30 Dec 2026: a player that is given pieces of 10 seconds asks for its playlist about every 10 seconds.
test('a player that asks every 10 seconds while the recording plays comes back to the live stream', async () => {
  // The recording can also be a little ahead, and then a new piece can be there each time that the player asks.
  for (const [behind, later] of [-3, 0, 4, 10, 14].flatMap((one) => [0, 1, 2, 3, 4].map((later) => [one, later]))) {
    const ads = [[5030 + later, 5075 + later]];
    for (const wait of [4, 5, 6]) {
      const step = (text) => (/recording-/.test(text) && !/\/live-/.test(text) ? wait : 1);
      const { viewer, adsPlayed } = await watch({ ads, backupAds: EVERYWHERE(ads), recorded: { behind }, step, polls: 90 });
      const played = spans(viewer);
      for (let i = 1; i < played.length; i++) assert.ok(played[i][0] <= played[i - 1][1], `a part is missing between ${played[i - 1]} and ${played[i]}`);
      assert.equal(adsPlayed, 0);
      assert.equal(viewer.played.at(-1).kind, 'live');
      assert.ok(viewer.played.findLast(({ kind }) => kind === 'recording').n * PIECE <= 5095, 'the recording played on after the break');
    }
  }
});

// Seen on 30 Dec 2026: Twitch opened its picture-by-picture player during the break. It had only seen the ad.
test('a second player that opens in the break finds its place in the recording', async () => {
  const ads = [[5030, 5075]];
  let given;
  const open = async (hook) => {
    await hook.fetch(MASTER.replace('token=mine', 'token=second'));
    given = await (await hook.fetch(`${host}/second/360p30.m3u8`)).text();
  };
  await watch({ ads, backupAds: { ...EVERYWHERE(ads), second: [[4960, 5075]] }, recorded: {}, at: { 40: open } });
  assert.match(given, /recording-360p30-/);
  assert.doesNotMatch(given, /\/ad-/);
});

test('an ad at the start of a stream that every session has is replaced by the recording', async () => {
  const ads = [[5000, 5016]];
  const { adsPlayed, viewer } = await watch({ ads, backupAds: EVERYWHERE([[5001, 5016]]), recorded: {} });
  assert.equal(adsPlayed, 0);
  assert.equal(viewer.played.at(-1).n, 5061);
});

test('the recording is only looked up when a waiting session has the ad', async () => {
  const asked = ({ state }) => state.requests.filter(({ init }) => init.body?.includes('archiveVideo')).length;
  assert.equal(asked(await watch({ ads: MID_ROLL, recorded: {} })), 0);
  assert.equal(asked(await watch({ ads: MID_ROLL, backupAds: EVERYWHERE(MID_ROLL), recorded: {} })), 1);
});

const UNUSABLE = {
  'is not being made': { status: 'RECORDED' },
  'is for subscribers only': { answer: 403 },
  'has an ad': { change: (text) => text + '#EXT-X-DATERANGE:ID="stitched-ad-1",CLASS="twitch-stitched-ad"\n' },
  'is minutes behind': { behind: 200 },
  'is in another container': { fmp4: true },
  'has muted parts': { change: (text) => text.replaceAll('.ts', '-unmuted.ts') },
};
for (const [what, recorded] of Object.entries(UNUSABLE)) {
  test(`a recording that ${what} is not played`, async () => {
    const { viewer, state, adsPlayed } = await watch({ ads: MID_ROLL, backupAds: EVERYWHERE(MID_ROLL), recorded });
    assert.equal(adsPlayed, 16);
    assert.ok(state.notes.some(({ text }) => text.startsWith('recording: ')));
    assert.ok(viewer.played.every(({ kind }) => kind !== 'recording'));
    assert.equal(viewer.played.at(-1).n, 5061);
  });
}

test('a recording that stops does not freeze the player', async () => {
  const ads = [[5030, 5090]];
  const { viewer, adsPlayed } = await watch({ ads, backupAds: EVERYWHERE(ads), recorded: { stopsAt: 5045 }, polls: 110 });
  assert.ok(adsPlayed > 0);
  assert.equal(viewer.played.at(-1).n, 5111);
});

test('with nothing to replace the ad, the picture is kept still, and the stream goes on after it', async () => {
  const ads = [[5030, 5090]];
  const { viewer, state, adsPlayed } = await watch({ ads, backupAds: EVERYWHERE(ads), holdAds: true, polls: 110 });
  assert.equal(adsPlayed, 0);
  assert.equal(state.blocked, 0, 'the viewer missed a part of the stream');
  assert.equal(viewer.played.at(-1).n, 5111);
});

test('the picture is never kept still without the mark of an ad, or for more than five minutes', async () => {
  const ads = [[5030, 5400]];
  const { viewer } = await watch({ ads, backupAds: EVERYWHERE(ads), holdAds: true, polls: 200 });
  assert.equal(viewer.played.at(-1).kind, 'ad');
  assert.ok(viewer.played.findIndex(({ kind }) => kind === 'ad') > 0);
});

test('leaves the ad as soon as a session without it turns up', async () => {
  const until = (end) => [[5010, end]];
  const { viewer, state, adsPlayed } = await watch({
    ads: MID_ROLL,
    backupAds: { ps4: until(5017), ps5: MID_ROLL, embed: MID_ROLL, popout: MID_ROLL, android: MID_ROLL },
  });
  assert.ok(adsPlayed > 0 && adsPlayed < 16, `${adsPlayed} ad segments`);
  assert.equal(state.blocked, 0, 'a break that was seen in part does not count');
  assert.equal(viewer.played.at(-1).n, 5061);
});

test('keeps playing when the backup servers cannot be reached', async () => {
  const { viewer, adsPlayed } = await watch({ ads: MID_ROLL, down: (url) => url.startsWith('https://gql.') });
  assert.equal(adsPlayed, 16);
  assert.equal(viewer.played.at(-1).n, 5061);
});

test('a short hiccup of the backup does not bring the ad up', async () => {
  const { adsPlayed, viewer } = await watch({
    ads: MID_ROLL,
    down: (url, { head }) => !url.includes('/own/') && (head === 5016 || head === 5017),
  });
  assert.equal(adsPlayed, 0);
  viewer.assertSeamless();
});

test('shows the rest of the ad, and recovers, when the backup is lost for good', async () => {
  const { adsPlayed, viewer, state } = await watch({ ads: MID_ROLL, down: (url, { head }) => !url.includes('/own/') && head >= 5015 });
  assert.equal(state.blocked, 0, 'a break that was seen in part does not count');
  assert.ok(adsPlayed > 0 && adsPlayed < 16, `${adsPlayed} ad segments`);
  assert.equal(viewer.played.at(-1).n, 5061);
});

test('a waiting session is kept when the connection drops for a moment, because a new one would get the ad', async () => {
  const { viewer, state, adsPlayed } = await watch({
    ads: MID_ROLL,
    joinsBreak: true,
    down: (url, { head }) => head === 5013 && !url.includes('/own/') && !url.includes('token=mine'),
  });
  assert.equal(adsPlayed, 0);
  assert.equal(state.opened.ps4, 2);
  viewer.assertSeamless();
});

test('after a sleep, the waiting sessions are read again before the player reads', async () => {
  let slept = false;
  const sleep = (hook, state) => {
    state.clock += 600_000;
    state.head += 300;
    state.ownRead = false; // Twitch has forgotten the visit
    slept = true;
  };
  const { adsPlayed } = await watch({ ads: [[5320, 5336]], joinsBreak: true, at: { 20: sleep }, expired: (url) => slept && /\/ps4-[12]\//.test(url) });
  assert.equal(adsPlayed, 0);
});

test('opens a new session when the waiting one has expired', async () => {
  const opened = [];
  const { viewer, state, adsPlayed } = await watch({
    ads: MID_ROLL,
    down: (url) => (url.startsWith('https://usher.') && url.includes('token=ps4') && opened.push(url), false),
    expired: (url) => url.includes('/ps4-') && opened.length < 4,
  });
  viewer.assertSeamless();
  assert.equal(adsPlayed, 0);
  assert.ok(!state.requests.some(({ url }) => url.includes('/ps5-')), 'no need for another type');
});

test('a session that never answers does not hold up the others', { timeout: 20_000 }, async () => {
  const { viewer } = await watch({ ads: MID_ROLL, backupAds: { ps4: MID_ROLL }, slow: (url) => url.includes('/embed-'), polls: 20 });
  viewer.assertSeamless();
});

// 1440p needs a login, so the anonymous second session stops at 1080p, in another video format.
const WITH_1440P = [['1440p60', '2560x1440', 'hev1.1.6.L150.90,mp4a.40.2'], ...VARIANTS];
for (const [name, ads] of Object.entries({ 'pre-roll': PRE_ROLL, 'mid-roll': MID_ROLL })) {
  test(`at 1440p, a ${name} is replaced at 1080p and the player goes back to 1440p`, async () => {
    const { viewer, state } = await watch({ ads, ownVariants: WITH_1440P, page: { wish: '1440p60' }, fmp4: true });
    viewer.assertSeamless();
    assert.equal(state.blocked, 1);
    assert.equal(viewer.played.at(-1).quality, '1440p60');
    assert.deepEqual([...new Set(viewer.played.slice(0, -1).map(({ quality }) => quality))].sort(), ['1080p60', '1440p60']);
    assert.equal(state.moves.at(-1), null);
    assert.equal(state.moves.filter((id) => id === null).length, 1);
  });
}

test('at 1440p, a mid-roll is replaced when every new session starts with an ad of its own', async () => {
  for (const page of [{ wish: '1440p60' }, { auto: true }]) {
    const { viewer, state } = await watch({ ads: [[5030, 5046]], freshAds: 10, polls: 80, ownVariants: WITH_1440P, page, fmp4: true });
    viewer.assertSeamless();
    assert.equal(state.blocked, 1);
  }
});

test('on Auto, a pre-roll keeps the player below 1440p without a switch', async () => {
  const { viewer, state } = await watch({ ads: PRE_ROLL, ownVariants: WITH_1440P, page: { auto: true }, fmp4: true });
  viewer.assertSeamless();
  assert.deepEqual(state.moves, ['1080p60', null]);
  assert.equal(state.hows[0], 'limit');
  const qualities = viewer.played.map(({ quality }) => quality).filter((quality, i, all) => quality !== all[i - 1]);
  assert.deepEqual(qualities, ['360p30', '1080p60', '1440p60']);
});

test('on Auto, a mid-roll never makes the player switch at once', async () => {
  const { viewer, state } = await watch({ ads: MID_ROLL, ownVariants: WITH_1440P, page: { auto: true }, fmp4: true });
  viewer.assertSeamless();
  assert.equal(state.blocked, 1);
  assert.ok(!state.hows.includes('now'));
  assert.equal(state.moves.at(-1), null);
  assert.equal(viewer.played.at(-1).quality, '1440p60');
});

// Recorded: an ad at the start is often not there yet in the first playlists, only announced.
test('an ad announced as the player arrives at 1440p does not hold it up', async () => {
  for (const [page, ads] of [[{ auto: true }, [[5003, 5019]]], [{ wish: '1440p60' }, [[5002, 5018]]]]) {
    const { viewer, state } = await watch({ ads, ownVariants: WITH_1440P, page, fmp4: true });
    viewer.assertSeamless();
    assert.ok(!state.hows.includes('now'));
    assert.equal(state.moves.at(-1), null);
    assert.equal(viewer.played.at(-1).quality, '1440p60');
  }
});

test('on Auto, a player that does not mind its ceiling is moved before the ad shows', { timeout: 20_000 }, async () => {
  const page = { auto: true, ignoresCeiling: true };
  const { state, adsPlayed } = await watch({ ads: MID_ROLL, ownVariants: WITH_1440P, page, fmp4: true });
  assert.equal(adsPlayed, 0);
  assert.ok(state.hows.includes('now'));
});

test('a player at a quality both sessions have is only given a ceiling', async () => {
  const { viewer, state } = await watch({ ads: MID_ROLL, ownVariants: WITH_1440P, page: { wish: '720p60' }, fmp4: true });
  viewer.assertSeamless();
  assert.deepEqual(state.hows, ['limit', undefined]);
  assert.ok(viewer.played.every(({ quality }) => quality === '720p60'));
});

test('the quality is left alone when the second session has it too', async () => {
  const { state } = await watch({ ads: MID_ROLL });
  assert.deepEqual(state.moves, []);
});

test('switching off during an ad at 1440p gives the quality back', async () => {
  const { state } = await watch({
    ads: MID_ROLL,
    ownVariants: WITH_1440P,
    page: { wish: '1440p60' },
    at: { 15: (hook) => hook.setEnabled(false) },
  });
  assert.deepEqual(state.moves, ['1080p60', null]);
});

test('switched off: nothing is changed and no extra request is made', async () => {
  const { state, adsPlayed } = await watch({ ads: MID_ROLL, enabled: false });
  assert.equal(adsPlayed, 16);
  assert.ok(state.requests.every(({ url }) => url === MASTER || url.includes('/own/')));
});

test('can be switched off and on in the middle of ads', async () => {
  const { viewer, adsPlayed } = await watch({
    ads: [[5010, 5026], [5060, 5076]],
    polls: 110,
    at: { 15: (hook) => hook.setEnabled(false), 40: (hook) => hook.setEnabled(true) },
  });
  assert.ok(adsPlayed > 0 && adsPlayed < 16, `${adsPlayed} ad segments`);
  assert.equal(viewer.played.at(-1).n, 5111);
});

test('backup requests are anonymous and use their own token', async () => {
  const { state } = await watch({ ads: MID_ROLL });
  const extra = state.requests.filter(({ url }) => url !== MASTER && !url.includes('/own/'));
  assert.ok(extra.length > 0);
  for (const { url, init } of extra) {
    assert.equal(init.credentials, 'omit');
    assert.ok(!Object.keys(init.headers ?? {}).some((name) => /auth|integrity|device/i.test(name)));
    assert.ok(!url.includes('mine') && !url.includes('parent_domains'));
  }
});

test('other requests pass straight through', async () => {
  const seen = [];
  const answer = new Response('x');
  const fetch = async (...args) => (seen.push(args), answer);
  const hook = createWorkerHook({ tools: createPlaylistTools(), fetch, onBlocked() {} });
  const init = { method: 'POST' };
  assert.equal(await hook.fetch('https://example.com/a.ts', init), answer);
  assert.deepEqual(seen, [['https://example.com/a.ts', init]]);
});

// The last resort has 360p at most, so it is for when there is nothing else.
const playedAt = (viewer, from, to) => [...new Set(viewer.played.filter(({ n }) => n >= from && n < to).map(({ quality }) => quality))];
const allButLastResort = (ads) => ({ ps4: ads, ps5: ads, embed: ads, popout: ads });

test('after a break at 360p, the next break is played at the full quality again', async () => {
  const { viewer, state, adsPlayed } = await watch({ ads: [[5010, 5026], [5100, 5116]], backupAds: allButLastResort(MID_ROLL), polls: 150 });
  viewer.assertSeamless();
  assert.equal(adsPlayed, 0);
  assert.equal(state.blocked, 2);
  assert.deepEqual(playedAt(viewer, 5012, 5024), ['360p30']);
  assert.deepEqual(playedAt(viewer, 5050, 5150), ['1080p60']);
});

test('360p is left in the middle of a break, once a waiting session has no ad any more', async () => {
  const { viewer, adsPlayed } = await watch({ ads: [[5010, 5100]], backupAds: allButLastResort(MID_ROLL), polls: 130 });
  viewer.assertSeamless();
  assert.equal(adsPlayed, 0);
  assert.deepEqual(playedAt(viewer, 5012, 5024), ['360p30']);
  assert.deepEqual(playedAt(viewer, 5040, 5130), ['1080p60']);
});

test('at 360p, waiting sessions that do not answer do not hold up the player', async () => {
  const slow = (url) => url.includes('/ps4-') && slow.on;
  const at = { 14: () => (slow.on = true) };
  const { viewer, state, adsPlayed } = await watch({ ads: MID_ROLL, backupAds: allButLastResort(MID_ROLL), slow, at, polls: 24 });
  viewer.assertSeamless();
  assert.equal(adsPlayed, 0);
  assert.ok(state.requests.some(({ url }) => slow(url)));
});

// The notes for "Report an ad" in the popup.
const texts = (state) => state.notes.map(({ text }) => text);
const ONE_BREAK = [
  'waiting sessions: ps4 no ad, ps4-spare no ad',
  'opened the stream: 4 qualities',
  'ad break at 1080p60',
  'asked ps4 no ad: using ps4',
  'playing the second stream (ps4)',
  "back on the player's own stream after 42 s: second stream 42 s",
];

test('the notes say how an ad break went, once each', async () => {
  const { state } = await watch({ ads: MID_ROLL });
  assert.deepEqual(texts(state), ONE_BREAK);
  assert.ok(state.notes.every(({ channel }) => channel === 'somechannel'));
  assert.deepEqual(state.notes.map(({ at }) => at), [0, 0, 20_000, 20_000, 20_000, 62_000]);
});

test('the notes say which sessions had the ad, and when it played', async () => {
  const everywhere = { ps4: MID_ROLL, ps5: MID_ROLL, embed: MID_ROLL, popout: MID_ROLL, android: MID_ROLL };
  const { state } = await watch({ ads: MID_ROLL, backupAds: everywhere });
  assert.deepEqual(texts(state).slice(3), [
    'recording: the channel makes none',
    'asked ps4 ad, ps4-spare ad, new ps4 ad, ps5 ad, embed ad, popout ad, autoplay ad: none without an ad',
    'playing the ad: no stream without it',
    "back on the player's own stream after 60 s: ad 60 s",
  ]);
  const renewed = await watch({ ads: MID_ROLL, backupAds: { 'ps4-1': MID_ROLL, 'ps4-2': MID_ROLL } });
  assert.ok(texts(renewed.state).includes('asked ps4 ad, ps4-spare ad, new ps4 no ad: using ps4'));
});

test('the notes say when the player asks for a playlist that AdParry does not know', async () => {
  const { state } = await watch({ ads: MID_ROLL, at: { 14: (hook) => hook.fetch(`${host}/elsewhere/1080p60.m3u8`), 40: (hook) => hook.fetch(`${host}/elsewhere/720p60.m3u8`) } });
  assert.equal(texts(state).filter((text) => text.includes('did not know')).length, 1, 'only during a break');
});

test('the notes follow a quality change for the ad', async () => {
  const { state } = await watch({ ads: MID_ROLL, ownVariants: WITH_1440P, page: { wish: '1440p60' }, fmp4: true });
  assert.deepEqual(texts(state).filter((text) => text.includes('quality') || text.includes('move')), [
    'asked the player to move to 1080p60 for the ad',
    'gave the player its own quality back',
  ]);
});

test('the notes hold no addresses and no tokens', async (t) => {
  t.mock.method(console, 'warn', () => {});
  const notes = [];
  const tools = { ...createPlaylistTools(), parseMedia() { throw new Error('could not read https://edge.example/own.m3u8?sig=1&token=secret'); } };
  const fetch = async (url) => new Response(String(url).startsWith('https://usher.') ? master('own') : '#EXTM3U');
  const hook = createWorkerHook({ tools, fetch, enabled: false, onNote: (note) => notes.push(note), onBlocked() {} });
  await hook.fetch(MASTER);
  await hook.fetch(`${host}/own/1080p60.m3u8`);
  assert.deepEqual(notes.map(({ text }) => text), ['opened the stream: 4 qualities', 'left a playlist unchanged: could not read an address']);
  for (const options of [{ ads: MID_ROLL }, { ads: PRE_ROLL, joinsBreak: true }, { ads: MID_ROLL, expired: (url, state) => url.includes('/ps4-1/') && state.head > 5012 }]) {
    const { state } = await watch(options);
    for (const text of texts(state)) assert.doesNotMatch(text, /:\/\/|sig=|token=|ttvnw|mine/, text);
  }
});

test('a note that cannot be sent does not get in the way', async () => {
  for (const ads of [PRE_ROLL, MID_ROLL]) {
    const { viewer, state, adsPlayed } = await watch({ ads, noteFails: true });
    assert.equal(adsPlayed, 0);
    viewer.assertSeamless();
    assert.equal(state.blocked, 1);
  }
});

test('the notes say once when the player opens a live stream that AdParry does not know', async () => {
  const opened = async (urls) => {
    const notes = [];
    const hook = createWorkerHook({ tools: createPlaylistTools(), fetch: async () => new Response('#EXTM3U'), onNote: (note) => notes.push(note), onBlocked() {} });
    for (const url of urls) await hook.fetch(url);
    return notes.map(({ channel, text }) => [channel, text]);
  };
  const odd = ['https://usher.ttvnw.net/api/v3/channel/hls/somechannel.m3u8?sig=1', 'https://usher.ttvnw.net/api/v3/channel/hls/other.m3u8?sig=1'];
  assert.deepEqual(await opened(odd), [['', 'the player opened a stream in a way that AdParry does not know']]);
  assert.deepEqual(await opened(['https://usher.ttvnw.net/vod/v2/123.m3u8?sig=1', `${host}/own/1080p60.m3u8`]), []);
});

test('the notes end a break whose player Twitch closed, and name the kind of player', async () => {
  const notes = [];
  let clock = 0;
  let opened = 0;
  const token = (kind) => encodeURIComponent(JSON.stringify({ player_type: kind }));
  const fetch = async (input) => {
    const url = String(input);
    if (url.startsWith('https://gql.')) return Response.json({ data: { streamPlaybackAccessToken: { value: `ps4-${++opened}`, signature: 's' } } });
    if (url.startsWith('https://usher.')) {
      const value = new URL(url).searchParams.get('token');
      return new Response(master(value.startsWith('ps4') ? value : JSON.parse(value).player_type));
    }
    const [session, file] = url.slice(host.length + 1).split('/');
    const ads = session === 'picture-by-picture' ? [[5000, 5100]] : [];
    return new Response(media({ session, id: file.replace('.m3u8', ''), head: 5010, joined: session.startsWith('ps4') ? 4960 : 5000, ads }));
  };
  const hook = createWorkerHook({ tools: createPlaylistTools(), fetch, now: () => clock, onNote: (note) => notes.push(note.text), onBlocked() {} });
  const masterOf = (kind) => `https://usher.ttvnw.net/api/v2/channel/hls/somechannel.m3u8?sig=1&token=${token(kind)}`;
  await hook.fetch(masterOf('site'));
  await hook.fetch(masterOf('picture-by-picture'));
  for (let i = 0; i < 3; i++, clock += 2000) await hook.fetch(`${host}/picture-by-picture/1080p60.m3u8`);
  clock += 30_000;
  await hook.fetch(`${host}/site/1080p60.m3u8`);
  assert.deepEqual(notes.filter((text) => /opened|stopped/.test(text)), [
    'opened the stream for the site player: 4 qualities',
    'opened the stream for the picture-by-picture player: 4 qualities, waiting sessions ready',
    'this player stopped asking for playlists after 4 s: second stream 4 s',
  ]);
});

// Reported on 17 Dec 2026: Twitch opened a picture-by-picture player of the channel, then a break began in the site player
// that reached both waiting sessions after a few seconds and every new one. Only the picture-by-picture player was without it.
// `sameWorker: false` puts the two players in two workers of the page, linked as main-world.js links them.
async function twoPlayers({ sameWorker = true, ads = [[5010, 5040]], pbypAds = [], polls = 50 } = {}) {
  const state = { head: 5000, clock: 0, opened: {}, blocked: 0, notes: [] };
  const token = (kind) => encodeURIComponent(JSON.stringify({ player_type: kind }));
  const fetch = async (input, init = {}) => {
    const url = String(input);
    if (url.startsWith('https://gql.')) {
      const { platform, playerType } = JSON.parse(init.body).variables;
      const name = platform === 'web' ? playerType : platform;
      state.opened[name] = (state.opened[name] ?? 0) + 1;
      return Response.json({ data: { streamPlaybackAccessToken: { value: `${name}-${state.opened[name]}`, signature: 's' } } });
    }
    if (url.startsWith('https://usher.')) {
      const value = new URL(url).searchParams.get('token');
      return new Response(master(value.startsWith('{') ? JSON.parse(value).player_type : value));
    }
    const [session, file] = url.slice(host.length + 1).split('/');
    const sessionAds = session === 'picture-by-picture' ? pbypAds : ads; // every other session shares the break
    return new Response(media({ session, id: file.replace('.m3u8', ''), head: state.head, joined: 4960, ads: sessionAds }));
  };
  const options = { tools: createPlaylistTools(), fetch, now: () => state.clock, onNote: (note) => state.notes.push(note.text), onBlocked: () => state.blocked++ };
  const site = createWorkerHook({ ...options, onLiveCopy: (copy) => pbyp?.addLiveCopy(structuredClone(copy)) });
  let pbyp = site;
  if (!sameWorker) pbyp = createWorkerHook({ ...options, onLiveCopy: (copy) => site.addLiveCopy(structuredClone(copy)) });
  const masterOf = (kind) => `https://usher.ttvnw.net/api/v2/channel/hls/somechannel.m3u8?sig=1&token=${token(kind)}`;
  await site.fetch(masterOf('site'));
  await pbyp.fetch(masterOf('picture-by-picture'));
  const viewer = createViewer();
  for (let i = 0; i < polls; i++, state.head++, state.clock += 2000) {
    await pbyp.fetch(`${host}/picture-by-picture/360p30.m3u8`);
    viewer.watch(await (await site.fetch(`${host}/site/1080p60.m3u8`)).text());
  }
  return { viewer, state, adsPlayed: viewer.played.filter(({ kind }) => kind === 'ad').length };
}

test('when every session has the ad, the stream of another player of the channel stands in', async () => {
  for (const sameWorker of [true, false]) {
    const { viewer, state, adsPlayed } = await twoPlayers({ sameWorker });
    assert.equal(adsPlayed, 0, `same worker: ${sameWorker}`);
    viewer.assertSeamless();
    assert.equal(state.blocked, 1);
    assert.ok(state.notes.includes('playing the second stream (picture-by-picture player)'), state.notes.join('\n'));
    assert.ok(state.notes.includes('ad break at 1080p60 (site player)'));
  }
});

test('another player of the channel that has the ad too is not used', async () => {
  const { adsPlayed, state } = await twoPlayers({ pbypAds: [[5005, 5045]] });
  assert.ok(adsPlayed > 0);
  assert.ok(!state.notes.some((text) => text.includes('picture-by-picture player)') && text.startsWith('playing')));
});

test('a break opens one new session, not one for every try', async () => {
  const everywhere = { ps4: MID_ROLL, ps5: MID_ROLL, embed: MID_ROLL, popout: MID_ROLL, android: MID_ROLL };
  const { state } = await watch({ ads: MID_ROLL, backupAds: everywhere });
  assert.equal(state.opened.ps4, 3);
});

test('a waiting session that comes out of the break before the player is used as soon as it can be', async () => {
  const long = [[5010, 5040]];
  const { state, adsPlayed } = await watch({ ads: long, backupAds: { 'ps4-1': [[5010, 5026]], 'ps4-2': long, ps4: long, ps5: long, embed: long, popout: long, android: long } });
  // ps4-1 has 2 live segments again at 5027, while the player's own ad goes on to 5039.
  assert.ok(adsPlayed > 0 && adsPlayed <= 18, `${adsPlayed} ad segments`);
  assert.equal(state.blocked, 0, 'a break that was seen in part does not count');
});

test('a waiting session is saved even while it has an ad', async () => {
  const { state } = await watch({ ads: MID_ROLL, backupAds: { 'ps4-2': [[5000, 5100]] }, polls: 30 });
  assert.deepEqual(Object.keys(state.saved[0].sessions).sort(), ['ps4', 'ps4-spare']);
  assert.ok(state.saved[0].sessions['ps4-spare'].some(({ url }) => url.includes('/ps4-2/')));
});

// Goes from one channel to another, as Twitch's site does. `asked` are the addresses AdParry asked for, in order. Twitch
// answers nothing while `state.closed`. A session that is read after the player's own gets the player's pre-roll too.
async function twoChannels({ down = () => false } = {}) {
  const state = { head: 5000, clock: 0, asked: [], opened: 0, ownRead: false, early: new Set(), closed: null };
  const fetch = async (input, init = {}) => {
    const url = String(input);
    const byPlayer = init.credentials !== 'omit';
    if (!byPlayer) state.asked.push(url.startsWith('https://gql.') ? `token for ${JSON.parse(init.body).variables.login}` : url);
    await state.closed;
    if (down(url, state)) return new Response('no', { status: 403 });
    if (url.startsWith('https://gql.')) return Response.json({ data: { streamPlaybackAccessToken: { value: `s${++state.opened}`, signature: 'x' } } });
    if (url.startsWith('https://usher.')) return new Response(master(byPlayer ? 'own' : new URL(url).searchParams.get('token')));
    const [session, file] = url.slice(host.length + 1).split('/');
    if (session === 'own') state.ownRead = true;
    else if (!state.ownRead) state.early.add(session);
    const clean = session !== 'own' && state.early.has(session);
    return new Response(media({ session, id: file.replace('.m3u8', ''), head: state.head, joined: 5000, ads: clean ? [] : PRE_ROLL }));
  };
  const hook = createWorkerHook({ tools: createPlaylistTools(), fetch, now: () => state.clock, onBlocked() {} });
  const masterOf = (channel) => `https://usher.ttvnw.net/api/v2/channel/hls/${channel}.m3u8?acmb=${channel}&sig=mine&token=mine&supported_codecs=h264`;
  await hook.fetch(masterOf('first'));
  state.asked.length = 0;
  return { hook, state, masterOf };
}
const settle = () => new Promise((resolve) => setTimeout(resolve, 20));

test('going to another channel opens its waiting sessions before the player asks for the stream', async () => {
  const { hook, state, masterOf } = await twoChannels();
  hook.expect('Second');
  await settle();
  assert.deepEqual(state.asked.slice(0, 2), ['token for second', 'token for second']);
  const opened = state.asked.filter((url) => url.startsWith('https://usher.')).map((url) => new URL(url));
  assert.equal(opened.length, 2);
  for (const { pathname, searchParams } of opened) {
    assert.equal(pathname, '/api/v2/channel/hls/second.m3u8');
    assert.equal(searchParams.get('supported_codecs'), 'h264');
    assert.notEqual(searchParams.get('token'), 'mine');
    assert.equal(searchParams.has('acmb'), false, 'it names the page of the first channel');
  }
  assert.equal(state.early.size, 4, 'both are read as well');

  state.asked.length = 0;
  await hook.fetch(masterOf('second'));
  assert.deepEqual(state.asked, [], 'nothing is left to do');
  const viewer = createViewer();
  for (let i = 0; i < 30; i++, state.head++, state.clock += 2000) viewer.watch(await (await hook.fetch(`${host}/own/1080p60.m3u8`)).text());
  viewer.assertSeamless();
});

test('a player that asks while its waiting sessions are still opening waits for those, and opens no others', async () => {
  const { hook, state, masterOf } = await twoChannels();
  let open;
  state.closed = new Promise((resolve) => (open = resolve));
  hook.expect('second');
  let given = false;
  const reply = hook.fetch(masterOf('second')).then(() => (given = true));
  await settle();
  assert.equal(given, false);
  open();
  await reply;
  assert.equal(state.early.size, 4);
  assert.equal(state.asked.filter((what) => what === 'token for second').length, 2);
});

test('waiting sessions that did not open in advance are opened with the address of the player', async () => {
  const { hook, state, masterOf } = await twoChannels({ down: (url) => url.includes('/second.') && !url.includes('acmb=') });
  hook.expect('second');
  await settle();
  assert.equal(state.early.size, 2, 'only those of the first channel');
  await hook.fetch(masterOf('second'));
  assert.equal(state.early.size, 4);
});

test('nothing is opened in advance without need', async () => {
  const { hook, state, masterOf } = await twoChannels();
  state.clock += 10 * 60_000;
  hook.expect('first'); // is still the channel of the player, which was paused
  await settle();
  assert.deepEqual(state.asked, []);
  await hook.fetch(masterOf('first'));
  await hook.fetch(masterOf('second'));
  state.asked.length = 0;
  hook.expect('first'); // was playing a moment ago: its sessions are still good
  hook.setEnabled(false);
  hook.expect('third');
  await settle();
  assert.deepEqual(state.asked, []);
  hook.setEnabled(true);
  hook.expect('third');
  hook.expect('third');
  await settle();
  assert.equal(state.asked.filter((what) => what === 'token for third').length, 2);
});

// These wait for as long as a viewer would, so they do it at the same time.
describe('when Twitch does not answer or the player does not move', { concurrency: true }, () => {
  test('a pre-roll is replaced when the second session does not answer', { timeout: 20_000 }, async () => {
    const opening = (url) => url.startsWith('https://usher.') && url.includes('token=ps4-1');
    const reading = (url) => url.includes('/ps4-1/');
    const at1440p = { ownVariants: WITH_1440P, page: { wish: '1440p60' }, fmp4: true };
    for (const extra of [{ slow: opening }, { slow: reading }, { slow: opening, ...at1440p }]) {
      const { viewer, state, adsPlayed } = await watch({ ads: PRE_ROLL, joinsBreak: true, polls: 30, ...extra });
      assert.equal(adsPlayed, 0);
      viewer.assertSeamless();
      assert.equal(state.blocked, 1);
    }
  });

  test('a second session that does not answer holds up the start of the stream for two seconds at most', async () => {
    const { viewer, startedAfter } = await watch({ slow: (url) => url.startsWith('https://gql.'), polls: 5 });
    assert.ok(startedAfter < 2200, `${startedAfter} ms`);
    assert.equal(viewer.played.length > 0, true);
  });

  test('at 1440p, the ad plays if the player does not change its quality', { timeout: 20_000 }, async () => {
    for (const ads of [PRE_ROLL, MID_ROLL]) {
      const { viewer, adsPlayed } = await watch({ ads, ownVariants: WITH_1440P, page: { wish: '1440p60', ignores: true } });
      assert.ok(adsPlayed > 8, `${adsPlayed} ad segments`);
      assert.equal(viewer.played.at(-1).n, 5061);
    }
  });
});
