// Colour mapping of NOVA Dark. Works in OKLCH, where equal steps of lightness look
// equal, so a page keeps its hues and its order of contrasts when it turns dark.

export interface Look {
  brightness: number; // 0.5..1.5
  contrast: number; // 0.5..1.5
  warmth: number; // 0..1
}
export const DEFAULT_LOOK: Look = { brightness: 1, contrast: 1, warmth: 0 };
export type Role = 'bg' | 'fg' | 'line';
type RGBA = [number, number, number, number];

const toLinear = (c: number) => (c <= 0.04045 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4);
const toGamma = (c: number) => (c <= 0.0031308 ? c * 12.92 : 1.055 * c ** (1 / 2.4) - 0.055);

export function toOklch([r, g, b]: RGBA): [number, number, number] {
  const [R, G, B] = [toLinear(r / 255), toLinear(g / 255), toLinear(b / 255)];
  const l = Math.cbrt(0.4122214708 * R + 0.5363325363 * G + 0.0514459929 * B);
  const m = Math.cbrt(0.2119034982 * R + 0.6806995451 * G + 0.1073969566 * B);
  const s = Math.cbrt(0.0883024619 * R + 0.2817188376 * G + 0.6299787005 * B);
  const a = 1.9779984951 * l - 2.428592205 * m + 0.4505937099 * s;
  const bb = 0.0259040371 * l + 0.7827717662 * m - 0.808675766 * s;
  return [0.2104542553 * l + 0.793617785 * m - 0.0040720468 * s, Math.hypot(a, bb), Math.atan2(bb, a)];
}

function fromOklch(L: number, C: number, h: number): [number, number, number] {
  // Colours outside sRGB lose saturation, not hue.
  for (let c = C; ; c *= 0.9) {
    const a = c * Math.cos(h);
    const b = c * Math.sin(h);
    const l = (L + 0.3963377774 * a + 0.2158037573 * b) ** 3;
    const m = (L - 0.1055613458 * a - 0.0638541728 * b) ** 3;
    const s = (L - 0.0894841775 * a - 1.291485548 * b) ** 3;
    const rgb = [
      4.0767416621 * l - 3.3077115913 * m + 0.2309699292 * s,
      -1.2684380046 * l + 2.6097574011 * m - 0.3413193965 * s,
      -0.0041960863 * l - 0.7034186147 * m + 1.707614701 * s,
    ];
    if (c < 0.002 || rgb.every((v) => v > -0.001 && v < 1.001)) {
      return rgb.map((v) => Math.round(Math.min(1, Math.max(0, toGamma(Math.max(0, v)))) * 255)) as [number, number, number];
    }
  }
}

/** Lightness of the page background and of body text at normal contrast. */
const FLOOR = 0.205;
const INK = 0.93;

export function convert(color: RGBA, role: Role, look: Look = DEFAULT_LOOK): string {
  const [L, C, h] = toOklch(color);
  let out: number;
  let chroma = C;
  if (role === 'bg') {
    // White becomes the floor; greys rise from it; what was already dark stays.
    const inverted = FLOOR + (1 - L) * 0.42;
    out = L < 0.42 ? Math.max(L, 0.14) : inverted;
    // Strong colours (buttons, badges) keep their identity.
    if (C > 0.09) out = L < 0.42 ? L : 0.36 + (1 - L) * 0.25;
    chroma = C * (C > 0.09 ? 0.85 : 0.6);
  } else if (role === 'fg') {
    out = L > 0.68 ? Math.max(L, 0.8) : INK - L * 0.32;
    if (C > 0.06) out = Math.max(L, 0.74);
    chroma = C * 0.85;
  } else {
    out = L < 0.4 ? 0.62 - L * 0.5 : 0.31 + (1 - L) * 0.3;
    chroma = C * 0.7;
  }
  const middle = 0.5;
  out = middle + (out - middle) * look.contrast;
  out *= look.brightness;
  out = Math.min(0.99, Math.max(role === 'bg' ? 0.08 : 0.2, out));
  let [r, g, b] = fromOklch(out, chroma, h);
  if (look.warmth) {
    g = Math.round(g * (1 - 0.06 * look.warmth));
    b = Math.round(b * (1 - 0.22 * look.warmth));
  }
  return color[3] === 1 ? `rgb(${r} ${g} ${b})` : `rgb(${r} ${g} ${b} / ${color[3]})`;
}

