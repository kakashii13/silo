// Auditoría reproducible responsive y de accesibilidad para Silo (fuera del runtime).
// Sirve dist/web + fixtures locales en 127.0.0.1 y recorre las 15 vistas, modales y configuración vía CDP.
import fs from 'node:fs';
import http from 'node:http';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { launchBrowser } from './cdp.mjs';
import { createApiHandler, IDS } from './fixtures.mjs';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const ROOT = path.resolve(__dirname, '../..');
const DIST_WEB = path.join(ROOT, 'dist', 'web');

const MIME = {
  '.html': 'text/html; charset=utf-8',
  '.js': 'application/javascript; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.svg': 'image/svg+xml',
  '.png': 'image/png',
  '.woff2': 'font/woff2',
  '.webmanifest': 'application/manifest+json',
  '.json': 'application/json; charset=utf-8',
};

const VIEWPORTS = [
  { name: 'mobile-360', width: 360, height: 740, mobile: true, deviceScaleFactor: 2 },
  { name: 'mobile-390', width: 390, height: 844, mobile: true, deviceScaleFactor: 2 },
  { name: 'tablet-768', width: 768, height: 1024, mobile: false, deviceScaleFactor: 1 },
  { name: 'desktop-1280', width: 1280, height: 800, mobile: false, deviceScaleFactor: 1 },
];

const VIEWS = [
  { id: 'asistente', hash: '#asistente', label: 'Asistente' },
  { id: 'hoy', hash: '#hoy', label: 'Hoy' },
  { id: 'actividad', hash: '#actividad', label: 'Actividad' },
  { id: 'biblioteca', hash: '#biblioteca', label: 'Memoria (Biblioteca)' },
  { id: 'buscar', hash: '#buscar', label: 'Buscar' },
  { id: 'tareas', hash: '#tareas', label: 'Tareas' },
  { id: 'revisar', hash: '#revisar', label: 'Revisar' },
  { id: 'semanal', hash: '#semanal', label: 'Semanal' },
  { id: 'mapa', hash: '#mapa', label: 'Mapa' },
  { id: 'encargos', hash: '#encargos', label: 'Encargos (lista)' },
  { id: 'encargo-detalle', hash: '#encargos/personal/enc-1', label: 'Encargos (detalle)' },
  { id: 'finanzas', hash: '#finanzas', label: 'Finanzas' },
  { id: 'compras', hash: '#compras', label: 'Compras' },
  { id: 'proyecto', hash: '#proyecto/infra-demo', label: 'Proyecto' },
  { id: 'item', hash: `#item/${IDS.itemNote}`, label: 'ItemPage' },
];

function startServer(authState) {
  const api = createApiHandler(authState);
  const server = http.createServer((req, res) => {
    const reqUrl = req.url || '/';
    if (reqUrl.startsWith('/api/')) {
      const out = api(req.method || 'GET', reqUrl);
      res.writeHead(out.status, { 'Content-Type': 'application/json; charset=utf-8', 'Cache-Control': 'no-store' });
      res.end(JSON.stringify(out.body));
      return;
    }
    const cleanPath = reqUrl.split('?')[0];
    let filePath = path.join(DIST_WEB, cleanPath === '/' ? 'index.html' : cleanPath.replace(/^\/+/, ''));
    if (!fs.existsSync(filePath) || fs.statSync(filePath).isDirectory()) {
      filePath = path.join(DIST_WEB, 'index.html');
    }
    const ext = path.extname(filePath);
    res.writeHead(200, { 'Content-Type': MIME[ext] || 'application/octet-stream' });
    fs.createReadStream(filePath).pipe(res);
  });

  return new Promise((resolve) => {
    server.listen(0, '127.0.0.1', () => {
      const addr = server.address();
      resolve({ server, baseUrl: `http://127.0.0.1:${addr.port}` });
    });
  });
}

