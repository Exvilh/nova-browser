// The floating bar: glass over the page, with the tabs and the address in one row.
//
// It lives in a closed shadow tree, which the page cannot read. What is typed goes
// in a frame of NOVA (field.html), because pages do see the keys pressed in them.
import css from './bar.css';
import { glass, keepFiltersIn } from './glass';

export interface BarTab { id: number; title: string; host: string; secure: boolean; active: boolean; loading: boolean; icon?: string }
export interface BarState { on: boolean; top: boolean; tabs: BarTab[] }

const ICONS: Record<string, string> = {
  back: 'M14.5 5 8 12l6.5 7', forward: 'M9.5 5 16 12l-6.5 7', plus: 'M12 5v14M5 12h14', x: 'M6 6l12 12M18 6 6 18',
  reload: 'M19 12a7 7 0 1 1-2.2-5.1M19 4v4h-4', nova: 'M5 7h14M5 12h14M5 17h14', lock: 'M7 11V8a5 5 0 0 1 10 0v3M6 11h12v9H6z',
};
const SVG = 'http://www.w3.org/2000/svg';
function icon(name: string) {
  const svg = document.createElementNS(SVG, 'svg');
  svg.setAttribute('viewBox', '0 0 24 24');
  svg.appendChild(document.createElementNS(SVG, 'path')).setAttribute('d', ICONS[name]);
  return svg;
}
function el<K extends keyof HTMLElementTagNameMap>(tag: K, className = '', ...children: (Node | string)[]) {
  const node = document.createElement(tag);
  node.className = className;
  node.append(...children);
  return node;
}
const send = (nova: string, more: object = {}) => chrome.runtime.sendMessage({ nova, ...more }).catch(() => undefined);
function button(name: string, label: string, act: () => void, className = '') {
  const b = el('button', className, icon(name));
  b.ariaLabel = b.title = label;
  b.addEventListener('click', (e) => {
    e.stopPropagation();
    if (e.isTrusted) act();
  });
  return b;
}

const GLASS = { glass: { blur: 7, saturation: 1.7, refraction: 0.75 } } as Parameters<typeof glass>[1];

