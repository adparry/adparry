# Contributing

Thanks for helping! The most useful thing most people can do is to
[report an ad that got through](https://github.com/adparry/adparry/issues/new/choose).

## Changing the code

1. For anything bigger than a small fix, open an issue first, so you don't spend an evening on something that won't fit.
2. Load the extension from the `extension/` folder (see [Install it by hand](README.md#install)). There is no build step:
   change a file, click the reload arrow on `chrome://extensions`, reload Twitch.
3. Add a test that fails without your change. `tests/fake-twitch.js` imitates Twitch's playlists, and `tests/viewer.js` is a
   stand-in player that fails on anything that would freeze the real one.
4. Run `npm test` and try it on a real stream.
5. Run `npm run eval`. It compares your change with the last release and says whether more ads get through. `npm run eval:replay` does
   the same with recorded real ads, and `npm run eval:quick` takes one minute on Twitch itself, see [AGENTS.md](AGENTS.md).

Keep it small: no dependencies, no new permissions, no servers, no tracking. `createPlaylistTools` and `createWorkerHook` are
sent to Twitch's player as source text, so they can't use anything from outside themselves.

Only send code you are allowed to share. If you took over code from another project, name the project and its license in the
pull request. Code from projects with another license than MIT, BSD or Apache-2.0 can't be accepted.

## Contributor license agreement

Before your first pull request is merged, you need to accept the [contributor license agreement](CLA.md). In short: **your code
stays yours**, and you allow AdParry to use it under the GPL and also under other licenses, including commercial ones. In
return, every accepted contribution also stays available under the GPL.

The agreement is between you and the owner of the GitHub account [Grene98](https://github.com/Grene98). So the owner does not
accept it for their own work, and leaves that line out of their pull requests. Everyone else does need to accept it, also when
the owner sends in their work for them.

Why: users never pay for AdParry. If a company wants to build it into a closed product, it can buy a license, and that can only
work if every part of the code may be licensed that way.