const NAMED: Record<string, string> = {
  white: 'ffffff', black: '000000', red: 'ff0000', green: '008000', blue: '0000ff', yellow: 'ffff00', gray: '808080', grey: '808080',
  silver: 'c0c0c0', maroon: '800000', navy: '000080', olive: '808000', purple: '800080', teal: '008080', aqua: '00ffff', cyan: '00ffff',
  lime: '00ff00', fuchsia: 'ff00ff', magenta: 'ff00ff', orange: 'ffa500', pink: 'ffc0cb', brown: 'a52a2a', gold: 'ffd700', beige: 'f5f5dc',
  ivory: 'fffff0', snow: 'fffafa', whitesmoke: 'f5f5f5', gainsboro: 'dcdcdc', lightgray: 'd3d3d3', lightgrey: 'd3d3d3', darkgray: 'a9a9a9',
  darkgrey: 'a9a9a9', dimgray: '696969', dimgrey: '696969', tomato: 'ff6347', crimson: 'dc143c', salmon: 'fa8072', coral: 'ff7f50',
  khaki: 'f0e68c', indigo: '4b0082', violet: 'ee82ee', turquoise: '40e0d0', tan: 'd2b48c', lightblue: 'add8e6', skyblue: '87ceeb',
  steelblue: '4682b4', royalblue: '4169e1', dodgerblue: '1e90ff', darkblue: '00008b', darkred: '8b0000', darkgreen: '006400',
  aliceblue: 'f0f8ff', ghostwhite: 'f8f8ff', lavender: 'e6e6fa', linen: 'faf0e6', seashell: 'fff5ee', azure: 'f0ffff', mintcream: 'f5fffa',
  honeydew: 'f0fff0', floralwhite: 'fffaf0', oldlace: 'fdf5e6', cornsilk: 'fff8dc', lightyellow: 'ffffe0', slategray: '708090', slategrey: '708090',
};

const cache = new Map<string, RGBA | null>();

/** Reads the notations that style sheets use. Null means "leave it as it is". */
export function parse(text: string): RGBA | null {
  const t = text.trim().toLowerCase();
  let hit = cache.get(t);
  if (hit !== undefined) return hit;
  hit = parseUncached(t);
  if (cache.size > 5000) cache.clear();
  cache.set(t, hit);
  return hit;
}

function parseUncached(t: string): RGBA | null {
  const hex = t[0] === '#' ? t.slice(1) : Object.hasOwn(NAMED, t) ? NAMED[t] : '';
  if (/^[0-9a-f]+$/.test(hex)) {
    const full = hex.length <= 4 ? [...hex].map((c) => c + c).join('') : hex;
    if (full.length !== 6 && full.length !== 8) return null;
    const n = [0, 2, 4, 6].map((i) => parseInt(full.slice(i, i + 2) || 'ff', 16));
    return [n[0], n[1], n[2], Math.round((n[3] / 255) * 1000) / 1000];
  }
  const m = /^(rgb|hsl)a?\(([^()]*)\)$/.exec(t);
  if (!m) return null;
  const parts = m[2].split(/[\s,/]+/).filter(Boolean);
  if (parts.length < 3 || parts.length > 4) return null;
  const value = (s: string, scale: number) => (s.endsWith('%') ? (parseFloat(s) / 100) * scale : parseFloat(s));
  const alpha = parts[3] === undefined ? 1 : Math.min(1, Math.max(0, value(parts[3], 1)));
  let rgb: number[];
  if (m[1] === 'rgb') rgb = parts.slice(0, 3).map((p) => Math.min(255, Math.max(0, value(p, 255))));
  else {
    let h = parseFloat(parts[0]) * (parts[0].endsWith('turn') ? 360 : parts[0].endsWith('rad') ? 180 / Math.PI : 1);
    h = ((h % 360) + 360) % 360;
    const s = parseFloat(parts[1]) / 100;
    const l = parseFloat(parts[2]) / 100;
    const f = (n: number) => {
      const k = (n + h / 30) % 12;
      return (l - s * Math.min(l, 1 - l) * Math.max(-1, Math.min(k - 3, 9 - k, 1))) * 255;
    };
    rgb = [f(0), f(8), f(4)];
  }
  if ([...rgb, alpha].some(Number.isNaN)) return null;
  return [rgb[0], rgb[1], rgb[2], alpha];
}

export const lightness = (c: RGBA) => toOklch(c)[0];
