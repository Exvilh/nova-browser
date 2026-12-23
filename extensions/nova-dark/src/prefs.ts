import { DEFAULT_LOOK, type Look } from './color';

export interface Prefs {
  enabled: boolean;
  /** 'always', or only while Windows uses its dark theme. */
  when: 'always' | 'system';
  look: Look;
  /** Sites where the user changed the general choice. */
  sites: Record<string, boolean>;
}

export const DEFAULT_PREFS: Prefs = { enabled: true, when: 'system', look: DEFAULT_LOOK, sites: {} };

export async function getPrefs(): Promise<Prefs> {
  const { dark } = await chrome.storage.local.get('dark');
  return { ...DEFAULT_PREFS, ...(dark as Partial<Prefs>) };
}
export const setPrefs = (p: Prefs) => chrome.storage.local.set({ dark: p });

export function siteOf(url: string): string {
  try {
    const u = new URL(url);
    return /^https?:|^file:/.test(u.protocol) ? u.hostname.replace(/^www\./, '') || 'archivos locales' : '';
  } catch {
    return '';
  }
}

export const isOn = (p: Prefs, site: string, systemDark: boolean) =>
  p.sites[site] ?? (p.enabled && (p.when === 'always' || systemDark));
