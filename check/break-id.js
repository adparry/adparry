// SPDX-License-Identifier: GPL-3.0-only
// Follows the viewer's session of each channel for some minutes, with two waiting PS4 sessions opened from the same address:
// one keeps the viewer's play_session_id, the other gets an id of its own. Notes which of them get the viewer's ad breaks.
// usage: node check/break-id.js <minutes> <channel,...>
const { createPlaylistTools } = require(process.env.TOOLS ?? '../extension/src/playlist.js');
const tools = createPlaylistTools();
const minutes = Number(process.argv[2]);
const list = process.argv[3].split(',');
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


const sum = { channels: 0, preRolls: 0, breaks: 0, sharedIdAd: 0, ownIdAd: 0, renewedAd: 0, renewed: 0 };
async function watch(channel, end) {
  const id = newId();
  const same = { p: String(Math.floor(Math.random() * 1e7)), acmb: btoa(JSON.stringify({ AppVersion: crypto.randomUUID(), ClientApp: 'twilight', URL: `https://www.twitch.tv/${channel}` })) };
  const add = async (name, playerType, platform, playId) => ({ name, line: '', url: await open(channel, playerType, platform, playId, same).catch(() => null) });
  const [shared, own] = await Promise.all([add('ps4, viewer\'s id', 'site', 'ps4', id), add('ps4, own id', 'site', 'ps4', newId())]);
  const viewer = await add('viewer', 'site', 'web', id);
  if (!viewer.url || !shared.url || !own.url) return console.log(channel, 'not live');
  sum.channels++;
  const all = [viewer, shared, own];
  let start = null; // where the viewer's current break began in the lines
  let renewed = null;
  for (let i = 0; Date.now() < end || start !== null; i++) {
    const at = Date.now();
    await Promise.all(all.map(async (session) => (session.line += await read(session.url))));
    const inAd = viewer.line.endsWith('A');
    if (inAd && start === null) {
      start = i;
      if (i === 0) sum.preRolls++;
      else sum.breaks++;
    }
    if (start !== null && own.line.endsWith('A') && !renewed) {
      renewed = await add('new ps4, own id', 'site', 'ps4', newId());
      renewed.line = ' '.repeat(i + 1);
      all.push(renewed);
    }
    if (start !== null && (!inAd || i - start > 40)) {
      const part = (session) => session.line.slice(Math.max(0, start - 2));
      if (start > 0) {
        if (part(shared).includes('A')) sum.sharedIdAd++;
        if (part(own).includes('A')) sum.ownIdAd++;
        if (renewed) sum.renewed++;
        if (renewed && part(renewed).includes('A')) sum.renewedAd++;
      }
      console.log([`${start === 0 ? 'PRE-ROLL' : 'BREAK'} ${channel} at ${start * 4} s`, ...all.map((session) => `  ${session.name.padEnd(18)} ${part(session)}`)].join('\n'));
      if (renewed) all.pop();
      start = null;
      renewed = null;
    }
    await sleep(Math.max(0, 4000 - (Date.now() - at)));
  }
}
(async () => {
  const where = await get('https://ipinfo.io/json').then((r) => r.json()).then((r) => `${r.country} ${r.region}`).catch(() => 'unknown');
  console.log(`computer in: ${where}`);
  const end = Date.now() + minutes * 60_000;
  await Promise.all(list.map((channel, n) => sleep(n * 700).then(() => watch(channel, end)).catch((error) => console.log(channel, 'stopped:', error.message))));
  console.log('RESULT', JSON.stringify(sum));
})();
