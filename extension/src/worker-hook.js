// SPDX-License-Identifier: GPL-3.0-only
// Copyright (C) 2026 Grene98 and AdParry contributors
// The fetch hook that runs inside Twitch's player worker. When the player's playlist has an ad in it, the player
// gets the same moments of the same stream from a second, anonymous session instead.
// Like createPlaylistTools, this is sent to the worker as source text and must not use anything outside itself.
function createWorkerHook(options) {
  'use strict';
  const { tools, fetch, onBlocked, setQuality = () => {}, saved = [], onSession = () => {}, onNote = () => {}, onLiveCopy = () => {}, now = Date.now } = options;
  let enabled = options.enabled !== false;
  let holdAds = options.holdAds === true; // keep the picture still instead of playing an ad that nothing can replace

  // If ads come back, Twitch has probably started putting them in these too: this list is the first thing to update.
  // Tried in this order. The first two wait for the next ad, see keepReading. Both are PS4, because that never starts an ad
  // break itself. The others do, so as a spare they often have an ad too: on 14 Dec 2026 that was 15 of 48, and 0 of 24 PS4.
  const SESSION_TYPES = [
    { name: 'ps4', playerType: 'site', platform: 'ps4' },
    { name: 'ps4-spare', playerType: 'site', platform: 'ps4' },
    { name: 'ps5', playerType: 'site', platform: 'ps5' },
    { name: 'embed', playerType: 'embed', platform: 'web' },
    { name: 'popout', playerType: 'popout', platform: 'web' },
  ];
  const RECORDING = { name: 'the recording' }; // of the stream itself, see openRecording
  const LAST_RESORT = { name: 'autoplay', playerType: 'autoplay', platform: 'android' }; // 360p at most
  const CLIENT_ID = 'kimne78kx3ncx6brgo4mv6wki5h1ko'; // Twitch's public website id, the same for everyone
  const RECORDING_QUERY = 'query($login: String!) { user(login: $login) { stream { archiveVideo { id status } } } }';
  const TOKEN_QUERY = `query PlaybackAccessToken_Template($login: String!, $isLive: Boolean!, $vodID: ID!, $isVod: Boolean!, $playerType: String!, $platform: String!) {
    streamPlaybackAccessToken(channelName: $login, params: {platform: $platform, playerBackend: "mediaplayer", playerType: $playerType}) @include(if: $isLive) { value signature }
    videoPlaybackAccessToken(id: $vodID, params: {platform: $platform, playerBackend: "mediaplayer", playerType: $playerType}) @include(if: $isVod) { value signature }
  }`;
  const MASTER_URL = /^https:\/\/usher\.ttvnw\.net\/api\/(?:v2\/)?channel\/hls\/([^/?]+)\.m3u8/;
  const REQUEST_TIMEOUT_MS = 3000;
  const SEARCH_TIMEOUT_MS = 4000; // the player is waiting for its playlist all this time
  const RETRY_MS = 6000; // pause between searches once no ad-free session was found
  const FIRST_READ_MS = 2000; // how long a stream may start later to have the waiting sessions read first
  const HEAD_START_MS = 1000; // how long a session may take before the next ones are asked as well
  const KEEP_READING_MS = 30_000; // how often the waiting sessions are read between ads, see keepReading
  const SAVED_MS = 120_000; // how long after its last reading a saved session is used again: longer than a break lasts
  const HOLD_MS = 6000; // repeat the last good playlist this long if the second session has a hiccup
  const RETURN_SEGMENTS = 6; // live segments a session needs after an ad before it can be played again
  const RETURN_SEGMENTS_IN_AD = 2; // the same, once the ad has been on screen in this break
  const COPY_MS = 6000; // how old another player's playlist may be to stand in for the second stream, see otherPlayer
  const MOVE_MS = 5000; // time the player gets to move to a quality that the second session has
  const SMOOTH_MS = 3000; // the first part of that time, in which it can go on playing what it has
  const HOLD_AD_MS = 300_000; // the longest the picture is held for an ad, should the end of it be missed
  const RECORDING_MS = 3000; // how often the recording is read while it plays
  const RECORDING_STUCK_MS = 25_000; // a recording that has nothing new for this long has stopped
  const RECORDING_LAG = [-15, 60]; // seconds it can be behind the live stream; anything else means that the times do not fit
  const RECORDING_START = 2; // segments of 10 seconds to begin with: fewer, and the player would wait for the next one
  const MAX_PLAYERS = 8;
  const QUIET_MS = 25_000; // a player in a break that asks for nothing for this long has been closed, see onPlaylist

  const players = []; // one per master playlist the page loads
  const livePoints = new Map(); // channel -> where in the broadcast its newest live playlist ended, see livePoint in playlist.js
  const playlists = new Map(); // playlist URL -> { player, variant }
  // The waiting sessions of each channel, so that a player that is loaded again in the middle of a break can go on with them.
  const savedSessions = new Map(saved.map((entry) => [entry.channel, entry])); // channel -> { channel, at, sessions }
  // The newest live playlist of each player, from this worker and from the page's other workers, see otherPlayer.
  const liveCopies = new Map(); // player id -> { id, channel, kind, codec, height, text, at }

  const request = (url, init) =>
    fetch(url, { credentials: 'omit', ...init, signal: AbortSignal.timeout(REQUEST_TIMEOUT_MS) });

  // Short notes on what happened in an ad break, for the report a viewer can copy from the popup. They name the channel,
  // the quality and the sessions, never an address or a token. A note must never get in the way of the stream.
  function note(player, text) {
    try {
      onNote({ at: now(), channel: player?.channel ?? '', text });
    } catch {}
  }
  let notedOddStream = false;
  // Only what changed: a state is noted once, not every two seconds.
  function noteChange(player, kind, text) {
    if (player.noted[kind] === text) return;
    player.noted[kind] = text;
    note(player, text);
  }
  const seconds = (ms) => `${Math.round(ms / 1000)} s`;
  const listed = (entries) => entries.map(({ name, outcome }) => `${name} ${outcome}`).join(', ');
  // A page can have two players of one channel, such as the site player and the picture-by-picture one.
  const which = (player) => (player.kind ? ` (${player.kind} player)` : '');
  function describe(error) {
    if (error?.name === 'TimeoutError') return `no answer in ${seconds(REQUEST_TIMEOUT_MS)}`;
    return String(error?.message ?? error).replace(/\S*:\/\/\S*/g, 'an address').slice(0, 80);
  }

  async function ask(body) {
    const answer = await request('https://gql.twitch.tv/gql', {
      method: 'POST',
      headers: { 'Client-ID': CLIENT_ID, 'Content-Type': 'text/plain;charset=UTF-8' },
      body: JSON.stringify(body),
    });
    return (await answer.json()).data;
  }
  const askForToken = (variables) => ask({ operationName: 'PlaybackAccessToken_Template', query: TOKEN_QUERY, variables });

  async function openSession(player, { playerType, platform }) {
    const token = (await askForToken({ isLive: true, login: player.channel, isVod: false, vodID: '', playerType, platform }))?.streamPlaybackAccessToken;
    if (!token) return null;
    const url = new URL(player.masterUrl); // same options as the player's own request, so the same qualities
    url.searchParams.set('sig', token.signature);
    url.searchParams.set('token', token.value);
    url.searchParams.delete('parent_domains');
    if (url.searchParams.has('play_session_id')) {
      url.searchParams.set('play_session_id', crypto.randomUUID().replaceAll('-', ''));
    }
    const master = await request(url.href);
    const variants = master.ok ? tools.parseMaster(await master.text()) : [];
    return variants.length ? variants : null;
  }

  // The session for the next ad is opened before it is needed, see keepReading.
  function session(player, type) {
    if (!player.sessions.get(type)) {
      const opening = openSession(player, type).catch(() => null);
      player.sessions.set(type, opening);
      opening.then((variants) => {
        if (!variants && player.sessions.get(type) === opening) player.sessions.delete(type);
      });
    }
    return player.sessions.get(type);
  }

  // Whether a playlist of another session ends in enough of the live stream to be played. Once the ad has been on
  // screen in this break, a few segments will do: anything is better than the rest of the ad.
  function isUsable(player, model, from) {
    const needed = player.adBreak?.adShown || player.showing === 'held' ? RETURN_SEGMENTS_IN_AD : RETURN_SEGMENTS;
    return model.segments.length > 0 && (from === 0 || model.segments.length - from >= needed);
  }

  // Returns { type, model, from } if the session has the stream without an ad right now, else null. `tell` gets the
  // outcome in a few words, for the notes.
  async function readSession(player, type, wanted, tell = () => {}) {
    const openedEarlier = player.sessions.has(type);
    try {
      const variants = await session(player, type);
      const variant = variants && tools.pickVariant(variants, wanted);
      if (!variant) {
        tell(variants ? 'without this quality' : 'did not open');
        return null;
      }
      const response = await request(variant.url);
      if (!response.ok) {
        const isGone = response.status >= 400 && response.status < 500;
        throw Object.assign(new Error(`playlist answered ${response.status}`), { isGone });
      }
      const model = tools.parseMedia(await response.text(), type.name);
      const from = tools.liveTailStart(model);
      const usable = isUsable(player, model, from);
      // At the start of a stream the player has had nothing yet, and its own playlist may begin with an ad.
      const point = !player.last && from === 0 && tools.livePoint(model);
      if (point) livePoints.set(player.channel, { ...point, seenAt: now() });
      tell(usable ? 'no ad' : model.segments.length ? 'ad' : 'empty');
      return usable ? { type, model, from } : null;
    } catch (error) {
      // A session that Twitch no longer knows is opened again, once. After a dropped connection it is kept: it was read
      // before the break, and a new one would get the ad.
      if (error?.isGone) {
        player.sessions.delete(type);
        if (openedEarlier) return readSession(player, type, wanted, tell);
      }
      tell(describe(error));
      return null;
    }
  }

  // What counts is when a session's playlist is read for the first time. The player's first read starts an ad break for
  // this viewer on this channel, and for about a minute every session that is read for the first time gets it as well.
  // A session that was read before that stays free of it, and later on it is not given the mid-rolls either.
  // So two sessions are read once before the player gets to read anything, and now and then after that. The second one
  // is a spare: now and then a waiting session gets an ad of its own, and one that is opened only then often has it too.
  // Measured on 14 Dec 2026, during 3 breaks on 8 computers: 0 of 192 waiting sessions had an ad, and 48 of 168 new ones.
  // But some breaks reach every session of the channel, however long it was read before: in a report from 17 Dec 2026
  // both waiting sessions got the ad 6 and 14 seconds after the player, and every new one had it, for about 25 seconds.
  // Only Twitch's own picture-by-picture player of the channel was without it then, see otherPlayer.
  function waitingTypes(player) {
    const first = player.goodType ?? SESSION_TYPES[0];
    return [first, SESSION_TYPES.find((type) => type !== first)];
  }

  async function keepReading(player) {
    if (now() - player.lastKeptAt < KEEP_READING_MS) return;
    player.lastKeptAt = now();
    const sessions = {};
    const waiting = waitingTypes(player).map((type) => ({ type, name: type.name, outcome: 'did not open' }));
    const read = async (entry) => {
      const variants = await session(player, entry.type);
      // Any quality will do: the ad belongs to the session.
      if (variants) await readSession(player, entry.type, variants[0], (outcome) => (entry.outcome = outcome));
      // One with an ad is kept as well: it was read before the break, so it comes out of it sooner than a new one.
      const opened = player.sessions.has(entry.type) && (await session(player, entry.type));
      if (opened) sessions[entry.name] = opened;
    };
    await Promise.all(waiting.map(read));
    noteChange(player, 'waiting', `waiting sessions${which(player)}: ${listed(waiting)}`);
    if (!Object.keys(sessions).length) return;
    const current = { channel: player.channel, at: now(), sessions };
    savedSessions.set(player.channel, current);
    onSession(current);
  }

  function atMost(ms, promise) {
    let timer;
    const timeout = new Promise((resolve) => (timer = setTimeout(resolve, ms, null)));
    return Promise.race([promise, timeout]).finally(() => clearTimeout(timer));
  }

  async function findAdFree(player, wanted) {
    if (now() < player.searchAgainAt) return null;
    const asked = []; // what each session answered, for the notes
    const firstOf = (answers) => Promise.any(answers.map((answer) => answer.then((result) => result ?? Promise.reject()))).catch(() => null);
    const search = async () => {
      const waiting = waitingTypes(player);
      const others = SESSION_TYPES.filter((type) => !waiting.includes(type));
      const answers = [];
      const ask = (types, name) => {
        const asking = types.map((type) => {
          const entry = { name: name ?? type.name, outcome: 'no answer yet' };
          asked.push(entry);
          return readSession(player, type, wanted, (outcome) => (entry.outcome = outcome));
        });
        answers.push(...asking);
        return asking;
      };
      // A new session of the first type, next to the one that has an ad. Unlike the others, PS4 does not start with one.
      // One per break: a session opened during a break keeps the ad to the end of it, so a second new one is no better,
      // and the old one is kept, because it is the one that comes out of the break first.
      const renew = () => {
        player.renewed ??= { ...waiting[0], name: `new ${waiting[0].name}`, replaces: waiting[0] };
        ask([player.renewed]);
      };
      const lookFurther = () => {
        openRecording(player); // takes a moment, and is only used if all of this fails
        ask([waiting[1]]);
      };
      // The next step is taken when there is no answer without an ad, or none at all for a while.
      const steps = [() => ask([waiting[0]]), lookFurther, renew];
      if (player.onLastResort) steps.unshift(() => ask([LAST_RESORT]));
      for (const step of steps) {
        step();
        const found = await atMost(HEAD_START_MS, firstOf(answers));
        if (found) return found;
      }
      // Now it is most likely a break that reaches every session. The others are the last to be without it, and the player has
      // a second or two left to play.
      const elsewhere = otherPlayer(player, wanted);
      if (elsewhere) return elsewhere;
      const playlist = await readRecording(player, wanted);
      if (playlist) return { type: RECORDING, model: playlist, from: 0 };
      ask(others);
      const found = await atMost(HEAD_START_MS, firstOf(answers));
      if (found) return found;
      return (await firstOf(answers)) ?? (player.onLastResort ? null : ask([LAST_RESORT])[0]);
    };
    const found = await atMost(SEARCH_TIMEOUT_MS, search());
    if (found && found.type === player.renewed) {
      // The new session takes the place of the old one, which has an ad.
      const { replaces } = player.renewed;
      player.sessions.set(replaces, player.sessions.get(player.renewed));
      player.sessions.delete(player.renewed);
      player.renewed = null;
      found.type = replaces;
    }
    noteChange(player, 'search', `asked ${listed(asked)}: ${found ? `using ${found.type.name}` : 'none without an ad'}`);
    player.onLastResort = found?.type === LAST_RESORT;
    if (player.onLastResort) leaveLastResort(player, wanted);
    else if (SESSION_TYPES.includes(found?.type)) player.goodType = found.type;
    if (!found) player.searchAgainAt = now() + RETRY_MS;
    return found;
  }

  // The last resort looks bad, so it is only for as long as there is nothing better. Whether a waiting session has come out
  // of the break is looked up on the side: the player does not wait for it, and gets that session with its next request.
  function leaveLastResort(player, wanted) {
    if (now() < player.lookAgainAt) return;
    player.lookAgainAt = now() + RETRY_MS;
    for (const type of waitingTypes(player)) {
      readSession(player, type, wanted).then((better) => {
        if (!better || !player.onLastResort) return;
        player.onLastResort = false;
        player.goodType = type;
      });
    }
  }

  // Twitch can open a second player of the channel during a break, such as the picture-by-picture one next to the ad,
  // and its own playlist can be without the ad when every other session has it. This player can then play what that one
  // was given last. It is the viewer's own stream, so it costs no request; it can be in another worker of the page.
  function shareLive(player, variant, text) {
    const copy = { id: player.id, channel: player.channel, kind: player.kind, codec: variant.codec, height: variant.height, text, at: now() };
    liveCopies.set(player.id, copy);
    try {
      onLiveCopy(copy);
    } catch {}
  }

  // Returns { type, model, from } from the newest live playlist of another player of this channel, else null.
  function otherPlayer(player, wanted) {
    let best = null;
    for (const [id, copy] of liveCopies) {
      if (now() - copy.at > COPY_MS) liveCopies.delete(id);
      else if (id !== player.id && copy.channel === player.channel && copy.codec === wanted.codec) {
        const distance = (one) => Math.abs(one.height - wanted.height);
        if (!best || distance(copy) < distance(best)) best = copy;
      }
    }
    if (!best) return null;
    const model = tools.parseMedia(best.text, `player-${best.id}`);
    const from = tools.liveTailStart(model);
    if (!isUsable(player, model, from)) return null;
    return { type: { name: best.kind ? `${best.kind} player` : 'another player' }, model, from };
  }

  // Many channels let Twitch record the stream while it is live. That recording has no ads in it, also during a break that
  // reaches every session, but it is some seconds behind and comes in pieces of 10 seconds. So it is only used when nothing
  // else is without the ad. It is looked up once per break, as soon as the first waiting session has the ad.
  function openRecording(player) {
    player.recording ??= (async () => {
      try {
        const video = (await ask({ query: RECORDING_QUERY, variables: { login: player.channel } }))?.user?.stream?.archiveVideo;
        if (video?.status !== 'RECORDING') return { problem: 'the channel makes none' };
        const token = (await askForToken({ isLive: false, login: '', isVod: true, vodID: video.id, playerType: 'site', platform: 'web' }))?.videoPlaybackAccessToken;
        if (!token) return { problem: 'no access' };
        const url = new URL(`https://usher.ttvnw.net/vod/${encodeURIComponent(video.id)}.m3u8`);
        const codecs = new URL(player.masterUrl).searchParams.get('supported_codecs');
        const wanted = { allow_source: true, player_backend: 'mediaplayer', playlist_include_framerate: true, sig: token.signature, token: token.value };
        for (const [key, value] of Object.entries(codecs ? { ...wanted, supported_codecs: codecs } : wanted)) url.searchParams.set(key, value);
        const master = await request(url.href);
        // 403: only for subscribers. That is the streamer's choice.
        if (!master.ok) return { problem: `answered ${master.status}` };
        return { variants: tools.parseMaster(await master.text()), first: null, given: 0, model: null, readAt: -Infinity, grewAt: now() };
      } catch (error) {
        return { problem: describe(error) };
      }
    })();
    return player.recording;
  }

  // Returns the recording as a playlist for the player, or null if it cannot be used.
  async function readRecording(player, wanted, atOnce = false) {
    const recording = await openRecording(player);
    const livePoint = livePoints.get(player.channel);
    const refuse = (problem) => {
      recording.problem = problem;
      return null;
    };
    if (!recording.problem && !livePoint) refuse('place in the stream not known');
    const variant = recording.problem ? null : tools.pickVariant(recording.variants, wanted);
    if (!recording.problem && !variant) refuse('not in this video format');
    if (!recording.problem && (atOnce || now() - recording.readAt >= RECORDING_MS || recording.url !== variant.url)) {
      try {
        const response = await request(variant.url);
        if (!response.ok) throw new Error(`answered ${response.status}`);
        const model = tools.parseRecording(await response.text(), variant.url);
        const last = model?.segments.at(-1);
        if (!model) refuse('has an ad too');
        else if (!last) refuse('empty');
        else if (Boolean(last.map) !== Boolean(livePoint.map)) refuse('in another container');
        else if (/-unmuted\./.test(last.url)) refuse('has muted parts');
        else {
          if (model.end > (recording.model?.end ?? 0)) recording.grewAt = now();
          Object.assign(recording, { model, url: variant.url, readAt: now() });
        }
      } catch (error) {
        if (!recording.model || recording.url !== variant.url) refuse(describe(error)); // else the next try may do
      }
    }
    if (!recording.problem && now() - recording.grewAt > RECORDING_STUCK_MS) refuse('stopped');
    if (!recording.problem && recording.first === null) {
      const { segments, end } = recording.model;
      const lag = livePoint.at + (now() - livePoint.seenAt) / 1000 - end;
      if (lag < RECORDING_LAG[0] || lag > RECORDING_LAG[1]) refuse(`${Math.round(lag)} s behind`);
      else {
        // From where the player is, if that is recorded already. Else a little earlier, so that it has something to play.
        const next = segments.findIndex(({ at, duration }) => at + duration > livePoint.at + livePoint.duration);
        recording.first = Math.max(0, Math.min(next < 0 ? Infinity : next, segments.length - RECORDING_START));
        note(player, `the recording is ${Math.round(lag)} s behind`);
      }
    }
    if (recording.problem) {
      noteChange(player, 'recording', `recording: ${recording.problem}`);
      return null;
    }
    if (!atOnce) recording.given = recording.model.segments.length;
    return tools.recordingAsLive(recording.model, recording.first, livePoint);
  }

  // The player's own stream is back: goes on from the recording to that. The recording is read once more, because the player
  // may ask only every 10 seconds, and the live playlist may begin after what it has. A new piece is only used to fill such
  // a hole: a new one can be there each time the player asks, and with it the recording would stay ahead of the live stream
  // for good (seen on 30 Dec 2026). Returns null if the recording has to go on for a while.
  async function leaveRecording(player, variant, own, from) {
    const recording = await player.recording;
    const given = recording.given - recording.first; // what the player has already
    const newest = await readRecording(player, variant, true);
    if (!newest) return { model: own, from }; // it is gone: a part may be missing
    const live = own.segments.slice(from);
    const livePoint = livePoints.get(player.channel);
    const half = livePoint.duration / 2;
    const startOf = ({ seq }) => (seq === null ? Infinity : livePoint.at + (seq - livePoint.seq) * livePoint.duration);
    let best = null;
    for (let count = given; count <= newest.segments.length; count++) {
      const { at, duration } = recording.model.segments[recording.first + count - 1];
      const next = live.findIndex((segment) => startOf(segment) >= at + duration - half);
      if (next < 0) break;
      best = { count, next, hole: next === 0 && startOf(live[0]) > at + duration + half };
      if (!best.hole) break;
    }
    // Right after the ad, the recording gets to where the stream comes back within seconds. Later on, the hole only grows.
    if (!best || (best.hole && from > 0 && startOf(live[0]) < Infinity)) return null;
    const segments = [...newest.segments.slice(0, best.count), { ...live[best.next], discontinuity: true }, ...live.slice(best.next + 1)];
    return { model: { ...newest, segments, announced: own.announced, tail: own.tail }, from: 0 };
  }

  function createPlayer(url, login) {
    const channel = decodeURIComponent(login).toLowerCase();
    const { at, sessions = {} } = savedSessions.get(channel) ?? {};
    const waiting = now() - at < SAVED_MS ? SESSION_TYPES.filter((type) => sessions[type.name]) : [];
    return {
      id: crypto.randomUUID(),
      channel,
      kind: playerKind(url),
      fromBefore: waiting.length > 0,
      masterUrl: url,
      variants: [],
      sessions: new Map(waiting.map((type) => [type, Promise.resolve(sessions[type.name])])), // type -> promise of its variants
      goodType: null,
      onLastResort: false, // while a break is played from LAST_RESORT, see leaveLastResort
      lookAgainAt: 0,
      renewed: null, // the new session opened in this break, see findAdFree
      recording: null, // promise of the recording used in this break, see openRecording
      searchAgainAt: 0,
      lastKeptAt: -Infinity,
      serve: tools.createTrack(),
      showing: 'live', // 'live': own session, 'backup': second session, 'recording', 'held': a still picture, 'ad': an ad we could not avoid
      last: null, // the newest playlist served: { text, at, url }
      detour: null, // set while the player is kept away from a quality because of an ad: { sawAd, at }
      leaving: null, // the quality the player was asked to leave and still asks for: { url, since, release }
      adBreak: null, // for the notes, while ads are in the player's own playlist: { at, times, what, since }
      noted: {}, // the last note of each kind, see noteChange
    };
  }

  // The page goes to another channel. Its player asks for the stream about 0.3 seconds after the click, and would then wait
  // for the waiting sessions: 0.4 seconds, measured on 23 Dec 2026. Opened at the click, they are nearly ready by then.
  // They need the options in the address of a stream, which are the same for every channel, so the last one will do.
  let expected = null; // { player, ready }
  function expect(login) {
    const channel = login.toLowerCase();
    const last = players.at(-1);
    if (!enabled || !last || last.channel === channel || expected?.player.channel === channel) return;
    if (now() - savedSessions.get(channel)?.at < SAVED_MS) return; // createPlayer goes on with those
    const url = new URL(last.masterUrl);
    url.pathname = url.pathname.replace(/[^/]+(?=\.m3u8$)/, channel);
    url.searchParams.delete('acmb'); // names the page of the last channel
    const player = Object.assign(createPlayer(url.href, channel), { kind: null });
    expected = { player, ready: keepReading(player) };
  }

  // Returns the player for a master playlist, and a promise for when its waiting sessions have been read.
  function startPlayer(url, login) {
    const player = createPlayer(url, login);
    if (!enabled) return { player };
    if (expected?.player.channel !== player.channel) return { player, ready: keepReading(player) };
    const { player: early, ready } = expected;
    expected = null;
    if (now() - early.lastKeptAt >= KEEP_READING_MS) return { player, ready: keepReading(player) };
    Object.assign(early, { masterUrl: url, kind: player.kind });
    const retry = () => {
      if (waitingTypes(early).every((type) => early.sessions.has(type))) return;
      early.lastKeptAt = -Infinity; // one did not open: try again with the player's own address
      return keepReading(early);
    };
    return { player: early, ready: ready.then(retry) };
  }

  // The kind of player, such as "site", or "picture-by-picture" for the small one next to an ad. Only this one field is
  // read from the token, and it is used for the notes alone.
  function playerKind(url) {
    try {
      const kind = JSON.parse(new URL(url).searchParams.get('token')).player_type;
      return /^[\w-]{1,30}$/.test(kind) ? kind : null;
    } catch {
      return null;
    }
  }

  function onMaster(player, text) {
    player.variants = tools.parseMaster(text);
    const kind = player.kind ? ` for the ${player.kind} player` : '';
    note(player, `opened the stream${kind}: ${player.variants.length} qualities${player.fromBefore ? ', waiting sessions ready' : ''}`);
    players.push(player);
    for (const variant of player.variants) playlists.set(variant.url, { player, variant });
    if (players.length > MAX_PLAYERS) {
      const old = players.shift();
      for (const [key, entry] of playlists) if (entry.player === old) playlists.delete(key);
    }
    return text;
  }

  // Twitch only gives 1440p to viewers who are logged in, and it comes in another video format. The second session
  // is anonymous, so there the player has to move to a quality that both have for the length of the ad.
  // Returns { target, canStay }: the best such quality, and whether the player can stay at the one it asks for now.
  // Returns null if the second session has every quality.
  async function qualityForAd(player, wanted) {
    // Before the first ad it is not known which session will be used, but the waiting ones have the same qualities.
    const openings = (player.goodType ? [player.goodType] : waitingTypes(player)).map((type) => session(player, type));
    const variants = await Promise.any(openings.map((opening) => opening.then((found) => found ?? Promise.reject()))).catch(() => null);
    if (!variants) return null;
    const own = player.variants.filter(({ height }) => height > 0);
    const shared = own.filter((variant) => tools.pickVariant(variants, variant));
    if (!shared.length || shared.length === own.length) return null;
    const canStay = tools.pickVariant(variants, wanted) !== null;
    const height = canStay ? Math.max(...own.map((variant) => variant.height)) : wanted.height;
    const distance = (variant) => Math.abs(variant.height - height);
    return { target: shared.sort((a, b) => distance(a) - distance(b))[0], canStay };
  }

  // Asks the player to move. Returns what to answer to its request for the old quality, or null once it takes too long.
  async function moveAway(player, variant, target, text) {
    player.detour ??= { sawAd: false, at: now() };
    player.leaving ??= { url: variant.url, since: now() };
    const waited = now() - player.leaving.since;
    if (waited >= MOVE_MS) return null;
    const isPlaying = player.last?.url === variant.url && waited < SMOOTH_MS;
    setQuality({ master: player.masterUrl, id: target.id, how: isPlaying ? 'smooth' : 'now' });
    noteChange(player, 'move', `asked the player to move to ${target.id} for the ad`);
    if (isPlaying) return player.last.text; // it has some seconds left to play
    let timer;
    const moved = await new Promise((resolve) => {
      player.leaving.release = () => resolve(true);
      timer = setTimeout(resolve, MOVE_MS - waited, false);
    });
    clearTimeout(timer);
    return moved ? text : null;
  }

  function endDetour(player) {
    player.detour = null;
    setQuality({ master: player.masterUrl, id: null });
    player.noted.move = null;
    note(player, 'gave the player its own quality back');
  }

  // For the notes: how long the player got each kind of playlist during a break.
  function tally(player, what) {
    const { adBreak } = player;
    if (!adBreak) return;
    if (adBreak.what) adBreak.times[adBreak.what] = (adBreak.times[adBreak.what] ?? 0) + now() - adBreak.since;
    adBreak.what = what;
    adBreak.since = now();
  }

  // Notes what the player is given, if that is new, and passes it on.
  function gave(player, what, text, answer) {
    if (player.adBreak) {
      tally(player, what);
      noteChange(player, 'gave', text);
    }
    return answer;
  }

  // `how`: 'live' when the player's own stream is back, 'quiet' when the player stopped asking for playlists.
  function endBreak(player, how) {
    if (how === 'live') tally(player, null);
    const { at, since, times, replaced, adShown, held } = player.adBreak;
    if (replaced && !adShown && !held) onBlocked(); // a break that the viewer noticed does not count
    const parts = Object.entries(times).map(([what, ms]) => `${what} ${seconds(ms)}`);
    const ended = how === 'live' ? "back on the player's own stream" : 'this player stopped asking for playlists';
    note(player, `${ended} after ${seconds((how === 'live' ? now() : since) - at)}: ${parts.join(', ') || 'nothing played'}`);
    player.adBreak = null;
    player.onLastResort = false;
    player.recording = null;
    if (player.renewed) player.sessions.delete(player.renewed);
    player.renewed = null;
  }

  async function onPlaylist({ player, variant }, text, signal) {
    // Twitch can play a break in a player of its own and close it afterwards: that break is over too.
    for (const other of players) if (other.adBreak && other !== player && now() - other.adBreak.since > QUIET_MS) endBreak(other, 'quiet');
    const serve = (model, from, keepAll) => {
      const served = player.serve(model, from, enabled, keepAll);
      const point = from === 0 && tools.livePoint(model);
      if (point) livePoints.set(player.channel, { ...point, seenAt: now() });
      if (served) player.last = { text: served, at: now(), url: variant.url };
      else if (player.adBreak) noteChange(player, 'gave', 'repeated the last playlist: the new one was too old');
      // If a playlist is too old to use, repeat the newest one: anything else could have numbers that go back.
      return player.last?.text ?? text;
    };
    if (player.leaving && player.leaving.url !== variant.url) {
      player.leaving.release?.();
      player.leaving = null;
    }
    const own = tools.parseMedia(text);
    const tailStart = tools.liveTailStart(own);
    const liveCount = own.segments.length - tailStart;
    const liveAgain = liveCount >= (player.showing === 'held' ? RETURN_SEGMENTS_IN_AD : RETURN_SEGMENTS);
    const inAd = tailStart > 0 && !liveAgain;
    const adAnnounced = own.announced.some(({ discontinuity }) => discontinuity);
    if (inAd && enabled && !player.adBreak) {
      player.adBreak = { at: now(), times: {}, what: null, since: now() };
      player.noted = { waiting: player.noted.waiting };
      note(player, `ad break at ${variant.id || `${variant.height}p`}${which(player)}`);
    }
    if (inAd) liveCopies.delete(player.id);

    if (enabled && (inAd || adAnnounced)) {
      const { target, canStay } = (await qualityForAd(player, variant)) ?? {};
      // An announced ad is some seconds away: a player that is new to this quality can start on those first.
      const canWait = canStay || (!inAd && player.last?.url !== variant.url);
      if (target && canWait && !player.detour) {
        // Auto would go up to 1440p in the middle of the ad, and a player that waits for a playlist cannot turn back.
        player.detour = { sawAd: false, at: now() };
        setQuality({ master: player.masterUrl, id: target.id, how: 'limit' });
        note(player, `kept the player at ${target.id} or lower for the ad`);
      }
      const answer = target && !canWait && (await moveAway(player, variant, target, text));
      if (inAd && answer) return gave(player, 'quality change', 'gave the player time to change its quality', answer);
    }
    if (player.detour) {
      player.detour.sawAd ||= inAd;
      const isOver = player.detour.sawAd ? liveCount >= RETURN_SEGMENTS + 2 : now() - player.detour.at > 5 * MOVE_MS;
      if (!enabled || (isOver && !adAnnounced)) endDetour(player);
    }

    // Once the recording plays, it goes on until the player's own stream is back. Going to and fro would repeat a part each time.
    if (player.showing === 'recording' && player.recording && enabled) {
      const joined = liveAgain && (await leaveRecording(player, variant, own, tailStart));
      if (joined) {
        player.showing = 'live';
        if (player.adBreak) endBreak(player, 'live');
        keepReading(player);
        shareLive(player, variant, text);
        return serve(joined.model, joined.from, true);
      }
      const playlist = await readRecording(player, variant);
      if (playlist) {
        keepReading(player);
        return gave(player, 'recording', "playing the stream's recording", serve(playlist, 0, true));
      }
    }

    // An ad on screen that has come to its end in the player's own playlist as well is left to finish there.
    if (inAd && enabled && !(player.showing === 'ad' && liveCount > 0)) {
      const backup = (await findAdFree(player, variant)) ?? otherPlayer(player, variant);
      if (signal?.aborted) {
        noteChange(player, 'gave', 'the player stopped waiting for a playlist');
        return text; // the player gave up on this request: nobody will see the answer
      }
      if (backup?.type === RECORDING) {
        player.showing = 'recording';
        player.adBreak.replaced = true;
        return gave(player, 'recording', "playing the stream's recording", serve(backup.model, 0, true));
      }
      if (backup) {
        player.showing = 'backup';
        player.adBreak.replaced = true;
        keepReading(player); // a break can last for minutes, and the spare has to stay ready
        const answer = serve(backup.model, backup.from);
        return gave(player, 'second stream', `playing the second stream (${backup.type.name})`, answer);
      }
      const { last } = player;
      if (player.showing === 'backup' && last.url === variant.url && now() - last.at < HOLD_MS) {
        player.searchAgainAt = 0;
        return gave(player, 'last playlist', 'repeating the last playlist until the second stream answers', last.text);
      }
    }

    // Finished ads stay listed in front of the live segments for a while: cut them off, unless the player is in them.
    if (tailStart === 0 || (liveAgain && player.showing !== 'ad')) {
      if (player.showing !== 'live') player.searchAgainAt = 0;
      player.showing = 'live';
      if (player.adBreak) endBreak(player, 'live');
      if (enabled) {
        keepReading(player); // never throws, and the player does not wait for it
        shareLive(player, variant, text);
      }
      return serve(own, tailStart);
    }
    // Nothing is without the ad. The player has played what it had, and waits with the last picture if it gets nothing new.
    // Only for a playlist that says itself that it has an ad: should Twitch change its marks, the stream must not stop.
    if (enabled && holdAds && player.last && player.showing !== 'ad' && tools.hasAd(own) && now() - player.adBreak.at < HOLD_AD_MS) {
      player.showing = 'held';
      player.adBreak.held = true;
      return gave(player, 'still picture', 'keeping the picture still: no stream without the ad', player.last.text);
    }
    player.showing = 'ad'; // once an ad is on screen it plays out, unless an ad-free session turns up
    if (player.adBreak) player.adBreak.adShown = true;
    return gave(player, 'ad', 'playing the ad: no stream without it', serve(own));
  }

  async function hookedFetch(input, init) {
    const url = (typeof input === 'string' ? input : (input?.url ?? String(input))).trim();
    const channel = MASTER_URL.exec(url)?.[1];
    const playlist = playlists.get(url);
    const { player, ready } = channel ? startPlayer(url, channel) : {};
    const firstRead = ready && atMost(FIRST_READ_MS, ready); // at the same time as the request itself
    // After a sleep, Twitch takes the player for a new viewer: the waiting sessions have to be read first once more.
    const owner = playlist?.player;
    if (owner && enabled && !owner.adBreak && now() - owner.lastKeptAt > SAVED_MS) await atMost(FIRST_READ_MS, keepReading(owner));
    const response = await fetch(input, init);
    if (!channel && !notedOddStream && /^https:\/\/usher\.ttvnw\.net\/(?!vod\/)/.test(url)) {
      // A live stream that AdParry cannot read: its ads would play.
      notedOddStream = true;
      note(null, 'the player opened a stream in a way that AdParry does not know');
    }
    if (!channel && !playlist) {
      // Should Twitch move the player to a playlist it did not list, its ads would play: worth a note.
      const inBreak = /\.m3u8(?:$|[?#])/.test(url) && players.find((one) => one.adBreak);
      if (inBreak) noteChange(inBreak, 'unknown', 'the player asked for a playlist that AdParry did not know');
      return response;
    }
    if (!response.ok) {
      if (playlist?.player.adBreak) note(playlist.player, `Twitch answered ${response.status} to the player's own playlist`);
      return response;
    }

    const text = await response.text();
    let body = text;
    try {
      await firstRead;
      body = player ? onMaster(player, text) : await onPlaylist(playlist, text, init?.signal ?? input?.signal);
    } catch (error) {
      console.warn('[AdParry] left a playlist unchanged:', error);
      const owner = player || playlist.player;
      note(owner, `left a playlist unchanged: ${describe(error)}`);
    }
    const headers = new Headers(response.headers);
    headers.delete('content-length');
    headers.delete('content-encoding');
    const reply = new Response(body, { status: response.status, statusText: response.statusText, headers });
    Object.defineProperty(reply, 'url', { value: response.url });
    return reply;
  }

  return {
    fetch: hookedFetch,
    expect, // the page goes to this channel
    setEnabled(value) {
      enabled = value;
    },
    setHoldAds(value) {
      holdAds = value;
    },
    // The newest live playlist of a player in another worker of the page, see shareLive.
    addLiveCopy(copy) {
      if (copy && typeof copy.id === 'string' && typeof copy.text === 'string') liveCopies.set(copy.id, copy);
    },
  };
}

if (typeof module === 'object') module.exports = { createWorkerHook };
else (globalThis.__adParryParts ??= {}).createWorkerHook = createWorkerHook;
