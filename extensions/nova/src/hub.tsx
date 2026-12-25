import './bar';
import { render } from 'preact';
import { useCallback, useEffect, useState } from 'preact/hooks';
import { Row, Select, Toggle } from './controls';
import { type HostStatus, host } from './host';
import { type Settings, getSettings, setSettings, suspendIdleTabs } from './settings';
import { loadState } from './store';
import { onAccent } from './tint';
import { RestartNotice } from './studio';
import { changePassword, deleteAccount, login, logout, register, type Session } from './sync/client';
import { type Device, type Include, type Page, forgetDevice, getInclude, otherDevices, setInclude, thisDevice } from './sync/browsing';
import { type SyncStatus, getSession, keyOf, setSession, syncNow } from './sync/engine';

const SECTIONS = {
  seguridad: ['Seguridad', Security],
  privacidad: ['Privacidad', Privacy],
  permisos: ['Permisos', Permissions],
  rendimiento: ['Rendimiento', Performance],
  extensiones: ['Extensiones', Extensions],
  sync: ['Sincronización', Sync],
  acerca: ['Acerca de', About],
} as const;
type Section = keyof typeof SECTIONS;
/** Hue and drawing of each section's icon. */
const MARKS: Record<Section, [number, string]> = {
  seguridad: [212, 'M10 2.500 4 4.800v4.400c0 3.900 2.500 6.700 6 8.300 3.500-1.600 6-4.400 6-8.300V4.800z'],
  privacidad: [255, 'M6 9V6.500a4 4 0 0 1 8 0V9M4.500 9h11v8h-11z'],
  permisos: [28, 'M4 6h7M15 6h1M4 14h1M9 14h7M13 4v4M7 12v4'],
  rendimiento: [142, 'M3.500 14a7 7 0 1 1 13 0M10 12l3-4'],
  extensiones: [320, 'M4 7h3.500a2 2 0 1 1 4 0H15v3.500a2 2 0 1 1 0 4V17H4z'],
  sync: [190, 'M4 9a6 6 0 0 1 11-2.500M16 11a6 6 0 0 1-11 2.500M15.500 3v4h-4M4.500 17v-4h4'],
  acerca: [222, 'M10 9v5M10 6v.01M10 2.500a7.500 7.500 0 1 0 0 15 7.500 7.500 0 0 0 0-15z'],
};

const openPage = (url: string) => chrome.tabs.create({ url });
const text = (e: unknown) => (e instanceof Error ? e.message : String(e));

function useHost() {
  const [status, setStatus] = useState<HostStatus | null>(null);
  const [error, setError] = useState('');
  const refresh = useCallback(() => host<HostStatus>('status').then((s) => { setStatus(s); setError(''); }, (e) => setError(text(e))), []);
  useEffect(() => void refresh(), []);
  const set = (changes: Record<string, unknown>) =>
    host('settings', changes).then((settings) => setStatus((s) => s && { ...s, settings }), (e) => setError(text(e)));
  return { status, error, refresh, set, setError, values: status?.settings.values ?? {} };
}

function useSettings(): [Settings | null, (p: Partial<Settings>) => void] {
  const [settings, set] = useState<Settings | null>(null);
  useEffect(() => void getSettings().then(set), []);
  return [settings, (p) => void setSettings(p).then(set)];
}

const Fact = ({ name, value, hint, state }: { name: string; value: string; hint?: string | null; state?: 'good' | 'warn' | 'bad' }) => (
  <div class={`fact ${state ?? ''}`}>
    {state && <span class="dot" aria-hidden="true" />}
    <dt>{name}{hint && <small>{hint}</small>}</dt>
    <dd>{value}</dd>
  </div>
);

// ---- Security ---------------------------------------------------------------

