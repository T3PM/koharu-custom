#!/usr/bin/env node

/**
 * Koharu Detection Benchmark & Evaluation Tool
 *
 * Compares ground-truth annotated layers against model-predicted layers
 * from Koharu projects or exported JSON files. Computes IoU matching,
 * Precision, Recall, F1, and Recall-biased F2 scores.
 *
 * Usage:
 *   node scripts/eval_detection.ts --ground-truth <gt.json|dir> --prediction <pred.json|dir> [--iou 0.5]
 *   node scripts/eval_detection.ts --self-test
 */

import * as fs from 'node:fs'
import * as path from 'node:path'

export interface Box {
  x: number
  y: number
  width: number
  height: number
  id?: string
  text?: string
}

export interface PageEvalResult {
  pageId: string
  pageName: string
  groundTruthCount: number
  predictionCount: number
  truePositives: number
  falsePositives: number
  falseNegatives: number
  precision: number
  recall: number
  f1: number
  f2: number
  missedBoxes: Box[]
  falsePositiveBoxes: Box[]
}

export interface BenchmarkReport {
  totalPages: number
  totalGroundTruth: number
  totalPredictions: number
  totalTP: number
  totalFP: number
  totalFN: number
  overallPrecision: number
  overallRecall: number
  overallF1: number
  overallF2: number
  iouThreshold: number
  pages: PageEvalResult[]
  recommendation: string
}

/**
 * Compute Intersection over Union (IoU) between two axis-aligned bounding boxes
 */
export function computeIoU(a: Box, b: Box): number {
  const ax2 = a.x + a.width
  const ay2 = a.y + a.height
  const bx2 = b.x + b.width
  const by2 = b.y + b.height

  const interLeft = Math.max(a.x, b.x)
  const interTop = Math.max(a.y, b.y)
  const interRight = Math.min(ax2, bx2)
  const interBottom = Math.min(ay2, by2)

  const interWidth = Math.max(0, interRight - interLeft)
  const interHeight = Math.max(0, interBottom - interTop)
  const intersectionArea = interWidth * interHeight

  if (intersectionArea <= 0) return 0

  const areaA = Math.max(0, a.width) * Math.max(0, a.height)
  const areaB = Math.max(0, b.width) * Math.max(0, b.height)
  const unionArea = areaA + areaB - intersectionArea

  return unionArea > 0 ? intersectionArea / unionArea : 0
}

/**
 * Evaluate detections on a single page using greedy bipartite IoU matching
 */
export function evaluatePage(
  pageId: string,
  pageName: string,
  groundTruthBoxes: Box[],
  predictionBoxes: Box[],
  iouThreshold = 0.5,
): PageEvalResult {
  const matchedGt = new Set<number>()
  const matchedPred = new Set<number>()

  // Build candidate pairs sorted by IoU descending
  const candidates: Array<{ gtIdx: number; predIdx: number; iou: number }> = []
  for (let g = 0; g < groundTruthBoxes.length; g++) {
    for (let p = 0; p < predictionBoxes.length; p++) {
      const iou = computeIoU(groundTruthBoxes[g]!, predictionBoxes[p]!)
      if (iou >= iouThreshold) {
        candidates.push({ gtIdx: g, predIdx: p, iou })
      }
    }
  }

  candidates.sort((a, b) => b.iou - a.iou)

  for (const match of candidates) {
    if (!matchedGt.has(match.gtIdx) && !matchedPred.has(match.predIdx)) {
      matchedGt.add(match.gtIdx)
      matchedPred.add(match.predIdx)
    }
  }

  const tp = matchedGt.size
  const fp = predictionBoxes.length - matchedPred.size
  const fn = groundTruthBoxes.length - matchedGt.size

  const precision = predictionBoxes.length > 0 ? tp / predictionBoxes.length : groundTruthBoxes.length === 0 ? 1 : 0
  const recall = groundTruthBoxes.length > 0 ? tp / groundTruthBoxes.length : 1
  const f1 = precision + recall > 0 ? (2 * precision * recall) / (precision + recall) : 0
  const f2 = 4 * precision + recall > 0 ? (5 * precision * recall) / (4 * precision + recall) : 0

  const missedBoxes = groundTruthBoxes.filter((_, idx) => !matchedGt.has(idx))
  const falsePositiveBoxes = predictionBoxes.filter((_, idx) => !matchedPred.has(idx))

  return {
    pageId,
    pageName,
    groundTruthCount: groundTruthBoxes.length,
    predictionCount: predictionBoxes.length,
    truePositives: tp,
    falsePositives: fp,
    falseNegatives: fn,
    precision,
    recall,
    f1,
    f2,
    missedBoxes,
    falsePositiveBoxes,
  }
}

