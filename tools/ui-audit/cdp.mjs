// Cliente CDP mínimo sin dependencias externas (usa WebSocket nativo de Node 22).
import { spawn } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

export function findBrowser() {
  if (process.env.SILO_AUDIT_BROWSER && fs.existsSync(process.env.SILO_AUDIT_BROWSER)) {
    return process.env.SILO_AUDIT_BROWSER;
  }
  const localAppData = process.env.LOCALAPPDATA || '';
  const pwDir = path.join(localAppData, 'ms-playwright');
  if (fs.existsSync(pwDir)) {
    const shells = fs
      .readdirSync(pwDir)
      .filter((d) => d.startsWith('chromium_headless_shell-') || d.startsWith('chromium-'))
      .sort()
      .reverse();
    for (const dir of shells) {
      const candidates = [
        path.join(pwDir, dir, 'chrome-headless-shell-win64', 'chrome-headless-shell.exe'),
        path.join(pwDir, dir, 'chrome-win64', 'chrome.exe'),
        path.join(pwDir, dir, 'chrome-win', 'chrome.exe'),
        path.join(pwDir, dir, 'chrome-linux', 'chrome'),
      ];
      for (const c of candidates) {
        if (fs.existsSync(c)) return c;
      }
    }
  }
  const systemCandidates = [
    'C:\\Program Files\\Google\\Chrome\\Application\\chrome.exe',
    'C:\\Program Files (x86)\\Microsoft\\Edge\\Application\\msedge.exe',
    '/usr/bin/chromium',
    '/usr/bin/google-chrome',
  ];
  for (const c of systemCandidates) {
    if (fs.existsSync(c)) return c;
  }
  throw new Error('No se encontró un navegador Chromium/Chrome/Edge local. Definí SILO_AUDIT_BROWSER.');
}

export async function launchBrowser() {
  const exe = findBrowser();
  const userDataDir = fs.mkdtempSync(path.join(os.tmpdir(), 'silo-ui-audit-'));
  const args = [
    '--headless=new',
    '--disable-gpu',
    '--no-first-run',
    '--no-default-browser-check',
    '--disable-background-networking',
    '--remote-debugging-port=0',
    `--user-data-dir=${userDataDir}`,
    'about:blank',
  ];
  const proc = spawn(exe, args, { stdio: ['ignore', 'pipe', 'pipe'] });

  const wsUrl = await new Promise((resolve, reject) => {
    let stderr = '';
    const timer = setTimeout(() => reject(new Error(`Timeout iniciando navegador: ${stderr}`)), 15000);
    const onData = (chunk) => {
      stderr += chunk.toString();
      const match = /DevTools listening on (ws:\/\/[^\s]+)/.exec(stderr);
      if (match) {
        clearTimeout(timer);
        resolve(match[1]);
      }
    };
    proc.stderr.on('data', onData);
    proc.stdout.on('data', onData);
    proc.on('exit', (code) => {
      clearTimeout(timer);
      reject(new Error(`Navegador terminó prematuramente (${code}): ${stderr}`));
    });
  });

  const browser = new CdpClient(wsUrl);
  await browser.ready;

  return {
    exe,
    browser,
    async close() {
      browser.close();
      proc.kill();
      await new Promise((r) => setTimeout(r, 400));
      try {
        fs.rmSync(userDataDir, { recursive: true, force: true });
      } catch {
        // Ignorar bloqueo transitorio de archivos de perfil en Windows
      }
    },
  };
}

export class CdpClient {
  #ws;
  #id = 0;
  #pending = new Map();
  #listeners = new Map();
  ready;

  constructor(url) {
    this.#ws = new WebSocket(url);
    this.ready = new Promise((resolve, reject) => {
      this.#ws.addEventListener('open', resolve, { once: true });
      this.#ws.addEventListener('error', (e) => reject(new Error(`CDP WebSocket error: ${e.message ?? e}`)), { once: true });
    });
    this.#ws.addEventListener('message', (ev) => {
      const msg = JSON.parse(ev.data);
      if (msg.id) {
        const p = this.#pending.get(msg.id);
        if (p) {
          this.#pending.delete(msg.id);
          if (msg.error) p.reject(new Error(`${msg.error.message} (${msg.error.code})`));
          else p.resolve(msg.result);
        }
      } else if (msg.method) {
        const set = this.#listeners.get(msg.method);
        if (set) for (const fn of set) fn(msg.params, msg.sessionId);
      }
    });
  }

  send(method, params = {}, sessionId = undefined) {
    const id = ++this.#id;
    const payload = sessionId ? { id, method, params, sessionId } : { id, method, params };
    return new Promise((resolve, reject) => {
      this.#pending.set(id, { resolve, reject });
      this.#ws.send(JSON.stringify(payload));
    });
  }

  on(method, fn) {
    if (!this.#listeners.has(method)) this.#listeners.set(method, new Set());
    this.#listeners.get(method).add(fn);
    return () => this.#listeners.get(method)?.delete(fn);
  }

  close() {
    this.#ws.close();
  }
}
