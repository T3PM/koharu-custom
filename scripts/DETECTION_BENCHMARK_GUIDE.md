# Koharu Detection Benchmark & Tuning Guide

This guide describes how to measure, benchmark, and calibrate the **Koharu Layout RF-DETR Seg 2XL** detection model against real manga pages.

---

## 1. Why Benchmark Before Tuning?

Changing detection thresholds arbitrarily without ground-truth data leads to unpredictable side effects:
- **Lowering thresholds too much** introduces false positives on artwork textures, halftones, and screen tones.
- **Raising thresholds too much** causes the model to miss small dialogue, vertical Japanese text, or furigana.

A benchmark dataset (10–20 representative pages) provides an objective ground truth to compute **Precision**, **Recall**, and **$F_2$ Score** (which prioritizes high recall so no dialogue text is missed during translation).

---

## 2. Step-by-Step Workflow

### Step 1: Create the Ground-Truth Project
1. Open Koharu and create a new project named `Benchmark-GT`.
2. Import 10–20 representative pages containing:
   - Standard speech bubbles.
   - Text over background art.
   - Vertical dialogue and sound effects.
3. In Koharu, select **Detection only** and run the pipeline.
4. Manually inspect and correct the bounding boxes in the editor:
   - Delete false positive boxes.
   - Draw or adjust any missing text regions.
5. Save the project. The exported project JSON or page layers now serve as your verified **Ground Truth**.

### Step 2: Run a Candidate Detection Run
1. Create a second project or duplicate the pages into `Benchmark-Candidate`.
2. In **Settings → Pipeline**, adjust the detection model options:
   - `text_threshold`: Confidence threshold for text detection (default: engine default ~0.50).
   - `bubble_threshold`: Confidence threshold for speech bubbles.
   - `panel_threshold`: Confidence threshold for manga panels.
3. Run **Detection only** across the benchmark pages.
4. Export the resulting project JSON.

### Step 3: Run the Benchmark Script
Run via CLI or `build.bat`:

#### Using `build.bat`:
Launch `build.bat`, select `[2] Custom Build`, then select `[10] Run Detection Benchmark Evaluation`.

#### Using Node directly:
```bash
node scripts/eval_detection.ts --ground-truth path/to/gt.json --prediction path/to/candidate.json --iou 0.5
```

---

## 3. Metrics Explained

| Metric | Meaning | Target for Manga Translation |
| :--- | :--- | :--- |
| **Recall** | Percentage of actual text boxes correctly found. | **$\ge 90\%$** (Critical: missing text breaks translation). |
| **Precision** | Percentage of detected boxes that are genuinely text (not artwork). | **$\ge 75\%$** (Occasional ghost boxes can be deleted easily). |
| **$F_1$ Score** | Harmonic mean of Precision and Recall. | **$\ge 80\%$** |
| **$F_2$ Score** | Recall-weighted score ($\beta = 2$) giving 4x more weight to catching text. | **$\ge 85\%$** |

---

## 4. Threshold Calibration Rules of Thumb

- **If Recall is $< 85\%$ (Missed Text Boxes reported)**:
  - Decrease `text_threshold` by `0.05` to `0.10` in **Settings → Pipeline**.
  - Re-run detection and evaluate.
- **If Precision is $< 70\%$ (Too many false positive ghost boxes)**:
  - Increase `text_threshold` or `bubble_threshold` by `0.05`.
- **Target Ideal Range**:
  - `text_threshold`: Typically between `0.35` and `0.45` for scanlations with diverse fonts.
  - `bubble_threshold`: Typically `0.40` to `0.55`.