/**
 * Extract boxes from Koharu project/page JSON or plain box arrays
 */
export function extractBoxes(data: any): Map<string, { name: string; boxes: Box[] }> {
  const result = new Map<string, { name: string; boxes: Box[] }>()

  if (!data) return result

  // Case 1: Koharu project with `pages` array
  if (Array.isArray(data.pages)) {
    for (const page of data.pages) {
      if (!page) continue
      const pageId = String(page.id || page.label || page.name || 'page')
      const pageName = String(page.label || page.name || page.id || 'Page')
      const boxes: Box[] = []

      if (Array.isArray(page.layers)) {
        for (const layer of page.layers) {
          if (!layer) continue
          // Check for text layers
          if (layer.type === 'text' || layer.kind === 'text' || !layer.type) {
            const frame = layer.frame || (layer.geometry?.points ? pointsToBox(layer.geometry.points) : null)
            if (frame && frame.width > 0 && frame.height > 0) {
              boxes.push({
                x: frame.x,
                y: frame.y,
                width: frame.width,
                height: frame.height,
                id: layer.id,
                text: typeof layer.translation === 'string' ? layer.translation : (layer.translation?.text || layer.text || undefined),
              })
            }
          }
        }
      }
      result.set(pageId, { name: pageName, boxes })
    }
    return result
  }

  // Case 2: Array of boxes for a single page
  if (Array.isArray(data)) {
    const boxes = data.map((item, idx) => ({
      x: item.x ?? item.left ?? 0,
      y: item.y ?? item.top ?? 0,
      width: item.width ?? 0,
      height: item.height ?? 0,
      id: item.id || `box-${idx}`,
      text: item.text,
    }))
    result.set('page-1', { name: 'Page 1', boxes })
    return result
  }

  // Case 3: Object with layers directly
  if (Array.isArray(data.layers)) {
    const boxes: Box[] = []
    for (const layer of data.layers) {
      if (!layer) continue
      if (layer.type === 'text' || layer.kind === 'text' || !layer.type) {
        const frame = layer.frame || (layer.geometry?.points ? pointsToBox(layer.geometry.points) : null)
        if (frame && frame.width > 0 && frame.height > 0) {
          boxes.push({
            x: frame.x,
            y: frame.y,
            width: frame.width,
            height: frame.height,
            id: layer.id,
            text: typeof layer.translation === 'string' ? layer.translation : (layer.translation?.text || layer.text || undefined),
          })
        }
      }
    }
    result.set('page-1', { name: data.name || 'Page 1', boxes })
    return result
  }

  return result
}

function pointsToBox(points: Array<{ x: number; y: number }>): Box | null {
  if (!points || points.length === 0) return null
  const xs = points.map((p) => p.x)
  const ys = points.map((p) => p.y)
  const minX = Math.min(...xs)
  const maxX = Math.max(...xs)
  const minY = Math.min(...ys)
  const maxY = Math.max(...ys)
  return {
    x: minX,
    y: minY,
    width: Math.max(0, maxX - minX),
    height: Math.max(0, maxY - minY),
  }
}

/**
 * Run evaluation across all matched pages
 */
