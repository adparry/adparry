// SPDX-License-Identifier: GPL-3.0-only
// Copyright (C) 2026 Grene98 and AdParry contributors
const test = require('node:test');
const assert = require('node:assert/strict');
const { formatReport, describeBrowser } = require('../extension/popup/report.js');

const AT = Date.UTC(2026, 11, 15, 22, 55, 16);
const NOTES = [
  { at: AT, channel: 'bobross', text: 'ad break at 1080p60', login: false },
  { at: AT, channel: 'bobross', text: 'asked ps4 ad, ps4-spare no ad: using ps4-spare', login: false },
  { at: AT + 2000, channel: 'bobross', text: 'playing the second stream (ps4-spare)', login: false, times: 3, until: AT + 90_000 },
  { at: AT + 3_600_000, channel: '', text: 'switched off' },
];

test('the report lists the notes in the reporter\'s own time', () => {
  assert.equal(
    formatReport(NOTES, { version: '1.2.2', browser: 'Opera GX 125.0.5729.21, Chromium 141, Windows 11', offset: 60 }),
    [
      'AdParry 1.2.2 · Opera GX 125.0.5729.21, Chromium 141, Windows 11 · logged in to Twitch: no',
      'Times are UTC+01:00.',
      '',
      '2026-12-15',
      '23:55:16           bobross  ad break at 1080p60',
      '23:55:16           bobross  asked ps4 ad, ps4-spare no ad: using ps4-spare',
      '23:55:18–23:56:46  bobross  playing the second stream (ps4-spare) (3 times)',
      '',
      '2026-12-16',
      '00:55:16                    switched off',
    ].join('\n'),
  );
  assert.match(formatReport(NOTES, { version: '1.2.2', browser: 'Firefox 140.0, Windows', offset: -300 }), /^Times are UTC-05:00\.$/m);
});

test('the time column is only as wide as it needs to be', () => {
  const report = formatReport([{ at: AT, channel: 'bobross', text: 'ad break at 1080p60' }], { version: '1.2.2', browser: 'Chrome' });
  assert.equal(report.split('\n').at(-1), '22:55:16  bobross  ad break at 1080p60');
});

test('without notes, the report says why', () => {
  assert.equal(
    formatReport([], { version: '1.2.2', browser: 'Firefox 140.0, Linux' }),
    'AdParry 1.2.2 · Firefox 140.0, Linux\nNo notes: AdParry keeps them from when the browser starts, and not in private windows.',
  );
});

function chromium(brands, platform, platformVersion, extra = {}) {
  return {
    userAgent: 'Mozilla/5.0 Chrome/141.0.0.0',
    userAgentData: { brands, platform, getHighEntropyValues: async () => ({ fullVersionList: brands, platformVersion }) },
    ...extra,
  };
}
const NOT_A_BRAND = { brand: 'Not?A_Brand', version: '8.0.0.0' };
const CHROMIUM = { brand: 'Chromium', version: '141.0.7390.55' };

test('names the browser and the system', async () => {
  const cases = [
    [chromium([{ brand: 'Opera GX', version: '125.0.5729.21' }, CHROMIUM, NOT_A_BRAND], 'Windows', '15.0.0'), 'Opera GX 125.0.5729.21, Chromium 141, Windows 11'],
    [chromium([NOT_A_BRAND, CHROMIUM, { brand: 'Google Chrome', version: '141.0.7390.55' }], 'Windows', '10.0.0'), 'Google Chrome 141.0.7390.55, Windows 10'],
    [chromium([{ brand: 'Microsoft Edge', version: '141.0.3537.57' }, CHROMIUM, NOT_A_BRAND], 'macOS', '15.6.1'), 'Microsoft Edge 141.0.3537.57, Chromium 141, macOS 15'],
    [chromium([CHROMIUM, { brand: 'Google Chrome', version: '141.0.7390.55' }, NOT_A_BRAND], 'Windows', '15.0.0', { brave: {} }), 'Brave, Windows 11'],
    [{ userAgent: 'Mozilla/5.0 (Windows NT 10.0; Win64; x64; rv:140.0) Gecko/20100101 Firefox/140.0' }, 'Firefox 140.0, Windows'],
    [{ userAgent: 'Mozilla/5.0 (X11; Linux x86_64; rv:141.0) Gecko/20100101 Firefox/141.0' }, 'Firefox 141.0, Linux'],
  ];
  for (const [navigator, expected] of cases) assert.equal(await describeBrowser(navigator), expected);
});

test('names the browser even when it keeps the details to itself', async () => {
  const navigator = chromium([{ brand: 'Opera GX', version: '125' }, NOT_A_BRAND], 'Windows', '');
  navigator.userAgentData.getHighEntropyValues = async () => {
    throw new Error('not allowed');
  };
  assert.equal(await describeBrowser(navigator), 'Opera GX 125, Windows');
});
