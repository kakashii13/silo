import { mkdtemp, mkdir, readFile, readdir, rm, stat, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { expect, it } from 'vitest';
import { runBackup } from '../src/reminders/rituals.js';

it('reemplaza una exportación previa en privado y conserva la última válida ante errores', async () => {
  const dataDir = await mkdtemp(join(tmpdir(), 'silo-test-'));
  try {
    const dir = join(dataDir, 'backups');
    await mkdir(dir);
    const name = 'silo-2026-12-20.json';
    const file = join(dir, name);
    await writeFile(file, 'old');
    const deps = { dataDir, timezone: 'UTC', retentionDays: 14, now: () => new Date('2026-12-20T12:00Z'),
      logger: { info() {} }, store: { exportAll: async () => ({ items: [] }) } } as unknown as Parameters<typeof runBackup>[0];
    expect(await runBackup(deps)).toBe(file);
    const saved = await readFile(file, 'utf8');
    expect(JSON.parse(saved).items).toEqual([]);
    if (process.platform !== 'win32') {
      expect((await stat(dir)).mode & 0o777).toBe(0o700);
      expect((await stat(file)).mode & 0o777).toBe(0o600);
    }
    deps.store.exportAll = async () => { throw new Error('fallo'); };
    await expect(runBackup(deps)).rejects.toThrow('fallo');
    expect(await readFile(file, 'utf8')).toBe(saved);
    expect(await readdir(dir)).toEqual([name]);
  } finally {
    await rm(dataDir, { recursive: true, force: true });
  }
});