export function runBenchmark(
  groundTruthData: any,
  predictionData: any,
  iouThreshold = 0.5,
): BenchmarkReport {
  const gtPages = extractBoxes(groundTruthData)
  const predPages = extractBoxes(predictionData)

  const pages: PageEvalResult[] = []

  let totalTP = 0
  let totalFP = 0
  let totalFN = 0
  let totalGT = 0
  let totalPred = 0

  // Check if any page IDs match between GT and Predictions
  const hasMatchingIds = Array.from(gtPages.keys()).some((id) => predPages.has(id))

  let alignedGtPages = gtPages
  let alignedPredPages = predPages

  // Fallback: match pages by page index if page IDs do not match between GT and Prediction projects
  if (!hasMatchingIds && gtPages.size > 0 && predPages.size > 0) {
    alignedPredPages = new Map<string, { name: string; boxes: Box[] }>()
    const gtArray = Array.from(gtPages.entries())
    const predArray = Array.from(predPages.entries())

    const maxLen = Math.max(gtArray.length, predArray.length)
    for (let i = 0; i < maxLen; i++) {
      if (i < gtArray.length && i < predArray.length) {
        const [gtId] = gtArray[i]!
        const [, predVal] = predArray[i]!
        alignedPredPages.set(gtId, predVal)
      } else if (i < predArray.length) {
        const [predId, predVal] = predArray[i]!
        alignedPredPages.set(predId, predVal)
      }
    }
  }

  // Evaluate each ground truth page
  for (const [pageId, gt] of alignedGtPages.entries()) {
    const pred = alignedPredPages.get(pageId) || { name: gt.name, boxes: [] }
    const res = evaluatePage(pageId, gt.name, gt.boxes, pred.boxes, iouThreshold)
    pages.push(res)

    totalGT += res.groundTruthCount
    totalPred += res.predictionCount
    totalTP += res.truePositives
    totalFP += res.falsePositives
    totalFN += res.falseNegatives
  }

  // Check predictions with no ground truth
  for (const [pageId, pred] of alignedPredPages.entries()) {
    if (!alignedGtPages.has(pageId)) {
      const res = evaluatePage(pageId, pred.name, [], pred.boxes, iouThreshold)
      pages.push(res)
      totalPred += res.predictionCount
      totalFP += res.falsePositives
    }
  }

  const overallPrecision = totalPred > 0 ? totalTP / totalPred : totalGT === 0 ? 1 : 0
  const overallRecall = totalGT > 0 ? totalTP / totalGT : 1
  const overallF1 =
    overallPrecision + overallRecall > 0
      ? (2 * overallPrecision * overallRecall) / (overallPrecision + overallRecall)
      : 0
  const overallF2 =
    4 * overallPrecision + overallRecall > 0
      ? (5 * overallPrecision * overallRecall) / (4 * overallPrecision + overallRecall)
      : 0

  let recommendation = ''
  if (overallRecall < 0.85) {
    recommendation =
      'High Recall Warning: Model is missing text regions. Lower `text_threshold` in Settings -> Pipeline (e.g. from default to 0.35-0.45) to catch faint or vertical manga dialogue.'
  } else if (overallPrecision < 0.75) {
    recommendation =
      'Precision Warning: Too many false positive boxes on artwork or screentones. Raise `text_threshold` or `bubble_threshold` slightly (e.g. +0.05 to +0.10).'
  } else {
    recommendation =
      'Optimal Balance: Detection model is well-calibrated (Recall >= 85%, Precision >= 75%). Suitable for production translation pipeline.'
  }

  return {
    totalPages: pages.length,
    totalGroundTruth: totalGT,
    totalPredictions: totalPred,
    totalTP,
    totalFP,
    totalFN,
    overallPrecision,
    overallRecall,
    overallF1,
    overallF2,
    iouThreshold,
    pages,
    recommendation,
  }
}

/**
 * Format and print evaluation report
 */
