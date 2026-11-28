import test from 'node:test'
import assert from 'node:assert/strict'
import { execFileSync, spawn } from 'node:child_process'
import fs from 'node:fs/promises'
import os from 'node:os'
import path from 'node:path'

const launcherDir = import.meta.dirname
const rootDir = path.resolve(launcherDir, '..', '..')
const launcherExe = path.join(rootDir, 'target', 'release', 'koharu.exe')
const bridgeSrcDir = path.join(rootDir, 'scripts', 'agy-bridge')

function findRustc() {
  return process.env.RUSTC || path.join(process.env.USERPROFILE || '', '.cargo', 'bin', 'rustc.exe')
}

test('koharu.exe launcher auto-starts AGY Bridge hidden, forwards args/env, and shuts down cleanly', async () => {
  const tmpRoot = await fs.mkdtemp(path.join(os.tmpdir(), 'koharu-launcher-e2e-'))
  const bridgeDir = path.join(tmpRoot, 'agy-bridge')
  const stubRs = path.join(tmpRoot, 'stub.rs')
  const stubExe = path.join(tmpRoot, 'koharu-app.exe')
  const launcherCopy = path.join(tmpRoot, 'koharu.exe')
  const resultFile = path.join(tmpRoot, 'result.txt')
  const testPort = 17498

  try {
    await fs.copyFile(launcherExe, launcherCopy)
    await fs.mkdir(bridgeDir, { recursive: true })
    const entries = await fs.readdir(bridgeSrcDir, { withFileTypes: true })
    for (const entry of entries) {
      if (entry.isFile() && /\.(mjs|js|html)$/i.test(entry.name)) {
        await fs.copyFile(path.join(bridgeSrcDir, entry.name), path.join(bridgeDir, entry.name))
      }
    }

    await fs.writeFile(
      stubRs,
      `
use std::env;
use std::fs;
use std::io::{Read, Write};
use std::net::{SocketAddr, TcpStream};
use std::time::Duration;

fn main() {
    let args: Vec<String> = env::args().skip(1).collect();
    let cfg = env::var("KOHARU_CONFIG_DIR").unwrap_or_default();
    let port: u16 = env::var("KOHARU_AGY_BRIDGE_PORT").unwrap().parse().unwrap();
    let addr = SocketAddr::from(([127, 0, 0, 1], port));
    let mut stream = TcpStream::connect_timeout(&addr, Duration::from_secs(2)).expect("bridge connect");
    stream.write_all(b"GET /health HTTP/1.1\\r\\nHost: 127.0.0.1\\r\\nConnection: close\\r\\n\\r\\n").unwrap();
    let mut buf = String::new();
    stream.read_to_string(&mut buf).unwrap();
    let out = env::var("KOHARU_TEST_RESULT_FILE").unwrap();
    fs::write(out, format!("args={}|cfg={}|health_ok={}", args.join(","), cfg, buf.contains("\\"ok\\":true"))).unwrap();
}
`,
      'utf8',
    )
    execFileSync(findRustc(), ['--edition', '2021', stubRs, '-o', stubExe], { stdio: 'inherit' })

    await fs.writeFile(
      path.join(tmpRoot, 'koharu-config-dir.txt'),
      '.koharu-custom-marker\n',
      'utf8',
    )

    const envCopy = { ...process.env }
    delete envCopy.KOHARU_CONFIG_DIR

    await new Promise((resolve, reject) => {
      const child = spawn(launcherCopy, ['--smoke-arg', 'manga.pdf'], {
        cwd: tmpRoot,
        env: {
          ...envCopy,
          KOHARU_AGY_BRIDGE_PORT: String(testPort),
          KOHARU_TEST_RESULT_FILE: resultFile,
        },
        stdio: 'ignore',
      })
      child.on('error', reject)
      child.on('exit', (code) => {
        if (code === 0) resolve()
        else reject(new Error(`Launcher exited with code ${code}`))
      })
    })

    const resultText = await fs.readFile(resultFile, 'utf8')
    const expectedCfgDir = path.join(process.env.USERPROFILE || process.env.HOME || '', '.koharu-custom-marker')
    assert.equal(resultText, `args=--smoke-arg,manga.pdf|cfg=${expectedCfgDir}|health_ok=true`)

    // Verify bridge shut down after koharu-app.exe exited
    let stillAlive = true
    try {
      const res = await fetch(`http://127.0.0.1:${testPort}/health`)
      stillAlive = res.ok
    } catch {
      stillAlive = false
    }
    assert.equal(stillAlive, false)
  } finally {
    await fs.rm(tmpRoot, { recursive: true, force: true })
  }
})

