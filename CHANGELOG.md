# Changelog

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
