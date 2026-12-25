import { useEffect, useLayoutEffect, useRef, useState } from 'preact/hooks';
import { SCENES } from './backdrop';
import { Color, Row, Select, Slider, Toggle, pickFile } from './controls';
import { type HostStatus, fromArgb, host, toArgb } from './host';
import { type NovaState, PRESETS, type Shortcut, WIDGETS, type Widget, type WidgetType, safeUrl, uid, toAddress } from './model';
import { exportTheme, importTheme, putMedia } from './store';
import { Icon } from './widgets';

type Mutate = (fn: (d: NovaState) => void, commit?: boolean) => void;

interface Props {
  state: NovaState;
  dark: boolean;
  widget?: Widget;
  mutate: Mutate;
  add: (t: WidgetType) => void;
  undo: () => void;
  canUndo: boolean;
  close: () => void;
  replace: (s: NovaState) => void;
}

const TABS = ['Fondo', 'Vidrio', 'Texto', 'Widgets', 'Ventana', 'Temas'] as const;
type Tab = (typeof TABS)[number];

export function Studio(p: Props) {
  const [tab, setTab] = useState<Tab>('Fondo');
  const [message, setMessage] = useState('');
  const say = (e: unknown) => setMessage(e instanceof Error ? e.message : String(e));
  // Before painting: later, it would undo a click on another section.
  useLayoutEffect(() => {
    if (p.widget) setTab('Widgets');
  }, [p.widget?.id]);
  useEffect(() => {
    if (!message) return;
    const t = setTimeout(() => setMessage(''), 6000);
    return () => clearTimeout(t);
  }, [message]);

  return (
    <aside class="studio" aria-label="NOVA Studio">
      <header>
        <h1>NOVA Studio</h1>
        <button onClick={p.undo} disabled={!p.canUndo} title="Ctrl+Z">Deshacer</button>
        <button class="primary" onClick={p.close}>Listo</button>
      </header>
      <div class="tabs" role="tablist">
        {TABS.map((t) => <button key={t} role="tab" aria-selected={t === tab} onClick={() => setTab(t)}>{t}</button>)}
      </div>
      <section role="tabpanel" aria-label={tab}>
        {tab === 'Fondo' && <BackgroundTab {...p} say={say} />}
        {tab === 'Vidrio' && <GlassTab {...p} />}
        {tab === 'Texto' && <TextTab {...p} />}
        {tab === 'Widgets' && <WidgetTab {...p} say={say} />}
        {tab === 'Ventana' && <WindowTab say={say} accent={p.state.theme.accent} />}
        {tab === 'Temas' && <ThemesTab {...p} say={say} />}
      </section>
      {message && <p class="message" role="status">{message}</p>}
    </aside>
  );
}

type Say = { say: (e: unknown) => void };

function BackgroundTab({ state, dark, mutate, say }: Props & Say) {
  const b = state.background;
  const upload = async () => {
    const file = await pickFile('image/*,video/mp4,video/webm');
    if (!file) return;
    try {
      const media = await putMedia(file);
      mutate((d) => void Object.assign(d.background, { kind: file.type.startsWith('video/') ? 'video' : 'image', media }));
    } catch (e) {
      say(e);
    }
  };
  return (
    <>
      <div class="scenes">
        {SCENES.map((s) => (
          <button key={s.id} aria-pressed={b.kind === 'scene' && b.scene === s.id}
            onClick={() => mutate((d) => void Object.assign(d.background, { kind: 'scene', scene: s.id }))}>
            <span style={{ background: `linear-gradient(${(dark ? s.dark : s.light).slice(0, 3).join(',')})` }}>
              <i style={{ background: (dark ? s.dark : s.light)[3] }} />
            </span>
            {s.name}
          </button>
        ))}
      </div>
      <p class="hint">La barra del navegador toma los colores del fondo la próxima vez que abras NOVA.</p>
      {b.kind === 'scene' && (
        <Toggle label="Fondo animado" hint="Se detiene cuando la pestaña no está a la vista" value={b.animated}
          onChange={(v) => mutate((d) => void (d.background.animated = v))} />
      )}
      <button class="wide" onClick={upload}>Usar una imagen o un vídeo tuyo</button>
      <Color label="Color liso" value={b.color} onChange={(v, c) => mutate((d) => void Object.assign(d.background, { kind: 'color', color: v }), c)} />
      <Slider label="Oscurecer" unit="%" value={b.dim} min={0} max={0.9} step={0.01} onChange={(v, c) => mutate((d) => void (d.background.dim = v), c)} />
      <Slider label="Desenfocar" unit=" px" value={b.blur} min={0} max={60} onChange={(v, c) => mutate((d) => void (d.background.blur = v), c)} />
    </>
  );
}

