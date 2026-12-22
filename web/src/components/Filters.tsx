// Filtros de los listados: los secundarios quedan plegados y el botón dice cuántos hay activos.
import { Search, SlidersHorizontal, X } from 'lucide-react';
import { useId, useState, type ReactNode } from 'react';
import { Button, cx } from './ui';

export function useFilterPanel(active: number): { button: ReactNode; panel: (children: ReactNode) => ReactNode } {
  const [open, setOpen] = useState(false);
  const id = useId();
  return {
    button: (
      <Button size="sm" variant={active ? 'tint' : 'ghost'} icon={SlidersHorizontal} aria-expanded={open} aria-controls={open ? id : undefined} onClick={() => setOpen((v) => !v)}>
        Filtros
        {active ? (
          <span className="tabular-nums">
            {active}
            <span className="sr-only"> {active === 1 ? 'activo' : 'activos'}</span>
          </span>
        ) : null}
      </Button>
    ),
    panel: (children) =>
      open ? (
        <div id={id} role="group" aria-label="Filtros" className="silo-card flex flex-col gap-3 rounded-2xl p-3.5">
          {children}
        </div>
      ) : null,
  };
}

export function ClearFilters({ onClick }: { onClick: () => void }) {
  return (
    <Button size="sm" variant="ghost" icon={X} onClick={onClick} data-testid="clear-filters">
      Limpiar
    </Button>
  );
}

export function SearchField({ value, onChange, label, placeholder, className }: { value: string; onChange: (v: string) => void; label: string; placeholder: string; className?: string }) {
  return (
    <div className={cx('relative min-w-0', className)}>
      <Search className="pointer-events-none absolute top-1/2 left-3 size-3.5 -translate-y-1/2 text-fg-3" aria-hidden />
      <input type="search" className="input pl-8" placeholder={placeholder} aria-label={label} maxLength={200} autoComplete="off" value={value} onChange={(e) => onChange(e.target.value)} />
    </div>
  );
}
