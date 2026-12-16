import { parseHexColor, RgbColor } from "../ergonomics/palettes";

export interface PixelRect {
  x: number;
  y: number;
  width: number;
  height: number;
}

export interface PdfLutOptions {
  backgroundHex: string;
  foregroundHex: string;
  inkWeightGamma: number;
  preserveImages: boolean;
  darkPageAutoSkip: boolean;
}

export interface OperatorImageAnalysis {
  imageRegions: PixelRect[];
  maxSingleImageCoverage: number;
  totalImageCoverage: number;
}

/**
 * 2D affine matrix multiplication for PDF CTM stacks: [a, b, c, d, e, f]
 */
export function multiplyMatrix(m1: number[], m2: number[]): number[] {
  return [
    m1[0] * m2[0] + m1[2] * m2[1],
    m1[1] * m2[0] + m1[3] * m2[1],
    m1[0] * m2[2] + m1[2] * m2[3],
    m1[1] * m2[2] + m1[3] * m2[3],
    m1[0] * m2[4] + m1[2] * m2[5] + m1[4],
    m1[1] * m2[4] + m1[3] * m2[5] + m1[5],
  ];
}

export function applyMatrixToPoint(m: number[], x: number, y: number): [number, number] {
  return [m[0] * x + m[2] * y + m[4], m[1] * x + m[3] * y + m[5]];
}

/**
 * Builds a 256-entry RGB Lookup Table (length 256 * 3) mapping perceived source
 * luminance (0 = black ink, 255 = white paper) between foreground ink and
 * background paper colors, with gamma-based ink weight thickening.
 */
export function buildLuminanceLut(
  backgroundHex: string,
  foregroundHex: string,
  inkWeightGamma = 1.0
): Uint8ClampedArray {
  const bg: RgbColor = parseHexColor(backgroundHex);
  const fg: RgbColor = parseHexColor(foregroundHex);
  const gamma = Math.max(0.4, Math.min(3.0, inkWeightGamma));
  const lut = new Uint8ClampedArray(256 * 3);

  const blackFloor = 0.04;
  const whiteCeil = 0.96;

  for (let luma = 0; luma < 256; luma++) {
    const u = luma / 255;
    let t: number;
    if (u <= blackFloor) {
      t = 0;
    } else if (u >= whiteCeil) {
      t = 1;
    } else {
      const normalized = (u - blackFloor) / (whiteCeil - blackFloor);
      // Higher gamma pulls gray anti-aliased edge pixels closer to ink (0),
      // thickening thin or washed-out fonts while keeping pure paper at 1.
      t = Math.pow(normalized, gamma);
    }

    const offset = luma * 3;
    lut[offset] = Math.round(fg.r + (bg.r - fg.r) * t);
    lut[offset + 1] = Math.round(fg.g + (bg.g - fg.g) * t);
    lut[offset + 2] = Math.round(fg.b + (bg.b - fg.b) * t);
  }

  return lut;
}

/**
 * Samples page margins/corners to detect whether a page is already dark
 * (e.g., dark cover art, dark slides, or photo plates).
 */
export function detectDarkPage(
  data: Uint8ClampedArray,
  width: number,
  height: number
): boolean {
  if (width <= 0 || height <= 0) return false;
  const marginX = Math.max(2, Math.floor(width * 0.04));
  const marginY = Math.max(2, Math.floor(height * 0.04));

  const samplePoints: Array<[number, number]> = [];
  const steps = 6;
  for (let i = 0; i <= steps; i++) {
    const rx = Math.min(width - 1, Math.floor((width - 1) * (i / steps)));
    const ry = Math.min(height - 1, Math.floor((height - 1) * (i / steps)));
    samplePoints.push([rx, marginY]);
    samplePoints.push([rx, Math.max(0, height - 1 - marginY)]);
    samplePoints.push([marginX, ry]);
    samplePoints.push([Math.max(0, width - 1 - marginX), ry]);
  }

  let lumaSum = 0;
  for (const [x, y] of samplePoints) {
    const idx = (y * width + x) * 4;
    const r = data[idx];
    const g = data[idx + 1];
    const b = data[idx + 2];
    const a = data[idx + 3];
    // Transparent canvas pixels behave like white paper underneath
    if (a < 32) {
      lumaSum += 255;
    } else {
      lumaSum += 0.2126 * r + 0.7152 * g + 0.0722 * b;
    }
  }

  const avgMarginLuma = lumaSum / samplePoints.length;
  return avgMarginLuma < 90;
}

