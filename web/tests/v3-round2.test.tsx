// @vitest-environment node
import { renderToStaticMarkup } from 'react-dom/server';
import { describe, expect, it, vi } from 'vitest';
import { Markdown } from '../src/components/Markdown';
import { Google } from '../src/components/Station';
import { ToastProvider } from '../src/components/Toast';
import { AppProvider } from '../src/lib/app';
import { SiloProvider } from '../src/lib/silo';
import { Buscar } from '../src/views/Buscar';
import { Login } from '../src/views/Login';

describe('Segunda ronda V3: accesibilidad y render seguro', () => {
  it('Markdown degrada encabezados un nivel para evitar h1 duplicados y conserva IDs', () => {
    const html = renderToStaticMarkup(<Markdown source={'# Título principal\n\n## Subtítulo\n\n### Detalle'} />);
    expect(html).not.toContain('<h1');
    expect(html).toContain('<h2 id="h-titulo-principal">Título principal</h2>');
    expect(html).toContain('<h3 id="h-subtitulo">Subtítulo</h3>');
    expect(html).toContain('<h4 id="h-detalle">Detalle</h4>');
  });

  it('Login renderiza un único h1 y campo token etiquetado', () => {
    const html = renderToStaticMarkup(<Login auth={{ mode: 'token', authenticated: false }} onLoggedIn={() => undefined} />);
    expect(html.match(/<h1\b/g)?.length ?? 0).toBe(1);
    expect(html).toContain('aria-label="Token"');
    expect(html).toContain('Entrar');
  });

  it('Buscar monta con SiloProvider y AppProvider sin llamadas en SSR', () => {
    const fetchMock = vi.fn(async () => new Response(JSON.stringify({}), { status: 200 }));
    vi.stubGlobal('fetch', fetchMock);

    const html = renderToStaticMarkup(
      <ToastProvider>
        <AppProvider auth={{ mode: 'off', authenticated: true }} onLogout={() => undefined}>
          <SiloProvider routeKey="buscar" scope="all" base={null}>
            <Buscar />
          </SiloProvider>
        </AppProvider>
      </ToastProvider>,
    );

    expect(html).toContain('id="search-input"');
    expect(html).toContain('silo-composer');
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it('Google en Station monta de forma segura dentro de AppProvider', () => {
    const html = renderToStaticMarkup(
      <ToastProvider>
        <AppProvider auth={{ mode: 'off', authenticated: true }} onLogout={() => undefined}>
          <Google />
        </AppProvider>
      </ToastProvider>,
    );
    expect(html).toContain('Google Workspace');
  });
});
