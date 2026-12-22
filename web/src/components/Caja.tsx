// Superficie de Finanzas y Compras. Equivale a `Panel` de ui.tsx sin la clase `silo-panel`:
// silo-panel.css (panel contextual) usa ese mismo nombre con posición fija y se impone sobre la base.
import type { ReactNode } from 'react';
import { cx, SectionHead } from './ui';

export const CAJA = 'silo-card rounded-2xl p-[13px] sm:p-4';

export function Caja({ title, mint = false, className, children }: { title?: string; mint?: boolean; className?: string; children: ReactNode }) {
  return (
    <section className={cx(CAJA, mint && 'silo-panel-mint', className)}>
      {title ? <SectionHead title={title} /> : null}
      {children}
    </section>
  );
}
