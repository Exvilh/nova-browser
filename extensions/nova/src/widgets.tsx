import type { ComponentChildren } from 'preact';
import { useEffect, useRef, useState } from 'preact/hooks';
import { type HostStatus, host } from './host';
import { type Shortcut, type Widget, safeUrl, uid } from './model';
import { getSettings } from './settings';
import { mediaUrl } from './store';

export interface WidgetProps {
  widget: Widget;
  editing: boolean;
  update: (props: Record<string, any>) => void;
}

/** Re-renders on the minute or the second, and not while the tab is hidden. */
function useNow(seconds: boolean) {
  const [now, setNow] = useState(() => new Date());
  useEffect(() => {
    let timer = 0;
    const step = seconds ? 1000 : 60000;
    const arm = () => {
      clearTimeout(timer);
      if (document.hidden) return;
      setNow(new Date());
      timer = window.setTimeout(arm, step - (Date.now() % step) + 5);
    };
    arm();
    document.addEventListener('visibilitychange', arm);
    return () => {
      clearTimeout(timer);
      document.removeEventListener('visibilitychange', arm);
    };
  }, [seconds]);
  return now;
}

export function useMedia(id: string) {
  const [url, setUrl] = useState('');
  useEffect(() => {
    let live = true;
    setUrl('');
    if (id) mediaUrl(id).then((u) => live && setUrl(u));
    return () => void (live = false);
  }, [id]);
  return url;
}

function Clock({ widget }: WidgetProps) {
  const { seconds, hour12 } = widget.props;
  const now = useNow(seconds);
  const text = now.toLocaleTimeString('es', { hour: hour12 ? 'numeric' : '2-digit', minute: '2-digit', second: seconds ? '2-digit' : undefined, hour12 });
  const chars = Math.max(text.length, 5);
  return (
    <time class="clock" style={{ fontSize: `min(92cqh, ${Math.round(172 / chars)}cqw)` }}>{text}</time>
  );
}

function Analog(_: WidgetProps) {
  const now = useNow(false);
  const minutes = now.getMinutes();
  const hours = (now.getHours() % 12) + minutes / 60;
  return (
    <svg class="analog" viewBox="-50 -50 100 100" role="img" aria-label={now.toLocaleTimeString('es')}>
      {Array.from({ length: 12 }, (_, i) => (
        <line key={i} y1="-45" y2={i % 3 ? -41 : -37} transform={`rotate(${i * 30})`} class="tick" />
      ))}
      <line y1="5" y2="-25" transform={`rotate(${hours * 30})`} class="hand hour" />
      <line y1="6" y2="-38" transform={`rotate(${minutes * 6})`} class="hand" />
      <circle r="2.600" class="pin" />
    </svg>
  );
}

function DateLine(_: WidgetProps) {
  const now = useNow(false);
  const text = now.toLocaleDateString('es', { weekday: 'long', day: 'numeric', month: 'long' });
  return <p class="date">{text}</p>;
}