test('koharu.exe evicts a stale un-owned bridge at startup and shuts down its own bridge on exit', async () => {
  const tmpRoot = await fs.mkdtemp(path.join(os.tmpdir(), 'koharu-launcher-stale-'))
  const bridgeDir = path.join(tmpRoot, 'agy-bridge')
  const stubRs = path.join(tmpRoot, 'stub.rs')
  const stubExe = path.join(tmpRoot, 'koharu-app.exe')
  const launcherCopy = path.join(tmpRoot, 'koharu.exe')
  const resultFile = path.join(tmpRoot, 'result.txt')
  const testPort = 17499

  const staleScript = `
    const http = require('node:http');
    const srv = http.createServer((req, res) => {
      if (req.url === '/health') {
        res.writeHead(200, { 'Content-Type': 'application/json' });
        res.end(JSON.stringify({ ok: true, version: 'stale', port: ${testPort}, pid: process.pid }));
        return;
      }
      res.writeHead(404);
      res.end();
    });
    srv.listen(${testPort}, '127.0.0.1');
  `
  const staleChild = spawn(process.execPath, ['-e', staleScript], {
    stdio: 'ignore',
    windowsHide: true,
  })

  try {
    // Wait for stale un-owned bridge to listen
    let staleReady = false
    for (let i = 0; i < 40; i++) {
      try {
        const res = await fetch(`http://127.0.0.1:${testPort}/health`)
        if (res.ok) {
          staleReady = true
          break
        }
      } catch {}
      await new Promise((r) => setTimeout(r, 50))
    }
    assert.equal(staleReady, true, 'Stale stub bridge should be listening before koharu.exe starts')

    await fs.copyFile(launcherExe, launcherCopy)
    await fs.mkdir(bridgeDir, { recursive: true })
    const entries = await fs.readdir(bridgeSrcDir, { withFileTypes: true })
    for (const entry of entries) {
      if (entry.isFile() && /\.(mjs|js|html)$/i.test(entry.name)) {
        await fs.copyFile(path.join(bridgeSrcDir, entry.name), path.join(bridgeDir, entry.name))
      }
    }

    await fs.writeFile(
      stubRs,
      `
use std::env;
use std::fs;
use std::io::{Read, Write};
use std::net::{SocketAddr, TcpStream};
use std::time::Duration;

fn main() {
    let port: u16 = env::var("KOHARU_AGY_BRIDGE_PORT").unwrap().parse().unwrap();
    let addr = SocketAddr::from(([127, 0, 0, 1], port));
    let mut stream = TcpStream::connect_timeout(&addr, Duration::from_secs(2)).expect("bridge connect");
    stream.write_all(b"GET /health HTTP/1.1\\r\\nHost: 127.0.0.1\\r\\nConnection: close\\r\\n\\r\\n").unwrap();
    let mut buf = String::new();
    stream.read_to_string(&mut buf).unwrap();
    let out = env::var("KOHARU_TEST_RESULT_FILE").unwrap();
    fs::write(out, buf).unwrap();
}
`,
      'utf8',
    )
    execFileSync(findRustc(), ['--edition', '2021', stubRs, '-o', stubExe], { stdio: 'inherit' })

    const envCopy = { ...process.env }
    delete envCopy.KOHARU_CONFIG_DIR
    delete envCopy.KOHARU_AGY_KEEP_BRIDGE

    await new Promise((resolve, reject) => {
      const child = spawn(launcherCopy, [], {
        cwd: tmpRoot,
        env: {
          ...envCopy,
          KOHARU_AGY_BRIDGE_PORT: String(testPort),
          KOHARU_TEST_RESULT_FILE: resultFile,
        },
        stdio: 'ignore',
      })
      child.on('error', reject)
      child.on('exit', (code) => {
        if (code === 0) resolve()
        else reject(new Error(`Launcher exited with code ${code}`))
      })
    })

    const healthRaw = await fs.readFile(resultFile, 'utf8')
    const jsonStart = healthRaw.indexOf('{')
    const jsonEnd = healthRaw.lastIndexOf('}')
    assert.ok(jsonStart >= 0 && jsonEnd > jsonStart, 'Expected JSON body in /health response')
    const healthData = JSON.parse(healthRaw.slice(jsonStart, jsonEnd + 1))
    assert.equal(healthData.ok, true)
    assert.notEqual(healthData.pid, staleChild.pid, 'koharu.exe should have replaced the stale bridge')

    let stillAlive = true
    try {
      const res = await fetch(`http://127.0.0.1:${testPort}/health`)
      stillAlive = res.ok
    } catch {
      stillAlive = false
    }
    assert.equal(stillAlive, false, '/health should be unreachable after koharu-app.exe exits')
  } finally {
    try {
      staleChild.kill()
    } catch {}
    await fs.rm(tmpRoot, { recursive: true, force: true })
  }
})
