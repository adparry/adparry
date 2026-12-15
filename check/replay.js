// Runs AdParry's own worker hook against live channels the way Twitch's player would, and prints what it serves.
// usage: node replay.js <extension/src folder> <minutes> <channel,...>
const path = require('path');
const [src, minutes, list] = process.argv.slice(2);
const { createPlaylistTools } = require(path.resolve(src, 'playlist.js'));
const { createWorkerHook } = require(path.resolve(src, 'worker-hook.js'));
const CLIENT = 'kimne78kx3ncx6brgo4mv6wki5h1ko';
const Q = `query PlaybackAccessToken_Template($login: String!, $isLive: Boolean!, $vodID: ID!, $isVod: Boolean!, $playerType: String!, $platform: String!) {
  streamPlaybackAccessToken(channelName: $login, params: {platform: $platform, playerBackend: "mediaplayer", playerType: $playerType}) @include(if: $isLive) { value signature }
  videoPlaybackAccessToken(id: $vodID, params: {platform: $platform, playerBackend: "mediaplayer", playerType: $playerType}) @include(if: $isVod) { value signature }
}`;
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const hhmmss = () => new Date().toISOString().slice(11, 19);
const isAd = (text) => {
  const titles = text.split('\n').filter((l) => l.startsWith('#EXTINF')).map((l) => l.split(',').slice(1).join(','));
  return titles.length > 0 && !titles[titles.length - 1].startsWith('live');
};

async function watch(login, end) {
  const answer = await fetch('https://gql.twitch.tv/gql', { method: 'POST', headers: { 'Client-ID': CLIENT }, body: JSON.stringify({ operationName: 'PlaybackAccessToken_Template', query: Q, variables: { isLive: true, login, isVod: false, vodID: '', playerType: 'site', platform: 'web' } }) });
  const token = (await answer.json()).data.streamPlaybackAccessToken;
  const master = new URL(`https://usher.ttvnw.net/api/v2/channel/hls/${login}.m3u8`);
  for (const [k, v] of Object.entries({ acmb: 'e30=', allow_source: 'true', browser_family: 'chrome', cdm: 'wv', fast_bread: 'true', include_unavailable: 'true', p: String(Math.floor(Math.random() * 1e7)), platform: 'web', play_session_id: crypto.randomUUID().replaceAll('-', ''), player_backend: 'mediaplayer', playlist_include_framerate: 'true', reassignments_supported: 'true', supported_codecs: 'av1,h265,h264', transcode_mode: 'cbr_v1', sig: token.signature, token: token.value })) master.searchParams.set(k, v);

  let variantUrl = null, raw = '', blocked = 0;
  const hook = createWorkerHook({
    tools: createPlaylistTools(),
    fetch: async (input, init) => {
      const response = await fetch(input, init);
      if (String(input) === variantUrl) raw = await response.clone().text();
      return response;
    },
    onBlocked: () => blocked++,
    onSession: () => {},
    setQuality: () => {},
  });
  const masterText = await (await hook.fetch(master.href)).text();
  variantUrl = masterText.split('\n').find((l) => l.startsWith('https'));
  let state = '', since = Date.now(), breakAt = null, servedAdMs = 0, last = Date.now();
  const breaks = [];
  while (Date.now() < end) {
    const at = Date.now();
    let served = '';
    try { served = await (await hook.fetch(variantUrl)).text(); } catch (e) { console.log(hhmmss(), login, 'error', e.message); }
    const rawAd = isAd(raw), servedAd = isAd(served);
    if (servedAd) servedAdMs += at - last;
    last = at;
    if (rawAd && breakAt === null) { breakAt = at; servedAdMs = 0; }
    if (!rawAd && breakAt !== null) { breaks.push({ seconds: Math.round((at - breakAt) / 1000), adShown: Math.round(servedAdMs / 1000) }); console.log(hhmmss(), login, `break over: ${breaks.at(-1).seconds} s long, ad shown ${breaks.at(-1).adShown} s`); breakAt = null; }
    const now = `${rawAd ? 'V' : 'v'}${servedAd ? 'S' : 's'}`;
    if (now !== state) console.log(hhmmss(), login, now, `blocked ${blocked}`);
    state = now;
    await sleep(Math.max(0, 2000 - (Date.now() - at)));
  }
  console.log('RESULT', login, JSON.stringify(breaks));
}
(async () => {
  const end = Date.now() + Number(minutes) * 60_000;
  await Promise.all(list.split(',').map((c, n) => sleep(n * 700).then(() => watch(c, end)).catch((e) => console.log(c, 'stopped', e.message))));
})();
