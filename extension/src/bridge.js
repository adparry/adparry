// SPDX-License-Identifier: GPL-3.0-only
// Copyright (C) 2026 Grene98 and AdParry contributors
// Links the page to the extension: sends the on/off setting in, and passes "an ad was blocked" and the notes for
// reports out. The page can only ever say "blocked" or add a note; it cannot read or change the settings.
(() => {
  'use strict';
  const MIN_GAP_MS = 15_000; // a real ad break is longer than this
  const { port1, port2 } = new MessageChannel();
  let lastCounted = -Infinity;
  // The page was there first: Firefox also starts this script in tabs that were open when AdParry was installed. Twitch's
  // player runs already then, and AdParry can only change it after a reload.
  const cameLate = document.readyState === 'complete';

  // Throws if the extension was reloaded while this tab stayed open; a count or a note is not worth an error.
  function send(message) {
    try {
      chrome.runtime.sendMessage(message).catch(() => {});
    } catch {}
  }

  // Twitch's top bar has a user menu either way, and a "Log In" button only when nobody is logged in.
  function loggedIn() {
    if (!document.querySelector('[data-a-target="user-menu-toggle"]')) return null; // the top bar is not there yet
    return !document.querySelector('[data-a-target="login-button"]');
  }

  const note = (text) => send({ note: { at: Date.now(), channel: location.pathname.split('/')[1] ?? '', text, login: loggedIn() } });

  // What Twitch itself shows: its ad label on the player. When it comes and goes is noted, to set beside what AdParry did.
  const AD_ON_SCREEN = '[data-a-target="video-ad-label"], [data-a-target="video-ad-countdown"]';
  let adSince = 0;
  setInterval(() => {
    const showing = document.querySelector(AD_ON_SCREEN) !== null;
    if (showing === (adSince > 0)) return;
    if (showing) note('Twitch shows an ad on screen');
    else note(`Twitch's ad left the screen after ${Math.round((Date.now() - adSince) / 1000)} s`);
    adSince = showing ? Date.now() : 0;
  }, 2000);

  port1.onmessage = ({ data }) => {
    if (data?.note) return send({ note: { ...data.note, login: loggedIn() } });
    if (data !== 'blocked' || performance.now() - lastCounted < MIN_GAP_MS) return;
    lastCounted = performance.now();
    send('blocked');
  };

  // The popup asks the tab it is opened on, see isRunning in popup.js.
  chrome.runtime.onMessage.addListener((message, sender, respond) => {
    if (message === 'running?') respond(!cameLate);
  });

  window.postMessage({ adParry: 'bridge' }, location.origin, [port2]);
  chrome.storage.local.get({ enabled: true }).then(({ enabled }) => port1.postMessage({ enabled }));
  chrome.storage.onChanged.addListener((changes, area) => {
    if (area === 'local' && changes.enabled) port1.postMessage({ enabled: changes.enabled.newValue !== false });
  });
})();
