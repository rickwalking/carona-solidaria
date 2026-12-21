import tokens from '../tokens.json';

/**
 * The church accent (DESIGN.md section 10): a light surface colour that carries black text.
 * It is never used for text, lines, the main action, the map or the Google button.
 */
const INK = tokens.accent.against;
const PAGE = tokens.color.light.page.value;
const { minContrast, minContrastWithPage } = tokens.accent;
export const DEFAULT_ACCENT = tokens.accent.fallback;

const LIGHTNESS_STEP = 0.01;

type Triple = readonly [number, number, number];

function parseHex(value: string): Triple | null {
  const match = /^#([\da-f]{2})([\da-f]{2})([\da-f]{2})$/i.exec(value.trim());
  if (!match) return null;
  return [1, 2, 3].map((i) => parseInt(match[i] ?? '', 16) / 255) as unknown as Triple;
}

const toHex = (rgb: Triple) =>
  `#${rgb
    .map((v) =>
      Math.round(Math.min(1, Math.max(0, v)) * 255)
        .toString(16)
        .padStart(2, '0'),
    )
    .join('')}`.toUpperCase();

const toLinear = (v: number) => (v <= 0.04045 ? v / 12.92 : ((v + 0.055) / 1.055) ** 2.4);
const fromLinear = (v: number) => (v <= 0.0031308 ? v * 12.92 : 1.055 * v ** (1 / 2.4) - 0.055);

function luminance(hex: string): number {
  const rgb = parseHex(hex);
  if (!rgb) throw new TypeError('Not a #RRGGBB colour');
  const [r, g, b] = rgb.map(toLinear) as unknown as Triple;
  return 0.2126 * r + 0.7152 * g + 0.0722 * b;
}

/** WCAG 2 contrast ratio of two #RRGGBB colours. */
export function contrast(a: string, b: string): number {
  const [x, y] = [luminance(a), luminance(b)];
  return (Math.max(x, y) + 0.05) / (Math.min(x, y) + 0.05);
}

/** sRGB (0..1) to OKLCH, with the hue in radians. */
function toOklch(rgb: Triple): Triple {
  const [r, g, b] = rgb.map(toLinear) as unknown as Triple;
  const l = Math.cbrt(0.4122214708 * r + 0.5363325363 * g + 0.0514459929 * b);
  const m = Math.cbrt(0.2119034982 * r + 0.6806995451 * g + 0.1073969566 * b);
  const s = Math.cbrt(0.0883024619 * r + 0.2817188376 * g + 0.6299787005 * b);
  const lightness = 0.2104542553 * l + 0.793617785 * m - 0.0040720468 * s;
  const a = 1.9779984951 * l - 2.428592205 * m + 0.4505937099 * s;
  const bb = 0.0259040371 * l + 0.7827717662 * m - 0.808675766 * s;
  return [lightness, Math.hypot(a, bb), Math.atan2(bb, a)];
}

/** Null when the colour does not exist in sRGB. */
function fromOklch([lightness, chroma, hue]: Triple): Triple | null {
  const a = chroma * Math.cos(hue);
  const b = chroma * Math.sin(hue);
  const l = (lightness + 0.3963377774 * a + 0.2158037573 * b) ** 3;
  const m = (lightness - 0.1055613458 * a - 0.0638541728 * b) ** 3;
  const s = (lightness - 0.0894841775 * a - 1.291485548 * b) ** 3;
  const rgb = [
    4.0767416621 * l - 3.3077115913 * m + 0.2309699292 * s,
    -1.2684380046 * l + 2.6097574011 * m - 0.3413193965 * s,
    -0.0041960863 * l - 0.7034186147 * m + 1.707614701 * s,
  ].map(fromLinear) as unknown as Triple;
  return rgb.every((v) => v >= -0.0005 && v <= 1.0005) ? rgb : null;
}

/** Same hue and lightness, with as much of the chroma as sRGB can show. */
function inGamut(lightness: number, chroma: number, hue: number): Triple {
  for (let c = chroma; c > 0; c -= 0.002) {
    const rgb = fromOklch([lightness, c, hue]);
    if (rgb) return rgb;
  }
  return fromOklch([lightness, 0, hue]) ?? [lightness, lightness, lightness];
}

const isDarkEnough = (hex: string) => contrast(hex, PAGE) >= minContrastWithPage;
const isLightEnough = (hex: string) => contrast(hex, INK) >= minContrast;

export interface ResolvedAccent {
  color: string;
  result: 'used' | 'lightened' | 'darkened' | 'rejected';
}

export function resolveAccent(value: string): ResolvedAccent {
  const rgb = parseHex(value);
  if (!rgb) return { color: DEFAULT_ACCENT, result: 'rejected' };
  const hex = toHex(rgb);
  const tooDark = !isLightEnough(hex);
  if (!tooDark && isDarkEnough(hex)) return { color: hex, result: 'used' };

  const [start, chroma, hue] = toOklch(rgb);
  const step = tooDark ? LIGHTNESS_STEP : -LIGHTNESS_STEP;
  const passes = tooDark ? isLightEnough : isDarkEnough;
  for (let l = start + step; l > 0 && l < 1; l += step) {
    const candidate = toHex(inGamut(l, chroma, hue));
    if (!passes(candidate)) continue;
    // The first step that passes one limit must still respect the other one.
    if (!isLightEnough(candidate) || !isDarkEnough(candidate)) break;
    return { color: candidate, result: tooDark ? 'lightened' : 'darkened' };
  }
  return { color: DEFAULT_ACCENT, result: 'rejected' };
}
