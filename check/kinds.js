// SPDX-License-Identifier: GPL-3.0-only
// Follows the viewer's session on the biggest live channels for some minutes, with one waiting session of each kind below,
// all read before the viewer's. Notes which kinds still have no ad when a break reaches the waiting PS4 session too.
// usage: node check/kinds.js <minutes> <part> <parts>   (part n of the 30 biggest channels, and two that had such breaks)
const { createPlaylistTools } = require(process.env.TOOLS ?? '../extension/src/playlist.js');
const tools = createPlaylistTools();
const [minutes, part, parts] = process.argv.slice(2).map(Number);
const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));
const TOKEN_QUERY = `query PlaybackAccessToken_Template($login: String!, $isLive: Boolean!, $vodID: ID!, $isVod: Boolean!, $playerType: String!, $platform: String!) {
  streamPlaybackAccessToken(channelName: $login, params: {platform: $platform, playerBackend: "mediaplayer", playerType: $playerType}) @include(if: $isLive) { value signature }
  videoPlaybackAccessToken(id: $vodID, params: {platform: $platform, playerBackend: "mediaplayer", playerType: $playerType}) @include(if: $isVod) { value signature }
}`;
const get = (url, init) => fetch(url, { ...init, signal: AbortSignal.timeout(6000) });

const newId = () => crypto.randomUUID().replaceAll('-', '');
async function open(channel, playerType, platform, id, same = {}) {
  const answer = await get('https://gql.twitch.tv/gql', {
    method: 'POST',
    headers: { 'Client-ID': 'kimne78kx3ncx6brgo4mv6wki5h1ko', 'Content-Type': 'text/plain;charset=UTF-8' },
    body: JSON.stringify({ operationName: 'PlaybackAccessToken_Template', query: TOKEN_QUERY, variables: { isLive: true, login: channel, isVod: false, vodID: '', playerType, platform } }),
  });
  const token = (await answer.json()).data?.streamPlaybackAccessToken;
  if (!token) return null;
  const url = new URL(`https://usher.ttvnw.net/api/v2/channel/hls/${channel}.m3u8`);
  const acmb = btoa(JSON.stringify({ AppVersion: crypto.randomUUID(), ClientApp: 'twilight', URL: `https://www.twitch.tv/${channel}` }));
  const options = { acmb, allow_source: 'true', browser_family: 'chrome', browser_version: '143.0', cdm: 'wv', enable_score: 'true', fast_bread: 'true', include_unavailable: 'true', lang: 'en', os_name: 'Windows', os_version: 'NT 10.0', p: String(Math.floor(Math.random() * 1e7)), platform: 'web', play_session_id: id, player_backend: 'mediaplayer', player_version: '1.60.0-rc.1', playlist_include_framerate: 'true', reassignments_supported: 'true', sig: token.signature, supported_codecs: 'av1,h265,h264', token: token.value, transcode_mode: 'cbr_v1' };
  for (const [key, value] of Object.entries({ ...options, ...same })) url.searchParams.set(key, value);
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


const KINDS = [['site', 'ps4'], ['site', 'ps5'], ['embed', 'web'], ['popout', 'web'], ['autoplay', 'android'], ['site', 'android'], ['site', 'ios'], ['site', 'xboxone'], ['site', 'switch'], ['site', 'tvos'], ['site', 'roku'], ['picture-by-picture', 'web'], ['frontpage', 'web'], ['thunderdome', 'web'], ['dashboard', 'web']];
const sum = { channels: 0, breaks: 0, ps4Breaks: 0, cleanDuringPs4Breaks: {} };
async function watch(channel, end) {
  const add = async (name, playerType, platform) => ({ name, line: '', url: await open(channel, playerType, platform, newId()).catch(() => null) });
  const all = await Promise.all(KINDS.map(([type, platform]) => add(`${platform}/${type}`, type, platform)));
  const viewer = await add('viewer', 'site', 'web');
  if (!viewer.url) return;
  sum.channels++;
  all.unshift(viewer);
  let start = null;
  for (let i = 0; Date.now() < end || start !== null; i++) {
    const at = Date.now();
    await Promise.all(all.map(async (session) => (session.line += await read(session.url))));
    const inAd = viewer.line.endsWith('A');
    if (inAd && start === null && i > 0) start = i;
    if (start !== null && (!inAd || i - start > 40)) {
      const part = (session) => session.line.slice(Math.max(0, start - 2));
      sum.breaks++;
      const ps4 = all.find(({ name }) => name === 'ps4/site');
      if (part(ps4).includes('A')) {
        sum.ps4Breaks++;
        for (const session of all.slice(1)) if (session.url && !part(session).includes('A')) sum.cleanDuringPs4Breaks[session.name] = (sum.cleanDuringPs4Breaks[session.name] ?? 0) + 1;
        console.log([`PS4 BREAK ${channel} at ${start * 5} s, ${new Date().toISOString().slice(11, 19)}`, ...all.map((session) => `  ${session.name.padEnd(28)} ${session.url ? part(session) : 'could not open'}`)].join('\n'));
      } else console.log(`break ${channel} at ${start * 5} s, ps4 clean`);
      start = null;
    }
    await sleep(Math.max(0, 5000 - (Date.now() - at)));
  }
}
async function biggest() {
  const answer = await get('https://gql.twitch.tv/gql', {
    method: 'POST',
    headers: { 'Client-ID': 'kimne78kx3ncx6brgo4mv6wki5h1ko', 'Content-Type': 'text/plain;charset=UTF-8' },
    body: JSON.stringify({ query: 'query { streams(first: 30) { edges { node { broadcaster { login } } } } }' }),
  });
  return (await answer.json()).data.streams.edges.map(({ node }) => node.broadcaster.login);
}
(async () => {
  const where = await get('https://ipinfo.io/json').then((r) => r.json()).then((r) => `${r.country} ${r.region}`).catch(() => 'unknown');
  const list = process.env.ONLY ? process.env.ONLY.split(',') : ['bobross', 'zarbex', ...(await biggest()).filter((name, n) => n % parts === part && !['bobross', 'zarbex'].includes(name))];
  console.log(`computer in: ${where}; channels: ${list.join(' ')}`);
  const end = Date.now() + minutes * 60_000;
  await Promise.all(list.map((channel, n) => sleep(n * 700).then(() => watch(channel, end)).catch((error) => console.log(channel, 'stopped:', error.message))));
  console.log('RESULT', JSON.stringify(sum));
})();
