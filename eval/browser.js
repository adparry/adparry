// SPDX-License-Identifier: GPL-3.0-only
// Copyright (C) 2026 Grene98 and AdParry contributors
// Makes dist/test-extension: the last release and the files in this folder in one extension, to compare them in a real
// browser with real ads. The tab chooses: run sessionStorage.adParryTest = 'old', 'new' or 'off' in the page and reload.
// Everything AdParry notes is written to the page's console, after "AdParry test".
'use strict';
const { cpSync, mkdirSync, readFileSync, rmSync, writeFileSync } = require('node:fs');
const path = require('node:path');
const { lastRelease, readVersion, root } = require('./versions.js');

const oldVersion = process.argv[2] ?? lastRelease();
const target = path.join(root, 'dist', 'test-extension');
rmSync(target, { recursive: true, force: true });
mkdirSync(path.dirname(target), { recursive: true });
cpSync(path.join(root, 'extension'), target, { recursive: true });

const PARTS = ['playlist.js', 'worker-hook.js', 'main-world.js'];
const PASSES_NOTES_ON = 'if (data.note) bridge?.postMessage({ note: data.note });';
function wrapped(which, from) {
  const source = PARTS.map((name) => readVersion(from, `extension/src/${name}`)).join('\n');
  if (source.split(PASSES_NOTES_ON).length !== 2) throw new Error(`${which}: the line that passes the notes on has changed`);
  const told = `if (data.note) console.log('AdParry test', '${which}', JSON.stringify(data.note));\n        ${PASSES_NOTES_ON}`;
  return `if (which === '${which}') (() => {\n${source.replace(PASSES_NOTES_ON, () => told)}\n})();\n`;
}
const start = "(() => {\nconst which = sessionStorage.getItem('adParryTest') ?? 'new';\nconsole.log('AdParry test', which, 'started');\n";
writeFileSync(path.join(target, 'src/main-world.js'), `${start}${wrapped('old', oldVersion)}${wrapped('new', root)}})();\n`);

const manifest = JSON.parse(readFileSync(path.join(target, 'manifest.json'), 'utf8'));
manifest.name = manifest.short_name = `AdParry TEST: ${oldVersion} and this folder`;
manifest.content_scripts[0].js = ['src/main-world.js'];
writeFileSync(path.join(target, 'manifest.json'), JSON.stringify(manifest, null, 2));
console.log(target);