function GlassTab({ state, mutate }: Props) {
  const g = state.theme.glass;
  const set = (key: keyof typeof g) => (v: any, c = true) => mutate((d) => void ((d.theme.glass as any)[key] = v), c);
  // One control from clear to tinted, which moves the finer ones together.
  const clarity = Math.min(1, Math.max(0, (g.opacity - 0.04) / 0.68));
  const setClarity = (v: number, c: boolean) => mutate((d) => void Object.assign(d.theme.glass, {
    opacity: Math.round((0.04 + v * 0.68) * 100) / 100, blur: Math.round(4 + v * 26), saturation: Math.round((1.45 + v * 0.45) * 20) / 20,
  }), c);
  return (
    <>
      <div class="clarity">
        <div class="ends" aria-hidden="true"><span>Transparente</span><span>Teñido</span></div>
        <input type="range" min={0} max={1} step={0.01} value={clarity} aria-label="Vidrio, de transparente a teñido" style={{ '--at': `${clarity * 100}%` }}
          onInput={(e) => setClarity(+e.currentTarget.value, false)} onChange={(e) => setClarity(+e.currentTarget.value, true)} />
      </div>
      <Slider label="Desenfoque" unit=" px" value={g.blur} min={0} max={60} onChange={set('blur')} />
      <Slider label="Refracción" unit="%" value={g.refraction} min={0} max={1} step={0.01} onChange={set('refraction')} />
      <Slider label="Opacidad" unit="%" value={g.opacity} min={0} max={1} step={0.01} onChange={set('opacity')} />
      <Slider label="Saturación" unit="%" value={g.saturation} min={0.5} max={3} step={0.05} onChange={set('saturation')} />
      <Slider label="Esquinas" unit=" px" value={g.radius} min={0} max={60} onChange={set('radius')} />
      <Slider label="Sombra" unit="%" value={g.shadow} min={0} max={1} step={0.01} onChange={set('shadow')} />
      <Color label="Tinte" value={g.tint} onChange={set('tint')} />
      <Select label="Animaciones" value={state.theme.motion} options={[[2, 'Completas'], [1, 'Suaves'], [0, 'Ninguna']]}
        onChange={(v) => mutate((d) => void (d.theme.motion = v))} />
    </>
  );
}

function TextTab({ state, mutate }: Props) {
  const [fonts, setFonts] = useState<string[]>([]);
  useEffect(() => {
    chrome.fontSettings.getFontList().then((l) => setFonts(l.map((f) => f.displayName).filter((n) => /^[\p{L}\p{N} ._-]{1,80}$/u.test(n))));
  }, []);
  const t = state.theme;
  return (
    <>
      <Select label="Aspecto" value={t.scheme} options={[['auto', 'Como el sistema'], ['light', 'Claro'], ['dark', 'Oscuro']]}
        onChange={(v) => mutate((d) => void (d.theme.scheme = v))} />
      <Select label="Tipografía" value={t.font} options={[...new Set([t.font, ...fonts])].map((f) => [f, f])}
        onChange={(v) => mutate((d) => void (d.theme.font = v))} />
      <Slider label="Grosor" value={t.weight} min={100} max={900} step={50} onChange={(v, c) => mutate((d) => void (d.theme.weight = v), c)} />
      <Color label="Acento" value={t.accent} onChange={(v, c) => mutate((d) => void (d.theme.accent = v), c)} />
      <Color label="Color del texto" value={t.text || '#ffffff'} onChange={(v, c) => mutate((d) => void (d.theme.text = v), c)}>
        {t.text && <button onClick={(e) => { e.preventDefault(); mutate((d) => void (d.theme.text = '')); }}>Automático</button>}
      </Color>
    </>
  );
}

