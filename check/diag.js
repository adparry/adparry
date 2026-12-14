// Makes a copy of the extension that also logs what it decides. For this test only.
const fs = require('node:fs');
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
change("const adAnnounced = own.announced.some(({ discontinuity }) => discontinuity);", `const adAnnounced = own.announced.some(({ discontinuity }) => discontinuity);
    console.log('[diag] own', variant.height + 'p', 'segments', own.segments.length, 'live from', tailStart, adAnnounced ? 'ad announced' : '');`);
change('await firstRead;', `const d = now(); const r = await firstRead;
      if (player) console.log('[diag] own master in, then waited', now() - d, 'ms', r === null ? 'GAVE UP WAITING' : '');`);
change("player.showing = 'ad';", `player.showing = 'ad'; console.log('[diag] AD SERVED');`);
change("player.showing = 'backup';", `player.showing = 'backup'; console.log('[diag] second session served', backup.type.platform);`);
fs.writeFileSync(file, code);
