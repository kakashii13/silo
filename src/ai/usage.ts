import type { Pool } from '../db/pool.js';

type Usage = { inputTokens?: number | undefined; outputTokens?: number | undefined; tokens?: number | undefined };
export type Metric = { provider: string; model: string; operation: string; usage?: Usage; failed: boolean };
export type Recorder = (metric: Metric) => Promise<void>;

export async function measure<T extends {usage: Usage}>(
  record: Recorder | undefined, provider: string, model: string, operation: string, call: () => Promise<T>,
): Promise<T> {
  let result: T | undefined;
  try {
    result = await call();
    return result;
  } finally {
    if (record) {
      // La telemetría nunca debe disparar un reintento del proveedor.
      void record({provider, model, operation, failed: !result, ...(result ? {usage: result.usage} : {})}).catch(() => {});
    }
  }
}

export async function saveMetric(pool: Pool, m: Metric) {
  const input = m.usage?.inputTokens ?? m.usage?.tokens;
  const output = m.usage?.tokens === undefined ? m.usage?.outputTokens : 0;
  await pool.query(`INSERT INTO ai_usage_daily AS a
    (provider,model,operation,calls,errors,input_tokens,output_tokens,missing)
    VALUES ($1,$2,$3,1,$4,$5,$6,$7)
    ON CONFLICT (day,provider,model,operation) DO UPDATE SET
      calls=a.calls+1, errors=a.errors+excluded.errors, input_tokens=a.input_tokens+excluded.input_tokens,
      output_tokens=a.output_tokens+excluded.output_tokens, missing=a.missing+excluded.missing`,
    [m.provider,m.model,m.operation,Number(m.failed),input ?? 0,output ?? 0,Number(input == null || output == null)]);
}

// USD por millón de tokens de entrada/salida. Referencias y supuestos en docs/SISTEMA.md.
const rates = new Map<string, [number,number]>([
  ['gemini-3.5-flash',[1.5,9]], ['gemini-3.5-flash-lite',[0.30,2.50]], ['gemini-embedding-001',[0.15,0]],
]);

export async function usageReport(pool: Pool) {
  const {rows} = await pool.query<{provider:string;model:string;operation:string;calls:number;errors:number;input:number;output:number;unknown:number}>(
    `SELECT provider,model,operation,sum(calls)::float8 calls,sum(errors)::float8 errors,
     sum(input_tokens)::float8 input,sum(output_tokens)::float8 output,sum(missing)::float8 AS "unknown"
     FROM ai_usage_daily WHERE day BETWEEN (now() AT TIME ZONE 'UTC')::date - 29 AND (now() AT TIME ZONE 'UTC')::date
     GROUP BY provider,model,operation ORDER BY calls DESC,model,operation`);
  return rows.map(({provider,...r}) => {
    const rate = provider === 'gemini' ? rates.get(r.model) : undefined;
    return {...r, usd: rate && !r.unknown ? (r.input*rate[0]+r.output*rate[1])/1e6 : null};
  });
}
