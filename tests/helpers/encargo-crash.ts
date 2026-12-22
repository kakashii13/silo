// Proceso hijo que toma un encargo y queda trabado en el segundo paso hasta que la prueba lo mata.
import pg from 'pg';
import { createEncargoEngine } from '../../src/encargos/engine.js';
import { silentLogger } from '../../src/logger.js';
import { fakeExecutor } from './encargo-fake.js';

const pool = new pg.Pool({ connectionString: process.env.SILO_TEST_DATABASE_URL, options: `-c search_path=${process.env.ENCARGO_SCHEMA}` });
createEncargoEngine({
  pool,
  logger: silentLogger,
  leaseMs: 1_000,
  heartbeatMs: 200,
  executors: [
    fakeExecutor({
      search: async () => ({ type: 'ok', output: { from: 'hijo' } }),
      compare: () => {
        process.stdout.write('TRABADO\n');
        return new Promise(() => undefined);
      },
    }),
  ],
}).start();
