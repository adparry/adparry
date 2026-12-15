// SPDX-License-Identifier: GPL-3.0-only
// Copyright (C) 2026 Grene98 and AdParry contributors
// Turns the notes into the text that "Report an ad" copies, for the reporter to paste into the form on GitHub.

// `offset`: minutes ahead of UTC, so that the times match the reporter's clock.
function formatReport(notes, { version, browser, offset = 0 }) {
  const lines = [`AdParry ${version} · ${browser}`];
  const login = notes.findLast(({ login }) => typeof login === 'boolean')?.login;
  if (login !== undefined) lines[0] += ` · logged in to Twitch: ${login ? 'yes' : 'no'}`;
  if (!notes.length) {
    lines.push('No notes: AdParry keeps them from when the browser starts, and not in private windows.');
    return lines.join('\n');
  }
  const sign = offset < 0 ? '-' : '+';
  const zone = new Date(Math.abs(offset) * 60_000).toISOString().slice(11, 16);
  lines.push(`Times are UTC${sign}${zone}.`);
  const local = (at) => new Date(at + offset * 60_000).toISOString();
  const clock = ({ at, until, times }) => local(at).slice(11, 19) + (times ? `–${local(until).slice(11, 19)}` : '');
  const timeWidth = Math.max(...notes.map((note) => clock(note).length));
  const width = Math.max(...notes.map(({ channel }) => channel.length));
  let day = '';
  for (const note of notes) {
    const { at, times, channel, text } = note;
    if (local(at).slice(0, 10) !== day) {
      day = local(at).slice(0, 10);
      lines.push('', day);
    }
    lines.push(`${clock(note).padEnd(timeWidth)}  ${channel.padEnd(width)}  ${text}${times ? ` (${times} times)` : ''}`.trimEnd());
  }
  return lines.join('\n');
}

// Browser and system, for example "Opera GX 125.0.5729.21, Chromium 141, Windows 11". Chromium browsers name themselves in
// userAgentData, Firefox only in the user agent.
async function describeBrowser(navigator) {
  const data = navigator.userAgentData;
  if (!data) {
    const firefox = navigator.userAgent.match(/Firefox\/([\d.]+)/)?.[1];
    const system = [['Windows', 'Windows'], ['Mac OS X', 'macOS'], ['Android', 'Android'], ['Linux', 'Linux']].find(([key]) => navigator.userAgent.includes(key))?.[1];
    return [firefox ? `Firefox ${firefox}` : 'unknown browser', system].filter(Boolean).join(', ');
  }
  let brands = data.brands ?? [];
  let system = data.platform || 'unknown system';
  try {
    const more = await data.getHighEntropyValues(['fullVersionList', 'platformVersion']);
    brands = more.fullVersionList ?? brands;
    const major = Number.parseInt(more.platformVersion, 10);
    if (system === 'Windows' && major > 0) system = major >= 13 ? 'Windows 11' : 'Windows 10';
    if (system === 'macOS' && major > 0) system = `macOS ${major}`;
  } catch {}
  const named = brands.filter(({ brand }) => !/not.?a.?brand|^chromium$/i.test(brand));
  const main = named.find(({ brand }) => brand !== 'Google Chrome') ?? named[0];
  const chromium = brands.find(({ brand }) => brand === 'Chromium');
  const parts = [main ? `${main.brand} ${main.version}` : 'Chromium'];
  if (navigator.brave) parts[0] = 'Brave'; // Brave calls itself Chrome
  if (chromium && main?.brand !== 'Google Chrome') parts.push(`Chromium ${chromium.version.split('.')[0]}`);
  return [...parts, system].join(', ');
}

if (typeof module === 'object') module.exports = { formatReport, describeBrowser };
