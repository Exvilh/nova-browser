import { type Look, convert, lightness, parse } from './color';
import { LEGACY, convertDeclarations, convertRules } from './css';
import { type Prefs, getPrefs, isOn, siteOf } from './prefs';

const ATTRIBUTE = 'data-nova-dark';
const INLINE = '[style*="color"],[style*="background"],[style*="border"],[style*="fill"],[style*="stroke"],[style*="--"],[bgcolor],font[color],body[text]';

const systemDark = matchMedia('(prefers-color-scheme: dark)');
let look: Look;
let active = false;
let observer: MutationObserver | undefined;
let base: CSSStyleSheet | undefined;
let queued = 0;

/** Our sheet per page sheet, so that only what changed is worked out again. */
const converted = new Map<CSSStyleSheet, { rules: number; css: string }>();
const inlineRules = new Map<string, string>();
const roots = new Set<Document | ShadowRoot>();
const output = new WeakMap<Document | ShadowRoot, CSSStyleSheet>();
const remote = new Map<string, Promise<CSSStyleSheet | null>>();

const baseCss = () => {
  const bg = convert([255, 255, 255, 1], 'bg', look);
  const fg = convert([0, 0, 0, 1], 'fg', look);
  const line = convert([118, 118, 118, 1], 'line', look);
  const field = convert([232, 232, 232, 1], 'bg', look);
  const link = convert([0, 0, 238, 1], 'fg', look);
  return `html{color-scheme:dark;background-color:${bg};color:${fg}}
    :where(input,textarea,select,button,dialog){background-color:${field};color:${fg};border-color:${line}}
    :where(a:any-link){color:${link}} ::placeholder{color:color-mix(in srgb,${fg} 60%,transparent)}
    img[${PAPER}]{background-color:#dcdcdc!important}
    :where(mark){background-color:${convert([255, 255, 0, 1], 'bg', look)};color:${fg}}`;
};

function publish(root: Document | ShadowRoot, sheet: CSSStyleSheet) {
  if (!root.adoptedStyleSheets.includes(sheet)) root.adoptedStyleSheets = [...root.adoptedStyleSheets, sheet];
}
const withdraw = (root: Document | ShadowRoot, sheet?: CSSStyleSheet) => {
  if (sheet) root.adoptedStyleSheets = root.adoptedStyleSheets.filter((s) => s !== sheet);
};

/** Sheets from other origins cannot be read by the page; the extension fetches them itself. */
function fetchSheet(url: string): Promise<CSSStyleSheet | null> {
  let sheet = remote.get(url);
  if (!sheet) {
    sheet = chrome.runtime.sendMessage({ type: 'css', url }).then(async (text: string | null) => {
      if (!text) return null;
      const s = new CSSStyleSheet({ baseURL: url } as CSSStyleSheetInit);
      await s.replace(text.replace(/@import[^;]+;/g, ''));
      return s;
    }).catch(() => null);
    remote.set(url, sheet);
    sheet.then((s) => s && schedule());
  }
  return sheet;
}
const fetched = new Map<string, CSSStyleSheet>();

function convertSheet(sheet: CSSStyleSheet): string {
  if (sheet.disabled) return '';
  let rules: CSSRuleList;
  let source = sheet;
  try {
    rules = sheet.cssRules;
  } catch {
    const url = sheet.href;
    if (!url || !/^https?:/.test(url)) return '';
    const copy = fetched.get(url);
    if (!copy) {
      fetchSheet(url).then((s) => s && fetched.set(url, s));
      return '';
    }
    source = copy;
    rules = copy.cssRules;
  }
  const known = converted.get(source);
  if (known && known.rules === rules.length) return known.css;
  let css = convertRules(rules, look, convertSheet);
  const media = sheet.media.mediaText;
  if (css && media) css = `@media ${media}{${css}}`;
  converted.set(source, { rules: rules.length, css });
  return css;
}

function convertInline(root: Document | ShadowRoot): string {
  let css = '';
  const used = new Set<string>();
  for (const el of root.querySelectorAll<HTMLElement>(INLINE)) {
    let declarations = el.style ? convertDeclarations(el.style, look) : '';
    for (const [attribute, property, role] of LEGACY) {
      const c = el.hasAttribute(attribute) && !el.style?.getPropertyValue(property) && parse(el.getAttribute(attribute)!);
      if (c) declarations += `${property}:${convert(c, role, look)};`;
    }
    if (!declarations) {
      el.removeAttribute(ATTRIBUTE);
      continue;
    }
    // Same declarations, same rule: long lists do not make long style sheets.
    let id = inlineRules.get(declarations);
    if (!id) inlineRules.set(declarations, (id = inlineRules.size.toString(36)));
    if (el.getAttribute(ATTRIBUTE) !== id) el.setAttribute(ATTRIBUTE, id);
    if (!used.has(id)) {
      used.add(id);
      css += `[${ATTRIBUTE}="${id}"]{${declarations.replace(/( !important)?;/g, ' !important;')}}`;
    }
  }
  return css;
}

