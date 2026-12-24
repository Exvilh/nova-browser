// The customisation model shared by the start page, NOVA Studio and NOVA Sync.
// Everything that comes from outside (import, sync, storage) goes through sanitize().

export const COLS = 24;
export const ROWS = 14;

export type Scheme = 'auto' | 'light' | 'dark';
export type WidgetType =
  | 'clock' | 'analog' | 'date' | 'search' | 'shortcuts' | 'notes' | 'tasks' | 'calendar' | 'weather' | 'memory' | 'image'
  | 'privacy' | 'frequent' | 'recent';

export interface Theme {
  scheme: Scheme;
  accent: string;
  text: string; // '' follows the scheme
  font: string;
  weight: number;
  glass: { blur: number; opacity: number; saturation: number; refraction: number; tint: string; radius: number; shadow: number };
  motion: number; // 0 none, 1 soft, 2 full
}

export interface Background {
  kind: 'scene' | 'image' | 'video' | 'color';
  scene: string;
  animated: boolean;
  media: string;
  color: string;
  dim: number;
  blur: number;
}

export interface Shortcut {
  id: string;
  title: string;
  url: string;
  image: string; // id of a custom icon, '' uses the site's icon
  children?: Shortcut[]; // present for folders
}

export interface Widget {
  id: string;
  type: WidgetType;
  x: number;
  y: number;
  w: number;
  h: number;
  glass: boolean;
  props: Record<string, any>;
}

export interface NovaState {
  version: 1;
  theme: Theme;
  background: Background;
  widgets: Widget[];
}

export const uid = () => crypto.randomUUID().slice(0, 8);

const site = (title: string, url: string): Shortcut => ({ id: uid(), title, url, image: '' });

export const defaultState = (): NovaState => ({
  version: 1,
  theme: {
    scheme: 'auto',
    accent: '#0070f0',
    text: '',
    font: 'Segoe UI Variable Display',
    weight: 400,
    glass: { blur: 9, opacity: 0.16, saturation: 1.6, refraction: 0.85, tint: '#ffffff', radius: 28, shadow: 0.3 },
    motion: 2,
  },
  background: { kind: 'scene', scene: 'prisma', animated: false, media: '', color: '#10202e', dim: 0, blur: 0 },
  widgets: [
    { id: 'search', type: 'search', x: 6, y: 2, w: 12, h: 1, glass: true, props: {} },
    {
      id: 'shortcuts', type: 'shortcuts', x: 4, y: 4, w: 16, h: 4, glass: false,
      props: {
        title: 'Favoritos',
        size: 64,
        labels: true,
        items: [
          site('Wikipedia', 'https://es.wikipedia.org/'),
          site('YouTube', 'https://www.youtube.com/'),
          site('GitHub', 'https://github.com/'),
          site('Mapas', 'https://www.openstreetmap.org/'),
          site('Archivo', 'https://archive.org/'),
          site('RTVE Play', 'https://www.rtve.es/play/'),
          {
            id: uid(), title: 'Noticias', url: '', image: '',
            children: [
              site('BBC Mundo', 'https://www.bbc.com/mundo'),
              site('El País', 'https://elpais.com/'),
              site('RTVE', 'https://www.rtve.es/noticias/'),
            ],
          },
        ],
      },
    },
    { id: 'privacy', type: 'privacy', x: 4, y: 9, w: 16, h: 3, glass: true, props: {} },
  ],
});

export const WIDGETS: Record<WidgetType, { name: string; w: number; h: number; glass: boolean; props: () => Record<string, any> }> = {
  clock: { name: 'Reloj', w: 10, h: 3, glass: false, props: () => ({ seconds: false, hour12: false }) },
  analog: { name: 'Reloj de agujas', w: 4, h: 4, glass: true, props: () => ({}) },
  date: { name: 'Fecha', w: 8, h: 1, glass: false, props: () => ({}) },
  search: { name: 'Buscador', w: 12, h: 1, glass: true, props: () => ({}) },
  shortcuts: { name: 'Accesos directos', w: 12, h: 3, glass: true, props: () => ({ title: 'Favoritos', size: 56, labels: true, items: [] }) },
  privacy: { name: 'Privacidad', w: 10, h: 3, glass: true, props: () => ({}) },
  frequent: { name: 'Visitados con frecuencia', w: 8, h: 4, glass: true, props: () => ({}) },
  recent: { name: 'Cerradas hace poco', w: 8, h: 4, glass: true, props: () => ({}) },
  notes: { name: 'Nota', w: 5, h: 4, glass: true, props: () => ({ text: '' }) },
  tasks: { name: 'Tareas', w: 5, h: 5, glass: true, props: () => ({ items: [] }) },
  calendar: { name: 'Calendario', w: 6, h: 6, glass: true, props: () => ({}) },
  weather: { name: 'Tiempo', w: 5, h: 3, glass: true, props: () => ({ city: '', lat: 0, lon: 0 }) },
  memory: { name: 'Memoria', w: 5, h: 2, glass: true, props: () => ({}) },
  image: { name: 'Imagen', w: 5, h: 5, glass: false, props: () => ({ media: '', fit: 'cover' }) },
};

