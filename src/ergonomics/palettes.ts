import { BookReaderSettings, FontFamilyChoice, PaletteDefinition, PaletteId } from "../types";

export const BUILTIN_PALETTES: Record<Exclude<PaletteId, "custom">, PaletteDefinition> = {
  "warm-paper": {
    id: "warm-paper",
    name: "Warm Paper",
    background: "#F7F3E8",
    foreground: "#2B2823",
    mutedForeground: "#666056",
    accent: "#9C6226",
    surface: "#EFE9D8",
    border: "#DCD3BE",
    isDark: false,
    contrastRatio: 12.6,
  },
  "classic-sepia": {
    id: "classic-sepia",
    name: "Classic Sepia",
    background: "#EFE4CE",
    foreground: "#3A2F24",
    mutedForeground: "#6D5C4B",
    accent: "#8C4A1F",
    surface: "#E5D6B9",
    border: "#CEBC9B",
    isDark: false,
    contrastRatio: 9.8,
  },
  "soft-sage": {
    id: "soft-sage",
    name: "Soft Sage",
    background: "#E6EFE6",
    foreground: "#1F2B23",
    mutedForeground: "#506456",
    accent: "#2D6A4F",
    surface: "#D8E5D8",
    border: "#BDD0BD",
    isDark: false,
    contrastRatio: 11.4,
  },
  "charcoal-dark": {
    id: "charcoal-dark",
    name: "Charcoal Dark",
    background: "#1A1B1E",
    foreground: "#D8D5CE",
    mutedForeground: "#9A968E",
    accent: "#D99B52",
    surface: "#24262B",
    border: "#34373E",
    isDark: true,
    contrastRatio: 11.8,
  },
  "warm-oled": {
    id: "warm-oled",
    name: "Warm OLED Dark",
    background: "#000000",
    foreground: "#C8C4BC",
    mutedForeground: "#8B877F",
    accent: "#D4964E",
    surface: "#121212",
    border: "#262626",
    isDark: true,
    contrastRatio: 11.7,
  },
  "high-contrast": {
    id: "high-contrast",
    name: "High Contrast Dark",
    background: "#000000",
    foreground: "#F5F5F5",
    mutedForeground: "#B8B8B8",
    accent: "#5BC0EB",
    surface: "#141414",
    border: "#303030",
    isDark: true,
    contrastRatio: 19.3,
  },
};

export interface RgbColor {
  r: number;
  g: number;
  b: number;
}