const INSPECT_FN = `(() => {
  const vw = window.innerWidth;
  const vh = window.innerHeight;
  const docEl = document.documentElement;
  const docOverflowX = docEl.scrollWidth > docEl.clientWidth + 1;

  const isVisible = (el) => {
    const st = getComputedStyle(el);
    if (st.display === 'none' || st.visibility === 'hidden' || Number(st.opacity) === 0) return false;
    const r = el.getBoundingClientRect();
    return r.width > 0.5 && r.height > 0.5;
  };

  const hasScrollableXAncestor = (el) => {
    let p = el.parentElement;
    while (p && p !== document.body && p !== docEl) {
      const st = getComputedStyle(p);
      if ((st.overflowX === 'auto' || st.overflowX === 'scroll') && p.scrollWidth > p.clientWidth + 2) return true;
      p = p.parentElement;
    }
    return false;
  };

  const describe = (el) => {
    const tag = el.tagName.toLowerCase();
    const id = el.id ? '#' + el.id : '';
    const testid = el.getAttribute('data-testid') ? '[data-testid="' + el.getAttribute('data-testid') + '"]' : '';
    const txt = (el.textContent || '').trim().replace(/\\s+/g, ' ').slice(0, 40);
    return tag + id + testid + (txt ? ' "' + txt + '"' : '');
  };

  const overflowing = [];
  for (const el of document.querySelectorAll('body *')) {
    if (!isVisible(el)) continue;
    const tag = el.tagName;
    if (tag === 'CANVAS' || tag === 'SVG' || tag === 'PATH' || tag === 'POLYLINE' || tag === 'POLYGON') continue;
    const r = el.getBoundingClientRect();
    if ((r.right > vw + 2 || r.left < -2) && !hasScrollableXAncestor(el)) {
      // Ignorar contenedores que simplemente envuelven un hijo más ancho si ya reportamos hijos o si es un wrapper
      const st = getComputedStyle(el);
      if (st.overflowX === 'auto' || st.overflowX === 'scroll' || st.overflowX === 'hidden') continue;
      overflowing.push({
        el: describe(el),
        left: Math.round(r.left),
        right: Math.round(r.right),
        width: Math.round(r.width),
        vw,
      });
    }
  }

  const h1s = [...document.querySelectorAll('h1')].filter(isVisible).map((h) => (h.textContent || '').trim());
  const headings = [...document.querySelectorAll('h1,h2,h3,h4,h5,h6')].filter(isVisible).map((h) => Number(h.tagName[1]));
  const headingSkips = [];
  for (let i = 1; i < headings.length; i++) {
    if (headings[i] > headings[i - 1] + 1) headingSkips.push('h' + headings[i - 1] + ' -> h' + headings[i]);
  }

  const unlabeled = [];
  for (const el of document.querySelectorAll('button, a[href], input, select, textarea, [role="button"], [role="link"]')) {
    if (!isVisible(el)) continue;
    const label =
      el.getAttribute('aria-label') ||
      el.getAttribute('aria-labelledby') ||
      el.getAttribute('title') ||
      Array.from(el.labels || []).some(label => label.textContent.trim()) ||
      el.getAttribute('placeholder') ||
      (el.textContent || '').trim();
    if (!label) unlabeled.push(describe(el));
  }

  const smallTargets = [];
  if (vw <= 480) {
    for (const el of document.querySelectorAll('button, a[href], select, [role="button"], [role="tab"]')) {
      if (!isVisible(el)) continue;
      const r = el.getBoundingClientRect();
      if (r.width < 44 || r.height < 44) {
        smallTargets.push({ el: describe(el), w: Math.round(r.width), h: Math.round(r.height) });
      }
    }
  }

  const dialogs = [...document.querySelectorAll('dialog[open], [role="dialog"]')].filter(isVisible).map((d) => {
    const r = d.getBoundingClientRect();
    return {
      el: describe(d),
      ariaModal: d.getAttribute('aria-modal'),
      ariaLabel: d.getAttribute('aria-label') || d.getAttribute('aria-labelledby'),
      overflowX: d.scrollWidth > d.clientWidth + 2 || r.right > vw + 2 || r.left < -2,
      overflowY: r.bottom > vh + 2,
    };
  });

  return {
    vw,
    vh,
    scrollWidth: docEl.scrollWidth,
    clientWidth: docEl.clientWidth,
    docOverflowX,
    overflowing: overflowing.slice(0, 12),
    overflowingCount: overflowing.length,
    h1Count: h1s.length,
    h1s,
    headingSkips,
    unlabeled: unlabeled.slice(0, 10),
    unlabeledCount: unlabeled.length,
    smallTargets: smallTargets.slice(0, 12),
    smallTargetsCount: smallTargets.length,
    dialogs,
  };
})()`;

