import test from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs/promises'
import path from 'node:path'
import { chromium } from 'playwright'

const repoRoot = path.resolve(import.meta.dirname, '..', '..', '..')
const patchScriptPath = path.join(repoRoot, 'scripts', 'create_patched_exe.js')

async function extractKoharuAcrylicStyles() {
  const source = await fs.readFile(patchScriptPath, 'utf8')
  const match = source.match(/style\.id\s*=\s*'koharu-acrylic-styles';\s*style\.textContent\s*=\s*\\`([\s\S]*?)\\`;/)
  assert.ok(match, 'create_patched_exe.js must define style.id = "koharu-acrylic-styles" template string')
  return match[1]
}

function buildFrozenPageRailHtml(acrylicCss, options = { dark: false, chapterMode: false }) {
  const rowsHtml = Array.from({ length: 15 }, (_, index) => {
    const card = `
      <article
        draggable="true"
        data-active="${index === 6 ? 'true' : 'false'}"
        class="group grid cursor-default grid-cols-[48px_minmax(0,1fr)] gap-2.5 rounded-xl p-1.5 select-none"
      >
        <div class="grid h-16 w-12 place-items-center overflow-hidden rounded-lg bg-[var(--surface-well)]">
          <span>${index + 1}</span>
        </div>
        <div class="min-w-0 py-0.5">
          <div class="text-[10px] font-medium">${index + 1}.webp</div>
          <div class="mt-1 text-[9px]">5 layers</div>
          <div class="mt-1 text-[9px]">1280 × 1804</div>
        </div>
      </article>`
    if (options.chapterMode) return card
    return `
      <div
        data-index="${index}"
        class="absolute top-0 left-0 w-full"
        style="transform: translateY(${index * 74}px);"
      >${card}</div>`
  }).join('\n')

  const listBody = options.chapterMode
    ? `<div class="space-y-2"><div class="overflow-hidden rounded-xl border"><div class="min-h-8 space-y-1 p-1">${rowsHtml}</div></div></div>`
    : `<div class="relative w-full" style="height: ${15 * 74 - 2}px;">${rowsHtml}</div>`

  return `<!doctype html>
<html lang="en" data-glass="true" class="${options.dark ? 'dark' : ''}">
<head>
<meta charset="utf-8" />
<style>
  *, *::before, *::after { box-sizing: border-box; }
  html, body { margin: 0; padding: 0; font-family: sans-serif; }
  :root {
    --primary: #d85b6a;
    --surface-sidebar: #fff6f7;
    --surface-well: #f2f2f2;
    --glass-blur: 20px;
    --glass-opacity: 0.78;
    --glass-hairline: rgba(20, 16, 38, 0.14);
    --glass-panel-bg: rgba(255, 253, 255, 0.72);
    --glass-subpanel-bg: rgba(255, 252, 255, 0.58);
    --glass-floating-bg: rgba(255, 254, 255, 0.86);
    --glass-input-bg: rgba(255, 255, 255, 0.6);
    --glass-pill-bg: rgba(255, 255, 255, 0.72);
    --glass-specular-top: rgba(255, 255, 255, 0.8);
    --glass-rim: inset 0 1px 1px 0 rgba(255, 255, 255, 0.75);
  }
  .dark {
    --glass-hairline: rgba(255, 255, 255, 0.14);
    --glass-panel-bg: rgba(20, 18, 32, 0.6);
    --glass-subpanel-bg: rgba(22, 19, 36, 0.64);
    --glass-floating-bg: rgba(26, 23, 42, 0.76);
    --glass-input-bg: rgba(255, 255, 255, 0.08);
  }
  #pages { width: 250px; height: 700px; display: flex; flex-direction: column; min-height: 0; }
  .flex { display: flex; }
  .flex-col { flex-direction: column; }
  .flex-1 { flex: 1 1 0%; }
  .min-h-0 { min-height: 0; }
  .min-h-10 { min-height: 40px; }
  .shrink-0 { flex-shrink: 0; }
  .items-center { align-items: center; }
  .justify-between { justify-content: space-between; }
  .gap-2 { gap: 8px; }
  .gap-2\\.5 { gap: 10px; }
  .mt-auto { margin-top: auto; }
  .relative { position: relative; }
  .absolute { position: absolute; }
  .top-0 { top: 0; }
  .left-0 { left: 0; }
  .w-full { width: 100%; }
  .h-full { height: 100%; }
  .size-full { width: 100%; height: 100%; }
  .overflow-hidden { overflow: hidden; }
  .grid { display: grid; }
  .place-items-center { place-items: center; }
  .grid-cols-\\[48px_minmax\\(0\\,1fr\\)\\] { grid-template-columns: 48px minmax(0, 1fr); }
  .h-16 { height: 64px; }
  .w-12 { width: 48px; }
  .p-1 { padding: 4px; }
  .p-1\\.5 { padding: 6px; }
  .px-1\\.5 { padding-left: 6px; padding-right: 6px; }
  .py-1\\.5 { padding-top: 6px; padding-bottom: 6px; }
  .px-2 { padding-left: 8px; padding-right: 8px; }
  .py-2 { padding-top: 8px; padding-bottom: 8px; }
  .px-2\\.5 { padding-left: 10px; padding-right: 10px; }
  .py-1 { padding-top: 4px; padding-bottom: 4px; }
  .py-0\\.5 { padding-top: 2px; padding-bottom: 2px; }
  .mt-1 { margin-top: 4px; }
  .space-y-1 > :not(:first-child) { margin-top: 4px; }
  .rounded-xl { border-radius: 12px; }
  .rounded-lg { border-radius: 8px; }
  .text-\\[10px\\] { font-size: 10px; line-height: 14px; }
  .text-\\[9px\\] { font-size: 9px; line-height: 12px; }
  .font-medium { font-weight: 500; }
  [data-slot="scroll-area-viewport"] { width: 100%; height: 100%; overflow-y: auto; }
</style>
<style id="koharu-acrylic-styles">
${acrylicCss}
</style>
</head>
<body>
  <div id="pages" data-slot="resizable-panel">
    <aside class="glass-surface flex h-full min-h-0 flex-col bg-[var(--surface-sidebar)]">
      <header class="flex min-h-10 shrink-0 items-center justify-between px-2.5 py-1">
        <span>Pages 15</span>
      </header>
      <div class="border-b px-2 py-1.5 shrink-0">
        <label class="flex items-center px-1.5"><input aria-label="Filter pages" placeholder="Filter pages" /></label>
      </div>
      <div data-slot="scroll-area" class="group/scroll-area relative min-h-0 flex-1">
        <div data-slot="scroll-area-viewport" class="size-full rounded-[inherit] px-1.5 py-1.5">
          <div data-slot="scroll-area-content" style="min-width: 100%; width: 100%;">
            ${listBody}
          </div>
        </div>
      </div>
      <div class="mt-auto flex shrink-0 items-center gap-2 px-2 py-2">
        <button type="button">Trash</button>
        <button type="button">Settings</button>
        <span>7%</span>
        <span>3%</span>
      </div>
    </aside>
  </div>
</body>
</html>`
}

