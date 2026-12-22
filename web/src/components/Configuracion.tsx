// Contenido del diálogo de Configuración: preferencias reales del cliente, conexiones y estado del sistema.
import { Bell, BellOff, Eye, Lock, Palette, X } from 'lucide-react';
import { lazy, Suspense, useState, type KeyboardEvent } from 'react';
import { api } from '../lib/api';
import { useApp } from '../lib/app';
import { formatWhen, SCOPE_LABELS } from '../lib/format';
import type { ScopeFilter } from '../lib/types';
import { Google } from './Station';
import { Button, ErrorBox, IconButton, IconTile, Loading, SectionHead, Segmented } from './ui';

const SystemPanel = lazy(() => import('./SystemPanel').then((m) => ({ default: m.SystemPanel })));

export type ThemeChoice = 'dark' | 'light' | 'auto';
export type SettingsTab = 'preferences' | 'google' | 'system';
const TABS: ReadonlyArray<readonly [SettingsTab, string]> = [
  ['preferences', 'Preferencias'],
  ['google', 'Google'],
  ['system', 'Sistema'],
];

type Props = { tab: SettingsTab; setTab: (t: SettingsTab) => void; theme: ThemeChoice; setTheme: (t: ThemeChoice) => void; onClose: () => void };

export function Configuracion({ tab, setTab, theme, setTheme, onClose }: Props) {
  const { scope } = useApp();
  const onKeyDown = (e: KeyboardEvent) => {
    const at = TABS.findIndex(([k]) => k === tab);
    const to = { ArrowLeft: at - 1 + TABS.length, ArrowRight: at + 1, Home: 0, End: TABS.length - 1 }[e.key];
    if (to === undefined) return;
    e.preventDefault();
    const next = TABS[to % TABS.length]![0];
    setTab(next);
    document.getElementById(`settings-tab-${next}`)?.focus();
  };
  return (
    <>
      <div className="mb-3 flex items-center justify-between gap-2">
        <div>
          <p className="silo-eyebrow">Sistema</p>
          <h2 id="workspace-settings-title" className="silo-title">Configuración</h2>
        </div>
        <IconButton icon={X} label="Cerrar" onClick={onClose} />
      </div>
      <div role="tablist" aria-label="Secciones de configuración" className="mb-4 flex flex-wrap gap-1.5" onKeyDown={onKeyDown}>
        {TABS.map(([key, label]) => (
          <button
            key={key}
            id={`settings-tab-${key}`}
            type="button"
            role="tab"
            aria-selected={tab === key}
            aria-controls={`settings-panel-${key}`}
            tabIndex={tab === key ? 0 : -1}
            onClick={() => setTab(key)}
            className={tab === key ? 'silo-chip !border-transparent !bg-fg !text-canvas' : 'silo-chip'}
          >
            {label}
          </button>
        ))}
      </div>
      <div id={`settings-panel-${tab}`} role="tabpanel" aria-labelledby={`settings-tab-${tab}`} tabIndex={0} className="min-w-0">
        {tab === 'preferences' ? <Preferencias theme={theme} setTheme={setTheme} /> : null}
        {tab === 'google' ? <Google key={scope} /> : null}
        {tab === 'system' ? (
          <Suspense fallback={<Loading label="Cargando sistema…" />}>
            <SystemPanel />
          </Suspense>
        ) : null}
      </div>
    </>
  );
}

function Preferencias({ theme, setTheme }: { theme: ThemeChoice; setTheme: (t: ThemeChoice) => void }) {
  const { scope, setScope, mutedUntil, setMutedUntil } = useApp();
  // Un aviso flotante quedaría detrás del diálogo.
  const [error, setError] = useState('');
  const [busy, setBusy] = useState(false);
  const muted = Boolean(mutedUntil && new Date(mutedUntil).getTime() > Date.now());
  const silence = async (hours: number) => {
    setBusy(true);
    setError('');
    try {
      setMutedUntil((await api<{ mutedUntil: string | null }>('/silence', { method: 'POST', body: { hours } })).mutedUntil);
    } catch (err) {
      setError(err instanceof Error ? err.message : 'No se pudieron cambiar los avisos');
    } finally {
      setBusy(false);
    }
  };
  return (
    <div className="space-y-6">
      <section>
        <SectionHead title="Preferencias" />
        <ul className="silo-list">
          <li className="flex flex-wrap items-center gap-3 py-3">
            <IconTile icon={Palette} />
            <div className="min-w-32 flex-1">
              <b className="font-semibold">Tema</b>
              <p className="text-xs text-fg-3">Se guarda en este navegador</p>
            </div>
            <Segmented<ThemeChoice>
              label="Tema"
              size="sm"
              value={theme}
              onChange={setTheme}
              options={[
                { value: 'dark', label: 'Oscuro' },
                { value: 'light', label: 'Claro' },
                { value: 'auto', label: 'Automático' },
              ]}
            />
          </li>
          <li className="flex flex-wrap items-center gap-3 py-3">
            <IconTile icon={muted ? BellOff : Bell} tone="amber" />
            <div className="min-w-32 flex-1" aria-live="polite">
              <b className="font-semibold">Avisos</b>
              <p className="text-xs text-fg-3">{muted ? `En silencio hasta ${formatWhen(mutedUntil)}` : 'Activos'}</p>
            </div>
            <div className="flex flex-wrap gap-1.5" role="group" aria-label="Silenciar avisos">
              {[1, 3, 8, 24].map((h) => (
                <Button key={h} size="sm" disabled={busy} aria-label={`Silenciar ${h} ${h === 1 ? 'hora' : 'horas'}`} onClick={() => void silence(h)}>
                  {h} h
                </Button>
              ))}
              {muted ? (
                <Button size="sm" variant="tint" disabled={busy} onClick={() => void silence(0)}>
                  Reactivar
                </Button>
              ) : null}
            </div>
          </li>
          <li className="flex flex-wrap items-center gap-3 py-3">
            <IconTile icon={Eye} tone="violet" />
            <div className="min-w-32 flex-1">
              <b className="font-semibold">Ámbito</b>
              <p className="text-xs text-fg-3">Qué datos se muestran en la app</p>
            </div>
            <Segmented<ScopeFilter>
              label="Ámbito"
              size="sm"
              value={scope}
              onChange={setScope}
              options={[
                { value: 'all', label: 'Todo' },
                { value: 'work', label: SCOPE_LABELS.work },
                { value: 'personal', label: SCOPE_LABELS.personal },
              ]}
            />
          </li>
        </ul>
        {error ? <ErrorBox>{error}</ErrorBox> : null}
      </section>
      <section>
        <SectionHead title="Privacidad" />
        <div className="flex gap-3 text-sm text-fg-2">
          <IconTile icon={Lock} tone="neutral" />
          <div className="space-y-2">
            <p>El panel Silo responde con la selección visible del ámbito actual. No usa IA, no envía datos y se borra al cambiar de selección o recargar.</p>
            <p>Finanzas y Compras no se muestran en el ámbito Trabajo. Las consultas con IA son aparte y muestran su propio aviso de privacidad.</p>
          </div>
        </div>
      </section>
    </div>
  );
}
