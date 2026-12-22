// Adaptador que corre un agente como proceso hijo: pedido JSON por stdin, respuesta JSON por stdout.
// Separa entorno, carpeta y vida del proceso. No es un sandbox: el sistema operativo sigue permitiendo leer
// archivos y usar la red con el usuario de Silo. Un agente real necesita además un contenedor propio.
import { spawn } from 'node:child_process';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { isAbsolute, join } from 'node:path';
import { AgentError, type AgentAdapter, type AgentFailure, type AgentPermission, type AgentRequest } from './agent.js';

const POSIX = process.platform !== 'win32';

export function processAgent(opts: { id: string; command: string; args?: readonly string[]; requires?: readonly AgentPermission[] }): AgentAdapter {
  // Sin búsqueda en PATH: se ejecuta exactamente el binario indicado.
  if (!isAbsolute(opts.command)) throw new Error(`El agente ${opts.id} necesita una ruta absoluta`);
  return {
    id: opts.id,
    billable: false,
    requires: opts.requires ?? [],
    async run(request, signal) {
      const cwd = await mkdtemp(join(tmpdir(), 'silo-agent-'));
      try {
        signal.throwIfAborted();
        return await execute(opts.command, opts.args ?? [], cwd, request, signal);
      } finally {
        // Que no se pueda borrar la carpeta no cambia el resultado.
        await rm(cwd, { recursive: true, force: true, maxRetries: 3 }).catch(() => undefined);
      }
    },
  };
}

/** Termina recién cuando el proceso cerró. */
function execute(command: string, args: readonly string[], cwd: string, request: AgentRequest, signal: AbortSignal): Promise<unknown> {
  return new Promise((resolve, reject) => {
    // En POSIX encabeza su propio grupo para poder cortar también a sus descendientes.
    // El entorno va vacío: ni claves ni rutas de Silo. Windows agrega solo variables básicas del sistema.
    const child = spawn(command, [...args], { cwd, env: {}, shell: false, windowsHide: true, detached: POSIX, stdio: ['pipe', 'pipe', 'ignore'] });
    const chunks: Buffer[] = [];
    let size = 0;
    let failure: AgentFailure | null = null;
    const kill = () => {
      if (child.pid === undefined) return;
      try {
        if (POSIX) process.kill(-child.pid, 'SIGKILL');
        else child.kill('SIGKILL');
      } catch {
        // Ya había terminado.
      }
    };
    const fail = (cause: AgentFailure) => {
      failure ??= cause;
      kill();
    };
    const onAbort = () => fail('AgentFailed');
    signal.addEventListener('abort', onAbort, { once: true });

    child.once('error', () => (failure ??= 'AgentFailed'));
    child.stdin.on('error', () => undefined); // Terminó sin leer el pedido: decide el código de salida.
    child.stdout.on('data', (chunk: Buffer) => {
      size += chunk.length;
      if (size > request.limits.maxOutputBytes) fail('AgentOutputTooLarge');
      else chunks.push(chunk);
    });
    // Un descendiente que siguiera vivo retendría stdout y el cierre no llegaría.
    child.once('exit', () => POSIX && kill());
    child.once('close', (code) => {
      signal.removeEventListener('abort', onAbort);
      if (failure || code !== 0) return reject(new AgentError(failure ?? 'AgentFailed'));
      try {
        resolve(JSON.parse(Buffer.concat(chunks).toString('utf8')));
      } catch {
        reject(new AgentError('AgentInvalidOutput'));
      }
    });
    child.stdin.end(JSON.stringify(request));
  });
}
