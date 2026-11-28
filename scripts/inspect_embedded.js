const fs = require('fs');
const zlib = require('zlib');

const targetPath = fs.existsSync('target/release/koharu-app.exe')
  ? 'target/release/koharu-app.exe'
  : 'target/release/koharu.exe';
const exe = fs.readFileSync(targetPath);

function findPatchSectionSlice(buf) {
  const peHeaderOff = buf.readUInt32LE(0x3c);
  const numSections = buf.readUInt16LE(peHeaderOff + 6);
  const optHeaderSize = buf.readUInt16LE(peHeaderOff + 20);
  const sectionHeaderStart = peHeaderOff + 24 + optHeaderSize;
  for (let i = 0; i < numSections; i++) {
    const sOff = sectionHeaderStart + i * 40;
    const name = buf.toString('utf8', sOff, sOff + 8).replace(/\0+$/, '');
    if (name === '.patch') {
      const virtualSize = buf.readUInt32LE(sOff + 8);
      const rawOffset = buf.readUInt32LE(sOff + 20);
      return { rawOffset, length: virtualSize, patched: true };
    }
  }
  return { rawOffset: 0x46aa7ef, length: 2347, patched: false };
}

const { rawOffset, length, patched } = findPatchSectionSlice(exe);
const slice = exe.slice(rawOffset, rawOffset + length);
const decomp = zlib.brotliDecompressSync(slice).toString('utf8');
console.log(`Target: ${targetPath} (${patched ? '.patch section' : 'original offset 0x46aa7ef'})`);
console.log('Decompressed HTML length:', decomp.length);
const tags = decomp.match(/<(script|link)[^>]+>/g) || [];
console.log('Scripts and links:');
tags.forEach(t => console.log(' ', t));
