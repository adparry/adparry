// SPDX-License-Identifier: GPL-3.0-only
// Copyright (C) 2026 Grene98 and AdParry contributors
// Keeps the count. Chrome runs this file as a service worker, Firefox as a background script.
// Tabs report here one at a time, so two tabs cannot overwrite each other's update.
let queue = Promise.resolve();

chrome.runtime.onMessage.addListener((message) => {
  if (message !== 'blocked') return;
  queue = queue
    .then(() => chrome.storage.local.get({ blocked: 0 }))
    .then(({ blocked }) => chrome.storage.local.set({ blocked: blocked + 1 }))
    .catch((error) => console.error('could not save the count', error));
});