export function parseHexColor(hex: string, fallback: RgbColor = { r: 247, g: 243, b: 232 }): RgbColor {
  const cleaned = hex.trim().replace(/^#/, "");
  if (cleaned.length === 3) {
    const r = parseInt(cleaned[0] + cleaned[0], 16);
    const g = parseInt(cleaned[1] + cleaned[1], 16);
    const b = parseInt(cleaned[2] + cleaned[2], 16);
    if (!Number.isNaN(r) && !Number.isNaN(g) && !Number.isNaN(b)) {
      return { r, g, b };
    }
  }
  if (cleaned.length === 6) {
    const r = parseInt(cleaned.slice(0, 2), 16);
    const g = parseInt(cleaned.slice(2, 4), 16);
    const b = parseInt(cleaned.slice(4, 6), 16);
    if (!Number.isNaN(r) && !Number.isNaN(g) && !Number.isNaN(b)) {
      return { r, g, b };
    }
  }
  return fallback;
}

export function relativeLuminance(rgb: RgbColor): number {
  const toLinear = (c: number): number => {
    const s = c / 255;
    return s <= 0.03928 ? s / 12.92 : Math.pow((s + 0.055) / 1.055, 2.4);
  };
  return 0.2126 * toLinear(rgb.r) + 0.7152 * toLinear(rgb.g) + 0.0722 * toLinear(rgb.b);
}

export function computeContrastRatio(hexA: string, hexB: string): number {
  const l1 = relativeLuminance(parseHexColor(hexA));
  const l2 = relativeLuminance(parseHexColor(hexB));
  const lighter = Math.max(l1, l2);
  const darker = Math.min(l1, l2);
  return Number(((lighter + 0.05) / (darker + 0.05)).toFixed(2));
}

export function mixHex(hexA: string, hexB: string, ratioB: number): string {
  const a = parseHexColor(hexA);
  const b = parseHexColor(hexB);
  const t = Math.max(0, Math.min(1, ratioB));
  const r = Math.round(a.r + (b.r - a.r) * t);
  const g = Math.round(a.g + (b.g - a.g) * t);
  const bl = Math.round(a.b + (b.b - a.b) * t);
  return (
    "#" +
    [r, g, bl]
      .map((v) => v.toString(16).padStart(2, "0"))
      .join("")
      .toUpperCase()
  );
}

export function resolveActivePalette(settings: BookReaderSettings): PaletteDefinition {
  if (settings.paletteId !== "custom") {
    return BUILTIN_PALETTES[settings.paletteId] ?? BUILTIN_PALETTES["warm-paper"];
  }
  const bg = settings.customBackground || "#F5F1E6";
  const fg = settings.customForeground || "#2A2622";
  const accent = settings.customAccent || "#8B5E34";
  const bgLum = relativeLuminance(parseHexColor(bg));
  const isDark = bgLum < 0.25;
  return {
    id: "custom",
    name: "Custom",
    background: bg,
    foreground: fg,
    mutedForeground: mixHex(fg, bg, 0.38),
    accent,
    surface: mixHex(bg, fg, isDark ? 0.08 : 0.05),
    border: mixHex(bg, fg, isDark ? 0.16 : 0.14),
    isDark,
    contrastRatio: computeContrastRatio(bg, fg),
  };
}

export function resolveFontStack(choice: FontFamilyChoice): string {
  switch (choice) {
    case "atkinson":
      return '"Atkinson Hyperlegible", "Inter", system-ui, -apple-system, sans-serif';
    case "literata":
      return '"Literata", "Georgia", "Liberation Serif", serif';
    case "charis":
      return '"Charis SIL", "Palatino Linotype", "Book Antiqua", Georgia, serif';
    case "system-sans":
      return 'system-ui, -apple-system, BlinkMacSystemFont, "Segoe UI", Roboto, sans-serif';
    case "system-serif":
    default:
      return 'Georgia, "Times New Roman", "Liberation Serif", serif';
  }
}

/**
 * Resolves effective reflow text size in px from base font setting and zoom factor.
 */
export function resolveEffectiveFontSizePx(
  fontSizePx: number,
  zoomLevel = 1.0
): number {
  return Math.max(11, Math.min(40, Math.round(fontSizePx * zoomLevel)));
}

export function buildEpubThemeCss(
  palette: PaletteDefinition,
  settings: BookReaderSettings
): string {
  const fontFamily = resolveFontStack(settings.fontFamily);
  const darkComp = settings.darkModeOpticalCompensation && palette.isDark;
  const fontWeight = darkComp ? "350" : "400";
  const letterSpacing = darkComp ? "0.015em" : "normal";
  const hyphens = settings.hyphenation ? "auto" : "none";

  return `
    @namespace epub "http://www.idpf.org/2007/ops";
    :root {
      --theme-bg-color: ${palette.background};
    }
    html, body {
      background-color: ${palette.background} !important;
      color: ${palette.foreground} !important;
      font-family: ${fontFamily} !important;
      font-size: ${settings.fontSizePx}px !important;
      font-weight: ${fontWeight};
      letter-spacing: ${letterSpacing};
      line-height: ${settings.lineHeight} !important;
      text-align: ${settings.textAlign};
      hyphens: ${hyphens};
      -webkit-hyphens: ${hyphens};
      -webkit-font-smoothing: antialiased;
    }
    p, li, blockquote, dd, dt {
      color: ${palette.foreground} !important;
      line-height: ${settings.lineHeight} !important;
      margin-bottom: ${settings.paragraphSpacingEm}em !important;
    }
    h1, h2, h3, h4, h5, h6 {
      color: ${palette.foreground} !important;
      line-height: 1.3 !important;
    }
    a, a:link, a:visited {
      color: ${palette.accent} !important;
    }
    pre, code {
      background-color: ${palette.surface} !important;
      color: ${palette.foreground} !important;
      border-color: ${palette.border} !important;
    }
    img, svg, video {
      filter: none !important;
    }
  `;
}
