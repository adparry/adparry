// SPDX-License-Identifier: GPL-3.0-only
// Waits until a channel takes an ad break that PS4 sessions get as well, and then opens new sessions during that break.
// usage: node check/cue.js <minutes> <channel,...>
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


const YOUNG_MS = 90_000; // the young session is replaced by a new one this often
async function watch(channel, end) {
  const start = async (type, platform) => {
    const session = { url: await open(channel, type, platform).catch(() => null), at: Date.now(), line: '' };
    await look(session);
    return session;
  };
  const look = async (session) => (session.line += await read(session.url));
  const isAd = (session) => session.line.endsWith('A');
  const old = await start('site', 'ps4');
  let young = await start('site', 'ps4');
  if (!old.url) return console.log(channel, 'not live');
  const own = await start('site', 'web');
  let ownBreaks = 0;
  while (Date.now() < end) {
    const at = Date.now();
    const ownBefore = isAd(own);
    if (at - young.at > YOUNG_MS) young = await start('site', 'ps4');
    await Promise.all([old, young, own].map(look));
    if (isAd(own) && !ownBefore) ownBreaks += 1;
    if (isAd(old) || isAd(young)) {
      const age = (session) => `${Math.round((at - session.at) / 1000)} s old`;
      const all = [[`own, ${age(own)}`, own], [`ps4, ${age(old)}`, old], [`ps4, ${age(young)}`, young]].map(([name, session]) => ({ name, session, line: ' '.repeat(0) + session.line.slice(-4) }));
      for (let i = 0; i < 16; i++) {
        const tick = Date.now();
        if (i < 8) {
          const fresh = await start('site', 'ps4');
          all.push({ name: `new ps4 at +${i * 4} s`, session: fresh, line: ' '.repeat(3 + i) + fresh.line });
        }
        if (i === 0 || i === 4) {
          const other = await start('site', 'ps5');
          all.push({ name: `new ps5 at +${i * 4} s`, session: other, line: ' '.repeat(3 + i) + other.line });
        }
        await sleep(Math.max(0, 4000 - (Date.now() - tick)));
        await Promise.all(all.map(async (entry) => (entry.line += (await look(entry.session)).slice(-1))));
      }
      console.log([`BREAK ${channel} ${new Date(at).toISOString().slice(11, 19)}`, ...all.map(({ name, line }) => `  ${name.padEnd(18)} ${line}`)].join('\n'));
      young = await start('site', 'ps4');
    }
    await sleep(Math.max(0, 4000 - (Date.now() - at)));
  }
  console.log(`${channel} done, own breaks ${ownBreaks}`);
}
(async () => {
  const where = await get('https://ipinfo.io/json').then((r) => r.json()).then((r) => `${r.country} ${r.region}`).catch(() => 'unknown');
  console.log(`computer in: ${where}`);
  const end = Date.now() + minutes * 60_000;
  await Promise.all(list.split(',').map((channel, n) => sleep(n * 700).then(() => watch(channel, end)).catch((error) => console.log(channel, 'stopped:', error.message))));
})();
