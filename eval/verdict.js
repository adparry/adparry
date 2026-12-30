// SPDX-License-Identifier: GPL-3.0-only
// Copyright (C) 2026 Grene98 and AdParry contributors
// Compares the visits of two versions. Ads come first: a version that starts faster but shows more ads is worse.
'use strict';

const Z = 1.645; // 95% certain in one direction
const SLOWER_MS = 150; // a start that is this much slower is worse
const MARGIN = 0.1; // "not worse" means: at most this much more often, with that certainty

function wilson(hits, n) {
  const p = hits / n;
  const middle = (p + (Z * Z) / (2 * n)) / (1 + (Z * Z) / n);
  const half = (Z * Math.sqrt((p * (1 - p)) / n + (Z * Z) / (4 * n * n))) / (1 + (Z * Z) / n);
  return [middle - half, middle + half];
}

// How much more often something happens in the new version, as [at least, at most] (Newcombe's interval).
function increase(old, now) {
  if (!old.n || !now.n) return [-1, 1];
  const [p, q] = [old.hits / old.n, now.hits / now.n];
  const [oldLow, oldHigh] = wilson(old.hits, old.n);
  const [low, high] = wilson(now.hits, now.n);
  return [q - p - Math.hypot(q - low, oldHigh - p), q - p + Math.hypot(high - q, p - oldLow)];
}

// The same for visits in pairs, where both versions met the same ads: only the pairs that went differently say something.
function increaseInPairs(pairs) {
  const n = pairs.length;
  if (!n) return [-1, 1];
  const worse = pairs.filter(([old, now]) => now && !old).length;
  const better = pairs.filter(([old, now]) => old && !now).length;
  const middle = (worse - better) / n;
  const half = (Z * Math.sqrt(worse + better + 1 - (worse - better) ** 2 / n)) / n;
  return [middle - half, middle + half];
}

const sum = (list, key) => list.reduce((total, one) => total + (one[key] ?? 0), 0);
function median(list) {
  const sorted = list.filter(Number.isFinite).sort((a, b) => a - b);
  return sorted.length ? sorted[sorted.length >> 1] : NaN;
}
const share = (hits, n) => `${hits} of ${n}${n ? ` (${Math.round((100 * hits) / n)}%)` : ''}`;

// Both versions watched the same channels at the same time, in each run. A long visit can meet several breaks, and each of
// them counts: before 30 Dec 2026 a channel counted once, so 20 channels could hardly give the 17 that are needed.
const MATCH_MS = 60_000; // both versions see a break begin within this time
const breaksOf = (visits) => visits.flatMap(({ breaks, ...visit }) => (breaks ? breaks.map((one) => ({ ...visit, ...one })) : [visit])).filter(hasBreak);
function pairBreaks(oldVisits, newVisits) {
  const left = breaksOf(newVisits);
  const pairs = [];
  for (const one of breaksOf(oldVisits)) {
    const i = left.findIndex((other) => other.run === one.run && other.channel === one.channel && !(Math.abs(other.at - one.at) > MATCH_MS));
    if (i >= 0) pairs.push([one, left.splice(i, 1)[0]]);
  }
  return pairs;
}

// A visit: { adOffered, adPlayed, skipped, stalled } in seconds, `start` in ms, `requests`, and `broken` with a reason if
// the playlists would have frozen Twitch's player.
const hasBreak = ({ adOffered }) => adOffered > 0;
const PROBLEMS = {
  shown: { what: 'breaks in which an ad is shown', among: (visit) => hasBreak(visit) && !visit.middle, is: ({ adPlayed }) => adPlayed > 0 },
  shownInMiddle: { what: 'breaks in the middle of a stream in which an ad is shown', among: (visit) => hasBreak(visit) && visit.middle, is: ({ adPlayed }) => adPlayed > 0 },
  // Both second streams have to be read before the player's own, see keepReading in worker-hook.js. Twitch does not punish
  // it every day, so this is looked at by itself.
  late: { what: 'visits in which a second stream was not read before the player\'s own', among: () => true, is: ({ ready }) => ready < 2 },
  disturbed: { what: 'visits with a pause or a hole', among: () => true, is: ({ skipped, stalled }) => skipped > 2 || stalled > 1 },
};

function summarize(visits) {
  const rate = ({ among, is }, list = visits) => ({ hits: list.filter((visit) => among(visit) && is(visit)).length, n: list.filter(among).length });
  const start = (byClick) => median(visits.filter((visit) => visit.byClick === byClick).map((visit) => visit.start));
  return {
    visits: visits.length,
    shown: rate(PROBLEMS.shown),
    shownInMiddle: rate(PROBLEMS.shownInMiddle, breaksOf(visits)),
    late: rate(PROBLEMS.late),
    disturbed: rate(PROBLEMS.disturbed),
    adOffered: sum(visits, 'adOffered'),
    adPlayed: sum(visits, 'adPlayed'),
    repeated: sum(visits, 'repeated'),
    broken: visits.filter(({ broken }) => broken),
    startAfterClick: start(true),
    startOnNewPage: start(false),
    requests: sum(visits, 'requests') / visits.length,
  };
}