async function evalInPage(cdp, sessionId, expression) {
  const res = await cdp.send('Runtime.evaluate', { expression, returnByValue: true, awaitPromise: true }, sessionId);
  if (res.exceptionDetails) throw new Error(`Page eval error: ${JSON.stringify(res.exceptionDetails)}`);
  return res.result?.value;
}

const wait = (ms) => new Promise((r) => setTimeout(r, ms));

async function main() {
  if (!fs.existsSync(path.join(DIST_WEB, 'index.html'))) {
    console.error('Falta dist/web/index.html. Ejecutá `pnpm build:web` antes de correr la auditoría.');
    process.exit(1);
  }

  const outArgIdx = process.argv.indexOf('--out');
  const outPath = outArgIdx >= 0 && process.argv[outArgIdx + 1]
    ? path.resolve(process.argv[outArgIdx + 1])
    : path.join(__dirname, 'report.json');

  const authState = { authenticated: true };
  const { server, baseUrl } = await startServer(authState);
  const { exe, browser, close } = await launchBrowser();

  const report = {
    generatedAt: new Date().toISOString(),
    browser: path.basename(exe),
    viewports: VIEWPORTS.map((v) => `${v.name} (${v.width}x${v.height})`),
    views: [],
    modals: [],
    login: [],
    totals: { checks: 0, overflowFailures: 0, multipleH1: 0, smallTargetPages: 0, consoleErrors: 0 },
  };

  try {
    const { targetId } = await browser.send('Target.createTarget', { url: 'about:blank' });
    const { sessionId } = await browser.send('Target.attachToTarget', { targetId, flatten: true });
    await browser.send('Page.enable', {}, sessionId);
    await browser.send('Runtime.enable', {}, sessionId);

    if (process.argv.includes('--light')) {
      await browser.send('Page.addScriptToEvaluateOnNewDocument', {
        source: "if (location.hostname === '127.0.0.1') localStorage.setItem('silo.theme','light')",
      }, sessionId);
    }
    const errors = [];
    browser.on('Runtime.exceptionThrown', (p, sid) => {
      if (sid === sessionId) errors.push(p.exceptionDetails?.exception?.description || p.exceptionDetails?.text || 'Runtime exception');
    });
    browser.on('Runtime.consoleAPICalled', (p, sid) => {
      if (sid === sessionId && p.type === 'error') {
        errors.push(p.args.map((a) => a.value ?? a.description ?? '').join(' '));
      }
    });

    // 1. Login view (unauthenticated)
    authState.authenticated = false;
    for (const vp of VIEWPORTS) {
      errors.length = 0;
      await browser.send('Emulation.setDeviceMetricsOverride', {
        width: vp.width,
        height: vp.height,
        deviceScaleFactor: vp.deviceScaleFactor,
        mobile: vp.mobile,
      }, sessionId);
      await browser.send('Page.navigate', { url: `${baseUrl}/` }, sessionId);
      await wait(450);
      const metrics = await evalInPage(cdpWrapper(browser), sessionId, INSPECT_FN);
      report.login.push({ viewport: vp.name, ...metrics, errors: [...errors] });
    }

    // 2. All authenticated views (navigate via about:blank so App mounts fresh with authenticated=true)
    authState.authenticated = true;
    await browser.send('Page.navigate', { url: 'about:blank' }, sessionId);
    await wait(150);
    await browser.send('Page.navigate', { url: `${baseUrl}/#asistente` }, sessionId);
    let shellReady = false;
    for (let i = 0; i < 40; i++) {
      const ready = await evalInPage(browser, sessionId, `Boolean(document.querySelector('main#view'))`);
      if (ready) {
        shellReady = true;
        break;
      }
      await wait(150);
    }
    if (!shellReady) throw new Error('Shell (#view) no se montó tras autenticar.');

    for (const vp of VIEWPORTS) {
      await browser.send('Emulation.setDeviceMetricsOverride', {
        width: vp.width,
        height: vp.height,
        deviceScaleFactor: vp.deviceScaleFactor,
        mobile: vp.mobile,
      }, sessionId);

      for (const v of VIEWS) {
        errors.length = 0;
        await evalInPage(browser, sessionId, `location.hash = ${JSON.stringify(v.hash)}`);
        await wait(550);
        const metrics = await evalInPage(browser, sessionId, INSPECT_FN);
        report.views.push({ view: v.id, label: v.label, viewport: vp.name, ...metrics, errors: [...errors] });
        report.totals.checks++;
        if (metrics.docOverflowX || metrics.overflowingCount > 0) report.totals.overflowFailures++;
        if (metrics.h1Count > 1) report.totals.multipleH1++;
        if (metrics.smallTargetsCount > 0) report.totals.smallTargetPages++;
        report.totals.consoleErrors += errors.length;
      }

      // Sub-tabs on Finanzas, Compras, Proyecto, and ItemPage edit mode (on mobile-360 and desktop-1280)
      if (vp.name === 'mobile-360' || vp.name === 'desktop-1280') {
        const subChecks = [
          { hash: '#finanzas', clickText: 'Movimientos', id: 'finanzas:movimientos' },
          { hash: '#finanzas', clickText: 'Tarjetas', id: 'finanzas:tarjetas' },
          { hash: '#finanzas', clickText: 'Inversiones', id: 'finanzas:inversiones' },
          { hash: '#finanzas', clickText: 'Cuentas', id: 'finanzas:cuentas' },
          { hash: '#compras', clickText: 'Catálogo', id: 'compras:catalogo' },
          { hash: '#compras', clickText: 'Despensa', id: 'compras:despensa' },
          { hash: '#compras', clickText: 'Tickets', id: 'compras:tickets' },
          { hash: '#compras', clickText: 'Ajustes', id: 'compras:ajustes' },
          { hash: '#proyecto/infra-demo', clickText: 'Notas y Docs', id: 'proyecto:notas' },
          { hash: '#proyecto/infra-demo', clickText: 'Todos', id: 'proyecto:todos' },
          { hash: `#item/${IDS.itemNote}`, clickText: 'Editar', id: 'item:edit' },
          { hash: '#encargos', clickText: 'Nuevo encargo', id: 'encargos:nuevo' },
        ];
        for (const sc of subChecks) {
          errors.length = 0;
          await evalInPage(browser, sessionId, `location.hash = ${JSON.stringify(sc.hash)}`);
          await wait(350);
          await evalInPage(
            browser,
            sessionId,
            `(() => { const b = [...document.querySelectorAll('button, [role="tab"]')].find(x => (x.textContent||'').includes(${JSON.stringify(sc.clickText)})); if (b) b.click(); })()`,
          );
          await wait(350);
          const metrics = await evalInPage(browser, sessionId, INSPECT_FN);
          report.views.push({ view: sc.id, label: sc.id, viewport: vp.name, ...metrics, errors: [...errors] });
          report.totals.checks++;
          if (metrics.docOverflowX || metrics.overflowingCount > 0) report.totals.overflowFailures++;
          if (metrics.h1Count > 1) report.totals.multipleH1++;
          if (metrics.smallTargetsCount > 0) report.totals.smallTargetPages++;
          report.totals.consoleErrors += errors.length;
          if (metrics.h1Count === 0) {
            await browser.send('Page.navigate', { url: 'about:blank' }, sessionId);
            await wait(100);
            await browser.send('Page.navigate', { url: `${baseUrl}/#asistente` }, sessionId);
            await wait(450);
          }
        }
      }

      // 3. Modals & Configuration on mobile-360 and desktop-1280
      if (vp.name === 'mobile-360' || vp.name === 'desktop-1280') {
        await evalInPage(browser, sessionId, `location.hash = '#asistente'`);
        await wait(450);

        const modalActions = [
          {
            id: 'CaptureModal',
            open: `window.dispatchEvent(new KeyboardEvent('keydown', { key: 'n', bubbles: true }))`,
            close: `window.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true }))`,
          },
          {
            id: 'CreateItemModal',
            open: `window.dispatchEvent(new KeyboardEvent('keydown', { key: 'c', bubbles: true }))`,
            close: `window.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true }))`,
          },
          {
            id: 'CommandPalette',
            open: `window.dispatchEvent(new KeyboardEvent('keydown', { key: 'k', ctrlKey: true, bubbles: true }))`,
            close: `window.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true }))`,
          },
          {
            id: 'SettingsGoogle',
            open: `window.dispatchEvent(new Event('silo:google-settings'))`,
            close: `document.querySelector('#workspace-settings')?.close()`,
          },
          {
            id: 'SettingsSystem',
            open: `window.dispatchEvent(new Event('silo:google-settings')); setTimeout(() => document.querySelector('#settings-tab-system')?.click(), 100)`,
            close: `document.querySelector('#workspace-settings')?.close()`,
          },
          {
            id: 'ProjectsManager',
            open: `document.querySelector('[aria-label="Gestionar proyectos"]')?.click()`,
            close: `window.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true }))`,
          },
        ];

        if (vp.name === 'mobile-360') {
          modalActions.push({
            id: 'MobileDrawer',
            open: `document.querySelector('[data-testid="menu-button"]')?.click()`,
            close: `window.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true }))`,
          });
        }

        for (const m of modalActions) {
          errors.length = 0;
          await evalInPage(browser, sessionId, m.open);
          await wait(350);
          const metrics = await evalInPage(browser, sessionId, INSPECT_FN);
          report.modals.push({ modal: m.id, viewport: vp.name, ...metrics, errors: [...errors] });
          await evalInPage(browser, sessionId, m.close);
          await wait(200);
        }
      }
    }
  } finally {
    await close();
    server.close();
  }

  fs.mkdirSync(path.dirname(outPath), { recursive: true });
  fs.writeFileSync(outPath, JSON.stringify(report, null, 2));
  console.log(`Auditoría UI completada (${report.browser}). Reporte: ${outPath}`);
  console.log(JSON.stringify(report.totals));

  const issues = [...report.views, ...report.login, ...report.modals].filter(
    (r) => r.docOverflowX || r.overflowingCount > 0 || r.h1Count !== 1 || r.unlabeledCount > 0 || r.errors.length > 0,
  );
  for (const r of issues) {
    const name = r.view || r.modal || 'login';
    console.log(
      `[${r.viewport}] ${name}: overflowX=${r.docOverflowX} (${r.scrollWidth}/${r.clientWidth}), els=${r.overflowingCount}, h1=${r.h1Count}, unlabeled=${r.unlabeledCount}, smallTargets=${r.smallTargetsCount}, errors=${r.errors.length}`,
    );
  }
}

function cdpWrapper(browser) {
  return browser;
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});
