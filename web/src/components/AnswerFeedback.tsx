import { ThumbsDown, ThumbsUp } from 'lucide-react';
import { useRef, useState } from 'react';
import { api } from '../lib/api';
import { cx } from './ui';

export type FeedbackRating = 'up' | 'down';
export type FeedbackReason = 'incorrect' | 'incomplete' | 'sources' | 'slow' | 'style';

const REASONS: Array<{ value: FeedbackReason; label: string }> = [
  { value: 'incorrect', label: 'Incorrecta' },
  { value: 'incomplete', label: 'Incompleta' },
  { value: 'sources', label: 'Malas fuentes' },
  { value: 'slow', label: 'Lenta' },
  { value: 'style', label: 'Tono o formato' },
];

export function AnswerFeedback({ feedbackId }: { feedbackId?: string }) {
  const [rating, setRating] = useState<FeedbackRating | null>(null);
  const [reason, setReason] = useState<FeedbackReason | null>(null);
  const [error, setError] = useState<string | null>(null);
  const reqId = useRef(0);

  if (!feedbackId) return null;

  const commit = async (nextRating: FeedbackRating | null, nextReason: FeedbackReason | null) => {
    const prevRating = rating;
    const prevReason = reason;
    const token = ++reqId.current;
    setRating(nextRating);
    setReason(nextReason);
    setError(null);
    try {
      if (nextRating === null) {
        await api(`/ai-feedback/${encodeURIComponent(feedbackId)}`, { method: 'DELETE' });
      } else {
        await api('/ai-feedback', {
          method: 'POST',
          body: { taskId: feedbackId, rating: nextRating, reason: nextReason },
        });
      }
    } catch (err) {
      if (reqId.current !== token) return;
      setRating(prevRating);
      setReason(prevReason);
      setError(err instanceof Error ? err.message : 'No se pudo guardar la valoración');
    }
  };

  const toggleRating = (target: FeedbackRating) => {
    if (rating === target) {
      void commit(null, null);
    } else {
      void commit(target, null);
    }
  };

  const toggleReason = (target: FeedbackReason) => {
    void commit('down', reason === target ? null : target);
  };

  return (
    <div className="mt-3 flex flex-col gap-2" role="group" aria-label="Valorar respuesta">
      <div className="flex flex-wrap items-center gap-1.5">
        <span className="text-[0.75rem] text-fg-3">¿Te sirvió?</span>
        <button
          type="button"
          aria-label="Respuesta útil"
          title="Respuesta útil"
          aria-pressed={rating === 'up'}
          onClick={() => toggleRating('up')}
          className={cx(
            'inline-flex size-7 items-center justify-center rounded-lg border transition-colors focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-accent/40',
            rating === 'up'
              ? 'border-ok/40 bg-ok/15 text-ok'
              : 'border-line bg-surface-2/70 text-fg-3 hover:border-line-strong hover:bg-hover hover:text-fg',
          )}
        >
          <ThumbsUp className="size-3.5" aria-hidden />
        </button>
        <button
          type="button"
          aria-label="Respuesta mejorable"
          title="Respuesta mejorable"
          aria-pressed={rating === 'down'}
          onClick={() => toggleRating('down')}
          className={cx(
            'inline-flex size-7 items-center justify-center rounded-lg border transition-colors focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-accent/40',
            rating === 'down'
              ? 'border-danger/40 bg-danger/15 text-danger'
              : 'border-line bg-surface-2/70 text-fg-3 hover:border-line-strong hover:bg-hover hover:text-fg',
          )}
        >
          <ThumbsDown className="size-3.5" aria-hidden />
        </button>
        {error ? (
          <span role="alert" className="text-[0.75rem] text-danger">
            {error}
          </span>
        ) : null}
      </div>

      {rating === 'down' ? (
        <div className="flex flex-wrap items-center gap-1.5" role="group" aria-label="Motivo opcional">
          {REASONS.map((r) => (
            <button
              key={r.value}
              type="button"
              aria-pressed={reason === r.value}
              onClick={() => toggleReason(r.value)}
              className={cx(
                'inline-flex h-7 items-center rounded-full border px-2.5 text-[0.76rem] font-medium transition-colors focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-accent/40',
                reason === r.value
                  ? 'border-danger/45 bg-danger/10 text-danger'
                  : 'border-line bg-surface-2/70 text-fg-2 hover:border-line-strong hover:text-fg',
              )}
            >
              {r.label}
            </button>
          ))}
        </div>
      ) : null}
    </div>
  );
}
