// SPDX-License-Identifier: GPL-3.0-only
// Copyright (C) 2026 Grene98 and AdParry contributors
// Keeps the count, and the notes for reports. Chrome runs this file as a service worker, Firefox as a background script.
// Tabs report here one at a time, so two tabs cannot overwrite each other's update.
const MAX_NOTES = 60;
let queue = Promise.resolve();

function update(change) {
  queue = queue.then(change).catch((error) => console.error('could not save', error));
}

// The notes come from the page, so only short plain text is kept, and nothing that looks like an address or a key.
// They stay in the browser's memory until it closes: storage.session is never written to disk. Private windows leave
// none, because that memory is shared with the other windows.
function keep(note, tab) {
  if (tab?.incognito) return;
  const text = String(note?.text ?? '')
    .replace(/\S*(?::\/\/|sig=|token=)\S*/gi, '…')
    .slice(0, 160);
  if (!text.trim()) return;
  const entry = {
    at: Number.isFinite(note.at) ? note.at : Date.now(),
    channel: typeof note.channel === 'string' && /^\w{1,25}$/.test(note.channel) ? note.channel : '',
    text,
  };
  if (typeof note.login === 'boolean') entry.login = note.login;
  update(async () => {
    const { notes } = await chrome.storage.session.get({ notes: [] });
    const last = notes.at(-1);
    // The same note again: counted, not repeated.
    if (last && last.text === entry.text && last.channel === entry.channel) {
      last.times = (last.times ?? 1) + 1;
      last.until = entry.at;
    } else notes.push(entry);
    await chrome.storage.session.set({ notes: notes.slice(-MAX_NOTES) });
  });
}

chrome.runtime.onMessage.addListener((message, sender) => {
  if (sender.id !== chrome.runtime.id) return;
  if (message?.note) keep(message.note, sender.tab);
  if (message !== 'blocked') return;
  update(async () => {
    const { blocked } = await chrome.storage.local.get({ blocked: 0 });
    await chrome.storage.local.set({ blocked: blocked + 1 });
  });
});

chrome.storage.onChanged.addListener((changes, area) => {
  if (area === 'local' && changes.enabled) keep({ text: changes.enabled.newValue === false ? 'switched off' : 'switched on' });
});
