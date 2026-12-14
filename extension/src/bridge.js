// SPDX-License-Identifier: GPL-3.0-only
// Copyright (C) 2026 Grene98 and AdParry contributors
// Links the page to the extension: sends the on/off setting in, and passes "an ad was blocked" out.
// The page can only ever say "blocked"; it cannot read or change the settings.
(() => {
  'use strict';
  const MIN_GAP_MS = 15_000; // a real ad break is longer than this
  const { port1, port2 } = new MessageChannel();
  let lastCounted = -Infinity;

  port1.onmessage = ({ data }) => {
    if (data !== 'blocked' || performance.now() - lastCounted < MIN_GAP_MS) return;
    lastCounted = performance.now();
    // Throws if the extension was reloaded while this tab stayed open; the count is not worth an error.
    try {
      chrome.runtime.sendMessage('blocked').catch(() => {});
    } catch {}
  };

  window.postMessage({ adParry: 'bridge' }, location.origin, [port2]);
  chrome.storage.local.get({ enabled: true }).then(({ enabled }) => port1.postMessage({ enabled }));
  chrome.storage.onChanged.addListener((changes, area) => {
    if (area === 'local' && changes.enabled) port1.postMessage({ enabled: changes.enabled.newValue !== false });
  });
})();
