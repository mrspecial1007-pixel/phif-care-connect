// Isolated PostgreSQL WASM database. No environment credentials or network connections.
import { readFile } from 'node:fs/promises';
import { pathToFileURL } from 'node:url';
import assert from 'node:assert/strict';
const { PGlite } = await import(pathToFileURL(process.argv[2]).href);
const db = new PGlite();
const p = '11111111-1111-4111-8111-111111111111', patient = '22222222-2222-4222-8222-222222222222';
const other = '33333333-3333-4333-8333-333333333333';
let checks = 0;
try {
  await db.exec(`CREATE ROLE anon; CREATE ROLE authenticated; CREATE ROLE service_role;
    CREATE TABLE pharmacies(id uuid PRIMARY KEY);
    CREATE TABLE patients(id uuid PRIMARY KEY);
    CREATE TABLE patient_pharmacy_access(pharmacy_id uuid,patient_id uuid);
    CREATE TABLE audit_log(pharmacy_id uuid,action text,entity text,entity_id uuid,"before" jsonb,"after" jsonb);
    CREATE TABLE user_operation_log(pharmacy_id uuid,user_id uuid,action text,entity text,entity_id uuid,metadata jsonb);
    INSERT INTO pharmacies VALUES('${p}'),('${other}'); INSERT INTO patients VALUES('${patient}');
    INSERT INTO patient_pharmacy_access VALUES('${p}','${patient}');`);
  await db.exec(await readFile(new URL('../supabase/migrations/20261212010000_patient_care.sql', import.meta.url), 'utf8'));
  const call = async (id, version, values, operation = 'save', kind = 'external', pharmacy = p) => {
    const r = await db.query('SELECT public.mutate_patient_care($1,$2,$3,$4,$5,$6,$7::jsonb) AS result',
      [pharmacy, patient, id, version, kind, operation, JSON.stringify(values)]);
    return r.rows[0].result;
  };
  const fails = async fn => { await assert.rejects(fn); checks++; };
  const id = '44444444-4444-4444-8444-444444444444', id2 = '55555555-5555-4555-8555-555555555555';
  const values = { dispensing_date: '2026-01-01', pharmacy_name: null, notes: null };
  const first = await call(id, 0, values); assert.equal(first.version,1); checks++;
  assert.equal((await call(id, 0, values)).version,1); checks++;
  await fails(() => call(id2,0,values));
  await fails(() => call(id2,0,{...values,dispensing_date:'9999-01-01'}));
  await fails(() => call(id2,0,{...values,dispensing_date:'2026-02-30'}));
  await fails(() => call(id2,0,{...values,pharmacy_id:other}));
  await fails(() => call(id2,0,values,'save','external',other));
  const edited = await call(id,1,{...values,dispensing_date:'2026-01-02'}); assert.equal(edited.version,2); checks++;
  await fails(() => call(id,1,values));
  const cancelled = await call(id,2,{},'remove'); assert.equal(cancelled.is_cancelled,true); checks++;
  await fails(() => call(id,3,values));
  assert.equal((await call(id2,0,{...values,dispensing_date:'2026-01-02'})).version,1); checks++;
  await fails(() => call(id,0,{medicine_name:'A',treatment_type:'alternative'},'save','treatment'));
  const treatment = {medicine_name:'A',treatment_type:'additional',strength:null,manufacturer:null,alternative_for:null,notes:null};
  assert.equal((await call(id,0,treatment,'save','treatment')).medicine_name,'A'); checks++;
  assert.equal((await call(id,1,{...treatment,medicine_name:'B'},'save','treatment')).version,2); checks++;
  assert.equal((await call(id,2,{},'remove','treatment')).is_deleted,true); checks++;
  const audit = await db.query('SELECT count(*)::int AS n FROM audit_log'); assert.equal(audit.rows[0].n,7); checks++;
  await db.exec('SET ROLE authenticated');
  await fails(() => db.query('SELECT * FROM external_dispensing_events'));
  await fails(() => call(id2,1,{},'remove'));
  await db.exec('RESET ROLE; SET ROLE service_role');
  await fails(() => db.query(`INSERT INTO external_dispensing_events(id,pharmacy_id,patient_id,dispensing_date) VALUES('${id}','${p}','${patient}','2026-01-01')`));
  await db.exec('RESET ROLE');
  // Audit failure must roll back the corresponding event update.
  await db.exec('ALTER TABLE audit_log ADD CONSTRAINT reject_cancel CHECK (action <> \'remove_external\') NOT VALID');
  await fails(() => call(id2,1,{},'remove'));
  assert.equal((await db.query('SELECT is_cancelled FROM external_dispensing_events WHERE id=$1',[id2])).rows[0].is_cancelled,false); checks++;
  console.log(`PASS: ${checks} isolated SQL checks (CRUD, dates, deduplication, versions, grants, isolation, atomic audit)`);
} finally { await db.close(); }
