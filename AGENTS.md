# Instructions for agents

AdParry is a browser extension that plays the live stream instead of Twitch's ads. Read [CONTRIBUTING.md](CONTRIBUTING.md)
first: no dependencies, no build step, no new permissions, no tracking.

## Before you release anything, or call a change an improvement

Show that nothing important got worse. In this order:

1. Fewer ads are shown, or at least not more.
2. The stream plays on: no frozen player, no holes, no pauses.
3. The stream starts quickly.
4. AdParry asks Twitch for little.

A gain further down never makes up for a loss further up. A faster start that lets one more ad through is a worse version.

Do all of this, every time, for every change in `extension/` (the `verify` skill in
[.claude/skills/verify](.claude/skills/verify/SKILL.md) says how, and adds a check that loads the extension in a browser):

1. `npm test`
2. `npm run eval` compares your files with the last release on an imitation of Twitch. It takes 10 seconds.
3. `npm run eval:live` does the same on real channels with real ads. It takes about 20 minutes. Do not skip it because the
   first two passed: the imitation only knows what we have measured before, and Twitch changes.
4. `npm run eval:browser` makes `dist/test-extension`, which holds the last release and your files. The evals above run the hook
   without a browser, so they do not cover `main-world.js`, `bridge.js`, `background.js` and the popup. This has to be a
   person's own browser: on 23 December 2026 Twitch gave an automated one no ads at all, and that proves nothing.
   - Ask the person to switch their AdParry off and to load that folder. Do not call this step done before that has happened.
   - Pick the version with `sessionStorage.adParryTest = 'off'`, `'old'` or `'new'` in the page, and reload. The notes are in the
     page's console, after "AdParry test".
   - Start with `off` and see an ad. Then go to channels that start with an ad, by a click and by a reload, with `old` and `new`.
   - Run nothing else meanwhile, the live eval least of all: with some 80 streams open on the same computer, the player stood
     still for 14 to 40 seconds, in the old version and in the new one.
   - Never open more than 5 tabs at a time, counting every browser you started. Leave the sound settings as they were.

Then put the tables of both evals in the pull request, and say what you did not test.

How to read the verdict:

- **OK** (exit code 0): not worse than the last release, as far as this number of visits can tell.
- **WORSE** (1): do not release it. Find out why. Do not change the limits in `eval/verdict.js` to get past it.
- **UNSURE** (2): too few ads. That is not a pass: run `npm run eval:live` again, best at another time of day. Runs of the same
  code count together, all of them, so one run is seldom enough: it meets about 12 ads in the middle of a stream, and at least 17
  are needed. Do not delete a run that went badly from `dist/live-runs`.

A run in which Twitch showed no ads says nothing about ads. Before you believe a test of your own, run it without AdParry and
see the ad. The live eval does so by itself ("without AdParry, an ad was shown in 5 of 5 breaks").

"0 ads shown" can also mean that Twitch was easy that day. So the evals check as well that both second streams were read before
the player's own, which is what keeps them free of ads on the days when Twitch is strict.

## Keeping the evals honest

- When Twitch turns out to behave differently, put it in `eval/simulated.js`, with the date it was measured.
- A new way to fail that a user reports gets a test, and the eval has to notice it. `tests/eval.test.js` breaks AdParry on
  purpose and checks that the eval says so. An eval that cannot fail is worth nothing.
- When `main-world.js` tells the hook something new, `eval/simulated.js` and `eval/live.js` have to do the same. They stand in
  for it.
- The live eval opens a few dozen streams at once without playing them. Keep it that small.

## The contributor license agreement

- A pull request from Grene98's account with only the owner's own work: delete the agreement line from the template, and do not ask
  about it. The agreement is with the owner, so there is nothing to accept.
- Any other pull request, or one with someone else's work in it: keep the line, and leave the box empty. Only the person who made
  the work can accept the agreement. Never tick it for anyone.