function findShadowRoots(root: Document | ShadowRoot) {
  const walker = document.createTreeWalker(root, NodeFilter.SHOW_ELEMENT);
  for (let n = walker.nextNode() as Element | null; n; n = walker.nextNode() as Element | null) {
    // The call that also sees closed roots throws for SVG and MathML elements.
    const shadow: ShadowRoot | null = n instanceof HTMLElement ? (chrome as any).dom.openOrClosedShadowRoot(n) : n.shadowRoot;
    if (shadow && !roots.has(shadow)) {
      roots.add(shadow);
      observer?.observe(shadow, OBSERVE);
      findShadowRoots(shadow);
    }
  }
}

const OBSERVE: MutationObserverInit = { childList: true, subtree: true, attributes: true, attributeFilter: ['style', 'bgcolor', 'media', 'disabled', 'href'] };

function update() {
  queued = 0;
  if (!active) return;
  findShadowRoots(document);
  for (const root of roots) {
    if (root instanceof ShadowRoot && !root.host.isConnected) {
      roots.delete(root);
      continue;
    }
    let sheet = output.get(root);
    if (!sheet) output.set(root, (sheet = new CSSStyleSheet()));
    let css = '';
    for (const s of [...root.styleSheets, ...root.adoptedStyleSheets]) {
      if (s !== sheet && s !== base) css += convertSheet(s);
    }
    css += convertInline(root);
    if ((sheet as any).novaText !== css) {
      (sheet as any).novaText = css;
      sheet.replaceSync(css);
    }
    publish(root, sheet);
  }
  for (const img of document.images) backPicture(img);
  observer?.takeRecords();
}

/** Diagrams with a transparent background are drawn for white paper: give them a
 *  sheet of it. Behind an opaque picture it cannot be seen. */
const PAPER = 'data-nova-paper';
function backPicture(img: HTMLImageElement) {
  if (img.hasAttribute(PAPER) || !img.complete) return;
  if (!/\.(svg|png|gif|webp)\b/i.test(img.currentSrc) || img.clientWidth < 100 || img.clientHeight < 60) return;
  img.setAttribute(PAPER, '');
}

/** Batches bursts of changes; waits longer once the page is up. */
function schedule() {
  if (queued || !active) return;
  queued = window.setTimeout(update, document.readyState === 'loading' ? 0 : 60);
}

/** Pages that bring their own dark design are left alone. */
function alreadyDark(): boolean {
  const colour = (el: Element | null) => {
    const c = el && parse(getComputedStyle(el).backgroundColor);
    return c && c[3] > 0.5 ? lightness(c) : null;
  };
  const l = colour(document.body) ?? colour(document.documentElement);
  if (l !== null) return l < 0.45;
  // No background of its own: light text means that the page expects a dark one.
  const scheme = getComputedStyle(document.documentElement).colorScheme;
  if (/^(only )?dark$|dark light|light dark/.test(scheme) && systemDark.matches) return true;
  const text = document.body && parse(getComputedStyle(document.body).color);
  return !!text && lightness(text) > 0.75;
}

function enable() {
  if (active) return;
  active = true;
  base = new CSSStyleSheet();
  base.replaceSync(baseCss());
  roots.add(document);
  observer = new MutationObserver(schedule);
  observer.observe(document, OBSERVE);
  document.addEventListener('load', schedule, true); // late style sheets
  publish(document, base);
  update();
}

function disable() {
  if (!active) return;
  active = false;
  observer?.disconnect();
  observer = undefined;
  clearTimeout(queued);
  queued = 0;
  document.removeEventListener('load', schedule, true);
  for (const root of roots) {
    withdraw(root, output.get(root));
    for (const el of root.querySelectorAll(`[${ATTRIBUTE}],[${PAPER}]`)) {
      el.removeAttribute(ATTRIBUTE);
      el.removeAttribute(PAPER);
    }
  }
  withdraw(document, base);
  roots.clear();
  converted.clear();
  inlineRules.clear();
}

/** Judges the page without our styles on it. */
function judge() {
  disable();
  if (!alreadyDark()) enable();
}

let site = '';
async function start(prefs: Prefs) {
  look = prefs.look;
  const on = isOn(prefs, site, systemDark.matches);
  if (!on) return disable();
  if (document.readyState === 'loading') {
    // Cover the light flash first and decide once the page's styles are in.
    disable();
    enable();
    document.addEventListener('DOMContentLoaded', () => active && judge(), { once: true });
    addEventListener('load', () => active && judge(), { once: true });
  } else {
    judge();
  }
}

async function main() {
  // Frames follow the page they are in.
  const top = window === window.top ? location.href : (location.ancestorOrigins?.[location.ancestorOrigins.length - 1] ?? location.href);
  site = siteOf(top);
  if (!site || !(document.documentElement instanceof HTMLHtmlElement)) return;
  await start(await getPrefs());
  systemDark.addEventListener('change', async () => start(await getPrefs()));
  chrome.storage.onChanged.addListener(async (changes, area) => {
    if (area === 'local' && changes.dark) await start(await getPrefs());
  });
}
main();
