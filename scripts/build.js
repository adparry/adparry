// Packs extension/ into dist/adparry-<version>.zip, and into dist/adparry-<version>-edge.zip for the Edge store, which
// refuses the background script that Firefox needs. No dependencies.
// The same files always give the same zip, byte for byte, so anyone can check a release against the source.
'use strict';
const { readdirSync, readFileSync, writeFileSync, mkdirSync } = require('node:fs');
const path = require('node:path');
const zlib = require('node:zlib');

const root = path.join(__dirname, '..');
const source = path.join(root, 'extension');
const read = (file) => JSON.parse(readFileSync(file, 'utf8'));

const { version } = read(path.join(source, 'manifest.json'));
const packageVersion = read(path.join(root, 'package.json')).version;
if (version !== packageVersion) throw new Error(`manifest.json is ${version} but package.json is ${packageVersion}`);

const names = readdirSync(source, { recursive: true, withFileTypes: true })
  .filter((entry) => entry.isFile())
  .map((entry) => path.relative(source, path.join(entry.parentPath, entry.name)).replaceAll('\\', '/'))
  .sort();
// The license travels with the code.
const paths = [['LICENSE', path.join(root, 'LICENSE')], ...names.map((name) => [name, path.join(source, name)])];
const files = paths.map(([name, file]) => {
  const data = readFileSync(file);
  return [name, name.endsWith('.png') ? data : Buffer.from(data.toString('utf8').replaceAll('\r\n', '\n'))];
});

function forEdge([name, data]) {
  if (name !== 'manifest.json') return [name, data];
  const manifest = JSON.parse(data);
  delete manifest.background.scripts;
  return [name, Buffer.from(JSON.stringify(manifest, null, 2) + '\n')];
}

const FIXED_DATE = (46 << 9) | (1 << 5) | 1; // 1 January 2026, in the zip format's own notation
const UTF8 = 0x0800;

function zip(files) {
  const local = [];
  const central = [];
  let offset = 0;
  for (const [name, data] of files) {
    const packed = zlib.deflateRawSync(data, { level: 9 });
    const title = Buffer.from(name);
    const common = Buffer.alloc(26); // the fields that both kinds of header share
    common.writeUInt16LE(20, 0);
    common.writeUInt16LE(UTF8, 2);
    common.writeUInt16LE(8, 4); // deflate
    common.writeUInt16LE(FIXED_DATE, 8);
    common.writeUInt32LE(zlib.crc32(data), 10);
    common.writeUInt32LE(packed.length, 14);
    common.writeUInt32LE(data.length, 18);
    common.writeUInt16LE(title.length, 22);
    local.push(Buffer.from('PK\x03\x04'), common, title, packed);

    const rest = Buffer.alloc(14);
    rest.writeUInt32LE(offset, 10);
    central.push(Buffer.from('PK\x01\x02'), Buffer.from([20, 0]), common, rest, title);
    offset += 4 + common.length + title.length + packed.length;
  }
  const directory = Buffer.concat(central);
  const end = Buffer.alloc(18);
  end.writeUInt16LE(files.length, 4);
  end.writeUInt16LE(files.length, 6);
  end.writeUInt32LE(directory.length, 8);
  end.writeUInt32LE(offset, 12);
  return Buffer.concat([...local, directory, Buffer.from('PK\x05\x06'), end]);
}

mkdirSync(path.join(root, 'dist'), { recursive: true });
for (const [suffix, contents] of [['', files], ['-edge', files.map(forEdge)]]) {
  const target = path.join(root, 'dist', `adparry-${version}${suffix}.zip`);
  writeFileSync(target, zip(contents));
  console.log(`${path.relative(root, target)}: ${contents.length} files`);
}
