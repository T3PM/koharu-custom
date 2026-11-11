const fs = require('fs');
const zlib = require('zlib');
const exe = fs.readFileSync('target/release/koharu.exe');
const slice = exe.slice(0x46aa7ef, 0x46aa7ef + 3000);
const decomp = zlib.brotliDecompressSync(slice).toString('utf8');
console.log('Decompressed HTML length:', decomp.length);
const tags = decomp.match(/<(script|link)[^>]+>/g) || [];
console.log('Scripts and links:');
tags.forEach(t => console.log(' ', t));
