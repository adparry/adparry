// SPDX-License-Identifier: GPL-3.0-only
// Copyright (C) 2026 Grene98 and AdParry contributors
// Links the page to the extension: sends the on/off setting in, and passes "an ad was blocked" and the notes for
// reports out. The page can only ever say "blocked" or add a note; it cannot read or change the settings.
(() => {
  'use strict';
  const MIN_GAP_MS = 15_000; // a real ad break is longer than this
  const { port1, port2 } = new MessageChannel();
  let lastCounted = -Infinity;

  // Throws if the extension was reloaded while this tab stayed open; a count or a note is not worth an error.
  function send(message) {
    try {
      chrome.runtime.sendMessage(message).catch(() => {});
    } catch {}
  }

  // Twitch's own buttons: "Log In" when nobody is logged in, the user menu when someone is.
  function loggedIn() {
    if (document.querySelector('[data-a-target="user-menu-toggle"]')) return true;
    if (document.querySelector('[data-a-target="login-button"]')) return false;
    return null;
  }

  port1.onmessage = ({ data }) => {
    if (data?.note) return send({ note: { ...data.note, login: loggedIn() } });
    if (data !== 'blocked' || performance.now() - lastCounted < MIN_GAP_MS) return;
    lastCounted = performance.now();
    send('blocked');
  };

  window.postMessage({ adParry: 'bridge' }, location.origin, [port2]);
  chrome.storage.local.get({ enabled: true }).then(({ enabled }) => port1.postMessage({ enabled }));
  chrome.storage.onChanged.addListener((changes, area) => {
    if (area === 'local' && changes.enabled) port1.postMessage({ enabled: changes.enabled.newValue !== false });
  });
})();
