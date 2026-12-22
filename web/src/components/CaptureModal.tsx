// Captura rápida: POST /api/captures + polling hasta que el pipeline termina.
import { Send, X } from 'lucide-react';
import { useEffect, useRef, useState } from 'react';
import { api, ApiError } from '../lib/api';
import { useApp } from '../lib/app';
import { truncate } from '../lib/format';
import { openItem } from '../lib/router';
import type { Item } from '../lib/types';
import { useToast } from './Toast';
import { Button, IconButton } from './ui';

type CapturePoll = { capture: { status: string; error_message: string | null }; items: Item[] };

export function CaptureModal() {
  const { captureOpen, setCaptureOpen, bump } = useApp();
  const { toast, toastError } = useToast();
  const [text, setText] = useState('');
  const [busy, setBusy] = useState(false);
  const taRef = useRef<HTMLTextAreaElement>(null);

  useEffect(() => {
    if (captureOpen) window.setTimeout(() => taRef.current?.focus(), 30);
  }, [captureOpen]);

  useEffect(() => {
    if (!captureOpen) return;
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') {
        e.preventDefault();
        setCaptureOpen(false);
      }
    };
    window.addEventListener('keydown', onKey, true);
    return () => window.removeEventListener('keydown', onKey, true);
  }, [captureOpen, setCaptureOpen]);

  const poll = async (id: string, attempt = 0): Promise<void> => {
    if (attempt > 45) {
      toast('Sigue procesando; aparecerá en breve.');
      return;
    }
    await new Promise((r) => setTimeout(r, attempt < 5 ? 1000 : 2000));
    try {
      const data = await api<CapturePoll>(`/captures/${id}`);
      const st = data.capture.status;
      if (st === 'processed' || (st === 'failed' && data.items.length)) {
        const titles = data.items.map((i) => i.title);
        const first = data.items[0];
        toast(titles.length ? `Guardado: ${truncate(titles.join(' · '), 80)}` : 'Guardado', first ? { label: 'Ver', run: () => openItem(first.id) } : undefined);
        bump();
        return;
      }
      if (st === 'failed') {
        toastError(new Error(`No se pudo procesar${data.capture.error_message ? `: ${truncate(data.capture.error_message, 60)}` : ''}`));
        return;
      }
    } catch (err) {
      if (err instanceof ApiError && err.status === 401) return;
    }
    return poll(id, attempt + 1);
  };

  const submit = async () => {
    const value = text.trim();
    if (!value || busy) return;
    setBusy(true);
    try {
      const res = await api<{ captureId: string }>('/captures', { method: 'POST', body: { text: value } });
      setText('');
      setCaptureOpen(false);
      toast('Procesando captura…');
      void poll(res.captureId);
    } catch (err) {
      toastError(err);
    } finally {
      setBusy(false);
    }
  };

  if (!captureOpen) return null;
  return (
    <div className="fixed inset-0 z-[60] flex items-center justify-center overflow-y-auto px-3 py-3 sm:items-start sm:px-4 sm:py-[12vh]" data-modal-open>
      <button type="button" aria-label="Cerrar" className="fixed inset-0 bg-black/50 backdrop-blur-[2px]" onClick={() => setCaptureOpen(false)} />
      <form
        role="dialog"
        aria-modal="true"
        aria-labelledby="capture-title"
        className="relative flex max-h-[calc(100dvh-1.5rem)] w-full max-w-xl flex-col overflow-hidden rounded-2xl border border-line bg-surface p-5 shadow-pop sm:max-h-[85dvh]"
        onSubmit={(e) => {
          e.preventDefault();
          void submit();
        }}
      >
        <div className="mb-3 flex shrink-0 items-center justify-between">
          <h2 id="capture-title" className="text-[1rem] font-semibold">
            Captura rápida
          </h2>
          <IconButton icon={X} label="Cerrar (Esc)" onClick={() => setCaptureOpen(false)} />
        </div>
        <div className="min-h-0 flex-1 overflow-y-auto">
          <textarea
            ref={taRef}
            id="capture-text"
            aria-label="Texto de captura"
            rows={5}
            maxLength={20000}
            required
            value={text}
            onChange={(e) => setText(e.target.value)}
            onKeyDown={(e) => {
              if (e.key === 'Enter' && (e.ctrlKey || e.metaKey)) {
                e.preventDefault();
                void submit();
              }
            }}
            placeholder="Lo que tengas en la cabeza… (ej. w: t: mandar presupuesto el viernes 10hs)"
            className="input resize-y text-[16px] leading-relaxed sm:text-[0.95rem]"
          />
          <p className="mt-2.5 text-[0.78rem] leading-relaxed text-fg-3">
            Atajos: <code className="font-mono text-fg-2">w:</code> trabajo · <code className="font-mono text-fg-2">p:</code> personal · <code className="font-mono text-fg-2">t:</code> tarea ·{' '}
            <code className="font-mono text-fg-2">r:</code> recordatorio · <code className="font-mono text-fg-2">i:</code> idea · <code className="font-mono text-fg-2">n:</code> nota ·{' '}
            <code className="font-mono text-fg-2">d:</code> doc · <code className="font-mono text-fg-2">#privado</code> sin IA externa
          </p>
        </div>
        <div className="mt-4 flex shrink-0 items-center justify-end gap-2">
          <span className="mr-auto hidden text-[0.75rem] text-fg-3 sm:inline">
            <kbd>Ctrl</kbd>/<kbd>⌘</kbd> + <kbd>Enter</kbd>
          </span>
          <Button variant="ghost" onClick={() => setCaptureOpen(false)}>
            Cancelar
          </Button>
          <Button type="submit" variant="primary" icon={Send} loading={busy}>
            Guardar
          </Button>
        </div>
      </form>
    </div>
  );
}