/**
 * Checks average luminance around the outer page border to distinguish a
 * bright scanned book page (which should invert into dark mode) from a dark
 * photographic plate.
 */
export function hasBrightMargins(
  data: Uint8ClampedArray,
  width: number,
  height: number
): boolean {
  if (width <= 0 || height <= 0) return false;
  let brightCount = 0;
  let totalCount = 0;

  const bandX = Math.max(1, Math.floor(width * 0.03));
  const bandY = Math.max(1, Math.floor(height * 0.03));
  const sampleCoords: Array<[number, number]> = [
    [bandX, bandY],
    [width - 1 - bandX, bandY],
    [bandX, height - 1 - bandY],
    [width - 1 - bandX, height - 1 - bandY],
    [Math.floor(width / 2), bandY],
    [Math.floor(width / 2), height - 1 - bandY],
    [bandX, Math.floor(height / 2)],
    [width - 1 - bandX, Math.floor(height / 2)],
  ];

  for (const [x, y] of sampleCoords) {
    const idx = (y * width + x) * 4;
    const luma =
      data[idx + 3] < 32
        ? 255
        : 0.2126 * data[idx] + 0.7152 * data[idx + 1] + 0.0722 * data[idx + 2];
    if (luma >= 165) brightCount++;
    totalCount++;
  }

  return brightCount >= Math.ceil(totalCount * 0.5);
}

/**
 * Walks PDF.js operator list tracking the CTM stack to locate painted raster
 * image bounding boxes in rendered canvas pixel coordinates.
 */
export function extractImageRegionsFromOperatorList(
  fnArray: ArrayLike<number>,
  argsArray: ArrayLike<unknown[]>,
  viewportTransform: number[],
  canvasWidth: number,
  canvasHeight: number,
  ops: {
    save: number;
    restore: number;
    transform: number;
    paintImageXObject: number;
    paintInlineImageXObject?: number;
    paintImageMaskXObject?: number;
    paintImageXObjectRepeat?: number;
    paintFormXObjectBegin?: number;
    paintFormXObjectEnd?: number;
  }
): OperatorImageAnalysis {
  const stack: number[][] = [];
  let ctm = [1, 0, 0, 1, 0, 0];
  const regions: PixelRect[] = [];
  const canvasArea = Math.max(1, canvasWidth * canvasHeight);

  const pushImageUnitSquare = () => {
    const full = multiplyMatrix(viewportTransform, ctm);
    const corners = [
      applyMatrixToPoint(full, 0, 0),
      applyMatrixToPoint(full, 1, 0),
      applyMatrixToPoint(full, 0, 1),
      applyMatrixToPoint(full, 1, 1),
    ];
    let minX = Infinity;
    let minY = Infinity;
    let maxX = -Infinity;
    let maxY = -Infinity;
    for (const [cx, cy] of corners) {
      if (cx < minX) minX = cx;
      if (cy < minY) minY = cy;
      if (cx > maxX) maxX = cx;
      if (cy > maxY) maxY = cy;
    }

    const x = Math.max(0, Math.floor(minX));
    const y = Math.max(0, Math.floor(minY));
    const right = Math.min(canvasWidth, Math.ceil(maxX));
    const bottom = Math.min(canvasHeight, Math.ceil(maxY));
    const width = right - x;
    const height = bottom - y;

    if (width >= 4 && height >= 4) {
      regions.push({ x, y, width, height });
    }
  };

  for (let i = 0; i < fnArray.length; i++) {
    const fn = fnArray[i];
    const args = argsArray[i];

    if (fn === ops.save) {
      stack.push([...ctm]);
    } else if (fn === ops.restore) {
      const prev = stack.pop();
      if (prev) ctm = prev;
    } else if (fn === ops.transform && Array.isArray(args) && args.length >= 6) {
      const m = args.slice(0, 6).map(Number);
      ctm = multiplyMatrix(ctm, m);
    } else if (
      ops.paintFormXObjectBegin !== undefined &&
      fn === ops.paintFormXObjectBegin
    ) {
      stack.push([...ctm]);
      const formMatrix = Array.isArray(args) ? args[0] : null;
      if (Array.isArray(formMatrix) && formMatrix.length >= 6) {
        ctm = multiplyMatrix(ctm, formMatrix.slice(0, 6).map(Number));
      }
    } else if (
      ops.paintFormXObjectEnd !== undefined &&
      fn === ops.paintFormXObjectEnd
    ) {
      const prev = stack.pop();
      if (prev) ctm = prev;
    } else if (
      fn === ops.paintImageXObject ||
      (ops.paintInlineImageXObject !== undefined && fn === ops.paintInlineImageXObject) ||
      (ops.paintImageMaskXObject !== undefined && fn === ops.paintImageMaskXObject) ||
      (ops.paintImageXObjectRepeat !== undefined && fn === ops.paintImageXObjectRepeat)
    ) {
      pushImageUnitSquare();
    }
  }

  let maxSingleArea = 0;
  let totalArea = 0;
  for (const r of regions) {
    const area = r.width * r.height;
    if (area > maxSingleArea) maxSingleArea = area;
    totalArea += area;
  }

  return {
    imageRegions: regions,
    maxSingleImageCoverage: maxSingleArea / canvasArea,
    totalImageCoverage: Math.min(1, totalArea / canvasArea),
  };
}

