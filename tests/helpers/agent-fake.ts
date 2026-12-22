import { fileURLToPath } from 'node:url';
import { processAgent } from '../../src/encargos/agent-process.js';

const fixture = fileURLToPath(new URL('./agent-fixture.mjs', import.meta.url));
/** Adaptador de prueba: proceso real con el modelo de permisos de Node, que solo le deja leer su propio archivo. */
export const testAgent = () =>
  processAgent({ id: 'prueba', command: process.execPath, args: ['--permission', `--allow-fs-read=${fixture}`, '--disable-warning=ExperimentalWarning', fixture] });
