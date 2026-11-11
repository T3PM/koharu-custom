const fs = require('fs');
const zlib = require('zlib');
const path = require('path');

function patchExe(srcPath, dstPath, newHtml) {
  const buf = Buffer.from(fs.readFileSync(srcPath));

  // 1. Brotli compress the new HTML
  const brotliData = zlib.brotliCompressSync(Buffer.from(newHtml, 'utf8'), {
    params: {
      [zlib.constants.BROTLI_PARAM_QUALITY]: 11,
      [zlib.constants.BROTLI_PARAM_SIZE_HINT]: newHtml.length
    }
  });
  console.log(`Brotli compressed size: ${brotliData.length} bytes (uncompressed: ${newHtml.length})`);

  // 2. Parse PE header
  const peHeaderOff = buf.readUInt32LE(0x3c);
  let numSections = buf.readUInt16LE(peHeaderOff + 6);
  const optHeaderSize = buf.readUInt16LE(peHeaderOff + 20);
  const sectionHeaderStart = peHeaderOff + 24 + optHeaderSize;
  const imageBase = buf.readBigUInt64LE(peHeaderOff + 24 + 24);
  const sectionAlignment = buf.readUInt32LE(peHeaderOff + 24 + 32);
  const fileAlignment = buf.readUInt32LE(peHeaderOff + 24 + 36);

  console.log(`Original Sections: ${numSections}, SectionAlign: 0x${sectionAlignment.toString(16)}, FileAlign: 0x${fileAlignment.toString(16)}`);

  // Find last section to know where VA and raw data end
  let maxVA = 0;
  let maxVASize = 0;
  for (let i = 0; i < numSections; i++) {
    const sOff = sectionHeaderStart + i * 40;
    const vAddr = buf.readUInt32LE(sOff + 12);
    const vSize = buf.readUInt32LE(sOff + 8);
    if (vAddr > maxVA) {
      maxVA = vAddr;
      maxVASize = vSize;
    }
  }

  // Calculate new section VA and FileOffset
  const newSectionVA = Math.ceil((maxVA + maxVASize) / sectionAlignment) * sectionAlignment;
  const newSectionRawOffset = Math.ceil(buf.length / fileAlignment) * fileAlignment;
  const rawSizeAligned = Math.ceil(brotliData.length / fileAlignment) * fileAlignment;
  const virtualSizeAligned = Math.ceil(brotliData.length / sectionAlignment) * sectionAlignment;

  console.log(`New section VA: 0x${newSectionVA.toString(16)}, RawOffset: 0x${newSectionRawOffset.toString(16)}, RawSize: 0x${rawSizeAligned.toString(16)}`);

  // 3. Create expanded buffer
  const totalFileSize = newSectionRawOffset + rawSizeAligned;
  const newBuf = Buffer.alloc(totalFileSize, 0);
  buf.copy(newBuf, 0, 0, buf.length);

  // Copy brotli data into new section
  brotliData.copy(newBuf, newSectionRawOffset);

  // 4. Add section header for ".patch"
  const newSectionHeaderOff = sectionHeaderStart + numSections * 40;
  const secName = Buffer.from('.patch\0\0');
  secName.copy(newBuf, newSectionHeaderOff);
  newBuf.writeUInt32LE(brotliData.length, newSectionHeaderOff + 8); // VirtualSize
  newBuf.writeUInt32LE(newSectionVA, newSectionHeaderOff + 12); // VirtualAddress
  newBuf.writeUInt32LE(rawSizeAligned, newSectionHeaderOff + 16); // SizeOfRawData
  newBuf.writeUInt32LE(newSectionRawOffset, newSectionHeaderOff + 20); // PointerToRawData
  newBuf.writeUInt32LE(0, newSectionHeaderOff + 24); // PointerToRelocations
  newBuf.writeUInt32LE(0, newSectionHeaderOff + 28); // PointerToLinenumbers
  newBuf.writeUInt16LE(0, newSectionHeaderOff + 32); // NumberOfRelocations
  newBuf.writeUInt16LE(0, newSectionHeaderOff + 34); // NumberOfLinenumbers
  newBuf.writeUInt32LE(0x40000040, newSectionHeaderOff + 36); // Characteristics: IMAGE_SCN_MEM_READ | IMAGE_SCN_CNT_INITIALIZED_DATA

  // Update NumberOfSections
  newBuf.writeUInt16LE(numSections + 1, peHeaderOff + 6);

  // Update SizeOfImage in OptionalHeader (at offset 56 from optHeaderStart)
  const newSizeOfImage = newSectionVA + virtualSizeAligned;
  newBuf.writeUInt32LE(newSizeOfImage, peHeaderOff + 24 + 56);
  console.log(`Updated SizeOfImage to: 0x${newSizeOfImage.toString(16)}`);

  // 5. Update the asset table entry for /index.html
  // Pointer is at 0x47738d0, Length is at 0x47738d8
  const targetDataAddr = imageBase + BigInt(newSectionVA);
  console.log(`Pointing /index.html data pointer to 0x${targetDataAddr.toString(16)}, len ${brotliData.length}`);

  newBuf.writeBigUInt64LE(targetDataAddr, 0x47738d0);
  newBuf.writeBigUInt64LE(BigInt(brotliData.length), 0x47738d8);

  fs.writeFileSync(dstPath, newBuf);
  console.log(`Successfully wrote patched EXE to: ${dstPath} (${newBuf.length} bytes)`);
}

module.exports = { patchExe };
