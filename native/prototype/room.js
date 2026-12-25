// The bar floats over the page, so the page starts below it, and what a site pins to the
// top (its own bar) is pinned a little lower.
if (window === top && /^https?:|^file:/.test(location.protocol)) {
  const ROOM = 60;
  const style = document.createElement('style');
  style.textContent = `html { margin-top: ${ROOM}px !important; scroll-padding-top: ${ROOM}px } @media print { html { margin-top: 0 !important } }`;
  (document.head ?? document.documentElement).append(style);
  const done = new WeakSet();
  const lower = () => {
    if (document.fullscreenElement) return;
    for (const x of [0.03, 0.25, 0.5, 0.75, 0.97]) for (const y of [3, 25, 50]) for (let e of document.elementsFromPoint(innerWidth * x, y)) {
      for (; e && e !== document.documentElement; e = e.parentElement) {
        if (done.has(e)) break;
        const s = getComputedStyle(e);
        if (s.position !== 'fixed' && s.position !== 'sticky') continue;
        const top = parseFloat(s.top), box = e.getBoundingClientRect();
        // What fills the window (a cover, a dialog) stays as it is.
        if (!(top < ROOM) || box.height > innerHeight * 0.6) continue;
        done.add(e);
        e.style.setProperty('top', `${top + ROOM}px`, 'important');
      }
    }
  };
  chrome.runtime.onMessage.addListener((m) => void (m?.novaTravel && history.go(m.novaTravel < 0 ? -1 : 1)));
  let later;
  const soon = () => (clearTimeout(later), (later = setTimeout(lower, 120)));
  addEventListener('DOMContentLoaded', lower);
  addEventListener('load', soon);
  addEventListener('scroll', soon, { passive: true });
  new MutationObserver(soon).observe(document.documentElement, { childList: true, subtree: true });
}
