# Changelog

## 1.2.5 (30 December 2026)

- After an ad break in which only a 360p copy of the stream was free of ads, later breaks could play at 360p too, although a
  better copy was there. Each break now starts at full quality again, and AdParry leaves 360p as soon as a better copy is
  free of the ad.
- The popup says when AdParry does not run in the current tab. A Twitch tab that was open before you installed AdParry has to
  be reloaded once.
- The popup counts an ad break as blocked only if you saw no part of the ad.
- In a private window, the popup says that no notes for **Report an ad** are kept there.
- After 10 blocked ad breaks, the popup has a link to rate AdParry in the store you installed it from.
- Fixed a rare mistake that could let an ad through when an extra copy of the stream had just been closed.

## 1.2.4 (23 December 2026)

- Going from one channel to another is faster: AdParry gets its copies of the stream ready at your click, instead of when the
  player asks for the stream. In our tests on real channels the wait went from about 0.4 to 0.15 seconds, with no more ads
  than before.

## 1.2.3 (17 December 2026)

- Some ad breaks reach every copy of the stream, including the ones AdParry keeps ready. If Twitch then shows the stream in
  a small player next to the ad, AdParry plays that one in the big player instead of the ad.
- After such a break, AdParry goes back to the stream sooner.
- A break no longer makes AdParry open a new copy of the stream every few seconds.
- The notes for **Report an ad** say which player had the ad break.

## 1.2.2 (15 December 2026)

- **Report an ad** in the popup copies AdParry's notes on the last ad breaks and opens the report form on GitHub, where you
  paste them. The notes show what AdParry tried, so that an ad that got through can be fixed faster. They stay in your
  browser until you paste them, none are kept from private windows, and closing the browser deletes them.

## 1.2.1 (15 December 2026)

- AdParry now keeps a spare second session ready. If both have an ad, it opens a new one before it tries other kinds of
  session.
- A second session that is slow to answer no longer lets the ad through.
- The second session no longer carries the session id of your own stream.

## 1.2.0 (14 December 2026)

First public release.

- Works in Firefox as well as in Chrome, Edge and other Chromium browsers.
- Opens the second session just before your own and keeps it ready, because Twitch can give every new session an ad, both
  at the start and in the middle of a stream.
- After a reload, AdParry goes on with the second session it already had.
- The popup shows the version and has a link for reporting an ad.
