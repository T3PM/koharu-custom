const fs = require('fs');
const path = require('path');
const crypto = require('crypto');
const { execSync } = require('child_process');

const root = path.resolve(__dirname, '..');
const wixDir = path.join(root, 'target', 'release', 'wix', 'x64', 'wix');
const candle = path.join(wixDir, 'candle.exe');
const light = path.join(wixDir, 'light.exe');
const wixSrcDir = path.join(root, 'target', 'release', 'wix', 'x64');
const targetRelease = path.join(root, 'target', 'release');
const distDir = path.join(root, 'dist');
const bundleDir = path.join(targetRelease, 'bundle', 'setup');
const webOutDir = path.join(root, 'packages', 'koharu', 'out');
const bridgeSrcDir = path.join(__dirname, 'agy-bridge');

function escapeXmlAttr(value) {
  return String(value)
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&apos;');
}

function getBridgeRuntimeFiles() {
  if (!fs.existsSync(bridgeSrcDir)) {
    throw new Error(`Missing required agy-bridge runtime directory: ${bridgeSrcDir}`);
  }
  const files = fs
    .readdirSync(bridgeSrcDir, { withFileTypes: true })
    .filter((entry) => entry.isFile() && /\.(mjs|js|html)$/i.test(entry.name))
    .map((entry) => entry.name)
    .sort();
  const requiredEntrypoints = ['server.mjs', 'panel.html', 'panel.js', 'koharu-overlay.js'];
  const missing = requiredEntrypoints.filter((name) => !files.includes(name));
  if (missing.length > 0) {
    throw new Error(`Missing required agy-bridge runtime file(s) in ${bridgeSrcDir}: ${missing.join(', ')}`);
  }
  return files;
}

function deterministicGuid(seed) {
  const hash = crypto.createHash('sha256').update(seed).digest();
  hash[6] = (hash[6] & 0x0f) | 0x40;
  hash[8] = (hash[8] & 0x3f) | 0x80;
  const hex = hash.toString('hex');
  return `${hex.slice(0, 8)}-${hex.slice(8, 12)}-${hex.slice(12, 16)}-${hex.slice(16, 20)}-${hex.slice(20, 32)}`;
}

function assertExists(filePath, description) {
  if (!fs.existsSync(filePath)) {
    throw new Error(`Missing required ${description}: ${filePath}`);
  }
}

function ensurePrerequisites() {
  for (const dir of [distDir, bundleDir]) {
    if (!fs.existsSync(dir)) fs.mkdirSync(dir, { recursive: true });
  }

  // Ensure license files exist
  const licMit = path.join(root, 'LICENSE-MIT');
  const licApache = path.join(root, 'LICENSE-APACHE');
  if (!fs.existsSync(licMit)) fs.writeFileSync(licMit, 'MIT License\n');
  if (!fs.existsSync(licApache)) fs.writeFileSync(licApache, 'Apache 2.0 License\n');

  if (!fs.existsSync(webOutDir)) {
    console.warn(`[WARN] Frontend static export directory not found at ${webOutDir}. Run "next build" before packaging.`);
  }

  // Ensure target/release/koharu.exe has the latest Acrylic Glass / runtime patch
  console.log('Ensuring koharu.exe has latest Acrylic Glass runtime patch (note: Rust Tauri rebuild is required to update embedded _next chunks)...');
  execSync(`node "${path.join(__dirname, 'create_patched_exe.js')}"`, { stdio: 'inherit', cwd: root });
}

const licMit = path.join(root, 'LICENSE-MIT');
const licApache = path.join(root, 'LICENSE-APACHE');