function Security() {
  const { status, error, refresh, setError } = useHost();
  const [settings] = useSettings();
  const [extensions, setExtensions] = useState<chrome.management.ExtensionInfo[]>([]);
  const [session, setSessionInfo] = useState<Session | null>(null);
  const [sync, setSync] = useState<SyncStatus | null>(null);
  const [busy, setBusy] = useState(false);
  useEffect(() => {
    chrome.management.getAll().then(setExtensions);
    getSession().then(setSessionInfo);
    chrome.storage.local.get('sync.status').then((r) => setSync((r['sync.status'] as SyncStatus) ?? null));
  }, []);
  useEffect(() => {
    if (status?.update.state !== 'installing') return;
    const t = setInterval(refresh, 1500);
    return () => clearInterval(t);
  }, [status?.update.state]);

  const ublock = extensions.find((e) => e.name.startsWith('uBlock Origin') && e.enabled);
  const v = status?.settings.values ?? {};
  const days = status ? Math.floor((Date.now() - Date.parse(status.info.built)) / 86400000) : 0;
  const problems: string[] = [];
  if (extensions.length && !ublock) problems.push('uBlock Origin está desactivado.');
  if (status && v.httpsOnly !== true) problems.push('El modo solo HTTPS está desactivado.');
  if (status && v.dohMode === 'off') problems.push('Las consultas DNS viajan sin cifrar.');
  if (settings && !settings.blockThirdPartyCookies) problems.push('Las cookies de terceros están permitidas.');
  if (status && !status.updatesConfigured) problems.push('Esta compilación no recibe actualizaciones automáticas. Sin ellas, los fallos de seguridad de Chromium que se descubran no se corregirán aquí.');
  if (days > 30) problems.push(`Esta versión tiene ${days} días. Chromium publica correcciones de seguridad con más frecuencia.`);
  if (status?.update.state === 'available') problems.push(`Hay una actualización disponible: NOVA ${status.update.version}.`);

  const act = async (path: string) => {
    setBusy(true);
    await host(path).catch((e) => setError(text(e)));
    await refresh();
    setBusy(false);
  };
  const u = status?.update;
  const updateText = !status ? 'Consultando…'
    : !status.updatesConfigured ? 'Sin canal configurado'
    : { idle: 'Sin comprobar', current: 'Al día', available: `NOVA ${u!.version} disponible`, installing: 'Instalando…', ready: `NOVA ${u!.version} lista`, error: u!.error ?? 'Error' }[u!.state];

  const state = !status && !error ? '' : problems.length > 1 ? 'bad' : problems.length || error ? 'warn' : 'good';
  return (
    <>
      <h1>Security Center</h1>
      <p>El estado real de este navegador, leído de tu instalación.</p>
      <div class={`verdict ${state}`} role="status">
        <svg viewBox="0 0 20 20" aria-hidden="true"><path d="M10 2.500 4 4.800v4.400c0 3.900 2.500 6.700 6 8.300 3.500-1.600 6-4.400 6-8.300V4.800z" />{state === 'good' ? <path d="m7.300 9.800 2 2 3.600-3.900" /> : <path d="M10 7v3.500M10 13v.01" />}</svg>
        <div>
          <strong>{error ? 'No se pudo comprobar todo' : problems.length === 0 ? 'Todo en orden' : problems.length === 1 ? 'Hay un punto que revisar' : `Hay ${problems.length} puntos que revisar`}</strong>
          {error && <p>{error}</p>}
          {problems.map((p) => <p key={p}>{p}</p>)}
        </div>
      </div>

      <h2>Versiones</h2>
      <div class="card">
        <dl>
          <Fact name="NOVA" value={status?.nova ?? '–'} hint={status && `Preparada el ${new Date(status.info.built).toLocaleDateString('es')}`} />
          <Fact name="Chromium" value={status?.info.chromium ?? '–'} />
          <Fact name="uBlock Origin" value={ublock?.version ?? 'Desactivado'} state={ublock ? 'good' : 'bad'} />
          <Fact name="Actualizaciones" value={updateText} state={status ? (status.updatesConfigured && u!.state !== 'error' ? 'good' : 'warn') : undefined}
            />
        </dl>
        {status?.updatesConfigured && (
          <div class="actions">
            <button disabled={busy || u!.state === 'installing'} onClick={() => act('update/check')}>Buscar actualizaciones</button>
            {u!.state === 'available' && <button class="primary" disabled={busy} onClick={() => act('update/install')}>Instalar NOVA {u!.version}</button>}
            {u!.state === 'ready' && <button class="primary" onClick={() => act('restart')}>Reiniciar para terminar</button>}
          </div>
        )}
      </div>

      <h2>Protecciones</h2>
      <div class="card">
        <dl>
          <Fact name="Conexiones cifradas" value={v.httpsOnly ? 'Solo HTTPS' : 'HTTPS preferente'} state={v.httpsOnly ? 'good' : 'warn'} />
          <Fact name="DNS" value={{ secure: 'Cifrado', automatic: 'Cifrado si es posible', off: 'Sin cifrar' }[v.dohMode as string] ?? '–'} state={v.dohMode === 'secure' ? 'good' : 'warn'} />
          <Fact name="Cookies de terceros" value={settings?.blockThirdPartyCookies ? 'Bloqueadas' : 'Permitidas'} state={settings?.blockThirdPartyCookies ? 'good' : 'warn'} />
          <Fact name="Huella digital" value={v.fingerprintNoise === false ? 'Sin protección' : 'Protegida con ruido'} state={v.fingerprintNoise === false ? 'warn' : 'good'} />
          <Fact name="Extensiones activas" value={String(extensions.filter((e) => e.enabled && e.type === 'extension').length)} />
          <Fact name="NOVA Sync" value={!session ? 'Sin iniciar sesión' : !sync ? 'Pendiente' : sync.ok ? `Al día, ${new Date(sync.at).toLocaleTimeString('es', { hour: '2-digit', minute: '2-digit' })}` : 'Con errores'}
            hint={sync && !sync.ok ? sync.error : undefined} state={session ? (sync?.ok === false ? 'warn' : 'good') : undefined} />
        </dl>
      </div>
      <p class="note">Esta versión no incluye Google Safe Browsing. Los sitios peligrosos conocidos los bloquean las listas de uBlock Origin, que cubren menos.</p>
    </>
  );
}