async function launchBrowser() {
  for (const options of [
    { headless: true },
    { channel: 'chrome', headless: true },
    { channel: 'msedge', headless: true },
  ]) {
    try {
      return await chromium.launch(options)
    } catch {
      // Try next installed browser channel
    }
  }
  return await chromium.launch({ headless: true })
}

test('create_patched_exe.js PageRail CSS keeps virtualized & chapter cards separated and clears footer', async () => {
  const acrylicCss = await extractKoharuAcrylicStyles()
  const browser = await launchBrowser()

  try {
    const page = await browser.newPage({ viewport: { width: 1280, height: 760 } })
    await page.setContent(buildFrozenPageRailHtml(acrylicCss, { dark: false, chapterMode: false }))

    const metrics = await page.evaluate(() => {
      const viewport = document.querySelector('#pages [data-slot="scroll-area-viewport"]')
      const content = document.querySelector('#pages [data-slot="scroll-area-content"]')
      const footer = document.querySelector('#pages aside > div.mt-auto.shrink-0')
      const cards = Array.from(document.querySelectorAll('#pages [data-index] > article[draggable]'))

      const gaps = []
      for (let i = 1; i < cards.length; i += 1) {
        const prev = cards[i - 1].getBoundingClientRect()
        const next = cards[i].getBoundingClientRect()
        gaps.push(next.top - prev.bottom)
      }

      const viewportRect = viewport.getBoundingClientRect()
      const footerRect = footer.getBoundingClientRect()
      const footerStyle = getComputedStyle(footer)

      viewport.scrollTop = viewport.scrollHeight
      const contentRect = content.getBoundingClientRect()
      const lastCardRect = cards[cards.length - 1].getBoundingClientRect()

      return {
        minGap: Math.min(...gaps),
        gapsCount: gaps.length,
        borderTopWidth: parseFloat(footerStyle.borderTopWidth),
        paddingBottom: parseFloat(footerStyle.paddingBottom),
        viewportToFooterGap: footerRect.top - viewportRect.bottom,
        bottomClearance: contentRect.bottom - lastCardRect.bottom,
      }
    })

    assert.equal(metrics.gapsCount, 14)
    assert.ok(
      metrics.minGap >= 4,
      `Expected consecutive virtualized cards gap >= 4px, got ${metrics.minGap}px`,
    )
    assert.ok(
      metrics.borderTopWidth >= 1,
      `Expected footer borderTopWidth >= 1px, got ${metrics.borderTopWidth}px`,
    )
    assert.ok(
      metrics.paddingBottom >= 12,
      `Expected footer paddingBottom >= 12px, got ${metrics.paddingBottom}px`,
    )
    assert.ok(
      metrics.viewportToFooterGap >= 4,
      `Expected scroll viewport bottom to clear footer top by >= 4px, got ${metrics.viewportToFooterGap}px`,
    )
    assert.ok(
      metrics.bottomClearance >= 14,
      `Expected scroll-area-content bottom minus last card bottom >= 14px, got ${metrics.bottomClearance}px`,
    )

    // Verify non-virtualized chapter list card vertical spacing as well
    await page.setContent(buildFrozenPageRailHtml(acrylicCss, { dark: false, chapterMode: true }))
    const chapterMinGap = await page.evaluate(() => {
      const cards = Array.from(document.querySelectorAll('#pages aside article[draggable]'))
      const gaps = []
      for (let i = 1; i < cards.length; i += 1) {
        gaps.push(cards[i].getBoundingClientRect().top - cards[i - 1].getBoundingClientRect().bottom)
      }
      return Math.min(...gaps)
    })
    assert.ok(
      chapterMinGap >= 4,
      `Expected consecutive chapter cards gap >= 4px, got ${chapterMinGap}px`,
    )
  } finally {
    await browser.close()
  }
})
