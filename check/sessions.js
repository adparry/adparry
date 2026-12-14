// SPDX-License-Identifier: GPL-3.0-only
// Watches channels without a browser and notes which kinds of session get an ad while the viewer's own session has one.
// usage: node check/sessions.js <minutes> <channel,...>
const { createPlaylistTools } = require(process.env.TOOLS ?? '../extension/src/playlist.js');
const tools = createPlaylistTools();
const [minutes, list] = process.argv.slice(2);
const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));
const TOKEN_QUERY = `query PlaybackAccessToken_Template($login: String!, $isLive: Boolean!, $vodID: ID!, $isVod: Boolean!, $playerType: String!, $platform: String!) {
  streamPlaybackAccessToken(channelName: $login, params: {platform: $platform, playerBackend: "mediaplayer", playerType: $playerType}) @include(if: $isLive) { value signature }
  videoPlaybackAccessToken(id: $vodID, params: {platform: $platform, playerBackend: "mediaplayer", playerType: $playerType}) @include(if: $isVod) { value signature }
}`;
const get = (url, init) => fetch(url, { ...init, signal: AbortSignal.timeout(6000) });

async function open(channel, playerType, platform) {
  const answer = await get('https://gql.twitch.tv/gql', {
    method: 'POST',
    headers: { 'Client-ID': 'kimne78kx3ncx6brgo4mv6wki5h1ko', 'Content-Type': 'text/plain;charset=UTF-8' },
    body: JSON.stringify({ operationName: 'PlaybackAccessToken_Template', query: TOKEN_QUERY, variables: { isLive: true, login: channel, isVod: false, vodID: '', playerType, platform } }),
  });
  const token = (await answer.json()).data?.streamPlaybackAccessToken;
  if (!token) return null;
  const url = new URL(`https://usher.ttvnw.net/api/v2/channel/hls/${channel}.m3u8`);
  const options = { allow_source: 'true', allow_audio_only: 'true', fast_bread: 'true', player_backend: 'mediaplayer', playlist_include_framerate: 'true', supported_codecs: 'h264', sig: token.signature, token: token.value, p: String(Math.floor(Math.random() * 1e7)), platform: 'web' };
  for (const [key, value] of Object.entries(options)) url.searchParams.set(key, value);
  const master = await get(url);
  return master.ok ? (tools.parseMaster(await master.text()).find((variant) => variant.height)?.url ?? null) : null;
}

// '.' live, 'A' in an ad, 'a' live again but an ad is still listed, '?' no answer
async function read(url) {
  if (!url) return '?';
  try {
    const response = await get(url);
    if (!response.ok) return '?';
    const model = tools.parseMedia(await response.text());
    const from = tools.liveTailStart(model);
    return from === 0 ? '.' : from === model.segments.length ? 'A' : 'a';
  } catch {
    return '?';
  }
}

// [name, player type, platform, seconds between readings while there is no ad]
const KEPT = [
  ['ps4 every 30 s', 'site', 'ps4', 30],
  ['ps4 every 4 s', 'site', 'ps4', 4],
  ['ps5 every 30 s', 'site', 'ps5', 30],
  ['embed every 30 s', 'embed', 'web', 30],
  ['popout every 30 s', 'popout', 'web', 30],
  ['autoplay android', 'autoplay', 'android', 30],
  ['pbp every 30 s', 'picture-by-picture', 'web', 30],
  ['frontpage', 'frontpage', 'web', 30],
];
const FRESH = [['site', 'ps4'], ['site', 'ps5'], ['embed', 'web'], ['popout', 'web'], ['autoplay', 'android'], ['picture-by-picture', 'web'], ['frontpage', 'web']];

async function watch(channel) {
  const say = (text) => console.log(`${channel.padEnd(10)} ${text}`);
  const kept = await Promise.all(KEPT.map(async ([name, type, platform, every]) => ({ name, every: every * 1000, at: 0, state: '?', ads: 0, clean: 0, line: '', url: await open(channel, type, platform).catch(() => null) })));
  for (const session of kept) session.state = await read(session.url);
  const own = await open(channel, 'site', 'web').catch(() => null);
  if (!own) return say('not live');
  const start = Date.now();
  const fresh = Object.fromEntries(FRESH.map((type) => [type.join('/'), '']));
  let ownLine = '';
  let breaks = 0;
  let before = '.';
  for (let tick = 0; Date.now() - start < minutes * 60_000; tick++) {
    const at = Date.now();
    const state = await read(own);
    if (state === 'A' && before !== 'A') {
      breaks += 1;
      say(`break ${breaks} begins at ${Math.round((at - start) / 1000)} s`);
    }
    const busy = state === 'A' || before === 'A';
    await Promise.all(kept.map(async (session) => {
      if (!busy && at - session.at < session.every) return;
      session.at = at;
      session.state = await read(session.url);
      if (busy) session.line += session.state;
      else if (session.state === 'A') say(`${session.name} has an ad at ${Math.round((at - start) / 1000)} s while the own session has none`);
    }));
    if (busy) ownLine += state;
    if (busy && tick % 2 === 0) {
      await Promise.all(FRESH.map(async (type) => (fresh[type.join('/')] += await read(await open(channel, ...type).catch(() => null)))));
    }
    if (before === 'A' && state !== 'A') {
      say(`  ${'own'.padEnd(26)} ${ownLine}`);
      for (const session of kept) say(`  kept ${session.name.padEnd(21)} ${session.line}`);
      for (const [name, line] of Object.entries(fresh)) say(`  new  ${name.padEnd(21)} ${line}`);
      ownLine = '';
      for (const session of kept) session.line = '';
      for (const name of Object.keys(fresh)) fresh[name] = '';
    }
    before = state;
    await sleep(Math.max(0, 4000 - (Date.now() - at)));
  }
  say(`watched ${minutes} minutes, ${breaks} breaks`);
}

(async () => {
  const where = await get('https://ipinfo.io/json').then((r) => r.json()).then((r) => `${r.country} ${r.region}`).catch(() => 'unknown');
  console.log(`computer in: ${where}`);
  await Promise.all(list.split(',').map((channel) => watch(channel).catch((error) => console.log(channel, 'stopped:', error.message))));
})();
