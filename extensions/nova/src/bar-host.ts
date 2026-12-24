// The side of the floating bar that knows the tabs. Pages only get to it through
// bar.ts, and the address field needs the pass that this gives to the bar.
import type { BarState, BarTab } from './bar';
import { type HostStatus, host } from './host';

/** The engine hides its own bar from the start or not at all, so one answer lasts the session. */
let asked: Promise<boolean> | undefined;
async function isOn(): Promise<boolean> {
  const { barOn } = await chrome.storage.session.get('barOn');
  if (barOn !== undefined) return barOn as boolean;
  const { settings } = await host<HostStatus>('status');
  const on = settings.values.floatingBar === true;
  await chrome.storage.session.set({ barOn: on });
  return on;
}
async function settings() {
  // A busy computer may not answer at first: the next page asks again.
  const on = await (asked ??= isOn().catch(() => ((asked = undefined), false)));
  const { barTop } = await chrome.storage.local.get('barTop');
  return { on, top: barTop === true };
}
chrome.storage.onChanged.addListener(async (c) => {
  if (c.barTop) for (const w of await chrome.windows.getAll()) refresh(w.id);
});

const START = chrome.runtime.getURL('newtab.html#new');

const icons = new Map<string, string>();
async function icon(tab: chrome.tabs.Tab): Promise<string | undefined> {
  if (!/^https?:/.test(tab.url ?? '')) return;
  const key = new URL(tab.url!).origin + (tab.favIconUrl ?? '');
  if (!icons.has(key)) {
    if (icons.size > 200) icons.clear();
    const picture = await fetch(chrome.runtime.getURL(`/_favicon/?pageUrl=${encodeURIComponent(tab.url!)}&size=32`));
    icons.set(key, btoa(String.fromCharCode(...new Uint8Array(await picture.arrayBuffer()))));
  }
  return icons.get(key);
}

async function describe(tab: chrome.tabs.Tab): Promise<BarTab> {
  const url = tab.url || tab.pendingUrl || '';
  const web = /^https?:/.test(url);
  return {
    id: tab.id!, active: tab.active, loading: tab.status === 'loading', secure: url.startsWith('https:'),
    title: tab.title || 'Nueva pestaña', host: web ? new URL(url).host.replace(/^www\./, '') : '',
    icon: await icon(tab).catch(() => undefined),
  };
}
async function state(windowId: number): Promise<BarState> {
  const now = await settings();
  return { ...now, tabs: now.on ? await Promise.all((await chrome.tabs.query({ windowId })).map(describe)) : [] };
}

const waiting = new Map<number, ReturnType<typeof setTimeout>>();
function refresh(windowId?: number) {
  if (windowId === undefined || waiting.has(windowId)) return;
  // A page that loads changes several things at once.
  waiting.set(windowId, setTimeout(async () => {
    waiting.delete(windowId);
    // Only the tab in sight; the others ask when they are shown.
    const [tab] = await chrome.tabs.query({ windowId, active: true });
    if (tab?.id) chrome.tabs.sendMessage(tab.id, { nova: 'state', state: await state(windowId) }, { frameId: 0 }).catch(() => {});
  }, 40));
}
chrome.tabs.onUpdated.addListener((_, change, tab) => {
  if (change.title || change.status || change.url || change.favIconUrl) refresh(tab.windowId);
});
chrome.tabs.onActivated.addListener((i) => refresh(i.windowId));
chrome.tabs.onCreated.addListener(async (t) => {
  refresh(t.windowId);
  // The engine puts the keyboard in its own bar for its new tabs, which brings that bar
  // out. A tab that opens by the page's own address leaves the keyboard in the page.
  if (!(t.pendingUrl || t.url)?.startsWith('chrome://newtab') || !(await settings()).on) return;
  await chrome.tabs.create({ windowId: t.windowId, index: t.index, active: t.active, url: START });
  await chrome.tabs.remove(t.id!).catch(() => {});
});
chrome.tabs.onMoved.addListener((_, i) => refresh(i.windowId));
chrome.tabs.onRemoved.addListener((_, i) => i.isWindowClosing || refresh(i.windowId));
chrome.tabs.onAttached.addListener((_, i) => refresh(i.newWindowId));
chrome.tabs.onDetached.addListener((_, i) => refresh(i.oldWindowId));

const passKey = (tab: number) => `pass-${tab}`;
type Message = { nova?: string; pass?: string; id: number; url: string; text: string; height: number };

async function answer(m: Message, tab: chrome.tabs.Tab): Promise<unknown> {
  const id = tab.id!;
  if (m.pass === undefined) {
    const same = async () => (await chrome.tabs.get(m.id)).windowId === tab.windowId;
    switch (m.nova) {
      case 'hello': return state(tab.windowId);
      case 'new': return void chrome.tabs.create({ windowId: tab.windowId, url: START });
      case 'hub': return void chrome.tabs.create({ windowId: tab.windowId, url: chrome.runtime.getURL('hub.html') });
      case 'go': return void ((await same()) && chrome.tabs.update(m.id, { active: true }));
      case 'shut': return void ((await same()) && chrome.tabs.remove(m.id));
      case 'type': {
        const pass = crypto.randomUUID();
        await chrome.storage.session.set({ [passKey(id)]: pass });
        return pass;
      }
    }
    return;
  }
  const known = (await chrome.storage.session.get(passKey(id)))[passKey(id)];
  if (!known || known !== m.pass) return;
  const tell = (nova: string, more = {}) => chrome.tabs.sendMessage(id, { nova, ...more }, { frameId: 0 });
  switch (m.nova) {
    case 'field': return tab.url ?? '';
    case 'size': return void tell('size', { height: Math.min(400, Number(m.height) || 64) });
    case 'open': if (/^https?:/.test(m.url)) await chrome.tabs.update(id, { url: m.url }); break;
    case 'search': await chrome.search.query({ text: String(m.text), tabId: id });
  }
  await chrome.storage.session.remove(passKey(id));
  await tell('close').catch(() => {}); // the page may be gone already
}
chrome.runtime.onMessage.addListener((m: Message, sender, reply) => {
  if (!m?.nova || !sender.tab?.id) return;
  // Only the address field runs in a frame, and it needs a pass.
  if (m.pass === undefined && sender.frameId !== 0) return;
  answer(m, sender.tab).then(reply, () => reply());
  return true;
});
