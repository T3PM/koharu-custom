import { execFileSync } from 'node:child_process'
import fs from 'node:fs'
import path from 'node:path'

const launcherDir = import.meta.dirname
const rootDir = path.resolve(launcherDir, '..', '..')
const targetRelease = path.join(rootDir, 'target', 'release')
const mainRs = path.join(launcherDir, 'main.rs')
const launcherRc = path.join(launcherDir, 'launcher.rc')
const iconIco = path.join(targetRelease, 'resources', 'icon.ico')
const resOut = path.join(launcherDir, 'launcher.res')
const defaultOutExe = path.join(targetRelease, 'koharu.exe')

function findRcExe() {
  const candidates = []
  const kitsBase = 'C:\\Program Files (x86)\\Windows Kits\\10\\bin'
  if (fs.existsSync(kitsBase)) {
    for (const entry of fs.readdirSync(kitsBase, { withFileTypes: true })) {
      if (entry.isDirectory()) {
        const rcPath = path.join(kitsBase, entry.name, 'x64', 'rc.exe')
        if (fs.existsSync(rcPath)) candidates.push(rcPath)
      }
    }
  }
  candidates.sort().reverse()
  return candidates[0] || null
}

function findRustcExe() {
  if (process.env.RUSTC && fs.existsSync(process.env.RUSTC)) return process.env.RUSTC
  const homeRustc = path.join(process.env.USERPROFILE || '', '.cargo', 'bin', 'rustc.exe')
  if (fs.existsSync(homeRustc)) return homeRustc
  return 'rustc'
}

export function buildLauncher(outExe = defaultOutExe) {
  fs.mkdirSync(path.dirname(outExe), { recursive: true })
  const rustc = findRustcExe()
  const args = ['-O', '--edition', '2021', '-C', 'panic=abort']

  const rcExe = findRcExe()
  if (rcExe && fs.existsSync(iconIco) && fs.existsSync(launcherRc)) {
    execFileSync(rcExe, ['/nologo', '/fo', resOut, launcherRc], {
      cwd: launcherDir,
      stdio: 'inherit',
    })
    args.push('-C', `link-arg=${resOut}`)
  }

  args.push(mainRs, '-o', outExe)
  execFileSync(rustc, args, { cwd: launcherDir, stdio: 'inherit' })

  const pdbPath = outExe.replace(/\.exe$/i, '.pdb')
  if (outExe === defaultOutExe && fs.existsSync(pdbPath)) {
    // Keep existing Tauri koharu.pdb untouched or skip removing if created by rustc? Wait: rustc -C panic=abort without -g creates no pdb, only keep safe.
  }

  return outExe
}

const isEntrypoint =
  process.argv[1] && path.resolve(process.argv[1]) === path.resolve(import.meta.filename)

if (isEntrypoint) {
  const customOut = process.argv[2] ? path.resolve(process.argv[2]) : defaultOutExe
  const built = buildLauncher(customOut)
  const size = fs.statSync(built).size
  console.log(`[agy-launcher] Built ${built} (${size} bytes)`)
}
