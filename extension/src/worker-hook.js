// SPDX-License-Identifier: GPL-3.0-only
// Copyright (C) 2026 Grene98 and AdParry contributors
// The fetch hook that runs inside Twitch's player worker. When the player's playlist has an ad in it, the player
// gets the same moments of the same stream from a second, anonymous session instead.
// Like createPlaylistTools, this is sent to the worker as source text and must not use anything outside itself.
function createWorkerHook(options) {
  'use strict';
  const { tools, fetch, onBlocked, setQuality = () => {}, saved = [], onSession = () => {}, now = Date.now } = options;
  let enabled = options.enabled !== false;

  // If ads come back, Twitch has probably started putting them in these too: this list is the first thing to update.
  // Tried in this order. PS4 comes first because it never starts an ad break itself, see keepReading. The others do, and
  // their break then also goes to a PS4 session that is read for the first time (checked 14 Dec 2026).
  const SESSION_TYPES = [
    { playerType: 'site', platform: 'ps4' },
    { playerType: 'site', platform: 'ps5' },
    { playerType: 'embed', platform: 'web' },
    { playerType: 'popout', platform: 'web' },
  ];
  const LAST_RESORT = { playerType: 'autoplay', platform: 'android' }; // 360p at most
  const CLIENT_ID = 'kimne78kx3ncx6brgo4mv6wki5h1ko'; // Twitch's public website id, the same for everyone
  const TOKEN_QUERY = `query PlaybackAccessToken_Template($login: String!, $isLive: Boolean!, $vodID: ID!, $isVod: Boolean!, $playerType: String!, $platform: String!) {
    streamPlaybackAccessToken(channelName: $login, params: {platform: $platform, playerBackend: "mediaplayer", playerType: $playerType}) @include(if: $isLive) { value signature }
    videoPlaybackAccessToken(id: $vodID, params: {platform: $platform, playerBackend: "mediaplayer", playerType: $playerType}) @include(if: $isVod) { value signature }
  }`;
  const MASTER_URL = /^https:\/\/usher\.ttvnw\.net\/api\/(?:v2\/)?channel\/hls\/([^/?]+)\.m3u8/;
  const REQUEST_TIMEOUT_MS = 3000;
  const SEARCH_TIMEOUT_MS = 4000; // the player is waiting for its playlist all this time
  const RETRY_MS = 6000; // pause between searches once no ad-free session was found
  const FIRST_READ_MS = 2000; // how long a stream may start later to have the second session read first
  const KEEP_READING_MS = 30_000; // how often the waiting session is read between ads, see keepReading
  const SAVED_MS = 120_000; // how long after its last reading a saved session is used again: longer than a break lasts
  const HOLD_MS = 6000; // repeat the last good playlist this long if the second session has a hiccup
  const RETURN_SEGMENTS = 6; // live segments a session needs after an ad before it can be played again
  const MOVE_MS = 5000; // time the player gets to move to a quality that the second session has
  const SMOOTH_MS = 3000; // the first part of that time, in which it can go on playing what it has
  const MAX_PLAYERS = 8;

  const players = []; // one per master playlist the page loads
  const playlists = new Map(); // playlist URL -> { player, variant }
  // The second session of each channel, so that a player that is loaded again in the middle of a break can go on with it.
  const savedSessions = new Map(saved.map((session) => [session.channel, session])); // channel -> { channel, at, variants }

  const request = (url, init) =>
    fetch(url, { credentials: 'omit', ...init, signal: AbortSignal.timeout(REQUEST_TIMEOUT_MS) });

  async function openSession(player, { playerType, platform }) {
    const answer = await request('https://gql.twitch.tv/gql', {
      method: 'POST',
      headers: { 'Client-ID': CLIENT_ID, 'Content-Type': 'text/plain;charset=UTF-8' },
      body: JSON.stringify({
        operationName: 'PlaybackAccessToken_Template',
        query: TOKEN_QUERY,
        variables: { isLive: true, login: player.channel, isVod: false, vodID: '', playerType, platform },
      }),
    });
    const token = (await answer.json()).data?.streamPlaybackAccessToken;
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
    if (!player.sessions.has(type)) {
      const opening = openSession(player, type).catch(() => null);
      player.sessions.set(type, opening);
      opening.then((variants) => {
        if (!variants && player.sessions.get(type) === opening) player.sessions.delete(type);
      });
    }
    return player.sessions.get(type);
  }

  // Returns { type, model, from } if the session has the stream without an ad right now, else null.
  async function readSession(player, type, wanted) {
    const openedEarlier = player.sessions.has(type);
    try {
      const variants = await session(player, type);
      const variant = variants && tools.pickVariant(variants, wanted);
      if (!variant) return null;
      const response = await request(variant.url);
      if (!response.ok) throw new Error(`playlist answered ${response.status}`);
      const model = tools.parseMedia(await response.text(), `${type.playerType}/${type.platform}`);
      const from = tools.liveTailStart(model);
      const usable = model.segments.length > 0 && (from === 0 || model.segments.length - from >= RETURN_SEGMENTS);
      return usable ? { type, model, from } : null;
    } catch {
      player.sessions.delete(type);
      return openedEarlier ? readSession(player, type, wanted) : null; // it may have expired: try once with a new one
    }
  }

  // What counts is when a session's playlist is read for the first time. The player's first read starts an ad break for
  // this viewer on this channel, and for about a minute every session that is read for the first time gets it as well.
  // A session that was read before that stays free of it, and later on it is not given the mid-rolls either.
  // So the second session is read once before the player gets to read anything, and now and then after that.
  // Measured on 14 Dec 2026: during a break, 4 of 4 sessions read just before it had no ad, and all the others had it.
  async function keepReading(player) {
    if (now() - player.lastKeptAt < KEEP_READING_MS) return;
    player.lastKeptAt = now();
    const type = player.goodType ?? SESSION_TYPES[0];
    const variants = await session(player, type);
    if (!variants) return;
    const found = await readSession(player, type, variants[0]); // any quality will do: the ad belongs to the session
    if (!found || type !== SESSION_TYPES[0]) return;
    const current = { channel: player.channel, at: now(), variants: await session(player, type) };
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
    const read = (type) => readSession(player, type, wanted);
    const search = async () => {
      const first = player.goodType ?? SESSION_TYPES[0];
      const found = await read(first);
      if (found) return found;
      // Take the first answer without an ad, so that one slow session cannot hold up the others.
      const others = SESSION_TYPES.filter((type) => type !== first);
      const answers = others.map((type) => read(type).then((result) => result ?? Promise.reject()));
      return Promise.any(answers).catch(() => read(LAST_RESORT));
    };
    const found = await atMost(SEARCH_TIMEOUT_MS, search());
    if (found) player.goodType = found.type;
    else player.searchAgainAt = now() + RETRY_MS;
    return found;
  }

  function createPlayer(url, login) {
    const channel = decodeURIComponent(login).toLowerCase();
    const { at, variants } = savedSessions.get(channel) ?? {};
    const isFresh = now() - at < SAVED_MS;
    return {
      channel,
      masterUrl: url,
      variants: [],
      sessions: new Map(isFresh ? [[SESSION_TYPES[0], Promise.resolve(variants)]] : []), // type -> promise of its variants
      goodType: null,
      searchAgainAt: 0,
      lastKeptAt: -Infinity,
      serve: tools.createTrack(),
      showing: 'live', // 'live': own session, 'backup': second session, 'ad': an ad we could not avoid
      last: null, // the newest playlist served: { text, at, url }
      detour: null, // set while the player is kept away from a quality because of an ad: { sawAd, at }
      leaving: null, // the quality the player was asked to leave and still asks for: { url, since, release }
    };
  }

  function onMaster(player, text) {
    player.variants = tools.parseMaster(text);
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
    const variants = await session(player, player.goodType ?? SESSION_TYPES[0]);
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
  }

  async function onPlaylist({ player, variant }, text, signal) {
    const serve = (model, from) => {
      const served = player.serve(model, from, enabled);
      if (served) player.last = { text: served, at: now(), url: variant.url };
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
    const liveAgain = liveCount >= RETURN_SEGMENTS;
    const inAd = tailStart > 0 && !liveAgain;
    const adAnnounced = own.announced.some(({ discontinuity }) => discontinuity);

    if (enabled && (inAd || adAnnounced)) {
      const { target, canStay } = (await qualityForAd(player, variant)) ?? {};
      // An announced ad is some seconds away: a player that is new to this quality can start on those first.
      const canWait = canStay || (!inAd && player.last?.url !== variant.url);
      if (target && canWait && !player.detour) {
        // Auto would go up to 1440p in the middle of the ad, and a player that waits for a playlist cannot turn back.
        player.detour = { sawAd: false, at: now() };
        setQuality({ master: player.masterUrl, id: target.id, how: 'limit' });
      }
      const answer = target && !canWait && (await moveAway(player, variant, target, text));
      if (inAd && answer) return answer;
    }
    if (player.detour) {
      player.detour.sawAd ||= inAd;
      const isOver = player.detour.sawAd ? liveCount >= RETURN_SEGMENTS + 2 : now() - player.detour.at > 5 * MOVE_MS;
      if (!enabled || (isOver && !adAnnounced)) endDetour(player);
    }

    if (inAd && enabled) {
      const backup = await findAdFree(player, variant);
      if (signal?.aborted) return text; // the player gave up on this request: nobody will see the answer
      if (backup) {
        if (player.showing !== 'backup') onBlocked();
        player.showing = 'backup';
        return serve(backup.model, backup.from);
      }
      const { last } = player;
      if (player.showing === 'backup' && last.url === variant.url && now() - last.at < HOLD_MS) {
        player.searchAgainAt = 0;
        return last.text;
      }
    }

    // Finished ads stay listed in front of the live segments for a while: cut them off, unless the player is in them.
    if (tailStart === 0 || (liveAgain && player.showing !== 'ad')) {
      if (player.showing !== 'live') player.searchAgainAt = 0;
      player.showing = 'live';
      if (enabled) keepReading(player); // never throws, and the player does not wait for it
      return serve(own, tailStart);
    }
    player.showing = 'ad'; // once an ad is on screen it plays out, unless an ad-free session turns up
    return serve(own);
  }

  async function hookedFetch(input, init) {
    const url = (typeof input === 'string' ? input : (input?.url ?? String(input))).trim();
    const channel = MASTER_URL.exec(url)?.[1];
    const playlist = playlists.get(url);
    const player = channel && createPlayer(url, channel);
    const firstRead = player && enabled && atMost(FIRST_READ_MS, keepReading(player)); // at the same time as the request itself
    const response = await fetch(input, init);
    if ((!channel && !playlist) || !response.ok) return response;

    const text = await response.text();
    let body = text;
    try {
      await firstRead;
      body = player ? onMaster(player, text) : await onPlaylist(playlist, text, init?.signal ?? input?.signal);
    } catch (error) {
      console.warn('[AdParry] left a playlist unchanged:', error);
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
    setEnabled(value) {
      enabled = value;
    },
  };
}

if (typeof module === 'object') module.exports = { createWorkerHook };
else (globalThis.__adParryParts ??= {}).createWorkerHook = createWorkerHook;