// ---- Privacy ----------------------------------------------------------------

const DNS: [string, string][] = [
  ['https://dns.quad9.net/dns-query', 'Quad9 (bloquea sitios dañinos)'],
  ['https://cloudflare-dns.com/dns-query', 'Cloudflare'],
  ['https://dns.mullvad.net/dns-query', 'Mullvad'],
  ['https://dns.adguard-dns.com/dns-query', 'AdGuard (bloquea anuncios)'],
];
const RANGES: [number, string][] = [[1, 'La última hora'], [24, 'El último día'], [168, 'La última semana'], [0, 'Todo']];

function Privacy() {
  const { status, error, set, values: v, setError } = useHost();
  const [settings, change] = useSettings();
  const [range, setRange] = useState(1);
  const [done, setDone] = useState('');
  if (!settings) return null;
  const clear = async (what: chrome.browsingData.DataTypeSet, name: string) => {
    await chrome.browsingData.remove({ since: range ? Date.now() - range * 3600000 : 0 }, what);
    setDone(`${name}: borrado.`);
  };
  const known = DNS.some(([u]) => u === v.dohTemplate);
  return (
    <>
      <h1>Privacidad</h1>
      <p>NOVA no recoge datos de uso ni muestra publicidad. Estos ajustes limitan lo que pueden saber los sitios y tu red.</p>
      <h2>Sitios web</h2>
      <div class="card">
        <Toggle label="Bloquear cookies de terceros" value={settings.blockThirdPartyCookies} onChange={(blockThirdPartyCookies) => change({ blockThirdPartyCookies })} />
        <Toggle label="Ocultar tu dirección local en WebRTC" hint="Las videollamadas siguen funcionando" value={settings.webrtcProtect} onChange={(webrtcProtect) => change({ webrtcProtect })} />
        <Toggle label="No conectar con páginas antes de abrirlas" hint="Más privado y un poco más lento" value={settings.noPreconnect} onChange={(noPreconnect) => change({ noPreconnect })} />
        {status && (
          <>
            <Toggle label="Proteger contra huella digital" hint="Añade ruido a lienzos, audio y datos del equipo" value={v.fingerprintNoise !== false} onChange={(x) => set({ fingerprintNoise: x })} />
            <Toggle label="Pedir que no se vendan tus datos" hint="Envía la señal Global Privacy Control" value={v.globalPrivacyControl === true} onChange={(x) => set({ globalPrivacyControl: x })} />
          </>
        )}
      </div>
      {status && (
        <>
          <h2>Conexión</h2>
          <div class="card">
            <Toggle label="Solo HTTPS" hint="Avisa antes de abrir un sitio sin cifrar" value={v.httpsOnly === true} onChange={(x) => set({ httpsOnly: x })} />
            <Select label="DNS cifrado" value={v.dohMode ?? 'automatic'} options={[['secure', 'Siempre'], ['automatic', 'Si es posible'], ['off', 'Desactivado']]}
              hint="En «Siempre», algunas redes de hotel o empresa pueden no funcionar" onChange={(dohMode) => set({ dohMode })} />
            {v.dohMode === 'secure' && (
              <Select label="Proveedor de DNS" value={v.dohTemplate ?? ''} options={known ? DNS : [[v.dohTemplate ?? '', v.dohTemplate || 'Sin elegir'], ...DNS]} onChange={(dohTemplate) => set({ dohTemplate })} />
            )}
          </div>
          <h2>Vídeo y música protegidos</h2>
          <div class="card">
            <Toggle label="Permitir contenido protegido (DRM)" hint="La primera vez que un sitio lo pida, NOVA te preguntará antes de instalar Widevine, el módulo de Google. Después, recarga la página" value={v.protectedContent !== false} onChange={(x) => set({ protectedContent: x })} />
            {v.protectedContent !== false && (
              <Toggle label="Usar los archivos originales del motor" hint="Actívalo si un servicio como Netflix o Disney+ rechaza NOVA: algunos solo aceptan un navegador con sus archivos firmados. A cambio, las barras tienen esquinas menos redondas y el motor muestra su propio icono, el de Helium" value={v.originalEngine === true} onChange={(x) => set({ originalEngine: x })} />
            )}
          </div>
          <RestartNotice pending={status.settings.pending} say={(e) => setError(text(e))} />
        </>
      )}
      {error && <p class="error">{error}</p>}
      <h2>Borrar datos</h2>
      <div class="card">
        <Select label="Periodo" value={range} options={RANGES} onChange={setRange} />
        <div class="actions">
          <button onClick={() => clear({ history: true, downloads: true }, 'Historial')}>Borrar historial</button>
          <button onClick={() => clear({ cache: true, cacheStorage: true }, 'Caché')}>Borrar caché</button>
          <button onClick={() => clear({ cookies: true, localStorage: true, indexedDB: true, serviceWorkers: true }, 'Cookies y sesiones')}>Borrar cookies y sesiones</button>
        </div>
        {done && <p class="note" role="status">{done}</p>}
      </div>
      <div class="actions">
        <button onClick={() => chrome.windows.create({ incognito: true })}>Abrir ventana privada</button>
        <button onClick={() => openPage('chrome://settings/privacy')}>Más ajustes de privacidad</button>
      </div>
    </>
  );
}