function buildInstaller(type) {
  const isCustom = type === 'custom';
  const productName = isCustom ? 'Koharu Custom' : 'Koharu';
  const manufacturer = isCustom ? 'Koharu-Custom' : 'Koharu';
  const msiName = isCustom ? 'Koharu_Custom_Setup.msi' : 'Koharu_Normal_Setup.msi';
  const exeName = isCustom ? 'Koharu Custom_0.83.5_x64-setup.exe' : 'koharu_0.83.5_x64-setup.exe';
  const outMsiPath = path.join(distDir, msiName);
  const outExePath = path.join(distDir, exeName);
  const configEnv = isCustom ? '%USERPROFILE%\\.koharu-custom' : '%USERPROFILE%\\.koharu';
  const upgradeCode = isCustom ? 'a87b1234-5b0c-4fa2-9dfa-379971dbd999' : '9edb2399-2bd5-5b0c-a8fa-279971dbd365';
  const bundleUpgradeCode = isCustom ? '74920192-3819-4a91-9128-482910293819' : '83719283-4920-4a82-9182-384910293847';

  assertExists(candle, 'WiX candle.exe');
  assertExists(light, 'WiX light.exe');
  assertExists(path.join(wixSrcDir, 'main.wxs'), 'WiX main.wxs');
  assertExists(path.join(wixSrcDir, 'locale.wxl'), 'WiX locale.wxl');

  console.log(`\n==================================================`);
  console.log(`Building Windows EXE Installer: ${productName}`);
  console.log(`Target Config Path: ${configEnv}`);
  console.log(`Output: ${outExePath}`);
  console.log(`==================================================\n`);

  let wxs = fs.readFileSync(path.join(wixSrcDir, 'main.wxs'), 'utf8');

  // Replace old author path with current absolute workspace path
  wxs = wxs.replace(/C:\\Users\\T3R0\\koharu\\crates\\koharu\\\.\.\\\.\./g, root);
  wxs = wxs.replace(/C:\\Users\\T3R0\\koharu/g, root);

  // Customize Product metadata without colliding Component GUIDs or global HKCU env pollution
  if (isCustom) {
    wxs = wxs.replace(/Name="koharu"/g, 'Name="Koharu Custom"');
    wxs = wxs.replace(/Manufacturer="Koharu"/g, 'Manufacturer="Koharu-Custom"');
    wxs = wxs.replace(/UpgradeCode="9edb2399-2bd5-5b0c-a8fa-279971dbd365"/g, `UpgradeCode="${upgradeCode}"`);
    wxs = wxs.replace(/Key="Software\\Koharu\\koharu"/g, 'Key="Software\\Koharu-Custom\\Koharu Custom"');
    wxs = wxs.replace(/Value="Koharu"/g, 'Value="Koharu-Custom"');
    wxs = wxs.replace(/Description="Runs koharu"/g, 'Description="Runs Koharu Custom"');
    wxs = wxs.replace(/Name="Uninstall koharu"/g, 'Name="Uninstall Koharu Custom"');
    wxs = wxs.replace(/Description="Uninstalls koharu"/g, 'Description="Uninstalls Koharu Custom"');

    // Remap every fixed WiX Component GUID so side-by-side Normal + Custom MSIs never collide
    wxs = wxs.replace(
      /(<Component\s+Id="([^"]+)"[^>]*\sGuid=")([0-9a-fA-F-]+)(")/g,
      (_full, prefix, compId, _origGuid, suffix) =>
        `${prefix}${deterministicGuid(`koharu-custom:${compId}`)}${suffix}`,
    );

    // Scope KOHARU_CONFIG_DIR directly inside main.rs via a native marker file so shortcuts keep ProductIcon and koharu.exe
    const markerPath = path.join(distDir, 'koharu-config-dir.txt');
    fs.writeFileSync(markerPath, '.koharu-custom\n', 'utf8');

    const markerGuid = deterministicGuid('koharu-custom:ConfigMarker');
    wxs = wxs.replace(
      /(<Component Id="Path"[^>]*>[\s\S]*?<\/Component>)/,
      `$1\n            <Component Id="ConfigMarker" Guid="${markerGuid}" Win64="$(var.Win64)">\n                <File Id="ConfigMarkerFile" Source="${escapeXmlAttr(markerPath)}" Name="koharu-config-dir.txt" KeyPath="yes" />\n            </Component>`,
    );
    wxs = wxs.replace(
      /<ComponentRef Id="Path"\/>(\s*<ComponentRef Id="CMP_UninstallShortcut")/,
      '<ComponentRef Id="Path"/>\n                <ComponentRef Id="ConfigMarker"/>$1',
    );
    wxs = wxs.replace(
      /(<Shortcut Id="ApplicationDesktopShortcut"[^>]*WorkingDirectory="INSTALLDIR")(\s*\/>)/,
      '$1 Icon="ProductIcon"$2',
    );
  }

  // Include koharu-app.exe and self-contained agy-bridge runtime inside INSTALLDIR
  const appExeSrc = path.join(targetRelease, 'koharu-app.exe');
  assertExists(appExeSrc, 'patched koharu-app.exe');
  const appExeGuid = deterministicGuid(`${type}:KoharuAppExe`);
  const bridgeFiles = getBridgeRuntimeFiles();
  const bridgeCompXml = bridgeFiles
    .map((file) => {
      const safeId = file.replace(/[^a-zA-Z0-9_]/g, '_');
      const compGuid = deterministicGuid(`${type}:AgyBridge:${file}`);
      const fullSrc = path.join(bridgeSrcDir, file);
      return `<Component Id="AgyBridge_${safeId}" Guid="${compGuid}" Win64="$(var.Win64)" KeyPath="yes"><File Id="AgyBridgeFile_${safeId}" Source="${escapeXmlAttr(fullSrc)}" Name="${escapeXmlAttr(file)}" /></Component>`;
    })
    .join('\n                ');
  const bridgeCompRefs = bridgeFiles
    .map((file) => `<ComponentRef Id="AgyBridge_${file.replace(/[^a-zA-Z0-9_]/g, '_')}"/>`)
    .join('\n            ');

  wxs = wxs.replace(
    /(<Component Id="Path"[^>]*>[\s\S]*?<\/Component>)/,
    `$1\n            <Component Id="KoharuAppExe" Guid="${appExeGuid}" Win64="$(var.Win64)" KeyPath="yes">\n                <File Id="KoharuAppExeFile" Source="${appExeSrc}" Name="koharu-app.exe" />\n            </Component>${bridgeFiles.length > 0 ? `\n            <Directory Id="AgyBridgeDir" Name="agy-bridge">\n                ${bridgeCompXml}\n            </Directory>` : ''}`,
  );
  wxs = wxs.replace(
    /<ComponentRef Id="RegistryEntries"\/>/,
    `<ComponentRef Id="RegistryEntries"/>\n            <ComponentRef Id="KoharuAppExe"/>\n            ${bridgeCompRefs}`,
  );

  const generatedWxs = path.join(distDir, `${type}.wxs`);
  const generatedWixobj = path.join(distDir, `${type}.wixobj`);
  fs.writeFileSync(generatedWxs, wxs, 'utf8');

  // [1] Compile MSI with Candle
  console.log(`[1/4] Compiling MSI XML with candle.exe...`);
  execSync(`"${candle}" -arch x64 "${generatedWxs}" -out "${generatedWixobj}"`, { stdio: 'inherit', cwd: root });

  // [2] Link MSI Package with Light
  console.log(`[2/4] Linking MSI Package with light.exe...`);
  const loc = path.join(wixSrcDir, 'locale.wxl');
  execSync(`"${light}" -ext WixUIExtension -ext WixUtilExtension -cultures:en-US -loc "${loc}" "${generatedWixobj}" -out "${outMsiPath}"`, { stdio: 'inherit', cwd: root });

  // [3] Generate EXE Bootstrapper XML
  console.log(`[3/4] Compiling EXE Setup Bootstrapper with candle.exe...`);
  const bundleWxsContent = `<?xml version='1.0' encoding='utf-8'?>
<Wix xmlns='http://schemas.microsoft.com/wix/2006/wi' xmlns:bal='http://schemas.microsoft.com/wix/BalExtension'>
  <Bundle Name='${productName}' Version='0.83.5' Manufacturer='${manufacturer}' UpgradeCode='${bundleUpgradeCode}'>
    <BootstrapperApplicationRef Id='WixStandardBootstrapperApplication.RtfLicense'>
      <bal:WixStandardBootstrapperApplication LicenseFile='${licMit}' ShowVersion='yes' />
    </BootstrapperApplicationRef>
    <Chain>
      <MsiPackage SourceFile='${outMsiPath}' Id='KoharuPackage' Cache='no' Permanent='no' />
    </Chain>
  </Bundle>
</Wix>`;
  const bundleWxsPath = path.join(distDir, `${type}_bundle.wxs`);
  const bundleWixobjPath = path.join(distDir, `${type}_bundle.wixobj`);
  fs.writeFileSync(bundleWxsPath, bundleWxsContent, 'utf8');

  execSync(`"${candle}" -arch x64 -ext WixBalExtension "${bundleWxsPath}" -out "${bundleWixobjPath}"`, { stdio: 'inherit', cwd: root });

  // [4] Link EXE Bootstrapper with Light
  console.log(`[4/4] Linking Standalone Setup EXE with light.exe...`);
  execSync(`"${light}" -ext WixBalExtension "${bundleWixobjPath}" -out "${outExePath}"`, { stdio: 'inherit', cwd: root });

  // Also copy EXE to target/release/bundle/setup
  const targetBundleExe = path.join(bundleDir, exeName);
  fs.copyFileSync(outExePath, targetBundleExe);

  console.log(`\n[SUCCESS] Generated EXE Installer:`);
  console.log(` - dist/${exeName}`);
  console.log(` - target/release/bundle/setup/${exeName}\n`);
}

