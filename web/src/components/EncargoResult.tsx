// Resultado de una comparación: grupos equivalentes, totales, advertencias y descartes. Lo ficticio se marca siempre.
import { AlertTriangle, ExternalLink, FlaskConical } from 'lucide-react';
import { formatPrice, isDemo, shippingText, specLabel, stockText, type CompareResult, type RankedOffer } from '../lib/encargos.js';
import { formatWhen } from '../lib/format';
import { safeHref } from '../lib/markdown';
import { Badge, SectionHead } from './ui';

function Warnings({ items }: { items: string[] }) {
  if (!items.length) return null;
  return (
    <ul className="flex flex-col gap-1 text-[0.82rem] text-warn">
      {items.map((w, i) => (
        <li key={i} className="flex items-start gap-1.5">
          <AlertTriangle className="mt-1 size-3.5 shrink-0" aria-hidden />
          <span className="min-w-0 break-words">{w}</span>
        </li>
      ))}
    </ul>
  );
}

function OfferCard({ offer: o, demo }: { offer: RankedOffer; demo: boolean }) {
  const href = safeHref(o.url);
  const specs = Object.entries(o.specs);
  return (
    <li className="silo-card flex flex-col gap-2 rounded-xl p-3.5">
      <div className="flex flex-wrap items-start justify-between gap-x-4 gap-y-1">
        <div className="min-w-0 flex-1 basis-48">
          <p className="font-medium break-words text-fg">{o.title}</p>
          <p className="text-[0.82rem] break-words text-fg-3">{o.store}</p>
        </div>
        <div className="sm:text-right">
          <p className="text-[1.05rem] font-semibold tabular-nums">{o.total === null ? 'Total sin confirmar' : formatPrice(o.total, o.currency)}</p>
          <p className="text-[0.78rem] text-fg-3 tabular-nums">
            Precio {formatPrice(o.price, o.currency)} · {shippingText(o)}
          </p>
        </div>
      </div>
      <div className="flex flex-wrap gap-1.5">
        {demo ? <Badge tone="warn" icon={FlaskConical}>Oferta ficticia</Badge> : null}
        <Badge tone={o.inStock === null ? 'warn' : o.inStock ? 'ok' : 'danger'}>{stockText(o.inStock)}</Badge>
        {specs.map(([k, v]) => (
          <Badge key={k}>{`${specLabel(k)}: ${v}`}</Badge>
        ))}
      </div>
      <p className="text-[0.82rem] text-fg-2 tabular-nums">{o.installments ? `${o.installments.count} cuotas de ${formatPrice(o.installments.amount, o.currency)}` : 'Cuotas sin informar'}</p>
      <Warnings items={o.warnings} />
      <div className="flex flex-wrap items-center justify-between gap-2 text-[0.78rem] text-fg-3">
        <span>Precio visto {formatWhen(o.observedAt)}</span>
        {href ? (
          <a href={href} target="_blank" rel="noopener noreferrer" className="inline-flex min-h-8 items-center gap-1.5 font-medium text-accent hover:underline">
            {demo ? 'Enlace de demostración' : 'Ver oferta'}
            <ExternalLink className="size-3.5" aria-hidden />
          </a>
        ) : (
          <span>Sin enlace válido</span>
        )}
      </div>
    </li>
  );
}

export function EncargoResult({ result }: { result: CompareResult }) {
  const demo = isDemo(result);
  return (
    <section aria-label="Resultado" className="flex flex-col gap-4">
      <SectionHead title="Resultado">{demo ? <Badge tone="warn">Demo</Badge> : null}</SectionHead>
      {demo ? (
        <div role="note" className="flex items-start gap-2.5 rounded-xl border border-warn/40 bg-warn/10 px-4 py-3 text-sm text-warn">
          <FlaskConical className="mt-0.5 size-4 shrink-0" aria-hidden />
          <p>
            <strong className="font-semibold">Demostración.</strong> Las ofertas, los precios y las tiendas son ficticios. No los uses para decidir una compra.
          </p>
        </div>
      ) : null}
      <p className="break-words whitespace-pre-line">{result.summary}</p>
      <Warnings items={result.warnings} />
      {result.groups.map((g, i) => (
        <div key={i}>
          <h3 className="mb-2 flex flex-wrap items-center gap-2 text-[0.95rem] font-semibold">
            <span className="min-w-0 break-words">{g.label}</span>
            <Badge>{g.currency}</Badge>
          </h3>
          <ol className="flex flex-col gap-2.5">
            {g.offers.map((o, j) => (
              <OfferCard key={j} offer={o} demo={demo} />
            ))}
          </ol>
        </div>
      ))}
      {!result.groups.length ? <p className="text-sm text-fg-3">Ninguna oferta cumplió lo pedido.</p> : null}
      {result.excluded.length ? (
        <details className="rounded-xl border border-line px-4 py-3 text-sm">
          <summary className="cursor-pointer font-medium text-fg-2">Descartadas ({result.excluded.length})</summary>
          <ul className="mt-2 flex flex-col gap-2">
            {result.excluded.map((e, i) => (
              <li key={i} className="break-words">
                <span className="text-fg">{e.title}</span> <span className="text-fg-3">· {e.store}</span>
                <div className="text-[0.82rem] text-fg-3">{e.reason}</div>
              </li>
            ))}
          </ul>
        </details>
      ) : null}
    </section>
  );
}
