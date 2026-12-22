// Formulario de pedido y restricciones: lo usan el alta y la edición de un encargo.
import { useRef, useState, type ReactNode } from 'react';
import { fromDraft, SPEC_FIELDS, specLabel, type CompareConstraints, type Currency, type EncargoDraft } from '../lib/encargos.js';
import { Button, ErrorBox, Field } from './ui';

export type EncargoBody = { goal: string; constraints: CompareConstraints };

export function EncargoForm({ initial, submitLabel, busy, locked, error, onSubmit, onCancel, children }: {
  initial: EncargoDraft;
  submitLabel: string;
  busy: boolean;
  /** Impide enviar (por ejemplo, hasta resolver un conflicto). */
  locked?: boolean;
  error?: string | null;
  onSubmit: (body: EncargoBody) => void;
  onCancel: () => void;
  /** Campos o avisos propios de cada uso, arriba del pedido. */
  children?: ReactNode;
}) {
  const [draft, setDraft] = useState(initial);
  const [invalid, setInvalid] = useState<string | null>(null);
  const goalRef = useRef<HTMLTextAreaElement>(null);
  const set = (patch: Partial<EncargoDraft>) => {
    setInvalid(null);
    setDraft((d) => ({ ...d, ...patch }));
  };
  // Las características que no conoce la web también se muestran: si no, se perderían al guardar.
  const extra = Object.keys(initial.specs).filter((k) => !SPEC_FIELDS.some((f) => f.key === k));
  const fields = [...SPEC_FIELDS, ...extra.map((key) => ({ key, label: specLabel(key), placeholder: '' }))];
  const message = invalid ?? error;

  return (
    <form
      className="flex flex-col gap-3"
      onSubmit={(e) => {
        e.preventDefault();
        if (busy || locked) return;
        const res = fromDraft(draft);
        if (res.ok) onSubmit(res.body);
        else {
          setInvalid(res.error);
          if (!draft.goal.trim()) goalRef.current?.focus();
        }
      }}
    >
      {children}
      <Field label="Pedido">
        <textarea ref={goalRef} className="input resize-y" rows={3} maxLength={2000} value={draft.goal} onChange={(e) => set({ goal: e.target.value })} />
      </Field>
      <div className="grid grid-cols-2 gap-2.5">
        <Field label="Precio máximo">
          <input className="input" inputMode="decimal" autoComplete="off" placeholder="1.500.000" value={draft.maxPrice} onChange={(e) => set({ maxPrice: e.target.value })} />
        </Field>
        <Field label="Moneda">
          <select className="input" value={draft.currency} onChange={(e) => set({ currency: e.target.value as '' | Currency })}>
            <option value="">Cualquiera</option>
            <option value="ARS">Pesos (ARS)</option>
            <option value="USD">Dólares (USD)</option>
          </select>
        </Field>
      </div>
      <fieldset>
        <legend className="mb-1.5 text-[0.75rem] font-medium text-fg-3">Características exigidas (opcional)</legend>
        <div className="grid grid-cols-2 gap-2.5 sm:grid-cols-4">
          {fields.map((f) => (
            <Field key={f.key} label={f.label}>
              <input className="input" autoComplete="off" maxLength={80} placeholder={f.placeholder} value={draft.specs[f.key] ?? ''} onChange={(e) => set({ specs: { ...draft.specs, [f.key]: e.target.value } })} />
            </Field>
          ))}
        </div>
      </fieldset>
      {message ? (
        <div role="alert">
          <ErrorBox>{message}</ErrorBox>
        </div>
      ) : null}
      <div className="flex justify-end gap-2">
        <Button variant="ghost" onClick={onCancel} disabled={busy}>
          Descartar
        </Button>
        <Button type="submit" variant="primary" loading={busy} disabled={locked ?? false}>
          {submitLabel}
        </Button>
      </div>
    </form>
  );
}