// ---- Permissions --------------------------------------------------------------

const PERMISSIONS = {
  camera: 'Cámara', microphone: 'Micrófono', location: 'Ubicación', notifications: 'Notificaciones',
  popups: 'Ventanas emergentes', automaticDownloads: 'Descargas automáticas', javascript: 'JavaScript', images: 'Imágenes',
} as const;
type Permission = keyof typeof PERMISSIONS;
interface Rule { site: string; permission: Permission; setting: 'allow' | 'block' | 'ask' }
const CAN_ASK: Permission[] = ['camera', 'microphone', 'location', 'notifications', 'automaticDownloads'];

async function applyRules(rules: Rule[]) {
  const cs = chrome.contentSettings as any;
  // Clearing and writing again is the only way the API offers to remove one rule.
  for (const permission of Object.keys(PERMISSIONS) as Permission[]) {
    await cs[permission]?.clear({});
    for (const r of rules.filter((x) => x.permission === permission)) {
      await cs[permission].set({ primaryPattern: r.site === '*' ? '<all_urls>' : `*://${r.site}/*`, setting: r.setting });
    }
  }
}

function Permissions() {
  const [rules, setRules] = useState<Rule[]>([]);
  const [site, setSite] = useState('');
  const [permission, setPermission] = useState<Permission>('notifications');
  const [setting, setSetting] = useState<Rule['setting']>('block');
  const [error, setError] = useState('');
  useEffect(() => void chrome.storage.local.get('rules').then((r) => setRules((r.rules as Rule[]) ?? [])), []);
  const save = async (next: Rule[]) => {
    try {
      await applyRules(next);
      await chrome.storage.local.set({ rules: next });
      setRules(next);
      setError('');
    } catch (e) {
      setError(text(e));
      await applyRules(rules).catch(() => {});
    }
  };
  const add = (e: Event) => {
    e.preventDefault();
    let name = '*';
    if (site.trim() && site.trim() !== '*') {
      try {
        name = new URL(site.includes('://') ? site : `https://${site.trim()}`).hostname;
      } catch {
        return setError('Escribe un sitio, por ejemplo ejemplo.com.');
      }
    }
    const value = setting === 'ask' && !CAN_ASK.includes(permission) ? 'block' : setting;
    save([...rules.filter((r) => !(r.site === name && r.permission === permission)), { site: name, permission, setting: value }]);
    setSite('');
  };
  const names = { allow: 'Permitir', block: 'Bloquear', ask: 'Preguntar' };
  return (
    <>
      <h1>Permisos</h1>
      <p>Reglas que NOVA aplica por encima de lo que elijas en cada sitio. Deja el sitio vacío para que valga en todos.</p>
      <form class="card" onSubmit={add}>
        <Row label="Sitio"><input value={site} placeholder="Todos los sitios" onInput={(e) => setSite(e.currentTarget.value)} /></Row>
        <Select label="Permiso" value={permission} options={Object.entries(PERMISSIONS) as [Permission, string][]} onChange={setPermission} />
        <Select label="Acción" value={setting} options={(['block', 'allow', 'ask'] as const).filter((s) => s !== 'ask' || CAN_ASK.includes(permission)).map((s) => [s, names[s]])} onChange={setSetting} />
        <div class="actions"><button class="primary">Añadir regla</button><button type="button" onClick={() => openPage('chrome://settings/content')}>Ver permisos por sitio</button></div>
      </form>
      {error && <p class="error">{error}</p>}
      <h2>Reglas</h2>
      <div class="card">
        {!rules.length && <p class="note">No hay reglas. Cada sitio te preguntará cuando necesite un permiso.</p>}
        {rules.map((r) => (
          <div class="fact" key={`${r.site}/${r.permission}`}>
            <span class="name">{r.site === '*' ? 'Todos los sitios' : r.site}<small>{names[r.setting]} · {PERMISSIONS[r.permission]}</small></span>
            <button onClick={() => save(rules.filter((x) => x !== r))}>Eliminar</button>
          </div>
        ))}
      </div>
    </>
  );
}

