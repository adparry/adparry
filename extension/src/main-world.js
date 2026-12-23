// SPDX-License-Identifier: GPL-3.0-only
// Copyright (C) 2026 Grene98 and AdParry contributors
// Runs in the page itself, before Twitch's own scripts. Twitch's player downloads its playlists in a
// Web Worker, so we start that worker with our fetch hook placed in front of Twitch's code.
(() => {
  'use strict';
  const parts = globalThis.__adParryParts;
  delete globalThis.__adParryParts;
  if (!parts?.createPlaylistTools || !parts.createWorkerHook) return;

  const OriginalWorker = window.Worker;
  const sendToWorker = OriginalWorker.prototype.postMessage;
  const workerPorts = new Set();
  let enabled = true;
  let bridge = null;
  const early = []; // notes from before the extension side is there
  const noted = new Set();

  // A note for "Report an ad", once per page: these mean that AdParry cannot change this player, so its ads play.
  function note(text) {
    if (noted.has(text)) return;
    noted.add(text);
    const message = { note: { at: Date.now(), channel: location.pathname.split('/')[1] ?? '', text } };
    if (bridge) bridge.postMessage(message);
    else early.push(message);
  }

  // The extension side hands us a private port as soon as both scripts are loaded.
  window.addEventListener('message', function takePort(event) {
    if (event.source !== window || event.data?.adParry !== 'bridge' || !event.ports[0]) return;
    event.stopImmediatePropagation();
    window.removeEventListener('message', takePort);
    bridge = event.ports[0];
    for (const message of early.splice(0)) bridge.postMessage(message);
    bridge.onmessage = ({ data }) => {
      enabled = data.enabled !== false;
      for (const port of workerPorts) port.postMessage({ enabled });
    };
  });

  // Changes the quality of the players in one worker, with the same messages as Twitch's own menu, and changes it
  // back to what the page asked for last. A player on Auto stays on Auto and only gets a ceiling: to leave Auto and
  // come back, it loads everything again, a pause of up to 4 seconds.
  function createQualityRemote(send) {
    const players = new Map(); // the page's number for a player -> { stream, qualities, wish, max, moved, limited }
    // The player adds options to the address it is given, but the signature stays: one for every stream it opens.
    const streamOf = (master) => URL.parse(master)?.searchParams.get('sig') ?? master;
    const get = (id) => players.get(id) ?? players.set(id, {}).get(id);

    function removeCeiling(id, player) {
      if (!player.limited) return;
      player.limited = false;
      const highest = player.qualities.reduce((a, b) => (b.bitrate > a.bitrate ? b : a));
      send({ id, funcName: 'setAutoMaxQuality', args: [player.max ?? highest] });
    }

    return {
      fromPage(message) {
        const { id, funcName, args } = message ?? {};
        if (funcName === 'load') {
          // The ceiling would stay for the next stream. A chosen quality does not: the page sends its wish again.
          removeCeiling(id, get(id));
          Object.assign(get(id), { stream: streamOf(String(args?.[0])), moved: false });
        }
        if (funcName === 'setQuality' || funcName === 'setAutoQualityMode') get(id).wish = message;
        if (funcName === 'setAutoMaxQuality') get(id).max = args?.[0];
      },
      fromPlayer(message) {
        if (message?.arg?.key === 'qualities') get(message.id).qualities = message.arg.value;
      },
      // `how`: 'limit' if the player can stay where it is but must not go higher, 'smooth' if it has to leave and still
      // has something to play, 'now' if it has nothing. An `id` of null gives the player its own quality back.
      set({ master, id: wanted, how }) {
        for (const [id, player] of players) {
          if (player.stream !== streamOf(master)) continue;
          const isAuto = player.wish?.funcName !== 'setQuality';
          if (wanted === null) {
            removeCeiling(id, player);
            if (!player.moved) continue;
            player.moved = false;
            if (isAuto) send({ id, funcName: 'setAutoQualityMode', args: [true] });
            else send({ ...player.wish, args: [player.wish.args[0], true] });
            continue;
          }
          const quality = player.qualities?.find(({ variantId, group }) => (variantId ?? group) === wanted);
          if (!quality) continue;
          if (isAuto && !player.moved && how !== 'now') {
            player.limited = true;
            send({ id, funcName: 'setAutoMaxQuality', args: [quality] });
          } else if (how !== 'limit') {
            player.moved = true;
            // A smooth switch plays what is left of the old quality first, so a player without any would wait forever.
            send({ id, funcName: 'setQuality', args: [quality, how === 'smooth'] });
          }
        }
      },
    };
  }

  // The second sessions of the last few channels, kept for as long as the tab is open. See savedSessions in worker-hook.js.
  const STORAGE_KEY = 'adParry';
  const MAX_SAVED = 5;
  function loadSessions() {
    try {
      const saved = JSON.parse(window.sessionStorage.getItem(STORAGE_KEY));
      return Array.isArray(saved) ? saved : [];
    } catch {
      return [];
    }
  }
  function saveSession(session) {
    const others = loadSessions().filter(({ channel }) => channel !== session.channel);
    try {
      window.sessionStorage.setItem(STORAGE_KEY, JSON.stringify([session, ...others].slice(0, MAX_SAVED)));
    } catch {} // full or switched off: then a reload starts with a new session
  }

  // Runs inside the worker, before Twitch's code.
  function boot(createPlaylistTools, createWorkerHook, startEnabled, saved) {
    let port = null;
    const hook = createWorkerHook({
      tools: createPlaylistTools(),
      fetch: self.fetch.bind(self),
      enabled: startEnabled,
      saved,
      onSession: (session) => port?.postMessage({ session }),
      onBlocked: () => port?.postMessage({ blocked: true }),
      onNote: (note) => port?.postMessage({ note }),
      onLiveCopy: (liveCopy) => port?.postMessage({ liveCopy }),
      setQuality: (quality) => port?.postMessage({ quality }),
    });
    self.fetch = hook.fetch;
    self.addEventListener('message', function takePort(event) {
      if (event.data?.adParry !== 'worker' || !event.ports[0]) return;
      event.stopImmediatePropagation(); // Twitch's code must not see this message
      self.removeEventListener('message', takePort);
      port = event.ports[0];
      port.onmessage = ({ data }) => {
        if (data.liveCopy) hook.addLiveCopy(data.liveCopy);
        else if (data.expect) hook.expect(data.expect);
        else hook.setEnabled(data.enabled);
      };
    });
  }

  // Twitch goes from one channel to the next without loading a new page. The player's worker hears of it at once, so that it
  // can open the waiting sessions in time, see expect in worker-hook.js. In a browser that cannot tell, they open later.
  const NOT_CHANNELS = ['directory', 'search', 'settings', 'subscriptions', 'inventory', 'wallet', 'friends', 'turbo', 'store', 'drops'];
  window.navigation?.addEventListener('currententrychange', () => {
    const channel = /^\/(\w{1,25})\/?$/.exec(location.pathname)?.[1];
    if (channel && !NOT_CHANNELS.includes(channel)) for (const port of workerPorts) port.postMessage({ expect: channel });
  });

  function isTwitchBlob(url) {
    try {
      const { protocol, origin } = new URL(url);
      return protocol === 'blob:' && origin === location.origin;
    } catch {
      return false;
    }
  }

  // Returns a blob URL for the patched worker, or null to leave the worker alone.
  function patch(url, options) {
    if (!isTwitchBlob(url)) return null;
    if (options?.type === 'module') {
      note('Twitch started a worker that AdParry cannot change (a module worker)');
      return null;
    }
    try {
      const request = new XMLHttpRequest();
      request.open('GET', url, false); // a worker is created synchronously, so its source is read that way too
      request.send();
      if (!request.responseText) return null;
      const prefix = `(${boot})(${parts.createPlaylistTools}, ${parts.createWorkerHook}, ${enabled}, ${JSON.stringify(loadSessions())});\n`;
      return URL.createObjectURL(new Blob([prefix, request.responseText], { type: 'text/javascript' }));
    } catch (error) {
      console.warn('[AdParry] could not patch the player, ads will play:', error);
      note(`could not change the player: ${String(error?.message ?? error).replace(/\S*:\/\/\S*/g, 'an address').slice(0, 80)}`);
      return null;
    }
  }

  window.Worker = class Worker extends OriginalWorker {
    #remote = null;

    constructor(url, options) {
      const patched = patch(String(url), options);
      super(patched ?? url, options);
      if (!patched) return;
      setTimeout(() => URL.revokeObjectURL(patched), 60_000);
      const { port1, port2 } = new MessageChannel();
      const remote = createQualityRemote((message) => sendToWorker.call(this, message));
      this.#remote = remote;
      this.addEventListener('message', ({ data }) => remote.fromPlayer(data));
      port1.onmessage = ({ data }) => {
        if (data.blocked) bridge?.postMessage('blocked');
        if (data.note) bridge?.postMessage({ note: data.note });
        if (data.quality) remote.set(data.quality);
        if (data.session) saveSession(data.session);
        // A player in another worker may need it during a break, see otherPlayer in worker-hook.js.
        if (data.liveCopy) for (const other of workerPorts) if (other !== port1) other.postMessage({ liveCopy: data.liveCopy });
      };
      workerPorts.add(port1);
      sendToWorker.call(this, { adParry: 'worker' }, [port2]);
      port1.postMessage({ enabled });
    }

    postMessage(message, ...rest) {
      this.#remote?.fromPage(message);
      return super.postMessage(message, ...rest);
    }
  };
})();
