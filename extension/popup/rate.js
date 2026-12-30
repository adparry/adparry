// SPDX-License-Identifier: GPL-3.0-only
// Copyright (C) 2026 Grene98 and AdParry contributors
// Where "Rate AdParry" goes: the store that this copy came from, which its id tells. A copy that was installed by hand has
// another id in Chrome and Edge, and gets no link.
const RATE_AFTER = 10; // blocked ad breaks: by then the viewer knows how well it works
const STORES = {
  gggjhpejkjbcfhngoigcodooimgcmijm: 'https://chromewebstore.google.com/detail/gggjhpejkjbcfhngoigcodooimgcmijm/reviews',
  ahijmbhajnjhhbibkflohflcnendgham: 'https://microsoftedge.microsoft.com/addons/detail/ahijmbhajnjhhbibkflohflcnendgham',
  'adparry@adparry.github.io': 'https://addons.mozilla.org/firefox/addon/adparry-ad-blocker-for-twitch/',
};

// Returns the address, or null while there is nothing to show.
function ratePage(id, blocked) {
  return blocked >= RATE_AFTER && Object.hasOwn(STORES, id) ? STORES[id] : null;
}

if (typeof module === 'object') module.exports = { ratePage };
