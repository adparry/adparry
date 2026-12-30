<p align="center">
  <img src="assets/icon.svg" width="112" alt="">
</p>

<h1 align="center">AdParry</h1>

<p align="center">
  <b>Ad blocker for Twitch live streams.</b><br>
  Plays the live stream instead of the ad. Free, open source, and runs entirely in your browser.
</p>

<p align="center">
  <a href="https://github.com/adparry/adparry/actions/workflows/test.yml"><img src="https://github.com/adparry/adparry/actions/workflows/test.yml/badge.svg" alt="Tests"></a>
  <a href="LICENSE"><img src="https://img.shields.io/badge/license-GPL--3.0-0d9488" alt="License: GPL-3.0"></a>
</p>

<p align="center">
  <img src="docs/popup.png" width="640" alt="AdParry's popup: a switch to turn ad blocking on and off, the number of ad breaks blocked, and the Report an ad button">
</p>

## What it does

- **Replaces ads with the live stream**, both when you open a stream and in the middle of one. You don't miss what
  happens during the break.
- **No proxy, no account, no tracking.** It talks to Twitch and to nobody else.
- **One permission**, `storage`, for the on/off switch, the counter and the notes for reports. It only runs on
  `www.twitch.tv`.
- **Fails safely.** If it can't avoid an ad, the ad plays. It won't freeze your stream to hide one.

## Install

| Browser | Get it from |
| --- | --- |
| Chrome, Brave, Opera, Vivaldi | [Chrome Web Store](https://chromewebstore.google.com/detail/gggjhpejkjbcfhngoigcodooimgcmijm) |
| Firefox 140 or newer | [Firefox Add-ons](https://addons.mozilla.org/firefox/addon/adparry-ad-blocker-for-twitch/) |
| Edge | [Edge Add-ons](https://microsoftedge.microsoft.com/addons/detail/ahijmbhajnjhhbibkflohflcnendgham) |

**Twitch already open? Reload the tab after installing**, because AdParry can only start with the page. If you opened that
stream less than a minute ago, you can still get one ad.

To use it in private windows, open AdParry's details on the extensions page and turn on **Allow in Incognito** (Chrome),
**Allow in InPrivate** (Edge) or **Run in Private Windows** (Firefox).

Use only one Twitch ad blocker at a time. They all change the same part of the page and get in each other's way.

<details markdown="1">
<summary><b>Install it by hand</b></summary>

1. Download `adparry-<version>.zip` from the [latest release](https://github.com/adparry/adparry/releases/latest) and
   unpack it somewhere permanent. The browser runs it from there.
2. **Chrome, Edge, Brave:** open `chrome://extensions`, turn on **Developer mode**, click **Load unpacked** and choose the
   folder. **Firefox:** open `about:debugging#/runtime/this-firefox`, click **Load Temporary Add-on** and choose
   `manifest.json`. Firefox removes it again when you close the browser.
3. Reload any Twitch tabs that are already open.

</details>

## What it doesn't do

- It leaves ads in recorded videos (VODs) and clips alone, and banners around the player.
- It doesn't work in embedded players on other sites, or in the Twitch apps for phones and TVs.
- 1440p drops to 1080p during an ad. Twitch only gives 1440p to viewers who are logged in, and the replacement stream is
  opened without your login. Your own quality comes back about 15 seconds after the ad.
- Now and then an ad still gets through, for example when you open the same stream in a second tab within a minute. Twitch
  then counts both as the same ad break.
- Some channels run ad breaks that Twitch puts in every copy of the stream for the first 20 to 30 seconds. If Twitch shows
  the stream in a small player next to the ad, AdParry plays that one in the big player. If not, it plays Twitch's own
  recording of the stream, which is a little behind: you see up to half a minute again, and are that far behind the chat
  afterwards. The player catches up slowly, or at once when you reload the page. Not every channel has a recording, and without one the ad plays.

## Saw an ad?

Twitch changes how it serves ads every few weeks, so this will happen. Open AdParry's popup and click **Report an ad**. It
copies AdParry's notes on the last ad breaks and opens the
[report form](https://github.com/adparry/adparry/issues/new?template=ad.yml), where you paste them. The notes show what
AdParry tried, which is what makes a fast fix possible. You can read them first in the popup, under **See the notes**.

## How it works

Twitch puts its ads inside the stream itself, so ordinary ad blockers can't filter them out. AdParry opens a second,
anonymous session of the same stream. When an ad starts in yours, the player gets the same moments from the second session.
When the ad is over, it goes back to your own.

The order matters. Opening a stream starts an ad break, and every session that Twitch sees for the first time during that
break gets the ad too. So AdParry opens the second session just before your own, which takes about a third of a second. When
you go from one channel to another, it starts at your click, so most of that time is hidden. It opens a spare as well,
because now and then the second session gets an ad of its own.

The code is small, has no dependencies and is not minified, so you can read all of it:

| File | What it does |
| --- | --- |
| [`main-world.js`](extension/src/main-world.js) | Puts the hook in front of Twitch's player |
| [`worker-hook.js`](extension/src/worker-hook.js) | Spots ads and fetches the second session |
| [`playlist.js`](extension/src/playlist.js) | Reads the playlists and joins the two sessions without a gap |
| [`bridge.js`](extension/src/bridge.js), [`background.js`](extension/src/background.js) | The on/off switch, the counter and the notes for reports |

## Privacy

AdParry collects nothing and has no server. The [privacy policy](PRIVACY.md) is short.

## Good to know

Twitch doesn't want its ads blocked, and its terms may not allow it. Use AdParry at your own risk.

Ads are also part of how streamers get paid. If you block them, consider a subscription or some bits for the people you
watch the most. The official way to watch without ads is [Twitch Turbo](https://www.twitch.tv/turbo).

## Support AdParry

AdParry is free and stays free: no paid version, no ads, no selling of data. A star and good ad reports help the most.

## Contributing

Bug reports, fixes and tests are welcome, see [CONTRIBUTING.md](CONTRIBUTING.md). To run the tests you need
[Node](https://nodejs.org) 22 or newer and nothing else:

```sh
npm test        # runs all tests
npm run build   # makes dist/adparry-<version>.zip
```

## License

Copyright © 2026 [Grene98](https://github.com/Grene98) and AdParry contributors. Licensed under the
[GNU General Public License v3.0](LICENSE): you can use, change and share it, and if you share a changed version, you share
its source code under the same license.

Want to use AdParry in a product that can't be GPL? Commercial licenses are possible:
[open an issue](https://github.com/adparry/adparry/issues/new) and ask, without details you want to keep private.

## Thanks

AdParry is its own code, but it stands on what others found out and shared about Twitch's player, above all
[TwitchAdSolutions](https://github.com/pixeltris/TwitchAdSolutions),
[scamorza/TwitchAdBlock](https://github.com/scamorza/TwitchAdBlock) and
[twitch-adswap](https://github.com/wojciechjablonski96/twitch-adswap).

<sub>AdParry is not affiliated with, endorsed by or sponsored by Twitch Interactive, Inc. or Amazon. Twitch is a trademark of
Twitch Interactive, Inc.</sub>