function WidgetTab(p: Props & Say) {
  const { widget, add, mutate } = p;
  const patch = (props: Record<string, any>, commit = true) =>
    mutate((d) => void Object.assign(d.widgets.find((w) => w.id === widget!.id)!.props, props), commit);
  return (
    <>
      <div class="palette">
        {(Object.keys(WIDGETS) as WidgetType[]).map((t) => <button key={t} onClick={() => add(t)}>{WIDGETS[t].name}</button>)}
      </div>
      {!widget && <p class="hint">Pulsa un widget para añadirlo. Arrástralo para moverlo y usa su esquina para cambiar el tamaño.</p>}
      {widget && (
        <div class="inspector">
          <h2>{WIDGETS[widget.type].name}</h2>
          <Toggle label="Panel de vidrio" value={widget.glass}
            onChange={(v) => mutate((d) => void (d.widgets.find((w) => w.id === widget.id)!.glass = v))} />
          {widget.type === 'clock' && (
            <>
              <Toggle label="Segundos" value={widget.props.seconds} onChange={(seconds) => patch({ seconds })} />
              <Toggle label="Formato de 12 horas" value={widget.props.hour12} onChange={(hour12) => patch({ hour12 })} />
            </>
          )}
          {widget.type === 'weather' && <CityPicker {...p} patch={patch} />}
          {widget.type === 'image' && (
            <>
              <button class="wide" onClick={async () => {
                const f = await pickFile('image/*');
                if (f) putMedia(f).then((media) => patch({ media })).catch(p.say);
              }}>Elegir imagen</button>
              <Select label="Ajuste" value={widget.props.fit} options={[['cover', 'Rellenar'], ['contain', 'Mostrar entera']]} onChange={(fit) => patch({ fit })} />
            </>
          )}
          {widget.type === 'shortcuts' && (
            <>
              <Row label="Título"><input value={widget.props.title ?? ''} maxLength={40} onChange={(e) => patch({ title: e.currentTarget.value })} /></Row>
              <Slider label="Tamaño de los iconos" unit=" px" value={widget.props.size} min={32} max={96} onChange={(size, c) => patch({ size }, c)} />
              <Toggle label="Mostrar nombres" value={widget.props.labels} onChange={(labels) => patch({ labels })} />
              <ShortcutEditor items={widget.props.items} onChange={(items) => patch({ items })} say={p.say} />
            </>
          )}
        </div>
      )}
    </>
  );
}

function CityPicker({ widget, patch, say }: Props & Say & { patch: (p: Record<string, any>) => void }) {
  const [text, setText] = useState(widget!.props.city);
  const [found, setFound] = useState<any[]>([]);
  const search = async (e: Event) => {
    e.preventDefault();
    try {
      const r = await fetch(`https://geocoding-api.open-meteo.com/v1/search?count=5&language=es&name=${encodeURIComponent(text)}`, { credentials: 'omit' });
      const { results = [] } = await r.json();
      setFound(results);
      if (!results.length) say('No se encontró ninguna ciudad con ese nombre.');
    } catch {
      say('No se pudo buscar la ciudad. Comprueba la conexión.');
    }
  };
  return (
    <form onSubmit={search}>
      <Row label="Ciudad" hint="La consulta se envía a open-meteo.com">
        <input value={text} onInput={(e) => setText(e.currentTarget.value)} />
      </Row>
      <button class="wide">Buscar ciudad</button>
      <div class="palette">
        {found.map((c) => (
          <button type="button" key={c.id} onClick={() => { patch({ city: c.name, lat: c.latitude, lon: c.longitude }); setFound([]); }}>
            {[c.name, c.admin1, c.country_code].filter(Boolean).join(', ')}
          </button>
        ))}
      </div>
    </form>
  );
}

