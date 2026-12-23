// Turns the colour declarations of a page into dark ones.
//
// Custom properties are the hard part: `--x: #fff` may be used as a background in
// one place and as text in another. Each one therefore gets a version per role
// (`--x--nd-bg`, `--x--nd-fg`, `--x--nd-line`), and each use picks its own.
import { type Look, type Role, convert, parse } from './color';

const ROLES: Record<string, Role> = {
  'color': 'fg', 'caret-color': 'fg', '-webkit-text-fill-color': 'fg', 'text-decoration-color': 'fg', 'fill': 'fg', 'stroke': 'fg',
  'background-color': 'bg', 'background-image': 'bg',
  'border-top-color': 'line', 'border-right-color': 'line', 'border-bottom-color': 'line', 'border-left-color': 'line',
  'outline-color': 'line', 'column-rule-color': 'line', 'box-shadow': 'line',
};
/** Shorthands whose parts cannot be read separately when they hold a var(). */
const SHORTHANDS: Record<string, [string, Role]> = {
  'background': ['background', 'bg'], 'border': ['border', 'line'], 'outline': ['outline', 'line'],
  'border-color': ['border-color', 'line'], 'border-top': ['border-top', 'line'], 'border-right': ['border-right', 'line'],
  'border-bottom': ['border-bottom', 'line'], 'border-left': ['border-left', 'line'],
};

const COLOR = /#[0-9a-f]{3,8}\b|\b(?:rgb|hsl)a?\([^()]*\)|(?<![\w-])[a-z]{3,20}(?![\w(-])/gi;
const suffix = (role: Role) => `--nd-${role}`;

/** Finds the end of the bracket that opens at `start`. */
function closing(text: string, start: number): number {
  let depth = 0;
  for (let i = start; i < text.length; i++) {
    if (text[i] === '(') depth++;
    else if (text[i] === ')' && --depth === 0) return i;
  }
  return -1;
}

/** Rewrites every colour and var() in a value. Returns null if nothing changes. */
export function rewrite(value: string, role: Role, look: Look): string | null {
  let out = '';
  let changed = false;
  let rest = value;
  const plain = (text: string) => {
    // url(...) and quoted text are not colours.
    out += text.replace(/url\([^)]*\)|"[^"]*"|'[^']*'|[^"']+?(?=url\(|["']|$)/gi, (piece) => {
      if (/^(url\(|["'])/i.test(piece)) return piece;
      return piece.replace(COLOR, (token) => {
        const c = parse(token);
        if (!c || c[3] === 0) return token;
        changed = true;
        return convert(c, role, look);
      });
    });
  };
  for (;;) {
    const at = rest.search(/\bvar\(/);
    if (at < 0) break;
    const open = at + 3;
    const end = closing(rest, open);
    if (end < 0) return null;
    plain(rest.slice(0, at));
    const inner = rest.slice(open + 1, end);
    const comma = inner.indexOf(',');
    const name = (comma < 0 ? inner : inner.slice(0, comma)).trim();
    const fallback = comma < 0 ? null : inner.slice(comma + 1);
    const original = `var(${name}${fallback === null ? '' : `,${fallback}`})`;
    const converted = fallback === null ? null : rewrite(fallback, role, look);
    // The page may set a variable from script; then the original is the best we have.
    out += `var(${name}${suffix(role)}, ${converted === null ? original : `var(${name}, ${converted})`})`;
    changed = true;
    rest = rest.slice(end + 1);
  }
  plain(rest);
  return changed ? out : null;
}

const looksLikeColor = (v: string) => /var\(|#[0-9a-f]{3,8}\b|\b(rgb|hsl)a?\(/i.test(v) || parse(v) !== null;

export function convertDeclarations(style: CSSStyleDeclaration, look: Look): string {
  let css = '';
  const add = (property: string, value: string | null, important: boolean) => {
    if (value) css += `${property}:${value}${important ? ' !important' : ''};`;
  };
  for (let i = 0; i < style.length; i++) {
    const property = style[i];
    if (property.startsWith('--')) {
      if (property.includes('--nd-')) continue;
      const value = style.getPropertyValue(property);
      if (!looksLikeColor(value.trim())) continue;
      for (const role of ['bg', 'fg', 'line'] as const) add(property + suffix(role), rewrite(value, role, look), false);
      continue;
    }
    if (!Object.hasOwn(ROLES, property)) continue;
    const value = style.getPropertyValue(property);
    if (value) add(property, rewrite(value, ROLES[property], look), style.getPropertyPriority(property) === 'important');
  }
  for (const [property, [target, role]] of Object.entries(SHORTHANDS)) {
    const value = style.getPropertyValue(property);
    if (value.includes('var(')) add(target, rewrite(value, role, look), style.getPropertyPriority(property) === 'important');
  }
  return css;
}

/** Dark version of a list of rules, keeping media queries, layers and nesting. */
export function convertRules(rules: CSSRuleList, look: Look, onImport?: (sheet: CSSStyleSheet) => string): string {
  let css = '';
  for (const rule of rules) {
    if (rule instanceof CSSStyleRule) {
      const own = convertDeclarations(rule.style, look);
      const nested = rule.cssRules?.length ? convertRules(rule.cssRules, look) : '';
      if (own || nested) css += `${rule.selectorText}{${own}${nested}}`;
    } else if (rule instanceof CSSMediaRule) {
      // Rules for print must not change; a page's own dark rules are already right.
      if (/\bprint\b/.test(rule.media.mediaText) && !/screen/.test(rule.media.mediaText)) continue;
      const inner = convertRules(rule.cssRules, look);
      if (inner) css += `@media ${rule.media.mediaText}{${inner}}`;
    } else if (rule instanceof CSSImportRule) {
      if (rule.styleSheet && onImport) css += onImport(rule.styleSheet);
    } else if (rule instanceof CSSKeyframesRule) {
      // Animated colours would flash the light theme.
      let frames = '';
      let any = false;
      for (const f of rule.cssRules as unknown as CSSKeyframeRule[]) {
        const own = convertDeclarations(f.style, look);
        any ||= own !== '';
        frames += `${f.keyText}{${f.style.cssText}${own}}`;
      }
      if (any) css += `@keyframes ${rule.name}{${frames}}`;
    } else if ('cssRules' in rule) {
      const inner = convertRules((rule as CSSGroupingRule).cssRules, look);
      const head = rule.cssText.slice(0, rule.cssText.indexOf('{'));
      if (inner && head) css += `${head}{${inner}}`;
    } else if ('style' in rule && !('selectorText' in rule) && rule.cssText.trim()[0] !== '@') {
      css += convertDeclarations((rule as any).style, look); // declarations after a nested rule
    }
  }
  return css;
}

/** Attributes from before CSS that still colour many pages. */
export const LEGACY: [string, string, Role][] = [['bgcolor', 'background-color', 'bg'], ['color', 'color', 'fg'], ['text', 'color', 'fg']];
