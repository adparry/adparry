// SPDX-License-Identifier: GPL-3.0-only
// Copyright (C) 2026 Grene98 and AdParry contributors
const byId = (id) => document.getElementById(id);

async function render() {
  const { enabled, blocked } = await chrome.storage.local.get({ enabled: true, blocked: 0 });
  byId('enabled').checked = enabled;
  byId('state').textContent = enabled ? 'On' : 'Off: Twitch plays its ads';
  byId('blocked').textContent = blocked.toLocaleString();
  byId('unit').textContent = blocked === 1 ? 'ad break blocked' : 'ad breaks blocked';
}

byId('enabled').addEventListener('change', (event) => chrome.storage.local.set({ enabled: event.target.checked }));
chrome.storage.onChanged.addListener(render);
byId('version').textContent = `v${chrome.runtime.getManifest().version}`;
render();
