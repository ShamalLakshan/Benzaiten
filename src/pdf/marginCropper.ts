import { CropBox, NormalizedRect } from "../types";

export const DEFAULT_CROP_BOX: CropBox = [0, 0, 1, 1];

/**
 * Computes a tight ink bounding box from RGBA pixel buffer (e.g. a downscaled
 * PDF page canvas), returning normalized [left, top, right, bottom] in 0..1.
 */
export function detectInkBoundingBoxFromPixels(
  data: Uint8ClampedArray,
  width: number,
  height: number,
  padding = 0.025
): CropBox {
  if (width <= 0 || height <= 0) return DEFAULT_CROP_BOX;

  // Estimate background color from the four corners
  const corners = [
    0,
    (width - 1) * 4,
    (height - 1) * width * 4,
    ((height - 1) * width + (width - 1)) * 4,
  ];
  let bgR = 0;
  let bgG = 0;
  let bgB = 0;
  let validCorners = 0;
  for (const idx of corners) {
    if (data[idx + 3] < 32) {
      bgR += 255;
      bgG += 255;
      bgB += 255;
    } else {
      bgR += data[idx];
      bgG += data[idx + 1];
      bgB += data[idx + 2];
    }
    validCorners++;
  }
  bgR /= validCorners;
  bgG /= validCorners;
  bgB /= validCorners;

  const threshold = 24;
  let minX = width;
  let minY = height;
  let maxX = -1;
  let maxY = -1;

  // Sample every 2px for fast mobile performance
  const step = width > 600 ? 2 : 1;
  for (let y = 0; y < height; y += step) {
    const rowOffset = y * width * 4;
    for (let x = 0; x < width; x += step) {
      const idx = rowOffset + x * 4;
      const a = data[idx + 3];
      if (a < 32) continue;

      const diff =
        Math.abs(data[idx] - bgR) +
        Math.abs(data[idx + 1] - bgG) +
        Math.abs(data[idx + 2] - bgB);
      if (diff > threshold) {
        if (x < minX) minX = x;
        if (x > maxX) maxX = x;
        if (y < minY) minY = y;
        if (y > maxY) maxY = y;
      }
    }
  }

  if (maxX < minX || maxY < minY) {
    return DEFAULT_CROP_BOX;
  }

  const left = Math.max(0, minX / width - padding);
  const top = Math.max(0, minY / height - padding);
  const right = Math.min(1, (maxX + step) / width + padding);
  const bottom = Math.min(1, (maxY + step) / height + padding);

  // Guard against over-cropping tiny sparse pages (e.g. single page number)
  if (right - left < 0.12 || bottom - top < 0.08) {
    return [
      Math.min(left, 0.1),
      Math.min(top, 0.1),
      Math.max(right, 0.9),
      Math.max(bottom, 0.9),
    ];
  }

  return [
    Number(left.toFixed(4)),
    Number(top.toFixed(4)),
    Number(right.toFixed(4)),
    Number(bottom.toFixed(4)),
  ];
}

/**
 * Fallback ink bounding box computed purely from normalized text/image rects.
 */
export function detectInkBoundingBoxFromRects(
  rects: NormalizedRect[],
  padding = 0.025
): CropBox {
  if (rects.length === 0) return DEFAULT_CROP_BOX;
  let minX = 1;
  let minY = 1;
  let maxX = 0;
  let maxY = 0;
  for (const [l, t, r, b] of rects) {
    if (l < minX) minX = l;
    if (t < minY) minY = t;
    if (r > maxX) maxX = r;
    if (b > maxY) maxY = b;
  }
  return [
    Number(Math.max(0, minX - padding).toFixed(4)),
    Number(Math.max(0, minY - padding).toFixed(4)),
    Number(Math.min(1, maxX + padding).toFixed(4)),
    Number(Math.min(1, maxY + padding).toFixed(4)),
  ];
}

export function isCropBoxActive(box: CropBox | null | undefined): box is CropBox {
  if (!box) return false;
  return box[0] > 0.005 || box[1] > 0.005 || box[2] < 0.995 || box[3] < 0.995;
}

export function unionCropBoxes(a: CropBox, b: CropBox): CropBox {
  return [
    Number(Math.min(a[0], b[0]).toFixed(4)),
    Number(Math.min(a[1], b[1]).toFixed(4)),
    Number(Math.max(a[2], b[2]).toFixed(4)),
    Number(Math.max(a[3], b[3]).toFixed(4)),
  ];
}

export function computeTextItemsBoundingBox(
  items: Array<{ str?: string; transform?: number[]; width?: number; height?: number }>,
  pageWidth: number,
  pageHeight: number,
  padding = 0.025
): { box: CropBox; charCount: number } {
  const safeW = Math.max(1, pageWidth);
  const safeH = Math.max(1, pageHeight);
  let minX = 1;
  let minY = 1;
  let maxX = 0;
  let maxY = 0;
  let charCount = 0;

  for (const it of items) {
    const str = it.str?.trim();
    if (!str) continue;
    charCount += str.length;
    const m = it.transform && it.transform.length >= 6 ? it.transform : [12, 0, 0, 12, 0, 0];
    const fontSize = Math.max(4, Math.hypot(m[0], m[1]) || it.height || 12);
    const l = Math.max(0, Math.min(1, m[4] / safeW));
    const r = Math.max(l, Math.min(1, (m[4] + (it.width ?? 0)) / safeW));
    const b = Math.max(0, Math.min(1, 1 - (m[5] - fontSize * 0.25) / safeH));
    const t = Math.max(0, Math.min(b, 1 - (m[5] + fontSize * 0.9) / safeH));

    if (l < minX) minX = l;
    if (r > maxX) maxX = r;
    if (t < minY) minY = t;
    if (b > maxY) maxY = b;
  }

  if (charCount === 0 || maxX <= minX || maxY <= minY) {
    return { box: DEFAULT_CROP_BOX, charCount };
  }

  return {
    box: [
      Number(Math.max(0, minX - padding).toFixed(4)),
      Number(Math.max(0, minY - padding).toFixed(4)),
      Number(Math.min(1, maxX + padding).toFixed(4)),
      Number(Math.min(1, maxY + padding).toFixed(4)),
    ],
    charCount,
  };
}