/**
 * Applies the 256-entry Luminance LUT in-place on an ImageData pixel buffer,
 * skipping already-dark pages and compositing uninverted pixels back into
 * non-scanned raster image regions.
 */
export function applyImageSafeLutToBuffer(
  data: Uint8ClampedArray,
  width: number,
  height: number,
  lut: Uint8ClampedArray,
  imageAnalysis: OperatorImageAnalysis,
  options: {
    preserveImages: boolean;
    darkPageAutoSkip: boolean;
  }
): { skippedDarkPage: boolean; treatedAsScannedPage: boolean } {
  const isScannedFullPage =
    imageAnalysis.maxSingleImageCoverage > 0.85 &&
    hasBrightMargins(data, width, height);

  if (options.darkPageAutoSkip && !isScannedFullPage && detectDarkPage(data, width, height)) {
    return { skippedDarkPage: true, treatedAsScannedPage: false };
  }

  const preserveRegions =
    options.preserveImages && !isScannedFullPage ? imageAnalysis.imageRegions : [];

  // Snapshot original bytes only inside preserved image bounding boxes
  const preservedSnapshots: Array<{ rect: PixelRect; pixels: Uint8ClampedArray }> = [];
  for (const rect of preserveRegions) {
    const len = rect.width * rect.height * 4;
    const pixels = new Uint8ClampedArray(len);
    for (let row = 0; row < rect.height; row++) {
      const srcStart = ((rect.y + row) * width + rect.x) * 4;
      const srcEnd = srcStart + rect.width * 4;
      pixels.set(data.subarray(srcStart, srcEnd), row * rect.width * 4);
    }
    preservedSnapshots.push({ rect, pixels });
  }

  // Transform all pixels using the 256-entry luminance LUT
  const totalBytes = width * height * 4;
  for (let i = 0; i < totalBytes; i += 4) {
    const alpha = data[i + 3];
    if (alpha === 0) {
      // Transparent background becomes theme paper
      data[i] = lut[255 * 3];
      data[i + 1] = lut[255 * 3 + 1];
      data[i + 2] = lut[255 * 3 + 2];
      data[i + 3] = 255;
      continue;
    }
    const luma = Math.min(
      255,
      Math.max(0, (0.2126 * data[i] + 0.7152 * data[i + 1] + 0.0722 * data[i + 2] + 0.5) | 0)
    );
    const offset = luma * 3;
    data[i] = lut[offset];
    data[i + 1] = lut[offset + 1];
    data[i + 2] = lut[offset + 2];
  }

  // Composite original uninverted image pixels cleanly back on top
  for (const snap of preservedSnapshots) {
    const { rect, pixels } = snap;
    for (let row = 0; row < rect.height; row++) {
      const dstStart = ((rect.y + row) * width + rect.x) * 4;
      const srcStart = row * rect.width * 4;
      data.set(pixels.subarray(srcStart, srcStart + rect.width * 4), dstStart);
    }
  }

  return {
    skippedDarkPage: false,
    treatedAsScannedPage: isScannedFullPage,
  };
}
