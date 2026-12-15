// SPDX-License-Identifier: GPL-3.0-only
// Makes a copy of the extension that also logs what it decides. For this test only.
// usage: node check/diag.js [spares]      spares: opens five more sessions before the player reads, and follows them during ads
const fs = require('node:fs');
const spares = process.argv[2] === 'spares';
fs.cpSync('extension', 'ext-diag', { recursive: true });
const file = 'ext-diag/src/worker-hook.js';
let code = fs.readFileSync(file, 'utf8');
function change(from, to) {
  if (code.split(from).length !== 2) throw new Error(`not found exactly once: ${from}`);
  code = code.replace(from, () => to);
}
change('const from = tools.liveTailStart(model);', `const from = tools.liveTailStart(model);
      console.log('[diag] second', type.playerType + '/' + type.platform, 'segments', model.segments.length, 'live from', from);`);
change('} catch {\n      player.sessions.delete(type);', `} catch (e) {
      console.log('[diag] second', type.playerType + '/' + type.platform, 'failed', String(e));
      player.sessions.delete(type);`);
change('const adAnnounced = own.announced.some(({ discontinuity }) => discontinuity);', `const adAnnounced = own.announced.some(({ discontinuity }) => discontinuity);
    console.log('[diag] own', player.kind, variant.height + 'p', 'segments', own.segments.length, 'live from', tailStart, adAnnounced ? 'ad announced' : '');
    if (inAd) followSpares(player.channel);`);
change('await firstRead;', `const d = now(); const r = await firstRead;
      if (player) console.log('[diag] own', player.kind, 'master in, then waited', now() - d, 'ms', r === null ? 'GAVE UP WAITING' : '');`);
change("player.showing = 'ad';", "player.showing = 'ad'; console.log('[diag] AD SERVED');");
change("player.showing = 'backup';", "player.showing = 'backup'; console.log('[diag] second session served', backup.type.platform);");
change('atMost(FIRST_READ_MS, keepReading(player));', `atMost(FIRST_READ_MS, keepReading(player).then(() => openSpares(player)).then(() => true));
    if (player) player.kind = JSON.parse(new URL(url).searchParams.get('token')).player_type;`);
change('  const players = [];', `  const spareTypes = ${spares ? "[['site', 'ps4'], ['site', 'ps5'], ['embed', 'web'], ['popout', 'web'], ['autoplay', 'android']]" : '[]'};
  const spares = new Map(); // channel -> [{ name, url }]
  async function readSpare(spare) {
    try {
      const response = await request(spare.url);
      const model = tools.parseMedia(await response.text());
      const from = tools.liveTailStart(model);
      return spare.name + ' ' + (!response.ok ? '?' : from === 0 ? '.' : from === model.segments.length ? 'A' : 'a');
    } catch { return spare.name + ' ?'; }
  }
  async function openSpares(player) {
    if (spares.has(player.channel) || !spareTypes.length) return;
    const opening = Promise.all(spareTypes.map(async ([playerType, platform]) => {
      const variants = await openSession(player, { playerType, platform }).catch(() => null);
      const spare = { name: playerType === 'site' ? platform : playerType, url: variants?.find(({ height }) => height)?.url };
      return { spare, state: await readSpare(spare) };
    }));
    spares.set(player.channel, opening);
    const started = now();
    console.log('[diag] spares opened:', (await opening).map(({ state }) => state).join('  '), 'in', now() - started, 'ms');
  }
  async function followSpares(channel) {
    const list = await (spares.get(channel) ?? []);
    if (list.length) console.log('[diag] spares:', (await Promise.all(list.map(({ spare }) => readSpare(spare)))).join('  '));
  }
  const players = [];`);
// What happens after a switch: playlists the hook does not know, playlists too old to use, and hiccups.
change('const playlist = playlists.get(url);', `const playlist = playlists.get(url);
    if (!channel && !playlist && /\\.m3u8/.test(url)) console.log('[diag] playlist not known', new URL(url).host);`);
change('const served = player.serve(model, from, enabled);', `const served = player.serve(model, from, enabled);
      if (!served) console.log('[diag] too old, repeating the last playlist');`);
change("player.searchAgainAt = 0;\n        return last.text;", "player.searchAgainAt = 0; console.log('[diag] hiccup, holding the last playlist');\n        return last.text;");
fs.writeFileSync(file, code);