// ---- sanitising -----------------------------------------------------------

const num = (v: unknown, min: number, max: number, fallback: number) =>
  typeof v === 'number' && Number.isFinite(v) ? Math.min(max, Math.max(min, v)) : fallback;
const int = (v: unknown, min: number, max: number, fallback: number) => Math.round(num(v, min, max, fallback));
const str = (v: unknown, max: number, fallback = '') => (typeof v === 'string' ? v.slice(0, max) : fallback);
const bool = (v: unknown, fallback: boolean) => (typeof v === 'boolean' ? v : fallback);
const color = (v: unknown, fallback: string) => (typeof v === 'string' && /^#[0-9a-f]{6}$/i.test(v) ? v : fallback);
const oneOf = <T extends string>(v: unknown, options: readonly T[], fallback: T) =>
  options.includes(v as T) ? (v as T) : fallback;
const ident = (v: unknown) => (typeof v === 'string' && /^[\w-]{1,64}$/.test(v) ? v : '');
/** A font family name: no characters that could end the CSS value. */
const family = (v: unknown, fallback: string) =>
  typeof v === 'string' && /^[\p{L}\p{N} ._-]{1,80}$/u.test(v) ? v : fallback;

/** Only web addresses: a shared theme must not carry javascript: or file: links. */
export function safeUrl(v: unknown): string {
  if (typeof v !== 'string' || v.length > 2048) return '';
  try {
    const u = new URL(v);
    return u.protocol === 'https:' || u.protocol === 'http:' ? u.href : '';
  } catch {
    return '';
  }
}

function sanitizeShortcuts(list: unknown, depth = 0): Shortcut[] {
  if (!Array.isArray(list)) return [];
  const out: Shortcut[] = [];
  for (const raw of list.slice(0, 200)) {
    if (!raw || typeof raw !== 'object') continue;
    const base = { id: ident(raw.id) || uid(), title: str(raw.title, 80), image: ident(raw.image) };
    if (Array.isArray(raw.children) && depth === 0) {
      out.push({ ...base, url: '', children: sanitizeShortcuts(raw.children, 1) });
    } else {
      const url = safeUrl(raw.url);
      if (url) out.push({ ...base, url });
    }
  }
  return out;
}

function sanitizeProps(type: WidgetType, raw: any): Record<string, any> {
  const p = raw && typeof raw === 'object' ? raw : {};
  switch (type) {
    case 'clock':
      return { seconds: bool(p.seconds, false), hour12: bool(p.hour12, false) };
    case 'shortcuts':
      return { title: str(p.title, 60), size: int(p.size, 32, 96, 52), labels: bool(p.labels, true), items: sanitizeShortcuts(p.items) };
    case 'notes':
      return { text: str(p.text, 20000) };
    case 'tasks':
      return {
        items: (Array.isArray(p.items) ? p.items : []).slice(0, 200).filter((t: any) => t && typeof t === 'object')
          .map((t: any) => ({ id: ident(t.id) || uid(), text: str(t.text, 300), done: bool(t.done, false) })),
      };
    case 'weather':
      return { city: str(p.city, 80), lat: num(p.lat, -90, 90, 0), lon: num(p.lon, -180, 180, 0) };
    case 'image':
      return { media: ident(p.media), fit: oneOf(p.fit, ['cover', 'contain'] as const, 'cover') };
    default:
      return {};
  }
}

/** An address goes straight there; anything else goes to the user's search engine. */
export function toAddress(text: string): string {
  const t = text.trim();
  if (/\s/.test(t)) return '';
  if (/^https?:\/\//i.test(t)) return safeUrl(t);
  if (/^(localhost|(\d{1,3}\.){3}\d{1,3})(:\d+)?(\/.*)?$/i.test(t)) return safeUrl(`http://${t}`);
  if (/^[\p{L}\p{N}-]+(\.[\p{L}\p{N}-]+)*\.[\p{L}]{2,}(:\d+)?([/?#].*)?$/u.test(t)) return safeUrl(`https://${t}`);
  return '';
}

export function sanitize(raw: any): NovaState {
  const d = defaultState();
  if (!raw || typeof raw !== 'object') return d;
  const t = raw.theme ?? {};
  const g = t.glass ?? {};
  const b = raw.background ?? {};
  const widgets: Widget[] = [];
  const seen = new Set<string>();
  for (const w of Array.isArray(raw.widgets) ? raw.widgets.slice(0, 60) : d.widgets) {
    if (!w || !Object.hasOwn(WIDGETS, w.type)) continue;
    const type = w.type as WidgetType;
    let id = ident(w.id) || uid();
    if (seen.has(id)) id = uid();
    seen.add(id);
    const width = int(w.w, 1, COLS, WIDGETS[type].w);
    const height = int(w.h, 1, ROWS, WIDGETS[type].h);
    widgets.push({
      id, type, w: width, h: height,
      x: int(w.x, 0, COLS - width, 0),
      y: int(w.y, 0, ROWS - height, 0),
      glass: bool(w.glass, WIDGETS[type].glass),
      props: sanitizeProps(type, w.props),
    });
  }
  return {
    version: 1,
    theme: {
      scheme: oneOf(t.scheme, ['auto', 'light', 'dark'] as const, d.theme.scheme),
      accent: color(t.accent, d.theme.accent),
      text: color(t.text, ''),
      font: family(t.font, d.theme.font),
      weight: int(t.weight, 100, 900, d.theme.weight),
      glass: {
        blur: num(g.blur, 0, 60, d.theme.glass.blur),
        opacity: num(g.opacity, 0, 1, d.theme.glass.opacity),
        saturation: num(g.saturation, 0.5, 3, d.theme.glass.saturation),
        refraction: num(g.refraction, 0, 1, d.theme.glass.refraction),
        tint: color(g.tint, d.theme.glass.tint),
        radius: num(g.radius, 0, 60, d.theme.glass.radius),
        shadow: num(g.shadow, 0, 1, d.theme.glass.shadow),
      },
      motion: int(t.motion, 0, 2, d.theme.motion),
    },
    background: {
      kind: oneOf(b.kind, ['scene', 'image', 'video', 'color'] as const, d.background.kind),
      scene: ident(b.scene) || d.background.scene,
      animated: bool(b.animated, d.background.animated),
      media: ident(b.media),
      color: color(b.color, d.background.color),
      dim: num(b.dim, 0, 0.9, 0),
      blur: num(b.blur, 0, 60, 0),
    },
    widgets,
  };
}

/** Ids of every stored image or video the state refers to. */
export function mediaIds(state: NovaState): string[] {
  const ids = new Set<string>();
  if (state.background.media) ids.add(state.background.media);
  const walk = (items: Shortcut[]) => items.forEach((s) => {
    if (s.image) ids.add(s.image);
    if (s.children) walk(s.children);
  });
  for (const w of state.widgets) {
    if (w.props.media) ids.add(w.props.media);
    if (w.type === 'shortcuts') walk(w.props.items);
  }
  return [...ids];
}

export const PRESETS: { name: string; patch: (s: NovaState) => void }[] = [
  {
    name: 'Prisma',
    patch: (s) => {
      const d = defaultState();
      s.theme = { ...d.theme };
      s.background = { ...d.background };
    },
  },
  {
    name: 'Eclipse',
    patch: (s) => {
      Object.assign(s.theme, { scheme: 'auto', accent: '#ff8a4c', text: '' });
      s.theme.glass = { blur: 14, opacity: 0.16, saturation: 1.5, refraction: 0.7, tint: '#ffffff', radius: 26, shadow: 0.35 };
      Object.assign(s.background, { kind: 'scene', scene: 'eclipse', dim: 0, blur: 0 });
    },
  },
  {
    name: 'Cristal claro',
    patch: (s) => {
      Object.assign(s.theme, { scheme: 'light', accent: '#1f6feb', text: '' });
      s.theme.glass = { blur: 22, opacity: 0.38, saturation: 1.7, refraction: 0.8, tint: '#ffffff', radius: 28, shadow: 0.2 };
      Object.assign(s.background, { kind: 'scene', scene: 'orilla', dim: 0, blur: 0 });
    },
  },
  {
    name: 'Bosque',
    patch: (s) => {
      Object.assign(s.theme, { scheme: 'dark', accent: '#a8d672', text: '' });
      s.theme.glass = { blur: 18, opacity: 0.14, saturation: 1.3, refraction: 0.5, tint: '#e9ffd8', radius: 18, shadow: 0.4 };
      Object.assign(s.background, { kind: 'scene', scene: 'bosque', dim: 0, blur: 0 });
    },
  },
  {
    name: 'Grafito',
    patch: (s) => {
      Object.assign(s.theme, { scheme: 'dark', accent: '#e8e8e8', text: '' });
      s.theme.glass = { blur: 0, opacity: 0.07, saturation: 1, refraction: 0, tint: '#ffffff', radius: 10, shadow: 0 };
      Object.assign(s.background, { kind: 'color', color: '#17181a', dim: 0, blur: 0 });
    },
  },
];
