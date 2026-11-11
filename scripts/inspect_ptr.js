const fs = require('fs');
const exe = fs.readFileSync('target/release/koharu.exe');
const off = 0x47738c0;

console.log('Hex around 0x47738c0:');
for (let i = off - 32; i < off + 64; i += 16) {
  const line = exe.slice(i, i + 16);
  const qword1 = line.readBigUInt64LE(0).toString(16).padStart(16, '0');
  const qword2 = line.readBigUInt64LE(8).toString(16).padStart(16, '0');
  console.log('0x' + i.toString(16) + ':', qword1, qword2);
}
