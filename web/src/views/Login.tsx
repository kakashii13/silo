// Pantalla de acceso: login por token, aviso de Cloudflare Access vencido o Web App desactivada.
import { KeyRound, ShieldAlert } from 'lucide-react';
import { useEffect, useRef, useState } from 'react';
import { Notice, Button } from '../components/ui';
import { api, ApiError } from '../lib/api';
import type { AuthStatus } from '../lib/types';

export function Login({ auth, message, onLoggedIn }: { auth: AuthStatus | null; message?: string | undefined; onLoggedIn: () => void }) {
  const [token, setToken] = useState('');
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const inputRef = useRef<HTMLInputElement>(null);
  const mode = auth?.mode;

  useEffect(() => {
    if (mode === 'token') inputRef.current?.focus();
  }, [mode]);

  const text =
    mode === 'token'
      ? message || 'Ingresá tu token de acceso.'
      : mode === 'cloudflare'
        ? 'Tu sesión de Cloudflare Access no es válida o expiró. Recargá la página para volver a iniciar sesión.'
        : message || 'La Web App está desactivada en este servidor.';

  return (
    <div className="grid min-h-dvh place-items-center px-4">
      <form
        className="silo-glass w-full max-w-sm rounded-3xl p-7 text-center"
        onSubmit={async (e) => {
          e.preventDefault();
          if (mode !== 'token') return;
          setBusy(true);
          setError(null);
          try {
            await api('/auth/login', { method: 'POST', body: { token } });
            setToken('');
            onLoggedIn();
          } catch (err) {
            setError(err instanceof ApiError && err.status === 401 ? 'Token incorrecto.' : err instanceof Error ? err.message : 'Error');
          } finally {
            setBusy(false);
          }
        }}
      >
        <img src="/icon.svg" alt="" width={56} height={56} className="mx-auto mb-4 rounded-2xl" />
        <h1 className="text-xl font-semibold tracking-tight">Silo</h1>
        <p className="mt-1.5 text-sm text-fg-2">{text}</p>
        {mode === 'token' ? (
          <div className="mt-5 flex flex-col gap-2.5">
            <div className="relative">
              <KeyRound className="pointer-events-none absolute top-1/2 left-3 size-4 -translate-y-1/2 text-fg-3" aria-hidden />
              <input ref={inputRef} type="password" className="input min-h-11 pl-9 text-[16px] sm:text-sm" autoComplete="current-password" placeholder="Token" aria-label="Token" value={token} onChange={(e) => setToken(e.target.value)} />
            </div>
            <Button type="submit" variant="primary" loading={busy} className="min-h-11 w-full">
              Entrar
            </Button>
          </div>
        ) : mode === 'cloudflare' ? (
          <Button className="mt-5 min-h-11 w-full" icon={ShieldAlert} onClick={() => location.reload()}>
            Recargar
          </Button>
        ) : null}
        {error ? (
          <Notice tone="danger" className="mt-3 text-left">
            {error}
          </Notice>
        ) : null}
      </form>
    </div>
  );
}
