// SPDX-License-Identifier: GPL-3.0-only
// Opens replacements, then the viewer's own session, then a second own session, and notes who gets an ad. One sign every 2 s.
// usage: node check/second-load.js <channel,...> <seconds until the second load, 0 = none> <type/platform> <seconds>
const { createPlaylistTools } = require(process.env.TOOLS ?? '../extension/src/playlist.js');
const tools = createPlaylistTools();
const [list, secondAt = '13', secondType = 'site/web', total = '70'] = process.argv.slice(2);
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


const KEPT = [['site', 'ps4'], ['site', 'ps4'], ['site', 'ps5'], ['embed', 'web'], ['popout', 'web'], ['autoplay', 'android'], ['picture-by-picture', 'web']];

async function watch(channel) {
  const all = [];
  const add = async (name, type, platform) => {
    const session = { name, line: ' '.repeat(all[0]?.line.length ?? 0), url: await open(channel, type, platform).catch(() => null) };
    all.push(session);
    return session;
  };
  for (const [type, platform] of KEPT) {
    const session = await add(`kept ${type}/${platform}`, type, platform);
    session.first = await read(session.url);
  }
  await add('own', 'site', 'web');
  const start = Date.now();
  let second = Number(secondAt);
  while (Date.now() - start < Number(total) * 1000) {
    const at = Date.now();
    if (second && at - start >= second * 1000) {
      second = 0;
      await add('own, second load', ...secondType.split('/'));
    }
    await Promise.all(all.map(async (session) => (session.line += await read(session.url))));
    await sleep(Math.max(0, 2000 - (Date.now() - at)));
  }
  console.log([`${channel}, second load ${Number(secondAt) ? `at ${secondAt} s as ${secondType}` : 'none'}`, ...all.map(({ name, first = ' ', line }) => `  ${name.padEnd(28)} ${first} ${line}`)].join('\n'));
}
(async () => {
  const where = await get('https://ipinfo.io/json').then((r) => r.json()).then((r) => `${r.country} ${r.region}`).catch(() => 'unknown');
  console.log(`computer in: ${where}`);
  await Promise.all(list.split(',').map((channel) => watch(channel).catch((error) => console.log(channel, 'stopped:', error.message))));
})();
