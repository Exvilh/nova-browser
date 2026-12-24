// Liquid Glass: a rounded slab that bends what is behind it near its edges.
//
// For each element size a displacement map is drawn in which red and green hold
// the horizontal and vertical bend. The compositor applies it to the backdrop,
// so it costs nothing on the main thread once it is made.
import type { Theme } from './model';

const SVG = 'http://www.w3.org/2000/svg';
let defs: SVGDefsElement | undefined;
let home: Node | undefined;
/** Where the filters live: a shadow tree can only use its own. */
export const keepFiltersIn = (node: Node) => void (home = node);
const filters = new Map<string, string>();

function container(): SVGDefsElement {
  if (!defs) {
    const svg = document.createElementNS(SVG, 'svg');
    svg.setAttribute('aria-hidden', 'true');
    svg.style.cssText = 'position:fixed;width:0;height:0;pointer-events:none';
    defs = svg.appendChild(document.createElementNS(SVG, 'defs'));
    (home ?? document.body).appendChild(svg);
  }
  return defs;
}

/** Signed distance to a rounded rectangle centred on the origin. */
function distance(x: number, y: number, hw: number, hh: number, r: number) {
  const qx = Math.abs(x) - hw + r;
  const qy = Math.abs(y) - hh + r;
  return Math.hypot(Math.max(qx, 0), Math.max(qy, 0)) + Math.min(Math.max(qx, qy), 0) - r;
}

function map(w: number, h: number, radius: number, bevel: number): string {
  // The bend is smooth, so a quarter of the pixels is enough.
  const k = 0.5;
  const cw = Math.max(2, Math.round(w * k));
  const ch = Math.max(2, Math.round(h * k));
  const canvas = document.createElement('canvas');
  canvas.width = cw;
  canvas.height = ch;
  const ctx = canvas.getContext('2d')!;
  const image = ctx.createImageData(cw, ch);
  const r = Math.min(radius, w / 2, h / 2);
  for (let j = 0; j < ch; j++) {
    for (let i = 0; i < cw; i++) {
      const x = (i + 0.5) / k - w / 2;
      const y = (j + 0.5) / k - h / 2;
      const d = -distance(x, y, w / 2, h / 2, r);
      let dx = 0;
      let dy = 0;
      if (d < bevel) {
        const e = 1;
        const nx = distance(x + e, y, w / 2, h / 2, r) - distance(x - e, y, w / 2, h / 2, r);
        const ny = distance(x, y + e, w / 2, h / 2, r) - distance(x, y - e, w / 2, h / 2, r);
        const length = Math.hypot(nx, ny) || 1;
        const t = 1 - Math.max(d, 0) / bevel;
        // Circular bevel profile: strong at the rim, flat towards the middle.
        const bend = 1 - Math.sqrt(1 - t * t);
        dx = (-nx / length) * bend;
        dy = (-ny / length) * bend;
      }
      const p = (j * cw + i) * 4;
      image.data[p] = 128 + dx * 127;
      image.data[p + 1] = 128 + dy * 127;
      image.data[p + 2] = 128;
      image.data[p + 3] = 255;
    }
  }
  ctx.putImageData(image, 0, 0);
  return canvas.toDataURL();
}

function filterFor(w: number, h: number, radius: number, strength: number): string {
  const key = `${w}x${h}r${radius}s${strength.toFixed(2)}`;
  const known = filters.get(key);
  if (known) return known;
  if (filters.size > 60) {
    filters.clear();
    container().replaceChildren();
  }
  const id = `lens-${filters.size}-${Math.random().toString(36).slice(2, 7)}`;
  const bevel = Math.min(26, h / 2.2, w / 2.2);
  const f = document.createElementNS(SVG, 'filter');
  f.id = id;
  for (const [n, v] of Object.entries({
    x: 0, y: 0, width: w, height: h, filterUnits: 'userSpaceOnUse', primitiveUnits: 'userSpaceOnUse', 'color-interpolation-filters': 'sRGB',
  })) f.setAttribute(n, String(v));
  const img = document.createElementNS(SVG, 'feImage');
  img.setAttribute('href', map(w, h, radius, bevel));
  for (const [n, v] of Object.entries({ x: 0, y: 0, width: w, height: h, preserveAspectRatio: 'none', result: 'map' })) img.setAttribute(n, String(v));
  const bend = document.createElementNS(SVG, 'feDisplacementMap');
  for (const [n, v] of Object.entries({ in: 'SourceGraphic', in2: 'map', scale: strength * 90, xChannelSelector: 'R', yChannelSelector: 'G' })) bend.setAttribute(n, String(v));
  f.append(img, bend);
  container().append(f);
  filters.set(key, id);
  return id;
}

/** Applies the theme's glass to an element and keeps it right as it resizes. */
export function glass(el: HTMLElement, theme: Pick<Theme, 'glass'>, active: () => boolean = () => true): () => void {
  const { blur, saturation, refraction } = theme.glass;
  let frame = 0;
  const update = () => {
    frame = 0;
    // While resizing, plain blur is used so that maps are not made per frame.
    const w = el.offsetWidth;
    const h = el.offsetHeight;
    const base = `blur(${blur}px) saturate(${saturation})`;
    const lens = refraction > 0 && w > 8 && h > 8 && active();
    const radius = parseFloat(getComputedStyle(el).borderTopLeftRadius) || 0;
    // Bend first, then blur: the rim keeps its shape.
    el.style.backdropFilter = lens ? `url(#${filterFor(w, h, radius, refraction)}) ${base}` : base;
  };
  let timer = 0;
  const observer = new ResizeObserver(() => {
    clearTimeout(timer);
    timer = window.setTimeout(() => (frame ||= requestAnimationFrame(update)), 60);
  });
  update();
  observer.observe(el);
  return () => {
    observer.disconnect();
    clearTimeout(timer);
    cancelAnimationFrame(frame);
  };
}
