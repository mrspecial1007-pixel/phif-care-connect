// Real, disposable localhost PostgreSQL; no production configuration is read.
import { readFile, mkdtemp } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { pathToFileURL } from 'node:url';
import { randomUUID } from 'node:crypto';
import { createServer } from 'node:net';
import assert from 'node:assert/strict';
const { default: EmbeddedPostgres } = await import(pathToFileURL(process.argv[2]).href);
const listener=createServer(); await new Promise(resolve=>listener.listen(0,'127.0.0.1',resolve));
const port=listener.address().port; await new Promise(resolve=>listener.close(resolve));
const databaseDir=await mkdtemp(join(tmpdir(),'phif-card-concurrency-'));
const pg=new EmbeddedPostgres({databaseDir,port,user:'postgres',password:randomUUID(),persistent:true,
  postgresFlags:['-h','127.0.0.1'],onLog:()=>{},onError:()=>{}});
let a,b,started=false; let checks=0;
const pharmacy='11111111-1111-1111-1111-111111111111',patient='22222222-2222-4222-8222-222222222222';
const other='33333333-3333-4333-8333-333333333333',actor='44444444-4444-4444-8444-444444444444';
const equal=(x,y)=>{assert.deepEqual(x,y);checks++;};
async function blocked(pid) {
  for(let i=0;i<100;i++) {
    const r=await a.query('SELECT wait_event_type FROM pg_stat_activity WHERE pid=$1',[pid]);
    if(r.rows[0]?.wait_event_type==='Lock'){checks++;return;}
    await new Promise(resolve=>setTimeout(resolve,20));
  }
  throw new Error('Second independent connection did not wait for lock');
}
try {
  await pg.initialise();await pg.start();started=true;
  a=pg.getPgClient();b=pg.getPgClient();await a.connect();await b.connect();
  await a.query("SET statement_timeout='10s'; SET lock_timeout='8s'");
  await b.query("SET statement_timeout='10s'; SET lock_timeout='8s'");
  const pidA=(await a.query('SELECT pg_backend_pid() p')).rows[0].p;
  const pidB=(await b.query('SELECT pg_backend_pid() p')).rows[0].p;
  assert.notEqual(pidA,pidB);checks++;
  await a.query(`CREATE ROLE anon;CREATE ROLE authenticated;CREATE ROLE service_role;
    CREATE TABLE pharmacies(id uuid PRIMARY KEY,name text);
    CREATE TABLE patients(id uuid PRIMARY KEY DEFAULT gen_random_uuid(),patient_name text,insurance_card_number text UNIQUE,is_archived boolean DEFAULT false,review_status text DEFAULT 'ok');
    CREATE TABLE pharmacy_users(id uuid,pharmacy_id uuid,role text,permissions jsonb,is_active boolean);
    CREATE TABLE patient_pharmacy_access(pharmacy_id uuid,patient_id uuid);
    CREATE TABLE phif_invoices(id uuid PRIMARY KEY DEFAULT gen_random_uuid(),pharmacy_id uuid,insurance_card_number text,beneficiary_name text,dispensing_date date,patient_id uuid,review_status text DEFAULT 'pending',review_note text,reviewed_at timestamptz);
    CREATE TABLE audit_log(pharmacy_id uuid,action text,entity text,entity_id uuid,"before" jsonb,"after" jsonb);
    CREATE TABLE user_operation_log(pharmacy_id uuid,user_id uuid,action text,entity text,entity_id uuid,metadata jsonb);
    INSERT INTO pharmacies VALUES('${pharmacy}','Renamed Pharmacy');
    INSERT INTO patients(id,patient_name,insurance_card_number) VALUES('${patient}','Synthetic Patient','0001'),('${other}','Other Synthetic','0009');
    INSERT INTO patient_pharmacy_access VALUES('${pharmacy}','${patient}'),('${pharmacy}','${other}');
    INSERT INTO pharmacy_users VALUES('${actor}','${pharmacy}','admin','{}',true);
    INSERT INTO phif_invoices(pharmacy_id,insurance_card_number,beneficiary_name,dispensing_date) VALUES
      ('${pharmacy}','0002','Synthetic Patient','2026-11-01'),('${pharmacy}','0002','Synthetic Patient','2026-12-01');`);
  await a.query(await readFile(new URL('../supabase/migrations/20260925010000_add_patient_insurance_cards.sql',import.meta.url),'utf8'));
  await a.query(await readFile(new URL('../supabase/migrations/20261217010000_phif_card_changes.sql',import.meta.url),'utf8'));
  const s=(await a.query('SELECT phif_card_review_snapshot($1,$2,$3) s',[pharmacy,patient,'0002'])).rows[0].s;
  const r=(await a.query('SELECT * FROM register_phif_card_reviews($1,$2,$3::jsonb)',[pharmacy,actor,JSON.stringify([s])])).rows[0];
  const approve=client=>client.query('SELECT resolve_phif_card_review($1,$2,$3,$4,$5) r',[pharmacy,actor,'0002',r.fingerprint,'approved']);
  await a.query('BEGIN');equal((await approve(a)).rows[0].r.linked_invoices,2);
  const second=approve(b).then(value=>({value}),error=>({error}));
  await blocked(pidB);await a.query('COMMIT');
  const repeated=await second;if(repeated.error)throw repeated.error;
  equal(repeated.value.rows[0].r.linked_invoices,0);
  equal((await a.query("SELECT count(*)::int n FROM audit_log WHERE action='phif_card_approved'")).rows[0].n,1);
  // A simultaneous claim through the other table must not bypass ownership.
  await a.query('BEGIN');
  await a.query("INSERT INTO patients(patient_name,insurance_card_number) VALUES('Third synthetic','0007')");
  const claim=b.query("INSERT INTO patient_insurance_cards(patient_id,card_number,status,source) VALUES($1,'0007','previous','manual')",[other]).then(()=>null,e=>e);
  await blocked(pidB);await a.query('COMMIT');equal((await claim)?.code,'23505');
  await a.query('BEGIN');
  await a.query("INSERT INTO patient_insurance_cards(patient_id,card_number,status,source) VALUES($1,'0008','previous','manual')",[other]);
  const edit=b.query("UPDATE patients SET insurance_card_number='0008' WHERE id=$1",[patient]).then(()=>null,e=>e);
  await blocked(pidB);await a.query('COMMIT');equal((await edit)?.code,'23505');
  await assert.rejects(()=>a.query("UPDATE patient_insurance_cards SET patient_id=$1 WHERE card_number='0008'",[patient]));checks++;
  await assert.rejects(()=>a.query("DELETE FROM patient_insurance_cards WHERE card_number='0008'"));checks++;
  await assert.rejects(()=>a.query("UPDATE phif_invoices SET patient_id=$1 WHERE insurance_card_number='0002'",[other]));checks++;
  await a.query("UPDATE patients SET insurance_card_number='0010' WHERE id=$1",[patient]);
  equal((await a.query('SELECT card_number,status FROM patient_insurance_cards WHERE patient_id=$1 ORDER BY card_number',[patient])).rows,
    [{card_number:'0001',status:'previous'},{card_number:'0002',status:'previous'},{card_number:'0010',status:'current'}]);
  console.log(`PASS: ${checks} real PostgreSQL assertions, two independent backends ${pidA}/${pidB}; duplicate approval and cross-table races serialized. No production access.`);
} finally {
  if(a) {await a.query('ROLLBACK').catch(()=>{});await a.end();}
  if(b) await b.end();
  if(started)await pg.stop();
}
