// Fila de encargo compartida por Encargos y Actividad. El detalle vive solo en #encargos/:ambito/:id.
import { ClipboardCheck } from 'lucide-react';
import { encargoHref, noteOf, STATUS_META, type EncargoSummary, type Tone as StatusTone } from '../lib/encargos.js';
import { formatWhen, SCOPE_LABELS } from '../lib/format';
import { Badge, Row, type Tone } from './ui';

const TILE: Record<StatusTone, Tone> = { neutral: 'neutral', accent: 'accent', ok: 'accent', warn: 'amber', danger: 'danger' };

export function EncargoRow({ encargo: e, showScope, from }: { encargo: EncargoSummary; showScope: boolean; from?: 'actividad' }) {
  const status = STATUS_META[e.status];
  const note = noteOf(e);
  return (
    <Row
      href={encargoHref(e) + (from ? `?desde=${from}` : '')}
      icon={ClipboardCheck}
      tone={TILE[status.tone]}
      title={e.title}
      meta={
        <span className="flex flex-wrap items-center gap-x-3 gap-y-1 tabular-nums">
          <Badge tone={status.tone}>{status.label}</Badge>
          {from ? <span>Encargo</span> : null}
          {showScope ? <span className={e.area === 'work' ? 'text-work' : 'text-personal'}>{SCOPE_LABELS[e.area]}</span> : null}
          {e.stepsTotal ? (
            <span>
              {e.stepsDone} de {e.stepsTotal} pasos
            </span>
          ) : null}
          <time dateTime={e.updatedAt}>{formatWhen(e.updatedAt)}</time>
        </span>
      }
    >
      {note ? <span className="mt-1 line-clamp-2 text-[0.85rem] break-words text-fg-2">{note}</span> : null}
    </Row>
  );
}
