const fs = require('fs');
const exe = fs.readFileSync('target/release/koharu.exe');

// Find the reference to the string '/index.html' at 0x46aa7e4
// We need to see where 0x46aa7e4 or its VA is referenced!
// ImageBase = 0x140000000
// .rdata VA = 0x3790000, ROff = 0x378f000
// VA of 0x46aa7e4 = 0x3790000 + (0x46aa7e4 - 0x378f000) = 0x46ab7e4
// Absolute address = 0x1446ab7e4

const targetVA = 0x46ab7e4;
const targetAddr = BigInt('0x1446ab7e4');

console.log('Searching for pointers to 0x1446ab7e4...');
const buf8 = Buffer.alloc(8);
buf8.writeBigUInt64LE(targetAddr);

let idx = 0;
while (true) {
  const f = exe.indexOf(buf8, idx);
  if (f === -1) break;
  console.log('Found 64-bit pointer at file offset:', '0x' + f.toString(16));
  idx = f + 1;
}

// Also search for the length 11 (0x0b) nearby
