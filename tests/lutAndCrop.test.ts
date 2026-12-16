import { describe, expect, it } from "vitest";
import {
  applyImageSafeLutToBuffer,
  buildLuminanceLut,
  detectDarkPage,
  extractImageRegionsFromOperatorList,
} from "../src/pdf/lut";
import {
  computeTextItemsBoundingBox,
  detectInkBoundingBoxFromPixels,
  unionCropBoxes,
} from "../src/pdf/marginCropper";

function createSolidRgba(
  w: number,
  h: number,
  r: number,
  g: number,
  b: number,
  a = 255
): Uint8ClampedArray {
  const buf = new Uint8ClampedArray(w * h * 4);
  for (let i = 0; i < buf.length; i += 4) {
    buf[i] = r;
    buf[i + 1] = g;
    buf[i + 2] = b;
    buf[i + 3] = a;
  }
  return buf;
}

describe("256-entry Luminance LUT, CTM Image Exclusion & Margin Cropper", () => {
  it("maps white paper and black ink accurately with ink-weight gamma thickening", () => {
    const lutNormal = buildLuminanceLut("#1A1B1E", "#D8D5CE", 1.0);
    const lutThick = buildLuminanceLut("#1A1B1E", "#D8D5CE", 1.8);

    // Pure white (255) -> Charcoal Dark background (#1A1B1E = 26, 27, 30)
    expect([lutNormal[255 * 3], lutNormal[255 * 3 + 1], lutNormal[255 * 3 + 2]]).toEqual([
      26, 27, 30,
    ]);
    // Pure black (0) -> Charcoal Dark foreground (#D8D5CE = 216, 213, 206)
    expect([lutNormal[0], lutNormal[1], lutNormal[2]]).toEqual([216, 213, 206]);

    // Higher gamma pulls mid-gray anti-aliased edge (luma 160) closer to light foreground ink
    expect(lutThick[160 * 3]).toBeGreaterThan(lutNormal[160 * 3]);
  });

  it("tracks CTM save/restore/transform and preserves embedded images while inverting text", () => {
    const w = 100;
    const h = 100;
    const buf = createSolidRgba(w, h, 255, 255, 255);

    // Draw black text pixel at (10, 10)
    const textIdx = (10 * w + 10) * 4;
    buf[textIdx] = 0;
    buf[textIdx + 1] = 0;
    buf[textIdx + 2] = 0;

    // Draw colorful red/green photo inside x:[40..80), y:[40..80)
    for (let y = 40; y < 80; y++) {
      for (let x = 40; x < 80; x++) {
        const idx = (y * w + x) * 4;
        buf[idx] = 220;
        buf[idx + 1] = 40;
        buf[idx + 2] = 40;
      }
    }

    // Simulate PDF CTM: identity viewport, translate(40, 40) + scale(40, 40)
    const ops = {
      save: 10,
      restore: 11,
      transform: 12,
      paintImageXObject: 85,
    };
    const fnArray = [ops.save, ops.transform, ops.paintImageXObject, ops.restore];
    const argsArray = [[], [40, 0, 0, 40, 40, 40], ["img1"], []];

    const analysis = extractImageRegionsFromOperatorList(
      fnArray,
      argsArray,
      [1, 0, 0, 1, 0, 0],
      w,
      h,
      ops
    );

    expect(analysis.imageRegions).toEqual([{ x: 40, y: 40, width: 40, height: 40 }]);
    expect(analysis.maxSingleImageCoverage).toBeCloseTo(0.16, 2);

    const lut = buildLuminanceLut("#1A1B1E", "#D8D5CE", 1.0);
    const res = applyImageSafeLutToBuffer(buf, w, h, lut, analysis, {
      preserveImages: true,
      darkPageAutoSkip: true,
    });

    expect(res.skippedDarkPage).toBe(false);
    expect(res.treatedAsScannedPage).toBe(false);
    // White background pixel became #1A1B1E
    expect([buf[0], buf[1], buf[2]]).toEqual([26, 27, 30]);
    // Black text became #D8D5CE
    expect([buf[textIdx], buf[textIdx + 1], buf[textIdx + 2]]).toEqual([
      216, 213, 206,
    ]);
    // Embedded red photo pixel at (50, 50) stayed pristine red (220, 40, 40)!
    const photoIdx = (50 * w + 50) * 4;
    expect([buf[photoIdx], buf[photoIdx + 1], buf[photoIdx + 2]]).toEqual([
      220, 40, 40,
    ]);
  });

  it("skips LUT recoloring on already-dark cover pages and inverts bright-margin scanned pages", () => {
    const w = 100;
    const h = 100;

    // 1. Dark cover page
    const darkCover = createSolidRgba(w, h, 18, 22, 28);
    expect(detectDarkPage(darkCover, w, h)).toBe(true);
    const lut = buildLuminanceLut("#1A1B1E", "#D8D5CE", 1.0);
    const coverRes = applyImageSafeLutToBuffer(
      darkCover,
      w,
      h,
      lut,
      { imageRegions: [{ x: 0, y: 0, width: 100, height: 100 }], maxSingleImageCoverage: 1, totalImageCoverage: 1 },
      { preserveImages: true, darkPageAutoSkip: true }
    );
    expect(coverRes.skippedDarkPage).toBe(true);
    expect([darkCover[0], darkCover[1], darkCover[2]]).toEqual([18, 22, 28]);

    // 2. Scanned book page (>85% image with white margins + dark text inside)
    const scanned = createSolidRgba(w, h, 250, 250, 248);
    const scanTextIdx = (50 * w + 50) * 4;
    scanned[scanTextIdx] = 10;
    scanned[scanTextIdx + 1] = 10;
    scanned[scanTextIdx + 2] = 10;

    const scanRes = applyImageSafeLutToBuffer(
      scanned,
      w,
      h,
      lut,
      { imageRegions: [{ x: 2, y: 2, width: 96, height: 96 }], maxSingleImageCoverage: 0.92, totalImageCoverage: 0.92 },
      { preserveImages: true, darkPageAutoSkip: true }
    );
    expect(scanRes.treatedAsScannedPage).toBe(true);
    // Paper inverted cleanly to #1A1B1E and ink inverted to #D8D5CE
    expect([scanned[0], scanned[1], scanned[2]]).toEqual([26, 27, 30]);
    expect([scanned[scanTextIdx], scanned[scanTextIdx + 1], scanned[scanTextIdx + 2]]).toEqual([
      216, 213, 206,
    ]);
  });

  it("computes tight ink bounding box with padding for margin cropping", () => {
    const w = 100;
    const h = 100;
    const buf = createSolidRgba(w, h, 255, 255, 255);
    for (let y = 20; y < 80; y++) {
      for (let x = 25; x < 75; x++) {
        const idx = (y * w + x) * 4;
        buf[idx] = 20;
        buf[idx + 1] = 20;
        buf[idx + 2] = 20;
      }
    }
    const crop = detectInkBoundingBoxFromPixels(buf, w, h, 0.02);
    expect(crop[0]).toBeCloseTo(0.23, 2);
    expect(crop[1]).toBeCloseTo(0.18, 2);
    expect(crop[2]).toBeCloseTo(0.77, 1);
    expect(crop[3]).toBeCloseTo(0.82, 1);
  });

  it("expands narrow cover crop boxes via unionCropBoxes and computes text bounds", () => {
    const coverCrop: [number, number, number, number] = [0.2058, 0.1004, 0.7942, 0.9267];
    const proseBounds = computeTextItemsBoundingBox(
      [
        {
          str: "Community, Identity, Stability.",
          transform: [12, 0, 0, 12, 74, 650],
          width: 460,
          height: 12,
        },
        {
          str: "A SQUAT grey building of only thirty-four stories.",
          transform: [12, 0, 0, 12, 74, 120],
          width: 465,
          height: 12,
        },
      ],
      612,
      792,
      0.025
    );

    expect(proseBounds.charCount).toBeGreaterThan(50);
    expect(proseBounds.box[0]).toBeLessThan(0.12);
    expect(proseBounds.box[2]).toBeGreaterThan(0.88);

    const healed = unionCropBoxes(coverCrop, proseBounds.box);
    expect(healed[0]).toBeLessThan(0.12);
    expect(healed[1]).toBeLessThanOrEqual(coverCrop[1]);
    expect(healed[2]).toBeGreaterThan(0.88);
    expect(healed[3]).toBeGreaterThanOrEqual(coverCrop[3]);

    // Empty / whitespace-only items return the full uncropped default box
    const emptyBounds = computeTextItemsBoundingBox([{ str: "   " }], 612, 792);
    expect(emptyBounds.charCount).toBe(0);
    expect(emptyBounds.box).toEqual([0, 0, 1, 1]);
  });
});
