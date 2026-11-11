const fs = require('fs');
const path = require('path');
const { execSync } = require('child_process');

const root = path.resolve(__dirname, '..');
const wixDir = path.join(root, 'target', 'release', 'wix', 'x64', 'wix');
const candle = path.join(wixDir, 'candle.exe');
const light = path.join(wixDir, 'light.exe');
const wixSrcDir = path.join(root, 'target', 'release', 'wix', 'x64');
const targetRelease = path.join(root, 'target', 'release');
const distDir = path.join(root, 'dist');
const bundleDir = path.join(targetRelease, 'bundle', 'setup');

for (const dir of [distDir, bundleDir]) {
  if (!fs.existsSync(dir)) fs.mkdirSync(dir, { recursive: true });
}

// Ensure license files exist
const licMit = path.join(root, 'LICENSE-MIT');
const licApache = path.join(root, 'LICENSE-APACHE');
if (!fs.existsSync(licMit)) fs.writeFileSync(licMit, 'MIT License\n');
if (!fs.existsSync(licApache)) fs.writeFileSync(licApache, 'Apache 2.0 License\n');

// Ensure target/release/koharu.exe has the latest frontend patched into its binary
console.log('Ensuring koharu.exe has latest frontend & Acrylic Glass patch...');
execSync(`node "${path.join(__dirname, 'create_patched_exe.js')}"`, { stdio: 'inherit' });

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

  console.log(`\n==================================================`);
  console.log(`Building Windows EXE Installer: ${productName}`);
  console.log(`Target Config Path: ${configEnv}`);
  console.log(`Output: ${outExePath}`);
  console.log(`==================================================\n`);

  let wxs = fs.readFileSync(path.join(wixSrcDir, 'main.wxs'), 'utf8');

  // Replace old author path with current absolute workspace path
  wxs = wxs.replace(/C:\\Users\\T3R0\\koharu\\crates\\koharu\\\.\.\\\.\./g, root);
  wxs = wxs.replace(/C:\\Users\\T3R0\\koharu/g, root);

  // Customize Product metadata
  if (isCustom) {
    wxs = wxs.replace(/Name="koharu"/g, 'Name="Koharu Custom"');
    wxs = wxs.replace(/Manufacturer="Koharu"/g, 'Manufacturer="Koharu-Custom"');
    wxs = wxs.replace(/UpgradeCode="9edb2399-2bd5-5b0c-a8fa-279971dbd365"/g, `UpgradeCode="${upgradeCode}"`);
    wxs = wxs.replace(/Key="Software\\Koharu\\koharu"/g, 'Key="Software\\Koharu-Custom\\Koharu Custom"');
  }

  const generatedWxs = path.join(distDir, `${type}.wxs`);
  const generatedWixobj = path.join(distDir, `${type}.wixobj`);
  fs.writeFileSync(generatedWxs, wxs, 'utf8');

  // [1] Compile MSI with Candle
  console.log(`[1/4] Compiling MSI XML with candle.exe...`);
  execSync(`"${candle}" -arch x64 "${generatedWxs}" -out "${generatedWixobj}"`, { stdio: 'inherit' });

  // [2] Link MSI Package with Light
  console.log(`[2/4] Linking MSI Package with light.exe...`);
  const loc = path.join(wixSrcDir, 'locale.wxl');
  execSync(`"${light}" -ext WixUIExtension -ext WixUtilExtension -cultures:en-US -loc "${loc}" "${generatedWixobj}" -out "${outMsiPath}"`, { stdio: 'inherit' });

  // [3] Generate EXE Bootstrapper XML
  console.log(`[3/4] Compiling EXE Setup Bootstrapper with candle.exe...`);
  const bundleWxsContent = `<?xml version='1.0' encoding='utf-8'?>
<Wix xmlns='http://schemas.microsoft.com/wix/2006/wi' xmlns:bal='http://schemas.microsoft.com/wix/BalExtension'>
  <Bundle Name='${productName}' Version='0.83.5' Manufacturer='${manufacturer}' UpgradeCode='${bundleUpgradeCode}'>
    <BootstrapperApplicationRef Id='WixStandardBootstrapperApplication.RtfLicense'>
      <bal:WixStandardBootstrapperApplication LicenseFile='LICENSE-MIT' ShowVersion='yes' />
    </BootstrapperApplicationRef>
    <Chain>
      <MsiPackage SourceFile='${outMsiPath}' Id='KoharuPackage' Cache='no' Permanent='no' />
    </Chain>
  </Bundle>
</Wix>`;
  const bundleWxsPath = path.join(distDir, `${type}_bundle.wxs`);
  const bundleWixobjPath = path.join(distDir, `${type}_bundle.wixobj`);
  fs.writeFileSync(bundleWxsPath, bundleWxsContent, 'utf8');

  execSync(`"${candle}" -arch x64 -ext WixBalExtension "${bundleWxsPath}" -out "${bundleWixobjPath}"`, { stdio: 'inherit' });

  // [4] Link EXE Bootstrapper with Light
  console.log(`[4/4] Linking Standalone Setup EXE with light.exe...`);
  execSync(`"${light}" -ext WixBalExtension "${bundleWixobjPath}" -out "${outExePath}"`, { stdio: 'inherit' });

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
    'koharu.exe', 'bootstrap.exe', 'bootstrapc.exe',
    'chrome_100_percent.pak', 'chrome_200_percent.pak', 'chrome_elf.dll',
    'd3dcompiler_47.dll', 'dxcompiler.dll', 'dxil.dll', 'icudtl.dat',
    'libcef.dll', 'libEGL.dll', 'libGLESv2.dll', 'resources.pak',
    'v8_context_snapshot.bin', 'vk_swiftshader.dll', 'vk_swiftshader_icd.json',
    'vulkan-1.dll'
  ];

  for (const f of filesToCopy) {
    const src = path.join(targetRelease, f);
    if (fs.existsSync(src)) {
      fs.copyFileSync(src, path.join(targetFolder, f));
    }
  }

  const srcLocales = path.join(targetRelease, 'locales');
  const dstLocales = path.join(targetFolder, 'locales');
  if (fs.existsSync(srcLocales)) {
    fs.cpSync(srcLocales, dstLocales, { recursive: true });
  }

  const configDir = isCustom ? '%USERPROFILE%\\.koharu-custom' : '%USERPROFILE%\\.koharu';
  const launcherBat = `@echo off
set KOHARU_CONFIG_DIR=${configDir}
start "" "%~dp0koharu.exe" %*
`;
  fs.writeFileSync(path.join(targetFolder, 'run.bat'), launcherBat, 'utf8');
}

const target = process.argv[2] || 'both';

if (target === 'normal' || target === 'both') {
  buildPortable('normal');
  buildInstaller('normal');
}

if (target === 'custom' || target === 'both') {
  buildPortable('custom');
  buildInstaller('custom');
}
