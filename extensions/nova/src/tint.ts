// Colours derived from others: readable text on the accent, the body of the glass,
// and the few samples of the wallpaper that tint the browser's window.
import { sampleScene } from './backdrop';
import type { Background } from './model';
import { mediaUrl } from './store';

type Rgb = [number, number, number];
const parse = (hex: string) => [1, 3, 5].map((i) => parseInt(hex.slice(i, i + 2), 16)) as Rgb;
const format = (c: Rgb) => `#${c.map((v) => Math.round(v).toString(16).padStart(2, '0')).join('')}`;
const mix = (a: Rgb, b: Rgb, t: number) => a.map((v, i) => v + (b[i] - v) * t) as Rgb;

function luminance(hex: string) {
  const [r, g, b] = parse(hex).map((v) => (v / 255 <= 0.04045 ? v / 255 / 12.92 : ((v / 255 + 0.055) / 1.055) ** 2.4));
  return 0.2126 * r + 0.7152 * g + 0.0722 * b;
}
export const contrast = (a: string, b: string) => {
  const [x, y] = [luminance(a) + 0.05, luminance(b) + 0.05];
  return Math.max(x, y) / Math.min(x, y);
};
/** White on the accent while it can be read; near black otherwise. */
export const onAccent = (accent: string) => (contrast(accent, '#ffffff') >= 4 ? '#ffffff' : '#10151c');

/** Clear glass is a sheen of its tint. As it fills up, dark glass has to turn dark. */
export function glassBody(tint: string, opacity: number, dark: boolean): string {
  if (!dark) return tint;
  const t = Math.min(1, Math.max(0, (opacity - 0.16) / 0.34));
  return format(mix(parse(tint), mix(parse(tint), [22, 26, 34], 0.92), t));
}

const STOPS = 8;
const NEAR_TOP = 0.14;

/** Average colours along the top of a picture, left to right. */
function strip(source: CanvasImageSource, width: number, height: number, dim: number): string[] {
  const canvas = new OffscreenCanvas(STOPS, 1);
  const ctx = canvas.getContext('2d', { willReadFrequently: true })!;
  ctx.imageSmoothingQuality = 'high';
  ctx.drawImage(source, 0, 0, width, Math.max(1, height * NEAR_TOP), 0, 0, STOPS, 1);
  const { data } = ctx.getImageData(0, 0, STOPS, 1);
  return Array.from({ length: STOPS }, (_, i) => format(mix([data[i * 4], data[i * 4 + 1], data[i * 4 + 2]], [0, 0, 0], dim)));
}

/** What the window needs to look made of the same glass as the start page. */
export async function windowColours(b: Background): Promise<{ dark: string[]; light: string[] } | null> {
  if (b.kind === 'scene') {
    const [dark, light] = [true, false].map((d) => {
      const canvas = sampleScene(b.scene, d);
      return canvas && strip(canvas, canvas.width, canvas.height, b.dim);
    });
    return dark && light ? { dark, light } : null;
  }
  if (b.kind === 'image' && b.media) {
    const url = await mediaUrl(b.media);
    if (!url) return null;
    const image = await createImageBitmap(await (await fetch(url)).blob(), { resizeWidth: 256, resizeQuality: 'medium' });
    const colours = strip(image, image.width, image.height, b.dim);
    image.close();
    return { dark: colours, light: colours };
  }
  const flat = Array<string>(2).fill(format(mix(parse(b.color), [0, 0, 0], b.dim)));
  return { dark: flat, light: flat };
}
