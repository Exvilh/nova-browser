import { DEFAULT_LOOK, type Look } from './color';
import { type Prefs, getPrefs, isOn, setPrefs, siteOf } from './prefs';

const $ = <T extends HTMLElement>(id: string) => document.getElementById(id) as T;
const systemDark = matchMedia('(prefers-color-scheme: dark)').matches;
document.documentElement.dataset.scheme = systemDark ? 'dark' : 'light';

const [tab] = await chrome.tabs.query({ active: true, currentWindow: true });
const site = siteOf(tab?.url ?? '');
let prefs: Prefs = await getPrefs();

async function save(patch: Partial<Prefs>) {
  prefs = { ...prefs, ...patch };
  paint();
  await setPrefs(prefs);
}

function paint() {
  $('site-name').textContent = site || 'Esta página no se puede modificar';
  const siteSwitch = $<HTMLInputElement>('site');
  siteSwitch.disabled = !site;
  siteSwitch.checked = !!site && isOn(prefs, site, systemDark);
  $<HTMLInputElement>('enabled').checked = prefs.enabled;
  $<HTMLSelectElement>('when').value = prefs.when;
  $('forget').hidden = !(site in prefs.sites);
  for (const key of ['brightness', 'contrast', 'warmth'] as const) {
    const input = $<HTMLInputElement>(key);
    input.value = String(prefs.look[key]);
    const at = ((prefs.look[key] - +input.min) / (+input.max - +input.min)) * 100;
    input.style.setProperty('--at', `${at}%`);
  }
}

$('site').addEventListener('change', (e) => save({ sites: { ...prefs.sites, [site]: (e.target as HTMLInputElement).checked } }));
$('enabled').addEventListener('change', (e) => save({ enabled: (e.target as HTMLInputElement).checked }));
$('when').addEventListener('change', (e) => save({ when: (e.target as HTMLSelectElement).value as Prefs['when'] }));
$('forget').addEventListener('click', () => {
  const { [site]: _, ...sites } = prefs.sites;
  save({ sites });
});
$('reset').addEventListener('click', () => save({ look: DEFAULT_LOOK }));
for (const key of ['brightness', 'contrast', 'warmth'] as (keyof Look)[]) {
  $(key).addEventListener('input', (e) => save({ look: { ...prefs.look, [key]: +(e.target as HTMLInputElement).value } }));
}
paint();