interface EditorProps { items: Shortcut[]; onChange: (items: Shortcut[]) => void; nested?: boolean }
function ShortcutEditor({ items, onChange, say, nested }: EditorProps & Say) {
  const [address, setAddress] = useState('');
  const dragging = useRef<number | null>(null);
  const edit = (id: string, patch: Partial<Shortcut>) => onChange(items.map((i) => (i.id === id ? { ...i, ...patch } : i)));
  const add = (e: Event) => {
    e.preventDefault();
    const url = toAddress(address) || safeUrl(address);
    if (!url) return say('Escribe una dirección web, por ejemplo nova.org.');
    onChange([...items, { id: uid(), title: new URL(url).hostname.replace(/^www\./, ''), url, image: '' }]);
    setAddress('');
  };
  const reorder = (to: number) => {
    const from = dragging.current;
    if (from === null || from === to) return;
    const next = [...items];
    next.splice(to, 0, ...next.splice(from, 1));
    dragging.current = to;
    onChange(next);
  };
  const icon = async (item: Shortcut) => {
    if (item.image) return edit(item.id, { image: '' });
    const f = await pickFile('image/*');
    if (f) putMedia(f).then((image) => edit(item.id, { image })).catch(say);
  };
  return (
    <div class={`items ${nested ? 'nested' : ''}`}>
      {items.map((item, index) => (
        <div key={item.id} class="item">
          <div class="line" draggable onDragStart={(e) => { e.stopPropagation(); dragging.current = index; }} onDragOver={(e) => { e.preventDefault(); reorder(index); }} onDragEnd={() => (dragging.current = null)}>
            <button onClick={() => icon(item)} title={item.image ? 'Volver al icono del sitio' : 'Cambiar icono'} aria-label={`Icono de ${item.title}`}><Icon item={item} /></button>
            <input value={item.title} aria-label="Nombre" onChange={(e) => edit(item.id, { title: e.currentTarget.value })} />
            <button onClick={() => onChange(items.filter((i) => i.id !== item.id))} aria-label={`Eliminar ${item.title}`}>×</button>
          </div>
          {item.children && <ShortcutEditor nested items={item.children} say={say} onChange={(children) => edit(item.id, { children })} />}
        </div>
      ))}
      <form class="line" onSubmit={add}>
        <input value={address} placeholder={nested ? 'Añadir a la carpeta' : 'Añadir dirección'} aria-label="Dirección" onInput={(e) => setAddress(e.currentTarget.value)} />
        <button>Añadir</button>
      </form>
      {!nested && <button class="wide" onClick={() => onChange([...items, { id: uid(), title: 'Carpeta', url: '', image: '', children: [] }])}>Nueva carpeta</button>}
    </div>
  );
}

