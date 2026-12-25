import './bar-host';
import { host } from './host';
import { applyPrivacy, getSettings, suspendIdleTabs } from './settings';
import { syncNow } from './sync/engine';

// Private windows get their own copy of this worker; the regular one does the work.
const secondary = chrome.extension.inIncognitoContext;

async function setUp() {
  if (secondary) return;
  await applyPrivacy(await getSettings());
  await chrome.alarms.create('suspend', { periodInMinutes: 5 });
  await chrome.alarms.create('sync', { periodInMinutes: 15, delayInMinutes: 1 });
}
/**
 * The first tab opens before this extension exists; give it the start page now.
 * Chromium may stop this worker halfway, so every step can run twice and the
 * work only counts as done at the end.
 */
async function fixFirstTabs() {
  // NOVA started straight into a private window shows an error instead of its page.
  if (secondary) {
    for (const t of await chrome.tabs.query({ url: 'chrome://newtab/', status: 'complete' })) if (t.title !== 'Nueva pestaña') await chrome.tabs.reload(t.id!);
    return;
  }
  const { ready } = await chrome.storage.session.get('ready');
  if (ready) return;
  // On a busy computer this can run before the window exists.
  let tabs: chrome.tabs.Tab[] = [];
  for (let i = 0; i < 100; i++) {
    tabs = await chrome.tabs.query({});
    if (tabs.length && tabs.every((t) => t.url)) break;
    await new Promise((r) => setTimeout(r, 50));
  }
  const isStart = (t: chrome.tabs.Tab) => t.url?.startsWith('chrome://newtab') || t.pendingUrl?.startsWith('chrome://newtab');
  const blank = tabs.find((t) => t.url === 'about:blank' && t.index === 0);
  if (blank) {
    // Pages that started the browser were held back until now.
    // A busy computer may not answer in time at first; giving up would lose them.
    let opening = 0;
    for (let i = 0; i < 10; i++) {
      try {
        ({ opening } = await host<{ opening: number }>('ready'));
        break;
      } catch {
        await new Promise((r) => setTimeout(r, 300));
      }
    }
    let count = tabs.length;
    for (let i = 0; opening && count < 2 && i < 300; i++) {
      await new Promise((r) => setTimeout(r, 50));
      count = (await chrome.tabs.query({})).length;
    }
    if (count < 2) await chrome.tabs.create({ windowId: blank.windowId, url: 'chrome://newtab/' });
    await chrome.tabs.remove(blank.id!);
  } else {
    for (const t of tabs.filter(isStart)) await chrome.tabs.reload(t.id!);
  }
  await chrome.storage.session.set({ ready: true });
}
fixFirstTabs();

chrome.runtime.onInstalled.addListener(setUp);
chrome.runtime.onStartup.addListener(setUp);

chrome.alarms.onAlarm.addListener(async ({ name }) => {
  if (name === 'suspend') await suspendIdleTabs();
  if (name === 'sync' || name === 'sync-soon') await syncNow();
});

chrome.action.onClicked.addListener(() => chrome.tabs.create({ url: chrome.runtime.getURL('hub.html') }));

// Bookmark changes also go out soon; applying a sync triggers one more, which finds nothing to do.
for (const event of [chrome.bookmarks.onCreated, chrome.bookmarks.onRemoved, chrome.bookmarks.onChanged, chrome.bookmarks.onMoved] as chrome.events.Event<() => void>[]) {
  event.addListener(() => {
    if (!secondary) chrome.alarms.get('sync-soon').then((a) => (a ? undefined : chrome.alarms.create('sync-soon', { delayInMinutes: 0.5 })));
  });
}

chrome.storage.onChanged.addListener(async (changes, area) => {
  if (area !== 'local' || secondary) return;
  if (changes.settings) await applyPrivacy(await getSettings());
  // One upload after the user stops editing, not one per change.
  if (changes['nova.changedAt'] || changes.settingsAt) await chrome.alarms.create('sync-soon', { delayInMinutes: 0.5 });
});
