// SPDX-License-Identifier: GPL-3.0-only
// Copyright (C) 2026 Grene98 and AdParry contributors
const FORM = 'https://github.com/adparry/adparry/issues/new?template=ad.yml';
const byId = (id) => document.getElementById(id);
const version = chrome.runtime.getManifest().version;
const browser = describeBrowser(navigator);
let report = '';
let storePage = null;

// A tab that was open before AdParry was installed or updated has to be reloaded first. The popup may not see which page a
// tab shows, but AdParry answers in the tabs where it runs.
async function isRunning(tab) {
  try {
    return (await chrome.tabs.sendMessage(tab.id, 'running?')) === true;
  } catch {
    return false;
  }
}

async function render() {
  const { enabled, blocked } = await chrome.storage.local.get({ enabled: true, blocked: 0 });
  byId('enabled').checked = enabled;
  byId('state').textContent = enabled ? 'On' : 'Off: Twitch plays its ads';
  byId('blocked').textContent = blocked.toLocaleString();
  storePage = ratePage(chrome.runtime.id, blocked);
  byId('rate').hidden = !storePage;
  byId('unit').textContent = blocked === 1 ? 'ad break blocked' : 'ad breaks blocked';
  const [tab] = await chrome.tabs.query({ active: true, currentWindow: true });
  byId('reload').hidden = !enabled || (await isRunning(tab));
  byId('private').hidden = !tab?.incognito;
  const { notes } = await chrome.storage.session.get({ notes: [] });
  report = formatReport(notes, { version, browser: await browser, offset: -new Date().getTimezoneOffset() });
  byId('notes').textContent = report;
  byId('forget').hidden = !notes.length;
}

// Nothing is sent from here: the notes go to the clipboard, and the reporter decides what to paste and post.
let copyFirst = true;
byId('report').addEventListener('click', async () => {
  if (copyFirst) {
    try {
      await navigator.clipboard.writeText(report);
    } catch {
      // Then the reporter copies them by hand, before the form opens and the popup closes.
      copyFirst = false;
      byId('noted').open = true;
      getSelection().selectAllChildren(byId('notes'));
      byId('hint').textContent = 'The notes could not be copied by themselves. They are selected below: copy them, then open the form.';
      byId('report').textContent = 'Open the form';
      return;
    }
  }
  await chrome.tabs.create({ url: FORM });
  window.close();
});
byId('rate').addEventListener('click', async () => {
  await chrome.tabs.create({ url: storePage });
  window.close();
});
byId('forget').addEventListener('click', () => chrome.storage.session.remove('notes'));
byId('enabled').addEventListener('change', (event) => chrome.storage.local.set({ enabled: event.target.checked }));
chrome.storage.onChanged.addListener(render);
byId('version').textContent = `v${version}`;
render();