export function printReport(report: BenchmarkReport): void {
  const p = (n: number) => (n * 100).toFixed(1) + '%'

  console.log('\n========================================================================')
  console.log('              KOHARU DETECTION BENCHMARK REPORT (IoU >= ' + report.iouThreshold + ')')
  console.log('========================================================================\n')

  console.log(`Evaluated Pages:           ${report.totalPages}`)
  console.log(`Ground Truth Text Boxes:   ${report.totalGroundTruth}`)
  console.log(`Detected Predictions:      ${report.totalPredictions}`)
  console.log(`True Positives (Matches):  ${report.totalTP}`)
  console.log(`False Positives (Ghost):   ${report.totalFP}`)
  console.log(`False Negatives (Missed):  ${report.totalFN}`)
  console.log('------------------------------------------------------------------------')
  console.log(`Overall Precision:         ${p(report.overallPrecision)} (Purity of detections)`)
  console.log(`Overall Recall:            ${p(report.overallRecall)} (Coverage of target text)`)
  console.log(`Overall F1 Score:          ${p(report.overallF1)} (Harmonic mean)`)
  console.log(`Overall F2 Score:          ${p(report.overallF2)} (Recall-weighted manga score)`)
  console.log('------------------------------------------------------------------------')
  console.log(`Recommendation:`)
  console.log(`  ${report.recommendation}`)
  console.log('========================================================================\n')

  if (report.pages.length > 0) {
    console.log('Per-Page Breakdown:')
    console.log('  Page Name           | GT   | Pred | TP  | FP  | FN  | Prec   | Recall | F2')
    console.log('  --------------------+------+------+-----+-----+-----+--------+--------+-------')
    for (const page of report.pages) {
      const name = page.pageName.padEnd(19).slice(0, 19)
      const gt = String(page.groundTruthCount).padStart(4)
      const pred = String(page.predictionCount).padStart(4)
      const tp = String(page.truePositives).padStart(3)
      const fp = String(page.falsePositives).padStart(3)
      const fn = String(page.falseNegatives).padStart(3)
      const prec = p(page.precision).padStart(6)
      const rec = p(page.recall).padStart(6)
      const f2 = p(page.f2).padStart(5)
      console.log(`  ${name} | ${gt} | ${pred} | ${tp} | ${fp} | ${fn} | ${prec} | ${rec} | ${f2}`)
    }
    console.log('\n')
  }

  // Display details of missed boxes if any
  const pagesWithMisses = report.pages.filter((p) => p.missedBoxes.length > 0)
  if (pagesWithMisses.length > 0) {
    console.log('Missed Text Boxes (False Negatives to inspect):')
    for (const page of pagesWithMisses) {
      console.log(`  [${page.pageName}] ${page.missedBoxes.length} missed:`)
      for (const box of page.missedBoxes.slice(0, 5)) {
        const textPreview = box.text ? ` "${String(box.text).slice(0, 25)}"` : ''
        console.log(`    - x:${Math.round(box.x)}, y:${Math.round(box.y)}, w:${Math.round(box.width)}, h:${Math.round(box.height)}${textPreview}`)
      }
      if (page.missedBoxes.length > 5) {
        console.log(`    ... and ${page.missedBoxes.length - 5} more`)
      }
    }
    console.log('\n')
  }
}

/**
 * Self-test suite to verify evaluation math
 */