function buildPortable(type) {
  const isCustom = type === 'custom';
  const folderName = isCustom ? 'koharu-custom' : 'koharu-normal';
  const targetFolder = path.join(distDir, folderName);

  console.log(`Assembling portable distribution at: ${targetFolder}`);
  if (fs.existsSync(targetFolder)) {
    fs.rmSync(targetFolder, { recursive: true, force: true });
  }
  fs.mkdirSync(targetFolder, { recursive: true });

  const filesToCopy = [
    'koharu.exe', 'koharu-app.exe', 'bootstrap.exe', 'bootstrapc.exe',
    'chrome_100_percent.pak', 'chrome_200_percent.pak', 'chrome_elf.dll',
    'd3dcompiler_47.dll', 'dxcompiler.dll', 'dxil.dll', 'icudtl.dat',
    'libcef.dll', 'libEGL.dll', 'libGLESv2.dll', 'resources.pak',
    'v8_context_snapshot.bin', 'vk_swiftshader.dll', 'vk_swiftshader_icd.json',
    'vulkan-1.dll'
  ];

  for (const f of filesToCopy) {
    const src = path.join(targetRelease, f);
    assertExists(src, `runtime file "${f}"`);
    fs.copyFileSync(src, path.join(targetFolder, f));
  }

  const dstBridgeDir = path.join(targetFolder, 'agy-bridge');
  fs.mkdirSync(dstBridgeDir, { recursive: true });
  for (const bridgeFile of getBridgeRuntimeFiles()) {
    fs.copyFileSync(path.join(bridgeSrcDir, bridgeFile), path.join(dstBridgeDir, bridgeFile));
  }

  if (isCustom) {
    fs.writeFileSync(path.join(targetFolder, 'koharu-config-dir.txt'), '.koharu-custom\n', 'utf8');
  }

  const srcLocales = path.join(targetRelease, 'locales');
  assertExists(srcLocales, 'runtime locales directory');
  const dstLocales = path.join(targetFolder, 'locales');
  fs.cpSync(srcLocales, dstLocales, { recursive: true });

  const configDir = isCustom ? '%USERPROFILE%\\.koharu-custom' : '%USERPROFILE%\\.koharu';
  const launcherBat = `@echo off
set "KOHARU_CONFIG_DIR=${configDir}"
start "" "%~dp0koharu.exe" %*
`;
  fs.writeFileSync(path.join(targetFolder, 'run.bat'), launcherBat, 'utf8');
}

if (require.main === module) {
  ensurePrerequisites();
  const target = process.argv[2] || 'both';

  if (target === 'normal' || target === 'both') {
    buildPortable('normal');
    buildInstaller('normal');
  }

  if (target === 'custom' || target === 'both') {
    buildPortable('custom');
    buildInstaller('custom');
  }
}

module.exports = { buildInstaller, buildPortable, deterministicGuid };
