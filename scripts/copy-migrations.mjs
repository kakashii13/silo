// Copia assets que tsc no copia: migraciones SQL y el shell estático de la PWA.
import { cpSync, mkdirSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

const root = join(dirname(fileURLToPath(import.meta.url)), '..');
const copies = [
  [join(root, 'src', 'db', 'migrations'), join(root, 'dist', 'db', 'migrations'), 'Migraciones'],
  [join(root, 'src', 'web'), join(root, 'dist', 'web'), 'PWA'],
];
for (const [src, dest, label] of copies) {
  mkdirSync(dest, { recursive: true });
  cpSync(src, dest, { recursive: true });
  console.log(`${label} copiadas a ${dest}`);
}