// ---- Performance ----------------------------------------------------------------

function Performance() {
  const { status, set, values: v, setError, error } = useHost();
  const [settings, change] = useSettings();
  const [tabs, setTabs] = useState<chrome.tabs.Tab[]>([]);
  const [memory, setMemory] = useState<chrome.system.memory.MemoryInfo | null>(null);
  const [site, setSite] = useState('');
  const refresh = () => {
    chrome.tabs.query({}).then(setTabs);
    chrome.system.memory.getInfo().then(setMemory);
  };
  useEffect(() => {
    refresh();
    const t = setInterval(() => !document.hidden && refresh(), 4000);
    return () => clearInterval(t);
  }, []);
  if (!settings) return null;
  const asleep = tabs.filter((t) => t.discarded).length;
  const gb = (n: number) => `${(n / 1024 ** 3).toLocaleString('es', { maximumFractionDigits: 1 })} GB`;
  const addException = (e: Event) => {
    e.preventDefault();
    const name = site.trim().toLowerCase().replace(/^https?:\/\//, '').replace(/\/.*$/, '');
    if (name) change({ suspendExceptions: [...new Set([...settings.suspendExceptions, name])] });
    setSite('');
  };
  return (
    <>
      <h1>Rendimiento</h1>
      <p>Las pestañas que no usas se suspenden para liberar memoria. Vuelven a cargarse al abrirlas.</p>
      <div class="card">
        <dl>
          <Fact name="Pestañas" value={`${tabs.length - asleep} activas, ${asleep} suspendidas`} />
          {memory && <Fact name="Memoria libre del equipo" value={`${gb(memory.availableCapacity)} de ${gb(memory.capacity)}`} />}
        </dl>
        <div class="actions"><button onClick={() => suspendIdleTabs(true).then(refresh)}>Suspender las pestañas en segundo plano</button></div>
      </div>
      <h2>Suspensión</h2>
      <div class="card">
        <Toggle label="Suspender pestañas inactivas" hint="Nunca la activa, las fijadas ni las que suenan" value={settings.suspendTabs} onChange={(suspendTabs) => change({ suspendTabs })} />
        {settings.suspendTabs && (
          <Select label="Después de" value={settings.suspendAfter} options={[[15, '15 minutos'], [45, '45 minutos'], [120, '2 horas'], [480, '8 horas']]}
            hint="Con poca memoria libre se adelanta a 5 minutos" onChange={(suspendAfter) => change({ suspendAfter })} />
        )}
        <form class="row" onSubmit={addException}>
          <span class="name">No suspender nunca</span>
          <input value={site} placeholder="ejemplo.com" aria-label="Sitio que no se suspende" onInput={(e) => setSite(e.currentTarget.value)} />
          <button>Añadir</button>
        </form>
        {settings.suspendExceptions.map((x) => (
          <div class="fact" key={x}><span class="name">{x}</span><button onClick={() => change({ suspendExceptions: settings.suspendExceptions.filter((y) => y !== x) })}>Eliminar</button></div>
        ))}
      </div>
      {status && (
        <>
          <h2>Motor</h2>
          <div class="card">
            <Toggle label="Aceleración gráfica" hint="Desactívala solo si ves fallos en pantalla" value={v.hardwareAcceleration !== false} onChange={(x) => set({ hardwareAcceleration: x })} />
            <Toggle label="Ahorro de memoria de Chromium" value={v.memorySaver !== 0} onChange={(x) => set({ memorySaver: x ? 2 : 0 })} />
          </div>
          <RestartNotice pending={status.settings.pending} say={(e) => setError(text(e))} />
        </>
      )}
      {error && <p class="error">{error}</p>}
    </>
  );
}

// ---- Extensions -----------------------------------------------------------------

/** The engine's own modified copy, which NOVA replaces with the original. */
const ENGINE_UBLOCK = 'blockjmkbacgjkknlgpkjjiijinjdanf';

function Extensions() {
  const { status, set, values: v } = useHost();
  const [list, setList] = useState<chrome.management.ExtensionInfo[]>([]);
  const refresh = () => chrome.management.getAll().then((l) => setList(l.filter((e) => e.type === 'extension' && e.id !== ENGINE_UBLOCK).sort((a, b) => a.name.localeCompare(b.name))));
  useEffect(() => {
    refresh();
    const events = [chrome.management.onInstalled, chrome.management.onUninstalled, chrome.management.onEnabled, chrome.management.onDisabled] as any[];
    events.forEach((e) => e.addListener(refresh));
    return () => events.forEach((e) => e.removeListener(refresh));
  }, []);
  return (
    <>
      <h1>Extensiones</h1>
      <p>NOVA acepta extensiones de Chromium, incluidas las que usan Manifest V2.</p>
      <div class="actions">
        <button class="primary" onClick={() => openPage('https://chromewebstore.google.com/')}>Abrir Chrome Web Store</button>
        <button onClick={() => openPage('chrome://extensions/')}>Administrar e instalar las tuyas</button>
        <button onClick={() => openPage('chrome://extensions/shortcuts')}>Atajos de teclado</button>
      </div>
      <div class="card">
        {list.map((e) => (
          <div class="fact ext" key={e.id}>
            <img src={e.icons?.at(-1)?.url ?? 'icons/48.png'} alt="" />
            <span class="name">{e.name}<small>{e.version}</small></span>
            {e.optionsUrl && e.enabled && <button onClick={() => openPage(e.optionsUrl)}>Opciones</button>}
            <input type="checkbox" class="switch" role="switch" aria-label={`Activar ${e.name}`} checked={e.enabled}
              disabled={!e.mayDisable || e.id === chrome.runtime.id} onChange={(x) => chrome.management.setEnabled(e.id, x.currentTarget.checked).catch(refresh)} />
          </div>
        ))}
      </div>
      {status && (
        <>
          <h2>Tienda</h2>
          <div class="card">
            <Toggle label="Instalar y actualizar desde Chrome Web Store" hint="Tu equipo habla directamente con Google y solo envía el identificador y la versión de cada extensión"
              value={v.extensionStore !== false} onChange={(x) => set({ extensionStore: x })} />
          </div>
        </>
      )}
    </>
  );
}

// ---- Sync -------------------------------------------------------------------------

function Sync() {
  const [session, setLocal] = useState<Session | null | undefined>();
  const [status, setStatus] = useState<SyncStatus | null>(null);
  const load = async () => {
    setLocal(await getSession());
    setStatus(((await chrome.storage.local.get('sync.status'))['sync.status'] as SyncStatus) ?? null);
  };
  useEffect(() => {
    load();
    chrome.storage.onChanged.addListener(load);
    return () => chrome.storage.onChanged.removeListener(load);
  }, []);
  if (session === undefined) return null;
  return (
    <>
      <h1>Sincronización</h1>
      <p>Tus datos se cifran en este equipo. El servidor guarda bloques que no puede leer, y quien lo administre tampoco.</p>
      {session ? <Account session={session} status={status} /> : <SignIn />}
    </>
  );
}

function SignIn() {
  const [mode, setMode] = useState<'login' | 'register'>('login');
  const [f, setF] = useState({ server: '', name: '', password: '', repeat: '', invite: '' });
  const [error, setError] = useState('');
  const [busy, setBusy] = useState(false);
  const field = (key: keyof typeof f, label: string, type: 'text' | 'password' = 'text', extra: Record<string, unknown> = {}) => (
    <Row label={label}><input type={type as 'text'} value={f[key]} required onInput={(e) => setF({ ...f, [key]: e.currentTarget.value })} {...extra} /></Row>
  );
  const submit = async (e: Event) => {
    e.preventDefault();
    if (mode === 'register' && f.password !== f.repeat) return setError('Las contraseñas no coinciden.');
    setBusy(true);
    setError('');
    try {
      await setSession(mode === 'login' ? await login(f.server, f.name, f.password) : await register(f.server, f.name, f.password, f.invite));
      await syncNow();
    } catch (x) {
      setError(x instanceof DOMException ? 'El servidor devolvió datos que no se pueden descifrar.' : text(x));
      setBusy(false);
    }
  };
  return (
    <form class="card" onSubmit={submit}>
      {field('server', 'Servidor', 'text', { placeholder: 'nova-sync.tu-cuenta.workers.dev', spellcheck: false })}
      {field('name', 'Nombre de la cuenta', 'text', { autocomplete: 'username' })}
      {field('password', 'Contraseña', 'password', { autocomplete: mode === 'login' ? 'current-password' : 'new-password', minLength: mode === 'register' ? 12 : undefined })}
      {mode === 'register' && field('repeat', 'Repite la contraseña', 'password', { autocomplete: 'new-password' })}
      {mode === 'register' && field('invite', 'Código de invitación', 'text', { required: false })}
      {mode === 'register' && <p class="note">Guarda bien la contraseña. Nadie puede recuperarla, y sin ella los datos cifrados se pierden.</p>}
      {error && <p class="error" role="alert">{error}</p>}
      <div class="actions">
        <button class="primary" disabled={busy}>{busy ? 'Cifrando…' : mode === 'login' ? 'Iniciar sesión' : 'Crear cuenta'}</button>
        <button type="button" onClick={() => { setMode(mode === 'login' ? 'register' : 'login'); setError(''); }}>{mode === 'login' ? 'Crear una cuenta' : 'Ya tengo cuenta'}</button>
      </div>
    </form>
  );
}

function Account({ session, status }: { session: Session; status: SyncStatus | null }) {
  const [busy, setBusy] = useState(false);
  const [p, setP] = useState({ current: '', next: '' });
  const [message, setMessage] = useState('');
  const [confirming, setConfirming] = useState(false);
  const run = (fn: () => Promise<unknown>, done = '') => async (e: Event) => {
    e.preventDefault();
    setBusy(true);
    setMessage('');
    await fn().then(() => setMessage(done), (x) => setMessage(text(x)));
    setBusy(false);
  };
  return (
    <>
      <div class="card">
        <dl>
          <Fact name="Cuenta" value={session.name} hint={new URL(session.server).host} />
          <Fact name="NOVA" hint="Temas, fondos, iconos, widgets y ajustes" value={!status ? 'Pendiente' : status.ok ? `Al día, ${new Date(status.at).toLocaleTimeString('es', { hour: '2-digit', minute: '2-digit' })}` : status.error!} state={!status ? undefined : status.ok ? 'good' : 'bad'} />
        </dl>
        <div class="actions">
          <button class="primary" disabled={busy} onClick={run(syncNow)}>Sincronizar ahora</button>
          <button disabled={busy} onClick={run(async () => { await logout(session).catch(() => {}); await setSession(null); })}>Cerrar sesión</button>
        </div>
      </div>
      <Included />
      <Devices session={session} />
      <h2>Contraseña</h2>
      <form class="card" onSubmit={run(() => changePassword(session, p.current, p.next).then(() => setP({ current: '', next: '' })), 'Contraseña cambiada. Los demás equipos tendrán que iniciar sesión.')}>
        <Row label="Contraseña actual"><input type="password" required autocomplete="current-password" value={p.current} onInput={(e) => setP({ ...p, current: e.currentTarget.value })} /></Row>
        <Row label="Contraseña nueva"><input type="password" required minLength={12} autocomplete="new-password" value={p.next} onInput={(e) => setP({ ...p, next: e.currentTarget.value })} /></Row>
        <div class="actions">
          <button disabled={busy}>Cambiar contraseña</button>
          <button type="button" onClick={() => setConfirming(!confirming)}>Eliminar la cuenta</button>
        </div>
        {confirming && (
          <div class="note">
            <p>Se borrarán del servidor la cuenta y todos sus datos. No se puede deshacer. Escribe tu contraseña actual arriba y confirma.</p>
            <div class="actions"><button type="button" disabled={!p.current || busy} onClick={run(async () => { await deleteAccount(session, p.current); await setSession(null); })}>Eliminar la cuenta y sus datos</button></div>
          </div>
        )}
        {message && <p class="note" role="status">{message}</p>}
      </form>
    </>
  );
}

const INCLUDE: [keyof Include, string, string?][] = [
  ['bookmarks', 'Marcadores'], ['tabs', 'Pestañas abiertas'], ['history', 'Historial', 'Los últimos 30 días'],
];

function Included() {
  const [include, set] = useState<Include | null>(null);
  const [name, setName] = useState('');
  useEffect(() => {
    getInclude().then(set);
    thisDevice().then((d) => setName(d.name));
  }, []);
  if (!include) return null;
  const change = (key: keyof Include, value: boolean) => {
    const next = { ...include, [key]: value };
    set(next);
    setInclude(next).then(syncNow);
  };
  return (
    <>
      <h2>Qué se sincroniza desde este equipo</h2>
      <div class="card">
        {INCLUDE.map(([key, label, hint]) => <Toggle key={key} label={label} hint={hint} value={include[key]} onChange={(x) => change(key, x)} />)}
        <Row label="Nombre de este equipo"><input value={name} maxLength={60} onInput={(e) => setName(e.currentTarget.value)}
          onChange={async () => chrome.storage.local.set({ 'sync.device': { ...(await thisDevice()), name: name.trim() || 'Este equipo' } })} /></Row>
        <p class="note">Las contraseñas no se sincronizan: este motor no incluye gestor de contraseñas.</p>
      </div>
    </>
  );
}

function Devices({ session }: { session: Session }) {
  const [devices, setDevices] = useState<Device[] | null>(null);
  const [error, setError] = useState('');
  const [query, setQuery] = useState('');
  const refresh = () => keyOf(session).then((key) => otherDevices(session, key)).then(setDevices, (e) => setError(text(e)));
  useEffect(() => void refresh(), []);
  const words = query.toLowerCase().split(/\s+/).filter(Boolean);
  const found = words.length && devices
    ? devices.flatMap((d) => d.history).filter((h) => words.every((w) => `${h.t} ${h.u}`.toLowerCase().includes(w))).sort((a, b) => b.at - a.at).slice(0, 40)
    : [];
  const link = (p: Page) => <a class="page" href={p.u} target="_blank" rel="noreferrer">{p.t || p.u}<small>{new URL(p.u).host}</small></a>;
  return (
    <>
      <h2>Otros equipos</h2>
      <div class="card">
        {error && <p class="error">{error}</p>}
        {devices && !devices.length && <p class="note">Cuando inicies sesión en otro equipo, aquí verás sus pestañas y su historial.</p>}
        {devices?.map((d) => (
          <details key={d.id}>
            <summary>{d.name}<small>{d.tabs.length === 1 ? '1 pestaña' : `${d.tabs.length} pestañas`} · {new Date(d.at).toLocaleString('es', { dateStyle: 'short', timeStyle: 'short' })}</small></summary>
            {d.tabs.map(link)}
            <div class="actions"><button onClick={() => forgetDevice(session, d.id).then(refresh, (e) => setError(text(e)))}>Quitar este equipo</button></div>
          </details>
        ))}
        {devices?.some((d) => d.history.length) && (
          <Row label="Buscar en su historial"><input type="search" value={query} onInput={(e) => setQuery(e.currentTarget.value)} /></Row>
        )}
        {found.map(link)}
        {words.length > 0 && !found.length && <p class="note">Sin resultados.</p>}
      </div>
    </>
  );
}

// ---- About --------------------------------------------------------------------------

function About() {
  const { status } = useHost();
  return (
    <>
      <h1>NOVA Browser</h1>
      <p>Gratuito, sin publicidad, sin suscripciones y sin venta de datos.</p>
      <div class="card">
        <dl>
          <Fact name="NOVA" value={status?.nova ?? '–'} />
          <Fact name="Chromium" value={status?.info.chromium ?? '–'} />
          <Fact name="Base" value={status?.info.engine ?? '–'} />
        </dl>
      </div>
      <h2>Software libre que lo hace posible</h2>
      <div class="card">
        {[
          ['Chromium', 'The Chromium Authors · BSD-3-Clause', 'https://www.chromium.org/'],
          ['Helium', 'The Helium Authors (imput) · GPL-3.0. NOVA modifica su nombre, sus iconos y su configuración.', 'https://github.com/imputnet/helium'],
          ['ungoogled-chromium', 'The ungoogled-chromium Authors · BSD-3-Clause', 'https://github.com/ungoogled-software/ungoogled-chromium'],
          ['uBlock Origin', 'Raymond Hill y colaboradores · GPL-3.0', 'https://github.com/gorhill/uBlock'],
          ['Preact', 'Jason Miller y colaboradores · MIT', 'https://preactjs.com/'],
        ].map(([name, credit, url]) => (
          <div class="fact" key={name}><span class="name">{name}<small>{credit}</small></span><a class="button" href={url}>Ver</a></div>
        ))}
      </div>
      <p class="note">NOVA es un proyecto independiente, sin relación con Google, Apple ni los autores de Helium. Se distribuye con licencia GPL-3.0 y sin garantía.</p>
      <div class="actions"><button onClick={() => openPage('chrome://credits/')}>Todas las licencias</button></div>
    </>
  );
}

// ---- shell --------------------------------------------------------------------------

function Hub() {
  const read = () => (location.hash.slice(1) in SECTIONS ? (location.hash.slice(1) as Section) : 'seguridad');
  const [section, setSection] = useState<Section>(read);
  useEffect(() => {
    const go = () => setSection(read());
    addEventListener('hashchange', go);
    return () => removeEventListener('hashchange', go);
  }, []);
  const View = SECTIONS[section][1];
  return (
    <div class="hub">
      <nav aria-label="Secciones">
        <a class="brand" href="newtab.html"><img src="icons/128.png" alt="" />NOVA</a>
        {(Object.keys(SECTIONS) as Section[]).map((s) => <a key={s} href={`#${s}`} aria-current={s === section ? 'page' : undefined}><span class="mark" style={{ '--hue': MARKS[s][0] }} aria-hidden="true"><svg viewBox="0 0 20 20"><path d={MARKS[s][1]} /></svg></span>{SECTIONS[s][0]}</a>)}
      </nav>
      <main key={section}><View /></main>
    </div>
  );
}

const system = matchMedia('(prefers-color-scheme: dark)');
loadState().then(({ theme }) => {
  const root = document.documentElement;
  const paint = () => (root.dataset.scheme = theme.scheme === 'auto' ? (system.matches ? 'dark' : 'light') : theme.scheme);
  paint();
  system.addEventListener('change', paint);
  root.style.setProperty('--accent', theme.accent);
  root.style.setProperty('--on-accent', onAccent(theme.accent));
  root.dataset.motion = String(theme.motion);
  render(<Hub />, document.getElementById('app')!);
});
