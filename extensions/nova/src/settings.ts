// Privacy and performance settings that the browser can change while it runs.

export interface Settings {
  blockThirdPartyCookies: boolean;
  webrtcProtect: boolean;
  noPreconnect: boolean;
  suspendTabs: boolean;
  suspendAfter: number; // minutes
  suspendExceptions: string[];
}

export const DEFAULTS: Settings = {
  blockThirdPartyCookies: true,
  webrtcProtect: true,
  noPreconnect: false,
  suspendTabs: true,
  suspendAfter: 45,
  suspendExceptions: [],
};

export async function getSettings(): Promise<Settings> {
  const { settings } = await chrome.storage.local.get('settings');
  return { ...DEFAULTS, ...(settings as Partial<Settings>) };
}

export async function setSettings(patch: Partial<Settings>): Promise<Settings> {
  const next = { ...(await getSettings()), ...patch };
  await chrome.storage.local.set({ settings: next, settingsAt: Date.now() });
  return next;
}

export async function applyPrivacy(s: Settings) {
  const { websites, network } = chrome.privacy;
  const p = chrome.privacy as any;
  await Promise.allSettled([
    websites.thirdPartyCookiesAllowed.set({ value: !s.blockThirdPartyCookies }),
    network.webRTCIPHandlingPolicy.set({ value: (s.webrtcProtect ? 'default_public_interface_only' : 'default') as any }),
    network.networkPredictionEnabled.set({ value: !s.noPreconnect }),
    // Advertising features have no place in NOVA, so there is no switch for them.
    p.websites.topicsEnabled?.set({ value: false }),
    p.websites.fledgeEnabled?.set({ value: false }),
    p.websites.adMeasurementEnabled?.set({ value: false }),
    websites.hyperlinkAuditingEnabled.set({ value: false }),
  ]);
}

const MINUTE = 60000;

/** Tabs that can be put to sleep now. Pure, so it can be tested. */
export function tabsToSuspend(tabs: chrome.tabs.Tab[], s: Settings, now: number, lowMemory: boolean): number[] {
  if (!s.suspendTabs) return [];
  const limit = (lowMemory ? Math.min(s.suspendAfter, 5) : s.suspendAfter) * MINUTE;
  return tabs
    .filter((t) => {
      if (t.active || t.pinned || t.audible || t.discarded || t.status === 'loading' || t.autoDiscardable === false) return false;
      if (!/^https?:/.test(t.url ?? '')) return false;
      if (now - (t.lastAccessed ?? now) < limit) return false;
      const name = new URL(t.url!).hostname;
      return !s.suspendExceptions.some((e) => name === e || name.endsWith(`.${e}`));
    })
    .map((t) => t.id!);
}

export async function suspendIdleTabs(force = false): Promise<number> {
  const s = await getSettings();
  const memory = await chrome.system.memory.getInfo();
  const low = memory.availableCapacity / memory.capacity < 0.12;
  const plan = force ? { ...s, suspendTabs: true, suspendAfter: 0 } : s;
  const ids = tabsToSuspend(await chrome.tabs.query({}), plan, Date.now(), low);
  const done = await Promise.allSettled(ids.map((id) => chrome.tabs.discard(id)));
  return done.filter((d) => d.status === 'fulfilled').length;
}
