// NOVA's side of the native bar: tells it the tabs and does what it asks for.
(() => {
  const START = chrome.runtime.getURL('newtab.html#new');
  let socket, wait = 300, timer;
  const send = (o) => socket?.readyState === 1 && socket.send(JSON.stringify(o));
  const tell = () => {
    clearTimeout(timer);
    timer = setTimeout(async () => {
      const [w] = (await chrome.windows.getAll({ windowTypes: ['normal'] })).sort((a, b) => b.focused - a.focused);
      if (!w) return;
      const tabs = await chrome.tabs.query({ windowId: w.id });
      send({ tabs: tabs.slice(0, 60).map((t) => {
        const url = t.pendingUrl || t.url || '';
        const web = /^https?:/.test(url);
        return { id: t.id, active: t.active, loading: t.status === 'loading', secure: url.startsWith('https:'), title: (t.title || '').slice(0, 80),
          host: web ? new URL(url).host.replace(/^www\./, '') : '', url: web ? url.slice(0, 600) : '' };
      }) });
    }, 30);
  };
  // As in model.ts: what looks like an address is one, and the rest is searched for.
  const address = (t) => {
    if (/\s/.test(t)) return '';
    if (/^https?:\/\//i.test(t)) return t;
    if (/^(localhost|(\d{1,3}\.){3}\d{1,3})(:\d+)?(\/.*)?$/i.test(t)) return `http://${t}`;
    return /^[\p{L}\p{N}-]+(\.[\p{L}\p{N}-]+)*\.[\p{L}]{2,}(:\d+)?([/?#].*)?$/u.test(t) ? `https://${t}` : '';
  };
  // The engine skips the pages where nobody has clicked, and then says that there is none.
  const travel = (t, steps) => (steps < 0 ? chrome.tabs.goBack(t.id) : chrome.tabs.goForward(t.id)).catch(() => chrome.tabs.sendMessage(t.id, { novaTravel: steps }));
  const actions = {
    back: (t) => travel(t, -1), forward: (t) => travel(t, 1), reload: (t) => chrome.tabs.reload(t.id),
    new: (t) => chrome.tabs.create({ windowId: t.windowId, url: START }),
    menu: (t) => chrome.tabs.create({ windowId: t.windowId, url: chrome.runtime.getURL('hub.html') }),
    go: (_, m) => chrome.tabs.update(m.id, { active: true }), shut: (_, m) => chrome.tabs.remove(m.id),
    open: (t, m) => {
      const text = String(m.text).trim();
      if (!text) return;
      const url = address(text);
      return url ? chrome.tabs.update(t.id, { url }) : chrome.search.query({ text, tabId: t.id });
    },
  };
  function connect() {
    if (socket && socket.readyState < 2) return;
    socket = new WebSocket('ws://127.0.0.1:47830/nova');
    socket.onopen = () => { wait = 300; chrome.storage.session.set({ nativeBar: true }); tell(); };
    socket.onmessage = async (e) => {
      const m = JSON.parse(e.data);
      const [t] = await chrome.tabs.query({ active: true, lastFocusedWindow: true });
      if (t && Object.hasOwn(actions, m.do)) await Promise.resolve(actions[m.do](t, m)).catch(() => {});
      tell();
    };
    socket.onclose = () => { setTimeout(connect, wait); wait = Math.min(wait * 2, 5000); };
  }
  setInterval(() => send({}), 20000); // also keeps this worker awake
  for (const e of ['onUpdated', 'onActivated', 'onCreated', 'onRemoved', 'onMoved', 'onAttached', 'onDetached']) chrome.tabs[e].addListener(() => (connect(), tell()));
  chrome.windows.onFocusChanged.addListener(tell);
  connect();
})();
