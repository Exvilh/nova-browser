// The address field of the floating bar. It is a page of NOVA inside the site's, so
// that the site sees neither the keys nor the suggestions.
import { toAddress } from './model';

const pass = location.hash.slice(1, -1);
document.body.classList.toggle('dark', location.hash.endsWith('d'));
const send = (nova: string, more: object = {}) => chrome.runtime.sendMessage({ nova, pass, ...more });
const input = document.querySelector('input')!;
const list = document.querySelector('ul')!;
type Row = { title: string; url: string };
let rows: Row[] = [];
let at = -1;

const show = () => {
  list.replaceChildren(...rows.map((r, i) => {
    const li = document.createElement('li');
    li.className = i === at ? 'on' : '';
    const img = document.createElement('img');
    img.src = `/_favicon/?pageUrl=${encodeURIComponent(r.url)}&size=32`;
    const b = document.createElement('b');
    b.textContent = r.title || r.url;
    const small = document.createElement('small');
    small.textContent = r.url.replace(/^https?:\/\/(www\.)?/, '').replace(/\/$/, '');
    li.append(img, b, small);
    li.addEventListener('mousedown', (e) => (e.preventDefault(), go(r.url)));
    return li;
  }));
  send('size', { height: 64 + (rows.length ? rows.length * 44 + 10 : 0) });
};
const go = (url: string) => send('open', { url });

async function suggest() {
  const text = input.value.trim();
  const found = text ? await chrome.history.search({ text, maxResults: 40, startTime: 0 }) : [];
  if (text !== input.value.trim()) return;
  rows = found.filter((h) => /^https?:/.test(h.url ?? '')).sort((a, b) => (b.visitCount ?? 0) - (a.visitCount ?? 0)).slice(0, 5).map((h) => ({ title: h.title ?? '', url: h.url! }));
  at = -1;
  show();
}

send('field').then((url?: string) => {
  // Without a pass from the bar, this page was put here by someone else.
  if (url === undefined) return void document.body.remove();
  input.value = /^https?:/.test(url) ? url : '';
  input.focus();
  input.select();
});
input.addEventListener('input', suggest);
input.addEventListener('keydown', (e) => {
  if (e.key === 'Escape') send('close');
  if ((e.key === 'ArrowDown' || e.key === 'ArrowUp') && rows.length) {
    e.preventDefault();
    at = (at + (e.key === 'ArrowDown' ? 1 : -1) + rows.length) % rows.length;
    show();
  }
});
document.querySelector('form')!.addEventListener('submit', (e) => {
  e.preventDefault();
  const text = input.value.trim();
  if (at >= 0) go(rows[at].url);
  else if (text) toAddress(text) ? go(toAddress(text)!) : send('search', { text });
});
