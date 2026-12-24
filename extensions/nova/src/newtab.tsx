import './bar';
import { render } from 'preact';
import { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState } from 'preact/hooks';
import { Backdrop } from './backdrop';
import { glass } from './glass';
import { host } from './host';
import { COLS, type NovaState, ROWS, type Theme, type Widget, WIDGETS, defaultState, uid } from './model';
import { loadState, onStateChange, pruneMedia, readMirror, saveState } from './store';
import { Studio } from './studio';
import { glassBody, onAccent, windowColours } from './tint';
import { VIEWS, useMedia } from './widgets';

const systemDark = matchMedia('(prefers-color-scheme: dark)');

function applyTheme(theme: Theme, dark: boolean) {
  const root = document.documentElement;
  root.dataset.scheme = dark ? 'dark' : 'light';
  root.dataset.motion = String(theme.motion);
  const set = (k: string, v: string) => root.style.setProperty(k, v);
  set('--accent', theme.accent);
  set('--on-accent', onAccent(theme.accent));
  set('--font', `"${theme.font}"`);
  set('--weight', String(theme.weight));
  set('--tint', glassBody(theme.glass.tint, theme.glass.opacity, dark));
  set('--fill', `${Math.round(theme.glass.opacity * 100)}%`);
  set('--radius', `${theme.glass.radius}px`);
  set('--shadow', String(theme.glass.shadow));
  if (theme.text) set('--text', theme.text);
  else root.style.removeProperty('--text');
}

function Wallpaper({ state, dark }: { state: NovaState; dark: boolean }) {
  const { background: b } = state;
  const canvas = useRef<HTMLCanvasElement>(null);
  const backdrop = useRef<Backdrop>(undefined);
  const media = useMedia(b.kind === 'image' || b.kind === 'video' ? b.media : '');
  useLayoutEffect(() => {
    if (b.kind !== 'scene' || !canvas.current) return;
    backdrop.current ??= new Backdrop(canvas.current);
    backdrop.current.set(b.scene, dark, b.animated && state.theme.motion > 0);
  }, [b.kind, b.scene, b.animated, dark, state.theme.motion]);
  const filter = b.blur ? `blur(${b.blur}px)` : undefined;
  return (
    <div class="wallpaper" style={{ background: b.color }} aria-hidden="true">
      <canvas ref={canvas} hidden={b.kind !== 'scene'} style={{ filter }} />
      {b.kind === 'image' && media && <img src={media} alt="" style={{ filter }} />}
      {b.kind === 'video' && media && <video src={media} autoplay={state.theme.motion > 0} loop muted playsInline style={{ filter }} />}
      <div class="dim" style={{ opacity: b.dim }} />
    </div>
  );
}

interface FrameProps {
  widget: Widget;
  theme: Theme;
  editing: boolean;
  selected: boolean;
  select: (id: string) => void;
  change: (id: string, patch: Partial<Widget>, commit: boolean) => void;
  remove: (id: string) => void;
}

const clamp = (v: number, min: number, max: number) => Math.min(max, Math.max(min, v));