/** The browser's own window. Chromium reads these when it starts. */
function WindowTab({ say, accent }: Say & { accent: string }) {
  const [status, setStatus] = useState<HostStatus | null>(null);
  const [failed, setFailed] = useState('');
  const [top, setTop] = useState(false);
  useEffect(() => void chrome.storage.local.get('barTop').then((s) => setTop(s.barTop === true)), []);
  useEffect(() => {
    host<HostStatus>('status').then(setStatus, (e) => setFailed(e.message));
  }, []);
  if (failed) return <p class="hint">{failed}</p>;
  if (!status) return <p class="hint">Leyendo los ajustes de la ventana…</p>;
  const v = status.settings.values;
  const set = (changes: Record<string, any>) =>
    host('settings', changes).then((settings) => setStatus({ ...status, settings }), say);
  const on = (key: string, fallback = true) => v[key] ?? fallback;
  return (
    <>
      <Toggle label="Barra flotante de cristal" hint="Las pestañas y la dirección flotan sobre la página. Acerca el ratón al borde de arriba para ver la barra completa" value={on('floatingBar', false)} onChange={(x) => set({ floatingBar: x })} />
      {on('floatingBar', false) && <Select label="Lugar de la barra" value={top ? 1 : 0} options={[[0, 'Abajo'], [1, 'Arriba']]}
        onChange={(x) => { setTop(x === 1); chrome.storage.local.set({ barTop: x === 1 }); }} />}
      <Select label="Distribución" value={v.layout ?? 0} onChange={(layout) => set({ layout })}
        options={[[3, 'Pestañas bajo la barra'], [1, 'Compacta, en una fila'], [0, 'Pestañas arriba'], [2, 'Pestañas a un lado']]} />
      {v.layout === 2 && <Toggle label="Barra lateral a la derecha" value={on('tabsOnRight', false)} onChange={(x) => set({ tabsOnRight: x })} />}
      <Select label="Aspecto" value={v.colorScheme ?? 0} options={[[0, 'Como el sistema'], [1, 'Claro'], [2, 'Oscuro']]} onChange={(colorScheme) => set({ colorScheme })} />
      <Toggle label="Barra de cristal" hint="Usa los colores del fondo de la página de inicio" value={on('windowGlass')} onChange={(x) => set({ windowGlass: x })} />
      {!on('windowGlass') && (
        <Color label="Color de la ventana" value={fromArgb(v.accent) || accent} onChange={(c, commit) => commit && set({ accent: toArgb(c), grayscale: false })}>
          {!v.grayscale && fromArgb(v.accent) && <button onClick={(e) => { e.preventDefault(); set({ accent: 0, grayscale: true }); }}>Neutro</button>}
        </Color>
      )}
      <Select label="Tamaño de la interfaz" value={v.density ?? 0} options={[[0, 'Normal'], [1, 'Amplio']]} onChange={(density) => set({ density })} />
      <Toggle label="Barra de direcciones centrada" value={on('centeredAddressBar', false)} onChange={(x) => set({ centeredAddressBar: x })} />
      <Toggle label="Mostrar solo el sitio en la barra" hint="Al pulsarla se ve la dirección completa" value={on('minimalAddressBar', false)} onChange={(x) => set({ minimalAddressBar: x })} />
      <Toggle label="Marco redondeado" value={on('roundedFrame', false)} onChange={(x) => set({ roundedFrame: x })} />
      <Toggle label="Barra de marcadores" value={on('bookmarksBar', false)} onChange={(x) => set({ bookmarksBar: x })} />
      <Toggle label="Botón Atrás" value={on('backButton')} onChange={(x) => set({ backButton: x })} />
      <Toggle label="Botón Recargar" value={on('reloadButton')} onChange={(x) => set({ reloadButton: x })} />
      <Toggle label="Botón Inicio" value={on('homeButton', false)} onChange={(x) => set({ homeButton: x })} />
      <Toggle label="Botón Extensiones" value={on('extensionsButton')} onChange={(x) => set({ extensionsButton: x })} />
      <Toggle label="Botón Perfil" value={on('avatarButton')} onChange={(x) => set({ avatarButton: x })} />
      <RestartNotice pending={status.settings.pending} say={say} />
    </>
  );
}

export function RestartNotice({ pending, say }: Say & { pending: number }) {
  if (!pending) return null;
  return (
    <div class="restart" role="status">
      <p>{pending === 1 ? 'Hay 1 cambio que se aplicará' : `Hay ${pending} cambios que se aplicarán`} al reiniciar. Tus pestañas se vuelven a abrir.</p>
      <button class="primary" onClick={() => host('restart').catch(say)}>Reiniciar NOVA</button>
    </div>
  );
}

function ThemesTab({ state, mutate, replace, say }: Props & Say) {
  const [name, setName] = useState('Mi tema');
  const [personal, setPersonal] = useState(false);
  const save = async () => {
    const url = URL.createObjectURL(await exportTheme(state, name, personal));
    const a = document.createElement('a');
    a.href = url;
    a.download = `${name.replace(/[^\p{L}\p{N} _-]/gu, '').trim() || 'tema'}.nova-theme.json`;
    a.click();
    setTimeout(() => URL.revokeObjectURL(url), 10000);
  };
  const load = async () => {
    const f = await pickFile('.json,application/json');
    if (!f) return;
    try {
      replace(await importTheme(await f.text()));
      say('Tema importado. Pulsa Deshacer para volver al anterior.');
    } catch (e) {
      say(e);
    }
  };
  return (
    <>
      <div class="palette">{PRESETS.map((t) => <button key={t.name} onClick={() => mutate(t.patch)}>{t.name}</button>)}</div>
      <h2>Exportar</h2>
      <Row label="Nombre"><input value={name} maxLength={60} onInput={(e) => setName(e.currentTarget.value)} /></Row>
      <Toggle label="Incluir notas, tareas y ciudad" hint="Déjalo apagado si vas a compartir el tema" value={personal} onChange={setPersonal} />
      <button class="wide" onClick={() => save().catch(say)}>Exportar tema</button>
      <h2>Importar</h2>
      <button class="wide" onClick={load}>Importar tema</button>
    </>
  );
}