/** An address goes straight there; anything else goes to the user's search engine. */
export function toAddress(text: string): string {
  const t = text.trim();
  if (/\s/.test(t)) return '';
  if (/^https?:\/\//i.test(t)) return safeUrl(t);
  if (/^(localhost|(\d{1,3}\.){3}\d{1,3})(:\d+)?(\/.*)?$/i.test(t)) return safeUrl(`http://${t}`);
  if (/^[\p{L}\p{N}-]+(\.[\p{L}\p{N}-]+)*\.[\p{L}]{2,}(:\d+)?([/?#].*)?$/u.test(t)) return safeUrl(`https://${t}`);
  return '';
}

function Search({ editing }: WidgetProps) {
  const [text, setText] = useState('');
  const go = (e: Event) => {
    e.preventDefault();
    const query = text.trim();
    if (!query) return;
    const url = toAddress(query);
    if (url) location.href = url;
    else chrome.search.query({ text: query, disposition: 'CURRENT_TAB' });
  };
  return (
    <form class="search" onSubmit={go}>
      <svg viewBox="0 0 20 20" aria-hidden="true"><circle cx="8.500" cy="8.500" r="5.500" /><path d="m13 13 4 4" /></svg>
      <input
        value={text} disabled={editing} onInput={(e) => setText(e.currentTarget.value)}
        placeholder="Buscar o escribir una dirección" aria-label="Buscar o escribir una dirección" autocomplete="off" spellcheck={false}
      />
    </form>
  );
}

const favicon = (url: string) =>
  chrome.runtime.getURL(`/_favicon/?pageUrl=${encodeURIComponent(url)}&size=64`);

/** The browser answers with a globe for sites it has no icon of; those get their initial instead. */
const bytes = async (url: string) => new Uint8Array(await (await fetch(url)).arrayBuffer()).join();
let globe: Promise<string> | undefined;
function SiteIcon({ url, title }: { url: string; title: string }) {
  const [known, setKnown] = useState<boolean | null>(null);
  useEffect(() => {
    globe ??= bytes(favicon('https://nova.invalid/'));
    Promise.all([globe, bytes(favicon(url))]).then(([a, b]) => setKnown(a !== b), () => setKnown(false));
  }, [url]);
  if (known === null) return null;
  return known ? <img src={favicon(url)} alt="" /> : <b class="initial" aria-hidden="true" style={{ '--hue': hue(url) }}>{(title.trim() || new URL(url).hostname)[0]?.toUpperCase()}</b>;
}

/** Each site keeps its own colour, picked from a set that suits white letters. */
const HUES = [212, 262, 338, 12, 28, 152, 176, 196];
function hue(url: string) {
  let n = 0;
  for (const c of new URL(url).hostname.replace(/^www\./, '')) n = (n * 31 + c.charCodeAt(0)) >>> 0;
  return HUES[n % HUES.length];
}

export function Icon({ item }: { item: Shortcut }) {
  const custom = useMedia(item.image);
  if (item.image) return <span class="icon">{custom && <img src={custom} alt="" class="full" />}</span>;
  if (item.children) {
    return (
      <span class="icon folder">
        {item.children.slice(0, 4).map((c) => <span key={c.id}><SiteIcon url={c.url} title={c.title} /></span>)}
      </span>
    );
  }
  return <span class="icon"><SiteIcon url={item.url} title={item.title} /></span>;
}

function Shortcuts({ widget, editing }: WidgetProps) {
  const { items, size, labels, title } = widget.props as { items: Shortcut[]; size: number; labels: boolean; title: string };
  const [open, setOpen] = useState<string | null>(null);
  const folder = items.find((i) => i.id === open);
  useEffect(() => {
    if (!open) return;
    const close = (e: KeyboardEvent) => e.key === 'Escape' && setOpen(null);
    addEventListener('keydown', close);
    return () => removeEventListener('keydown', close);
  }, [open]);

  const tile = (item: Shortcut) => {
    const body: ComponentChildren = [<Icon key="i" item={item} />, labels && <span key="t" class="label">{item.title}</span>];
    if (item.children) {
      return (
        <button key={item.id} class="tile" disabled={editing} onClick={() => setOpen(item.id)} aria-haspopup="true" title={labels ? undefined : item.title}>
          {body}
        </button>
      );
    }
    return <a key={item.id} class="tile" href={editing ? undefined : item.url} title={labels ? undefined : item.title}>{body}</a>;
  };

  return (
    <section class="titled">
    {title && <h2>{title}</h2>}
    <div class="shortcuts" style={{ '--icon': `${size}px`, '--n': Math.max(1, folder ? folder.children!.length + 1 : items.length) }}>
      {folder ? (
        <>
          <button class="tile back" onClick={() => setOpen(null)}>
            <span class="icon"><svg viewBox="0 0 20 20"><path d="M12 4 6 10l6 6" /></svg></span>
            {labels && <span class="label">{folder.title}</span>}
          </button>
          {folder.children!.map(tile)}
        </>
      ) : items.length ? items.map(tile) : <p class="empty">Añade accesos desde NOVA Studio.</p>}
    </div>
    </section>
  );
}

function Notes({ widget, editing, update }: WidgetProps) {
  return (
    <textarea
      class="notes" value={widget.props.text} disabled={editing} placeholder="Escribe una nota" aria-label="Nota"
      onChange={(e) => update({ text: e.currentTarget.value })}
    />
  );
}

interface Task { id: string; text: string; done: boolean }
function Tasks({ widget, editing, update }: WidgetProps) {
  const items = widget.props.items as Task[];
  const [text, setText] = useState('');
  const add = (e: Event) => {
    e.preventDefault();
    if (!text.trim()) return;
    update({ items: [...items, { id: uid(), text: text.trim(), done: false }] });
    setText('');
  };
  return (
    <div class="tasks">
      <ul>
        {items.map((t) => (
          <li key={t.id}>
            <label>
              <input type="checkbox" checked={t.done} disabled={editing}
                onChange={() => update({ items: items.map((i) => (i.id === t.id ? { ...i, done: !i.done } : i)) })} />
              <span>{t.text}</span>
            </label>
            <button class="remove" disabled={editing} aria-label={`Eliminar ${t.text}`} onClick={() => update({ items: items.filter((i) => i.id !== t.id) })}>×</button>
          </li>
        ))}
      </ul>
      <form onSubmit={add}>
        <input value={text} disabled={editing} onInput={(e) => setText(e.currentTarget.value)} placeholder="Nueva tarea" aria-label="Nueva tarea" />
      </form>
    </div>
  );
}

function Calendar(_: WidgetProps) {
  const now = useNow(false);
  const first = new Date(now.getFullYear(), now.getMonth(), 1);
  const lead = (first.getDay() + 6) % 7;
  const days = new Date(now.getFullYear(), now.getMonth() + 1, 0).getDate();
  return (
    <div class="calendar">
      <h2>{now.toLocaleDateString('es', { month: 'long', year: 'numeric' })}</h2>
      <div class="grid">
        {['L', 'M', 'X', 'J', 'V', 'S', 'D'].map((d) => <abbr key={d}>{d}</abbr>)}
        {Array.from({ length: lead }, (_, i) => <i key={`b${i}`} />)}
        {Array.from({ length: days }, (_, i) => (
          <span key={i} class={i + 1 === now.getDate() ? 'today' : ''}>{i + 1}</span>
        ))}
      </div>
    </div>
  );
}

const WEATHER: [number, string][] = [
  [0, 'Despejado'], [2, 'Nubes y claros'], [3, 'Nublado'], [48, 'Niebla'], [57, 'Llovizna'], [67, 'Lluvia'],
  [77, 'Nieve'], [82, 'Chubascos'], [86, 'Chubascos de nieve'], [99, 'Tormenta'],
];
function Weather({ widget }: WidgetProps) {
  const { city, lat, lon } = widget.props;
  const [data, setData] = useState<{ t: number; code: number; max: number; min: number } | null>(null);
  const [error, setError] = useState(false);
  useEffect(() => {
    if (!city) return;
    const key = `nova.weather.${lat},${lon}`;
    const cached = JSON.parse(sessionStorage.getItem(key) ?? 'null');
    if (cached && Date.now() - cached.at < 30 * 60000) return setData(cached.data);
    const q = `latitude=${lat.toFixed(2)}&longitude=${lon.toFixed(2)}&current=temperature_2m,weather_code&daily=temperature_2m_max,temperature_2m_min&timezone=auto&forecast_days=1`;
    fetch(`https://api.open-meteo.com/v1/forecast?${q}`, { credentials: 'omit', referrerPolicy: 'no-referrer' })
      .then((r) => (r.ok ? r.json() : Promise.reject()))
      .then((j) => {
        const d = { t: j.current.temperature_2m, code: j.current.weather_code, max: j.daily.temperature_2m_max[0], min: j.daily.temperature_2m_min[0] };
        sessionStorage.setItem(key, JSON.stringify({ at: Date.now(), data: d }));
        setData(d);
      })
      .catch(() => setError(true));
  }, [city, lat, lon]);
  if (!city) return <p class="empty">Elige una ciudad en NOVA Studio.</p>;
  if (error) return <p class="empty">No se pudo consultar el tiempo en {city}.</p>;
  return (
    <div class="weather">
      <span class="now">{data ? `${Math.round(data.t)}°` : '–'}</span>
      <span class="place">{city}</span>
      <span class="sky">{data && WEATHER.find(([max]) => data.code <= max)?.[1]}</span>
      <span class="range">{data && `${Math.round(data.min)}° a ${Math.round(data.max)}°`}</span>
    </div>
  );
}

const gb = (bytes: number) => (bytes / 1024 ** 3).toLocaleString('es', { maximumFractionDigits: 1 });
function Memory(_: WidgetProps) {
  const [info, setInfo] = useState<{ capacity: number; availableCapacity: number } | null>(null);
  useEffect(() => {
    const read = () => !document.hidden && chrome.system.memory.getInfo().then(setInfo);
    read();
    const timer = setInterval(read, 10000);
    return () => clearInterval(timer);
  }, []);
  if (!info) return null;
  const used = info.capacity - info.availableCapacity;
  return (
    <div class="memory">
      <p><strong>{gb(used)} GB</strong> en uso de {gb(info.capacity)}</p>
      <meter min={0} max={info.capacity} value={used} aria-label="Memoria del equipo en uso" />
    </div>
  );
}

function Picture({ widget }: WidgetProps) {
  const url = useMedia(widget.props.media);
  if (!widget.props.media) return <p class="empty">Elige una imagen en NOVA Studio.</p>;
  return url ? <img class="picture" src={url} alt="" style={{ objectFit: widget.props.fit }} draggable={false} /> : null;
}

/** The protections that are on right now, read from the browser. */
function Privacy({ editing }: WidgetProps) {
  const [checks, setChecks] = useState<[string, boolean][] | null>(null);
  useEffect(() => {
    let live = true;
    Promise.all([
      host<HostStatus>('status').then((s) => s.settings.values, () => null),
      getSettings(),
      chrome.management.getAll(),
    ]).then(([v, s, extensions]) => {
      const list: [string, boolean][] = [
        ['Anuncios y rastreadores', extensions.some((e) => e.enabled && e.name.startsWith('uBlock Origin'))],
        ['Cookies de terceros', s.blockThirdPartyCookies],
      ];
      if (v) list.push(['Sitios sin cifrar', v.httpsOnly === true], ['DNS a la vista', v.dohMode === 'secure'], ['Huella digital', v.fingerprintNoise !== false]);
      if (live) setChecks(list);
    });
    return () => void (live = false);
  }, []);
  if (!checks) return null;
  const off = checks.filter(([, on]) => !on).length;
  return (
    <a class={`privacy ${off ? 'warn' : 'good'}`} href={editing ? undefined : 'hub.html'}>
      <svg class="shield" viewBox="0 0 20 20" aria-hidden="true"><path d="M10 2.500 4 4.800v4.400c0 3.900 2.500 6.700 6 8.300 3.500-1.600 6-4.400 6-8.300V4.800z" />{off ? <path d="M10 7v3.500M10 13v.01" /> : <path d="m7.300 9.800 2 2 3.600-3.900" />}</svg>
      <div>
        <h2>Privacidad</h2>
        <p>{off ? `Hay ${off === 1 ? 'una protección desactivada' : `${off} protecciones desactivadas`}.` : 'NOVA está bloqueando esto en todos los sitios.'}</p>
        <ul>{checks.map(([name, on]) => <li key={name} class={on ? 'on' : 'off'}>{name}<span class="unseen">{on ? ': bloqueado' : ': permitido'}</span></li>)}</ul>
      </div>
    </a>
  );
}

interface Place { key: string; title: string; url: string; open?: () => void }
function Places({ title, items, empty, editing }: { title: string; items: Place[] | null; empty: string; editing: boolean }) {
  return (
    <section class="places">
      <h2>{title}</h2>
      {items && !items.length && <p class="empty">{empty}</p>}
      <ul>
        {items?.map((p) => (
          <li key={p.key}>
            <a href={editing ? undefined : p.url} onClick={(e) => { if (p.open && !editing) { e.preventDefault(); p.open(); } }}>
              <Icon item={{ id: p.key, title: p.title, url: p.url, image: '' }} />
              <span class="label">{p.title || p.url}</span>
              <small>{new URL(p.url).hostname.replace(/^www\./, '')}</small>
            </a>
          </li>
        ))}
      </ul>
    </section>
  );
}

const isWeb = (url?: string): url is string => /^https?:/.test(url ?? '');

function Frequent({ editing }: WidgetProps) {
  const [items, setItems] = useState<Place[] | null>(null);
  useEffect(() => void chrome.topSites.get().then((l) => setItems(l.filter((s) => isWeb(s.url)).slice(0, 12).map((s) => ({ key: s.url, title: s.title, url: s.url })))), []);
  return <Places title="Visitados con frecuencia" items={items} editing={editing} empty="Aquí aparecerán los sitios que más visites." />;
}

function Recent({ editing }: WidgetProps) {
  const [items, setItems] = useState<Place[] | null>(null);
  useEffect(() => {
    const read = async () => {
      const closed = await chrome.sessions.getRecentlyClosed();
      const tabs = closed.flatMap((s) => (s.tab ? [s.tab] : s.window?.tabs ?? [])).filter((t) => isWeb(t.url));
      setItems(tabs.slice(0, 12).map((t, i) => ({ key: t.sessionId ?? String(i), title: t.title ?? '', url: t.url!, open: t.sessionId ? () => void chrome.sessions.restore(t.sessionId!) : undefined })));
    };
    read();
    chrome.sessions.onChanged.addListener(read);
    return () => chrome.sessions.onChanged.removeListener(read);
  }, []);
  return <Places title="Cerradas hace poco" items={items} editing={editing} empty="Aquí aparecerán las pestañas que cierres." />;
}

export const VIEWS: Record<Widget['type'], (p: WidgetProps) => any> = {
  clock: Clock, analog: Analog, date: DateLine, search: Search, shortcuts: Shortcuts, notes: Notes,
  tasks: Tasks, calendar: Calendar, weather: Weather, memory: Memory, image: Picture, privacy: Privacy, frequent: Frequent, recent: Recent,
};
