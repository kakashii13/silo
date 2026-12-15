// Copia los archivos .sql de migraciones a dist/ (tsc no copia assets).
import { cpSync, mkdirSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

const root = join(dirname(fileURLToPath(import.meta.url)), '..');
const src = join(root, 'src', 'db', 'migrations');
const dest = join(root, 'dist', 'db', 'migrations');
mkdirSync(dest, { recursive: true });
cpSync(src, dest, { recursive: true });
console.log(`Migraciones copiadas a ${dest}`);
