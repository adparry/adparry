# Privacy policy

_Last changed: 30 December 2026_

**AdParry does not collect or share any personal data.** It has no server, no analytics and no advertising, and
nobody receives anything about you through it, including its makers.

## What is saved on your computer

Two things, in your browser's own extension storage:

- whether ad blocking is on or off
- how many ad breaks have been blocked

They never leave your browser. Removing the extension deletes them.

Notes on the last ad breaks, for reports, in the browser's memory: when each break started and ended, when Twitch showed an
ad on screen, the channel, the quality, which extra copies of the stream AdParry tried and whether they had an ad, errors,
and whether you were logged in to Twitch. They hold no addresses, tokens or user names. AdParry keeps the last 60, writes none of them to disk and keeps
none from private windows. Closing the browser deletes them. The popup shows them under **See the notes**, and can delete
them.

And one thing in the Twitch tab itself, for as long as that tab is open: the addresses of the extra copies of the stream
(explained below) for the last five channels you opened in it, so that it still works after a reload. Twitch made those
addresses for you, and they can contain your IP address. They are only used to contact Twitch, and closing the tab deletes them.

## What is sent, and to whom

AdParry only runs on `www.twitch.tv` and only contacts Twitch (`gql.twitch.tv`, `usher.ttvnw.net`, Twitch's video
servers under `ttvnw.net`, and the servers under `cloudfront.net` where Twitch keeps its recordings).

While you watch a live stream, it asks Twitch for extra copies of that same stream, to have something to play during an ad:
two to begin with, and a few more if those have an ad too. The requests hold the name of the channel you are watching,
or have just clicked on. If every copy has the ad, it asks for Twitch's own recording of that stream as well. All of these
are sent without your login and your cookies. As with anything your browser loads, Twitch sees your IP address.

AdParry never sends its notes anywhere. **Report an ad** in the popup copies them to your clipboard and opens the report
form on GitHub. You decide what to paste there and whether to post it, and a posted report can be read by everyone.

What Twitch does with the data it receives is described in
[Twitch's privacy notice](https://legal.twitch.com/legal/privacy-notice/).

## Links

The popup's **Report an ad** button opens AdParry's report form on GitHub. It opens only if you click it, and then
[GitHub's privacy statement](https://docs.github.com/site-policy/privacy-policies/github-general-privacy-statement) applies.

After 10 blocked ad breaks, the popup also shows **Rate AdParry**, which opens AdParry's page in the store you installed it from.
It too opens only if you click it, and then that store's privacy policy applies. AdParry sends nothing along.

## Changes and questions

Changes to this policy are listed in this file's history on GitHub. If you have a question,
[open an issue](https://github.com/adparry/adparry/issues).