// Returns { result: 'ok' | 'worse' | 'unsure', reasons, table }. `inPairs`: both versions made the same visits, in the
// same order. `isLive`: ads in the middle of a stream count too, and `control` holds visits without AdParry.
function judge(oldVisits, newVisits, { inPairs = false, isLive = false, control = [] } = {}) {
  const [old, now] = [summarize(oldVisits), summarize(newVisits)];
  const reasons = [];
  let result = 'ok';
  const say = (level, text) => {
    reasons.push(text);
    if (level === 'worse' || result === 'ok') result = level;
  };
  if (now.broken.length) say('worse', `playlists that freeze the player: ${now.broken.length}, such as "${now.broken[0].broken}"`);
  if (isLive && !control.some(({ adPlayed }) => adPlayed > 0)) say('unsure', 'no ad was seen without AdParry either, so the measuring may be wrong');
  for (const [key, { what, among, is }] of Object.entries(PROBLEMS)) {
    if (key === 'shownInMiddle' && !isLive) continue;
    let pairs = null;
    if (inPairs) pairs = oldVisits.map((visit, i) => [visit, newVisits[i]]).filter(([visit]) => among(visit));
    if (key === 'shownInMiddle') pairs = pairBreaks(oldVisits.filter(among), newVisits.filter(among));
    const [atLeast, atMost] = pairs ? increaseInPairs(pairs.map((pair) => pair.map(is))) : increase(old[key], now[key]);
    const points = (x) => `${x > 0 ? '+' : ''}${Math.round(100 * x)}`;
    if (atLeast > 0) say('worse', `more ${what}: between ${points(atLeast)} and ${points(atMost)} percentage points`);
    else if (atMost > MARGIN) say('unsure', `too few visits to rule out more ${what}: it could still be ${points(atMost)} percentage points`);
  }
  for (const [key, where] of [['startAfterClick', 'after a click'], ['startOnNewPage', 'on a new page']]) {
    if (now[key] - old[key] > SLOWER_MS) say('worse', `the stream starts ${Math.round(now[key] - old[key])} ms later ${where}`);
  }
  const row = (name, f) => ({ '': name, old: f(old), new: f(now) });
  const table = [
    row('visits', (v) => v.visits),
    row('breaks in which an ad was shown', (v) => share(v.shown.hits, v.shown.n)),
    ...(isLive ? [row('the same in the middle of a stream', (v) => share(v.shownInMiddle.hits, v.shownInMiddle.n))] : []),
    row('seconds of ads shown', (v) => `${Math.round(v.adPlayed)} of ${Math.round(v.adOffered)}`),
    row('seconds of the stream shown twice', (v) => Math.round(v.repeated)),
    row('visits with a second stream read too late', (v) => share(v.late.hits, v.late.n)),
    row('visits with a pause or a hole', (v) => share(v.disturbed.hits, v.disturbed.n)),
    row('playlists that freeze the player', (v) => v.broken.length),
    ...(oldVisits.some(({ byClick }) => byClick) ? [row('wait for the stream after a click (median)', (v) => `${Math.round(v.startAfterClick)} ms`)] : []),
    row('wait for the stream on a new page (median)', (v) => `${Math.round(v.startOnNewPage)} ms`),
    row('extra requests per visit', (v) => v.requests.toFixed(1)),
  ];
  return { result, reasons, table };
}

// For the check of one minute: is something clearly wrong today? On 30 Dec 2026 an ad was shown in 3 of 286 breaks at the
// start of a stream, so two in one minute are no accident. One may be: then it takes another minute.
const FEW = 8; // with this many breaks, a version that lets 3 in 10 through is noticed 94 times in 100
function judgeQuick(visits, control) {
  const count = (key) => visits.filter((visit) => PROBLEMS[key].among(visit) && PROBLEMS[key].is(visit)).length;
  const broken = visits.filter((visit) => visit.broken);
  const breaks = visits.filter(hasBreak).length;
  const bad = [];
  const unsure = [];
  if (broken.length) bad.push(`playlists that freeze the player: ${broken.length}, such as "${broken[0].broken}"`);
  if (count('shown') > 1) bad.push(`an ad was shown in ${count('shown')} of ${breaks} breaks`);
  else if (count('shown')) unsure.push(`an ad was shown in 1 of ${breaks} breaks: run it again`);
  if (count('late') > visits.length / 5) bad.push(`a second stream was read too late in ${count('late')} of ${visits.length} visits`);
  if (count('disturbed') > 2) bad.push(`a pause or a hole in ${count('disturbed')} of ${visits.length} visits`);
  if (breaks < FEW) unsure.push(`only ${breaks} breaks, ${FEW} are needed`);
  if (!control.some(({ adPlayed }) => adPlayed > 0)) unsure.push('no ad was seen without AdParry either, so the measuring may be wrong');
  return { result: bad.length ? 'worse' : unsure.length ? 'unsure' : 'ok', reasons: [...bad, ...unsure], breaks, shown: count('shown') };
}

module.exports = { judge, judgeQuick, increase, increaseInPairs };