function Frame({ widget, theme, editing, selected, select, change, remove }: FrameProps) {
  const el = useRef<HTMLDivElement>(null);
  const glassKey = JSON.stringify(theme.glass);
  useLayoutEffect(() => {
    if (!widget.glass || !el.current) return;
    const stop = glass(el.current, theme);
    return () => {
      stop();
      if (el.current) el.current.style.backdropFilter = '';
    };
  }, [widget.glass, glassKey]);

  const start = (mode: 'move' | 'size') => (e: PointerEvent) => {
    if (!editing || e.button !== 0) return;
    e.preventDefault();
    e.stopPropagation();
    select(widget.id);
    el.current!.focus({ preventScroll: true });
    const board = el.current!.parentElement!.getBoundingClientRect();
    const cell = { x: board.width / COLS, y: board.height / ROWS };
    const from = { x: e.clientX, y: e.clientY };
    const w0 = widget;
    const handle = e.currentTarget as HTMLElement;
    handle.setPointerCapture(e.pointerId);
    let patch: Partial<Widget> = {};
    const move = (m: PointerEvent) => {
      const dx = Math.round((m.clientX - from.x) / cell.x);
      const dy = Math.round((m.clientY - from.y) / cell.y);
      patch = mode === 'move'
        ? { x: clamp(w0.x + dx, 0, COLS - w0.w), y: clamp(w0.y + dy, 0, ROWS - w0.h) }
        : { w: clamp(w0.w + dx, 1, COLS - w0.x), h: clamp(w0.h + dy, 1, ROWS - w0.y) };
      change(widget.id, patch, false);
    };
    const end = () => {
      handle.removeEventListener('pointermove', move);
      handle.removeEventListener('pointerup', end);
      handle.removeEventListener('pointercancel', end);
      change(widget.id, patch, true);
    };
    handle.addEventListener('pointermove', move);
    handle.addEventListener('pointerup', end);
    handle.addEventListener('pointercancel', end);
  };

  const keys = (e: KeyboardEvent) => {
    if (!editing || e.target !== el.current) return;
    const step = { ArrowLeft: [-1, 0], ArrowRight: [1, 0], ArrowUp: [0, -1], ArrowDown: [0, 1] }[e.key];
    if (step) {
      e.preventDefault();
      const [dx, dy] = step;
      change(widget.id, e.shiftKey
        ? { w: clamp(widget.w + dx, 1, COLS - widget.x), h: clamp(widget.h + dy, 1, ROWS - widget.y) }
        : { x: clamp(widget.x + dx, 0, COLS - widget.w), y: clamp(widget.y + dy, 0, ROWS - widget.h) }, true);
    } else if (e.key === 'Delete' || e.key === 'Backspace') {
      e.preventDefault();
      remove(widget.id);
    }
  };

  const View = VIEWS[widget.type];
  const name = WIDGETS[widget.type].name;
  return (
    <div
      ref={el}
      class={`widget ${widget.type} ${widget.glass ? 'glass' : ''} ${selected ? 'selected' : ''}`}
      style={{
        left: `calc(${(widget.x / COLS) * 100}% + var(--gap))`, top: `calc(${(widget.y / ROWS) * 100}% + var(--gap))`,
        width: `calc(${(widget.w / COLS) * 100}% - 2 * var(--gap))`, height: `calc(${(widget.h / ROWS) * 100}% - 2 * var(--gap))`,
      }}
      tabIndex={editing ? 0 : undefined}
      role={editing ? 'group' : undefined}
      aria-label={editing ? `${name}. Flechas para mover, Mayús y flechas para cambiar el tamaño, Supr para quitar.` : undefined}
      onPointerDown={start('move')} onKeyDown={keys} onFocus={() => editing && select(widget.id)}
    >
      <div class="content"><View widget={widget} editing={editing} update={(p) => change(widget.id, { props: { ...widget.props, ...p } }, true)} /></div>
      {editing && (
        <>
          <button class="kill" aria-label={`Quitar ${name}`} onPointerDown={(e) => e.stopPropagation()} onClick={() => remove(widget.id)}>×</button>
          <span class="grip" onPointerDown={start('size')} aria-hidden="true" />
        </>
      )}
    </div>
  );
}

