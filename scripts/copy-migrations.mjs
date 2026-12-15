// Copia assets que tsc no copia: las migraciones SQL. (El frontend lo compila Vite → dist/web.)
import { cpSync, mkdirSync } from 'node:fs';
import { join } from 'node:path';
import { dirname } from 'node:path';
import { fileURLToPath } from 'node:url';

const root = join(dirname(fileURLToPath(import.meta.url)), '..');
const src = join(root, 'src', 'db', 'migrations');
const dest = join(root, 'dist', 'db', 'migrations');
mkdirSync(dest, { recursive: true });
cpSync(src, dest, { recursive: true });
console.log(`Migraciones copiadas a ${dest}`);
