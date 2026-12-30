---
name: verify
description: "Check a change to AdParry by loading the real extension in a browser and comparing it with the last release. Use before you call any change in extension/ done, open its pull request or release it, but not for docs alone."
user-invocable: true
---

Run everything from the root of the repository. [AGENTS.md](../../../AGENTS.md) has the rules and says how to read a verdict; this
is how to carry them out.

1. `git fetch --tags origin`. A fresh clone can lack the tags, and then the evals stop at "No names found".
2. Run these four, at the same time if you like:
   - `npm test`
   - `npm run eval`
   - `npm run eval:replay` sends both versions through recorded real ad breaks. Without recordings of the last 14 days it says
     UNSURE: then `npm run eval:record` has to run first, on a computer that reaches Twitch. `--recordings <folder>` reads others.
   - `node .claude/skills/verify/browser-check.js` loads `extension/` in Chromium on an imitation of Twitch, watches ads come
     and go, and uses the popup. It takes about 40 seconds. Exit code 2 means that Playwright is missing and nothing was checked.
3. Look at `dist/verify/popup-on.png` and `popup-off.png`: cut-off text, wrong words, bad spacing.
4. Try to break what you changed. Think of what the checks above do not do: a reload in the middle of an ad, two tabs, another
   channel by a click, the switch turned off during a break, a request that fails. Add what you find as a test in `tests/`. If
   only a browser can show it, add it to `browser-check.js`.
5. Do not start the live checks at the same time as anything else.
   - `npm run eval:quick` needs one minute and a network that reaches Twitch. Many cloud sessions do not have one.
   - `npm run eval:live` needs 10 to 25 minutes. Run it only in the two cases that AGENTS.md names.
   - `npm run eval:browser`, and then ask the person to do the steps in AGENTS.md. You cannot do those for them.
6. Report what you ran and what it showed: the tables of the evals, the lines of the browser check, and the error itself if
   something did not start. Name every step that you skipped, and why.

The browser check answers every request itself. A pass says that the parts of the extension work together, not that Twitch's ads
are blocked today. Only step 5 can say that.

When you change `browser-check.js`, prove that it can still fail: copy `extension/` to a temporary folder, break something in the
copy, and run `node .claude/skills/verify/browser-check.js <that folder>`.