function App({ initial }: { initial: NovaState }) {
  const [state, setState] = useState(initial);
  const [editing, setEditing] = useState(false);
  const [selected, setSelected] = useState<string | null>(null);
  const [isDark, setDark] = useState(systemDark.matches);
  const history = useRef<NovaState[]>([]);
  const committed = useRef(initial);
  const timer = useRef(0);
  const dark = state.theme.scheme === 'auto' ? isDark : state.theme.scheme === 'dark';

  useLayoutEffect(() => applyTheme(state.theme, dark), [state.theme, dark]);
  useEffect(() => {
    const listen = () => setDark(systemDark.matches);
    systemDark.addEventListener('change', listen);
    const adopt = (s: NovaState) => {
      // Our own saves come back too.
      if (JSON.stringify(s) === JSON.stringify(committed.current)) return;
      committed.current = s;
      setState(s);
    };
    loadState().then(adopt);
    onStateChange(adopt);
    return () => systemDark.removeEventListener('change', listen);
  }, []);

  // The window takes its tint from the wallpaper the next time that it opens.
  useEffect(() => {
    if (editing) return;
    const key = JSON.stringify([chrome.runtime.getManifest().version, state.background]);
    if (localStorage.getItem('nova.window') === key) return;
    const timer = setTimeout(async () => {
      const colours = await windowColours(state.background).catch(() => null);
      if (colours) await host('window', colours).then(() => localStorage.setItem('nova.window', key), () => {});
    }, 1200);
    return () => clearTimeout(timer);
  }, [editing, state.background]);

  /** Every change shows at once; saving waits until the user pauses. */
  const mutate = useCallback((fn: (draft: NovaState) => void, commit = true) => {
    setState((previous) => {
      const next = structuredClone(previous);
      fn(next);
      if (commit) {
        if (JSON.stringify(committed.current) !== JSON.stringify(next)) {
          history.current = [...history.current.slice(-49), committed.current];
        }
        committed.current = next;
        clearTimeout(timer.current);
        timer.current = window.setTimeout(() => saveState(next), 250);
      }
      return next;
    });
  }, []);

  const undo = useCallback(() => {
    const previous = history.current.pop();
    if (!previous) return;
    committed.current = previous;
    setState(previous);
    saveState(previous);
  }, []);

  const change = useCallback((id: string, patch: Partial<Widget>, commit: boolean) =>
    mutate((d) => void Object.assign(d.widgets.find((w) => w.id === id) ?? {}, patch), commit), [mutate]);
  const remove = useCallback((id: string) => mutate((d) => void (d.widgets = d.widgets.filter((w) => w.id !== id))), [mutate]);

  const add = (type: Widget['type']) => {
    const spec = WIDGETS[type];
    const id = uid();
    mutate((d) => {
      // First free place, reading order; on top of the rest if there is none.
      const free = (x: number, y: number) => d.widgets.every((o) => x + spec.w <= o.x || o.x + o.w <= x || y + spec.h <= o.y || o.y + o.h <= y);
      let spot = { x: Math.floor((COLS - spec.w) / 2), y: Math.floor((ROWS - spec.h) / 2) };
      search: for (let y = 0; y <= ROWS - spec.h; y++) {
        for (let x = 0; x <= COLS - spec.w; x++) {
          if (free(x, y)) {
            spot = { x, y };
            break search;
          }
        }
      }
      d.widgets.push({ id, type, ...spot, w: spec.w, h: spec.h, glass: spec.glass, props: spec.props() });
    });
    setSelected(id);
  };

  useEffect(() => {
    const keys = (e: KeyboardEvent) => {
      const typing = (e.target as HTMLElement).closest('input, textarea, select');
      if (editing && e.ctrlKey && e.key.toLowerCase() === 'z' && !typing) {
        e.preventDefault();
        undo();
      } else if (editing && e.key === 'Escape') {
        setEditing(false);
      }
    };
    addEventListener('keydown', keys);
    return () => removeEventListener('keydown', keys);
  }, [editing, undo]);

  const finish = () => {
    setEditing(false);
    setSelected(null);
    pruneMedia(committed.current);
  };

  const widget = useMemo(() => state.widgets.find((w) => w.id === selected), [state.widgets, selected]);
  return (
    <div class={`page ${editing ? 'editing' : ''}`}>
      <Wallpaper state={state} dark={dark} />
      <main class="board" onPointerDown={(e) => editing && e.target === e.currentTarget && setSelected(null)}>
        {state.widgets.map((w) => (
          <Frame key={w.id} widget={w} theme={state.theme} editing={editing} selected={editing && w.id === selected}
            select={setSelected} change={change} remove={remove} />
        ))}
      </main>
      {editing ? (
        <Studio state={state} dark={dark} widget={widget} mutate={mutate} add={add} undo={undo} canUndo={history.current.length > 0} close={finish}
          replace={(s) => mutate((d) => void Object.assign(d, s))} />
      ) : (
        <nav class="corner" aria-label="NOVA">
          <a href="hub.html" class="round" aria-label="Centro de NOVA" title="Centro de NOVA">
            <svg viewBox="0 0 20 20"><path d="M10 2.500 4 4.800v4.400c0 3.900 2.500 6.700 6 8.300 3.500-1.600 6-4.400 6-8.300V4.800z" /></svg>
          </a>
          <button class="round" onClick={() => setEditing(true)} aria-label="Abrir NOVA Studio" title="NOVA Studio">
            <svg viewBox="0 0 20 20"><path d="M3 6h7M14 6h3M3 14h3M10 14h7" /><circle cx="12" cy="6" r="2" /><circle cx="8" cy="14" r="2" /></svg>
          </button>
        </nav>
      )}
    </div>
  );
}

/** Private windows show nothing personal: no notes, tasks, shortcuts or pictures. */
function PrivatePage() {
  const [state, setState] = useState(defaultState());
  useEffect(() => void loadState().then((s) => setState({ ...defaultState(), theme: { ...s.theme, scheme: 'dark' } })), []);
  useLayoutEffect(() => applyTheme(state.theme, true), [state]);
  const Search = VIEWS.search;
  const frame = useRef<HTMLDivElement>(null);
  useLayoutEffect(() => glass(frame.current!, state.theme), [state]);
  return (
    <div class="page">
      <Wallpaper state={state} dark />
      <main class="board private">
        <h1>Ventana privada</h1>
        <div ref={frame} class="widget search glass"><div class="content"><Search widget={{} as Widget} editing={false} update={() => {}} /></div></div>
        <p>Al cerrar todas las ventanas privadas se borran su historial, sus cookies y sus formularios. Tus descargas y marcadores se conservan. Los sitios y tu proveedor de Internet pueden seguir viendo tu dirección IP.</p>
      </main>
    </div>
  );
}

const root = document.getElementById('app')!;
render(chrome.extension.inIncognitoContext ? <PrivatePage /> : <App initial={readMirror() ?? defaultState()} />, root);
