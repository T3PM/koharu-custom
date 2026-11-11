const fs = require('fs');
const zlib = require('zlib');
const exe = fs.readFileSync('target/release/koharu.exe');

let idx = 0;
const chunks = [];
while (true) {
  const f = exe.indexOf('/_next/static/chunks/', idx);
  if (f === -1) break;
  let end = f;
  while (end < f + 100 && exe[end] >= 32 && exe[end] <= 126 && exe[end] !== 91) end++;
  const name = exe.slice(f, end).toString('utf8');
  chunks.push({ offset: f, name });
  idx = f + name.length + 1;
}

for (const chunk of chunks) {
  for (let offset = chunk.offset + chunk.name.length; offset < chunk.offset + chunk.name.length + 50; offset++) {
    try {
      const decomp = zlib.brotliDecompressSync(exe.slice(offset, offset + 2000000));
      const text = decomp.toString('utf8');
      console.log(`Chunk ${chunk.name}: decompressed size ${decomp.length}`);
      if (text.includes('appearance') || text.includes('Appearance') || text.includes('theme') || text.includes('settings')) {
        console.log(`  -> Match: includes appearance/settings!`);
      }
      break;
    } catch (e) {}
  }
}
