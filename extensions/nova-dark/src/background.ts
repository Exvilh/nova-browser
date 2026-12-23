import { getPrefs, isOn, setPrefs, siteOf } from './prefs';

const MAX = 3 * 1024 * 1024;

/** Reads a style sheet the page already uses, without cookies, and only if it is CSS. */
async function fetchCss(url: string): Promise<string | null> {
  if (!/^https?:/.test(url)) return null;
  const r = await fetch(url, { credentials: 'omit', cache: 'force-cache', referrerPolicy: 'no-referrer' });
  if (!r.ok || !/^text\/css\b/i.test(r.headers.get('content-type') ?? '')) return null;
  if (Number(r.headers.get('content-length') ?? 0) > MAX) return null;
  const text = await r.text();
  return text.length > MAX ? null : text;
}

/** A public page must not use us to look at the local network. */
const isPrivateHost = (h: string) =>
  h === 'localhost' || h.endsWith('.localhost') || h.endsWith('.local') || !h.includes('.') ||
  /^(127|10|0)\.|^192\.168\.|^169\.254\.|^172\.(1[6-9]|2\d|3[01])\.|^\[/.test(h);

chrome.runtime.onMessage.addListener((message, sender, reply) => {
  if (sender.id !== chrome.runtime.id || message?.type !== 'css' || typeof message.url !== 'string') return;
  let allowed = false;
  try {
    const target = new URL(message.url).hostname;
    allowed = !isPrivateHost(target) || target === new URL(sender.url ?? '').hostname;
  } catch { /* not an address */ }
  if (!allowed) return reply(null);
  fetchCss(message.url).then(reply, () => reply(null));
  return true;
});

chrome.commands.onCommand.addListener(async (command, tab) => {
  if (command !== 'toggle-site' || !tab?.url) return;
  const site = siteOf(tab.url);
  if (!site) return;
  const prefs = await getPrefs();
  // The worker cannot see the system theme; a first press on a 'system' site turns it off.
  await setPrefs({ ...prefs, sites: { ...prefs.sites, [site]: !isOn(prefs, site, true) } });
});
