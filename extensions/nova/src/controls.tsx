import type { ComponentChildren } from 'preact';

export function Row({ label, hint, children }: { label: string; hint?: string; children: ComponentChildren }) {
  return (
    <label class="row">
      <span class="name">{label}{hint && <small>{hint}</small>}</span>
      {children}
    </label>
  );
}

interface SliderProps {
  label: string; value: number; min: number; max: number; step?: number; unit?: string;
  onChange: (v: number, commit: boolean) => void;
}
export function Slider({ label, value, min, max, step = 1, unit = '', onChange }: SliderProps) {
  const shown = unit === '%' ? Math.round(value * 100) : Math.round(value * 100) / 100;
  return (
    <Row label={label}>
      <input type="range" min={min} max={max} step={step} value={value} style={{ '--at': `${((value - min) / (max - min)) * 100}%` }}
        onInput={(e) => onChange(+e.currentTarget.value, false)} onChange={(e) => onChange(+e.currentTarget.value, true)} />
      <output>{shown}{unit}</output>
    </Row>
  );
}

export function Toggle({ label, hint, value, onChange, disabled }: { label: string; hint?: string; value: boolean; disabled?: boolean; onChange: (v: boolean) => void }) {
  return (
    <Row label={label} hint={hint}>
      <input type="checkbox" class="switch" role="switch" checked={value} disabled={disabled} onChange={(e) => onChange(e.currentTarget.checked)} />
    </Row>
  );
}

export function Select<T extends string | number>({ label, hint, value, options, onChange }: {
  label: string; hint?: string; value: T; options: [T, string][]; onChange: (v: T) => void;
}) {
  return (
    <Row label={label} hint={hint}>
      <select value={String(value)} onChange={(e) => onChange(options.find(([v]) => String(v) === e.currentTarget.value)![0])}>
        {options.map(([v, name]) => <option key={v} value={String(v)}>{name}</option>)}
      </select>
    </Row>
  );
}

export function Color({ label, value, onChange, children }: { label: string; value: string; onChange: (v: string, commit: boolean) => void; children?: ComponentChildren }) {
  return (
    <Row label={label}>
      {children}
      <input type="color" value={value} onInput={(e) => onChange(e.currentTarget.value, false)} onChange={(e) => onChange(e.currentTarget.value, true)} />
    </Row>
  );
}

export function pickFile(accept: string): Promise<File | null> {
  return new Promise((resolve) => {
    const input = document.createElement('input');
    input.type = 'file';
    input.accept = accept;
    input.onchange = () => resolve(input.files?.[0] ?? null);
    input.oncancel = () => resolve(null);
    input.click();
  });
}