function create() {
  const host = el('nova-bar' as 'div');
  host.popover = 'manual';
  host.style.cssText = 'all:initial;position:fixed;inset:0;width:auto;height:auto;margin:0;padding:0;border:0;background:none;overflow:visible;pointer-events:none';
  const root = host.attachShadow({ mode: 'closed' });
  const sheet = new CSSStyleSheet();
  sheet.replaceSync(css);
  root.adoptedStyleSheets = [sheet];
  keepFiltersIn(root);

  const back = button('back', 'Atrás', () => history.back());
  const forward = button('forward', 'Adelante', () => history.forward());
  const tabs = el('div', 'slab tabs');
  const bar = el('div', 'bar',
    el('div', 'slab side', back, forward), tabs,
    el('div', 'slab side', button('plus', 'Nueva pestaña', () => send('new')), button('nova', 'Centro de NOVA', () => send('hub'))));
  root.append(bar);
  for (const s of bar.querySelectorAll<HTMLElement>('.slab')) glass(s, GLASS);

  let panel: HTMLElement | undefined;
  let frame: HTMLIFrameElement | undefined;
  const close = () => {
    panel?.remove();
    frame?.remove();
    panel = undefined;
    bar.classList.remove('typing');
  };
  async function type() {
    if (panel) return;
    const pass = await send('type');
    if (!pass) return;
    // Next to the glass and not in it: another process draws it, and it would be blurred.
    frame = el('iframe', 'panel');
    frame.src = `${chrome.runtime.getURL('field.html')}#${pass}${bar.classList.contains('dark') ? 'd' : 'l'}`;
    panel = el('div', 'slab panel');
    bar.append(panel, frame);
    bar.classList.add('typing');
    glass(panel, { glass: { ...GLASS.glass, blur: 22 } } as typeof GLASS);
    frame.addEventListener('load', () => frame?.focus());
  }
  chrome.runtime.onMessage.addListener((m) => {
    if (m.pass) return; // from the field to the worker; NOVA's own pages hear it too
    if (m.nova === 'state') draw(m.state);
    if (m.nova === 'size') for (const p of [panel, frame]) if (p) p.style.height = `${m.height}px`;
    if (m.nova === 'close') close();
  });
  addEventListener('pointerdown', (e) => {
    if (panel && e.target !== host) close();
  }, true);

  function draw(state: BarState) {
    bar.classList.toggle('top', state.top);
    bar.classList.toggle('bottom', !state.top);
    tabs.replaceChildren(...state.tabs.map((t) => {
      const picture = el('canvas');
      picture.width = picture.height = 32;
      if (t.icon) paint(picture, t.icon);
      const row = el('div', `tab${t.active ? ' on' : ''}${t.loading ? ' load' : ''}`);
      row.title = t.title;
      const x = button('x', 'Cerrar pestaña', () => send('shut', { id: t.id }), 'x');
      if (t.active) {
        const lock = icon('lock');
        lock.classList.add('lock');
        row.append(x, ...(t.secure ? [lock] : []), el('span', '', t.host || t.title), button('reload', 'Volver a cargar', () => location.reload()));
      } else row.append(...(t.icon ? [picture] : []), el('span', '', t.title), x);
      row.addEventListener('click', (e) => {
        if (!e.isTrusted) return;
        if (!t.active) send('go', { id: t.id });
        else if (bar.classList.contains('small')) bar.classList.remove('small');
        else type();
      });
      return row;
    }));
  }

  // Dark or light glass, by what is under it.
  const tone = () => {
    const own = document.documentElement.dataset.scheme;
    if (location.protocol === 'chrome-extension:' && own) return void bar.classList.toggle('dark', own === 'dark');
    let node: Element | null = document.elementFromPoint(innerWidth / 2, bar.classList.contains('top') ? 70 : innerHeight - 70);
    let dark = matchMedia('(prefers-color-scheme: dark)').matches && getComputedStyle(document.documentElement).colorScheme.includes('dark');
    for (; node; node = node.parentElement) {
      const [r, g, b, a = 1] = (getComputedStyle(node).backgroundColor.match(/[\d.]+/g) ?? []).map(Number);
      if (r !== undefined && a > 0.5) {
        dark = 0.299 * r + 0.587 * g + 0.114 * b < 128;
        break;
      }
    }
    bar.classList.toggle('dark', dark);
  };
  let last = 0;
  let timer = 0;
  addEventListener('scroll', (e) => {
    // Many sites scroll a box of their own, not the page.
    const box = e.target instanceof Element ? e.target : document.documentElement;
    if (box.clientHeight < innerHeight * 0.6) return;
    const y = box.scrollTop;
    if (Math.abs(y - last) > 24) {
      if (!panel) bar.classList.toggle('small', y > last && y > 80);
      last = y;
    }
    clearTimeout(timer);
    timer = window.setTimeout(tone, 120);
  }, { passive: true, capture: true });
  bar.addEventListener('pointerenter', () => bar.classList.remove('small'), true);
  document.addEventListener('fullscreenchange', () => (bar.hidden = !!document.fullscreenElement));

  const place = () => {
    document.documentElement.append(host);
    host.showPopover();
    tone();
  };
  if (location.protocol === 'chrome-extension:') {
    document.documentElement.classList.add('floating');
    new MutationObserver(tone).observe(document.documentElement, { attributeFilter: ['data-scheme'] });
  }
  document.readyState === 'loading' ? document.addEventListener('DOMContentLoaded', place) : place();
  return draw;
}

async function paint(canvas: HTMLCanvasElement, data: string) {
  // Drawn, not linked: the page's own rules can forbid pictures.
  const bytes = Uint8Array.from(atob(data), (c) => c.charCodeAt(0));
  const image = await createImageBitmap(new Blob([bytes]));
  canvas.getContext('2d')!.drawImage(image, 0, 0, 32, 32);
}

if (self === top && document.documentElement instanceof HTMLElement) {
  send('hello').then((state?: BarState) => state?.on && create()(state));
}
