// SPDX-License-Identifier: GPL-3.0-only
// Opens a waiting PS4 session and the viewer's own one, in three ways, until the PS4 session gets an ad. Then opens new ones.
// usage: node check/trigger.js <channel,...> <rounds>
const { createPlaylistTools } = require(process.env.TOOLS ?? '../extension/src/playlist.js');
const tools = createPlaylistTools();
const list = process.argv[2].split(',');
const rounds = Number(process.argv[3]);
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


const WAYS = {
  // Twitch's page opens a small second player during some ads
  'small player at 11 s': { before: [], later: ['picture-by-picture', 'web', 3] },
  'small player at 4 s': { before: [], later: ['picture-by-picture', 'web', 1] },
  'other types first': { before: [['site', 'ps5'], ['embed', 'web'], ['popout', 'web']] },
  'only ps4': { before: [] },
};
const sum = {};
async function trial(channel, way) {
  const { before, later } = WAYS[way];
  const add = async (name, type, platform, skip = 0) => {
    const session = { name, line: ' '.repeat(skip), url: await open(channel, type, platform).catch(() => null) };
    session.line += await read(session.url);
    return session;
  };
  const all = [await add('ps4', 'site', 'ps4'), await add('ps4 b', 'site', 'ps4')];
  all.push(...(await Promise.all(before.map(([type, platform]) => add(type + '/' + platform, type, platform)))));
  const own = await add('own', 'site', 'web');
  all.push(own);
  let hit = null;
  for (let i = 1; i < (hit === null ? 12 : hit + 14); i++) {
    const at = Date.now();
    if (later && i === later[2]) all.push(await add('own small player', later[0], later[1], i - 1));
    if (hit !== null && i - hit <= 8) all.push(await add(`new ps4 at +${(i - hit - 1) * 4} s`, 'site', 'ps4', i - 1));
    if (hit !== null && i - hit === 1) all.push(await add('new ps5 at +0 s', 'site', 'ps5', i - 1));
    await Promise.all(all.map(async (session) => (session.line += await read(session.url))));
    if (hit === null && (all[0].line.endsWith('A') || all[1].line.endsWith('A'))) hit = i;
    await sleep(Math.max(0, 4000 - (Date.now() - at)));
  }
  const total = (sum[way] ??= { starts: 0, ownAd: 0, ps4Ad: 0, ps4bAd: 0 });
  total.starts++;
  if (own.line.includes('A')) total.ownAd++;
  if (all[0].line.includes('A')) total.ps4Ad++;
  if (all[1].line.includes('A')) total.ps4bAd++;
  if (hit !== null) console.log([`HIT ${channel}, ${way}, ${new Date().toISOString().slice(11, 19)}`, ...all.map(({ name, line }) => `  ${name.padEnd(20)} ${line}`)].join('\n'));
}
(async () => {
  const where = await get('https://ipinfo.io/json').then((r) => r.json()).then((r) => `${r.country} ${r.region}`).catch(() => 'unknown');
  console.log(`computer in: ${where}`);
  const ways = Object.keys(WAYS);
  for (let round = 0; round < rounds; round++) {
    const at = Date.now();
    await Promise.all(list.map((channel, n) => sleep(n * 900).then(() => trial(channel, ways[(n + round) % ways.length])).catch((error) => console.log(channel, 'stopped:', error.message))));
    if (round < rounds - 1) await sleep(Math.max(0, 140_000 - (Date.now() - at)));
  }
  for (const [name, total] of Object.entries(sum)) console.log('RESULT', name.padEnd(22), JSON.stringify(total));
})();
