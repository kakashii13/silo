import { randomUUID } from 'node:crypto';
import { expect, it, vi } from 'vitest';
import { readFile, writeFile, mkdtemp, rm } from 'node:fs/promises';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import pg from 'pg';
import { saveRun, usageReport, type Attempt } from '../src/ai/usage.js';
import { systemReport } from '../src/http/system.js';
import { googleOwner, vault } from '../src/http/google.js';
import { FakeStore } from './helpers/fakes.js';

it.skipIf(!process.env.SILO_TEST_DATABASE_URL)('agrega métricas concurrentes por día y protege datos privados', async () => {
  const schema = 'system_test_' + process.pid + '_' + Date.now();
  const pool = new pg.Pool({connectionString:process.env.SILO_TEST_DATABASE_URL,options:'-c search_path='+schema});
  const dir = await mkdtemp(join(tmpdir(),'silo-system-'));
  const store = new FakeStore();
  const identity = {method:'token' as const};
  const owner = googleOwner(identity);
  const key = Buffer.alloc(32,8);
  try {
    await pool.query('CREATE SCHEMA '+schema);
    await pool.query(await readFile('src/db/migrations/004_ai_usage.sql','utf8'));
    await pool.query(await readFile('src/db/migrations/009_ai_tasks.sql','utf8'));
    await pool.query('CREATE TABLE settings(key text PRIMARY KEY,value jsonb); CREATE TABLE reminders(id uuid,status text, attempts int);');
    await pool.query("INSERT INTO reminders VALUES(gen_random_uuid(),'sent',1),(gen_random_uuid(),'scheduled',5),(gen_random_uuid(),'snoozed',0)");
    const base:Attempt={provider:'gemini',model:'gemini-3.5-flash',operation:'answer',startedAt:new Date(),durationMs:5,cause:null,httpStatus:null,inputTokens:100,outputTokens:50};
    const save=(a:Attempt)=>saveRun(pool,{id:randomUUID(),operation:a.operation,startedAt:a.startedAt,durationMs:5,cause:a.cause,attempts:[a]});
    await Promise.all(Array.from({length:5},()=>save(base)));
    await save({...base,operation:'classify',cause:'server',httpStatus:503,inputTokens:null,outputTokens:null});
    await save({...base,operation:'embed-query',model:'gemini-embedding-001',inputTokens:20,outputTokens:0});
    const rows=await usageReport(pool);
    expect(rows[0]).toMatchObject({input:500,output:250,usd:0.003,calls:5});
    expect(rows.find(r=>r.operation==='classify')).toMatchObject({unknown:1,errors:1,usd:null});
    expect(rows.find(r=>r.operation==='embed-query')).toMatchObject({input:20,output:0});
    vi.stubEnv('GOOGLE_VAULT_KEY',key.toString('base64'));
    vi.stubEnv('GOOGLE_TELEGRAM_OWNER',owner);
    await store.setSetting(owner,vault(key,owner).seal([{id:'secret',email:'secret@example.org',scope:'work',services:['calendar'],refresh:'secret'}]));
    await store.setSetting('brief-delivery:'+owner,{items:{k:{kind:'slot',due:new Date().toISOString(),text:'secret',attempts:1,done:true}}});
    const {mkdir}=await import('node:fs/promises');
    await mkdir(join(dir,'backups'));
    await writeFile(join(dir,'backups','silo-2026-12-17.json'),'{}');
    const result=await systemReport(pool,store,identity,{root:dir,retentionDays:14,healthy:async()=>true,telegram:true});
    expect(result.reminders).toEqual({sent:1,pending:1,failed:1});
    expect(result.google).toHaveLength(1);
    expect(result.backups).toMatchObject({count:1,bytes:2});
    expect(result.briefs?.[0]?.state).toBe('sent');
    expect(JSON.stringify(result)).not.toContain('secret');
  } finally {
    vi.unstubAllEnvs();
    await pool.query('DROP SCHEMA IF EXISTS '+schema+' CASCADE');
    await pool.end();
    await rm(dir,{recursive:true,force:true});
  }
});
