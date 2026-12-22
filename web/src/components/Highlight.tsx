// Dato principal de una vista (uno por pantalla). No usa `Panel` de ui.tsx: su clase `silo-panel` es también la del
// panel contextual (silo-panel.css), que la saca del flujo de la página.
import type { ReactNode } from 'react';
import { cx } from './ui';

export function Highlight({ label, value, href, children, className }: { label: string; value: ReactNode; href?: string; children?: ReactNode; className?: string }) {
  const main = (
    <>
      <span className="block text-[12px] text-fg-3">{label}</span>
      <span className="silo-amount block">{value}</span>
    </>
  );
  return (
    <section aria-label={label} className={cx('silo-kpi-featured flex flex-wrap items-end justify-between gap-x-6 gap-y-3 rounded-2xl p-4', className)}>
      {href ? (
        <a href={href} className="rounded-lg hover:text-accent">
          {main}
        </a>
      ) : (
        <div>{main}</div>
      )}
      {children}
    </section>
  );
}
