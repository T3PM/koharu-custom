const fs = require('fs');
const zlib = require('zlib');
const exe = fs.readFileSync('target/release/koharu.exe');
const origSlice = exe.slice(0x46aa7ef, 0x46aa7ef + 2347);
const origHtml = zlib.brotliDecompressSync(origSlice).toString('utf8');

// Let's inspect origHtml
console.log('origHtml head:');
console.log(origHtml.slice(0, 500));
console.log('origHtml tail:');
console.log(origHtml.slice(-500));