export function runSelfTest(): boolean {
  console.log('[Self-Test] Running detection evaluation unit checks...')

  // Test 1: Identical boxes
  const b1: Box = { x: 0, y: 0, width: 100, height: 100 }
  const b2: Box = { x: 0, y: 0, width: 100, height: 100 }
  if (Math.abs(computeIoU(b1, b2) - 1.0) > 1e-6) {
    throw new Error('Self-test failed: identical boxes IoU must be 1.0')
  }

  // Test 2: Disjoint boxes
  const b3: Box = { x: 200, y: 200, width: 50, height: 50 }
  if (computeIoU(b1, b3) !== 0) {
    throw new Error('Self-test failed: disjoint boxes IoU must be 0')
  }

  // Test 3: Half overlap (50x100 overlap out of 100x100 + 100x100 - 50x100 = 5000/15000 = 1/3)
  const b4: Box = { x: 50, y: 0, width: 100, height: 100 }
  const expectedIoU = 5000 / 15000
  if (Math.abs(computeIoU(b1, b4) - expectedIoU) > 1e-4) {
    throw new Error(`Self-test failed: expected IoU ${expectedIoU}, got ${computeIoU(b1, b4)}`)
  }

  // Test 4: Page evaluation
  const pageRes = evaluatePage('p1', 'Page 1', [b1, b3], [b2], 0.5)
  if (pageRes.truePositives !== 1 || pageRes.falseNegatives !== 1 || pageRes.falsePositives !== 0) {
    throw new Error(`Self-test failed on page evaluation counts: ${JSON.stringify(pageRes)}`)
  }
  if (pageRes.recall !== 0.5 || pageRes.precision !== 1.0) {
    throw new Error(`Self-test failed on metrics: recall=${pageRes.recall}, precision=${pageRes.precision}`)
  }

  // Test 5: Safe translation object extraction (EVAL-01)
  const gtWithTranslation = {
    pages: [
      {
        id: 'p-trans',
        layers: [
          {
            type: 'text',
            frame: { x: 0, y: 0, width: 50, height: 50 },
            translation: { text: 'Translated text', language: 'en' },
          },
        ],
      },
    ],
  }
  const extractedTrans = extractBoxes(gtWithTranslation)
  const transBox = extractedTrans.get('p-trans')?.boxes[0]
  if (transBox?.text !== 'Translated text') {
    throw new Error(`Self-test failed: expected text "Translated text", got "${transBox?.text}"`)
  }

  // Test 6: Fallback page matching by index when IDs do not match (EVAL-02)
  const projectGt = {
    pages: [
      {
        id: 'gt-uuid-1',
        label: 'page-01.png',
        layers: [{ type: 'text', frame: { x: 0, y: 0, width: 100, height: 100 } }],
      },
    ],
  }
  const projectPred = {
    pages: [
      {
        id: 'pred-uuid-2',
        label: 'page-01.png',
        layers: [{ type: 'text', frame: { x: 0, y: 0, width: 100, height: 100 } }],
      },
    ],
  }
  const fallbackReport = runBenchmark(projectGt, projectPred, 0.5)
  if (fallbackReport.totalTP !== 1 || fallbackReport.overallRecall !== 1.0) {
    throw new Error(
      `Self-test failed on fallback page matching: TP=${fallbackReport.totalTP}, Recall=${fallbackReport.overallRecall}`,
    )
  }

  console.log('[Self-Test] All detection benchmark assertions passed successfully.\n')
  return true
}

// CLI Execution entry point
const args = process.argv.slice(2)
if (args.includes('--self-test')) {
  runSelfTest()
  process.exit(0)
}

function parseCliArg(flag: string): string | null {
  const idx = args.indexOf(flag)
  return idx !== -1 && idx + 1 < args.length ? args[idx + 1]! : null
}

const gtPath = parseCliArg('--ground-truth') || parseCliArg('-g')
const predPath = parseCliArg('--prediction') || parseCliArg('-p')
const iouArg = parseCliArg('--iou')
const iouThreshold = iouArg ? Number.parseFloat(iouArg) : 0.5

if (gtPath && predPath) {
  try {
    const gtRaw = fs.readFileSync(path.resolve(gtPath), 'utf8')
    const predRaw = fs.readFileSync(path.resolve(predPath), 'utf8')
    const gtData = JSON.parse(gtRaw)
    const predData = JSON.parse(predRaw)

    const report = runBenchmark(gtData, predData, iouThreshold)
    printReport(report)
  } catch (err: any) {
    console.error('[Error] Failed to execute detection benchmark:', err.message)
    process.exit(1)
  }
} else if (args.length > 0) {
  console.log('Koharu Detection Benchmark CLI')
  console.log('Usage:')
  console.log('  node scripts/eval_detection.ts --ground-truth <file.json> --prediction <file.json> [--iou 0.5]')
  console.log('  node scripts/eval_detection.ts --self-test')
} else {
  // If run with no arguments, run self-test by default
  runSelfTest()
  console.log('To evaluate real data, run:')
  console.log('  node scripts/eval_detection.ts --ground-truth <gt.json> --prediction <pred.json> [--iou 0.5]')
}

