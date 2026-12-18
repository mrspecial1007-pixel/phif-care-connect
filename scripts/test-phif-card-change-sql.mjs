// Isolated PostgreSQL WASM: synthetic identities only, no credentials or network.
import { readFile } from 'node:fs/promises';
import { pathToFileURL } from 'node:url';
import assert from 'node:assert/strict';
const { PGlite } = await import(pathToFileURL(process.argv[2]).href);
const db = new PGlite();
const pharmacy='11111111-1111-1111-1111-111111111111', patient='22222222-2222-4222-8222-222222222222';
const other='33333333-3333-4333-8333-333333333333', actor='44444444-4444-4444-8444-444444444444';
let checks=0;
const equal=(a,b)=>{assert.deepEqual(a,b); checks++;};
const fail=async fn=>{await assert.rejects(fn); checks++;};
try {
  await db.exec(`CREATE ROLE anon; CREATE ROLE authenticated; CREATE ROLE service_role;
    CREATE TABLE pharmacies(id uuid PRIMARY KEY,name text);
    CREATE TABLE patients(id uuid PRIMARY KEY DEFAULT gen_random_uuid(),patient_name text,insurance_card_number text UNIQUE,is_archived boolean DEFAULT false,review_status text DEFAULT 'ok');
    CREATE TABLE pharmacy_users(id uuid,pharmacy_id uuid,role text,permissions jsonb,is_active boolean);
    CREATE TABLE patient_pharmacy_access(pharmacy_id uuid,patient_id uuid);
    CREATE TABLE phif_invoices(id uuid PRIMARY KEY DEFAULT gen_random_uuid(),pharmacy_id uuid,insurance_card_number text,beneficiary_name text,dispensing_date date,patient_id uuid,review_status text DEFAULT 'pending',review_note text,reviewed_at timestamptz);
    CREATE TABLE audit_log(pharmacy_id uuid,action text,entity text,entity_id uuid,"before" jsonb,"after" jsonb);
    CREATE TABLE user_operation_log(pharmacy_id uuid,user_id uuid,action text,entity text,entity_id uuid,metadata jsonb);
    INSERT INTO pharmacies VALUES('${pharmacy}','صيدلية الترياق الشافي'),('${other}','Other');
    INSERT INTO patients(id,patient_name,insurance_card_number) VALUES('${patient}','Test Patient','0001'),('${other}','Other Patient','0009');
    INSERT INTO patient_pharmacy_access VALUES('${pharmacy}','${patient}');
    INSERT INTO pharmacy_users VALUES('${actor}','${pharmacy}','admin','{}',true);
    INSERT INTO phif_invoices(pharmacy_id,insurance_card_number,beneficiary_name,dispensing_date) VALUES
      ('${pharmacy}','0002','Test Patient','2026-11-01'),('${pharmacy}','0002','Test Patient','2026-12-01'),
      ('${other}','0002','Other Patient','2026-12-02');`);
  await db.exec(await readFile(new URL('../supabase/migrations/20260925010000_add_patient_insurance_cards.sql',import.meta.url),'utf8'));
  await db.exec(await readFile(new URL('../supabase/migrations/20261217010000_phif_card_changes.sql',import.meta.url),'utf8'));
  const snapshot=async card=>(await db.query('SELECT phif_card_review_snapshot($1,$2,$3) AS s',[pharmacy,patient,card])).rows[0].s;
  const register=async card=>{
    const s=await snapshot(card);
    return (await db.query('SELECT * FROM register_phif_card_reviews($1,$2,$3::jsonb)',[pharmacy,actor,JSON.stringify([s])])).rows[0];
  };
  const resolve=(r,decision='approved',a=actor,p=pharmacy)=>db.query('SELECT resolve_phif_card_review($1,$2,$3,$4,$5) AS r',[p,a,r.card_number,r.fingerprint,decision]);
  const before=(await db.query('SELECT * FROM phif_invoices ORDER BY id')).rows;
  let r=await register('0002');
  await fail(()=>resolve(r,'approved',other));
  await fail(()=>resolve(r,'approved',actor,other));
  await resolve(r,'rejected'); equal((await register('0002')).decision,'rejected');
  equal((await db.query('SELECT * FROM phif_invoices ORDER BY id')).rows,before);
  equal((await db.query('SELECT insurance_card_number FROM patients WHERE id=$1',[patient])).rows[0].insurance_card_number,'0001');
  await resolve(r,'deferred'); equal((await register('0002')).decision,'deferred');
  await fail(()=>db.query("INSERT INTO patients(patient_name,insurance_card_number) VALUES('Duplicate','0002')"));
  await db.exec("ALTER TABLE audit_log ADD CONSTRAINT fail_approve CHECK(action<>'phif_card_approved') NOT VALID");
  await fail(()=>resolve(r));
  equal((await db.query('SELECT * FROM phif_invoices ORDER BY id')).rows,before);
  equal((await db.query('SELECT card_number,status FROM patient_insurance_cards WHERE patient_id=$1',[patient])).rows,[{card_number:'0001',status:'current'}]);
  await db.exec('ALTER TABLE audit_log DROP CONSTRAINT fail_approve');
  // Competing device requests with the same confirmation token: only one applies.
  const attempts=await Promise.all([resolve(r),resolve(r)]);
  equal(attempts.map(x=>x.rows[0].r.linked_invoices).sort(),[0,2]);
  equal((await db.query("SELECT card_number,status FROM patient_insurance_cards WHERE patient_id=$1 ORDER BY card_number",[patient])).rows,
    [{card_number:'0001',status:'previous'},{card_number:'0002',status:'current'}]);
  const after=(await db.query('SELECT * FROM phif_invoices ORDER BY id')).rows;
  equal(after.map(({patient_id,review_status,review_note,reviewed_at,...rest})=>rest),before.map(({patient_id,review_status,review_note,reviewed_at,...rest})=>rest));
  equal(after.filter(row=>row.pharmacy_id===pharmacy).map(row=>row.review_status),['linked','linked']);
  equal(after.find(row=>row.pharmacy_id===other).patient_id,null);
  // Due basis remains actual dispensing dates, not the confirmation date.
  equal((await db.query("SELECT (max(dispensing_date)+28)::text AS due FROM phif_invoices WHERE pharmacy_id=$1 AND patient_id=$2",[pharmacy,patient])).rows[0].due,'2026-12-29');
  await db.query("INSERT INTO phif_invoices(pharmacy_id,insurance_card_number,beneficiary_name,dispensing_date) VALUES($1,'0001','Test Patient','2026-10-01')",[pharmacy]);
  await resolve(await register('0001'));
  equal((await db.query('SELECT insurance_card_number FROM patients WHERE id=$1',[patient])).rows[0].insurance_card_number,'0002');
  equal((await db.query("SELECT (max(dispensing_date)+28)::text AS due FROM phif_invoices WHERE pharmacy_id=$1 AND patient_id=$2",[pharmacy,patient])).rows[0].due,'2026-12-29');
  await db.query("INSERT INTO phif_invoices(pharmacy_id,insurance_card_number,beneficiary_name,dispensing_date) VALUES($1,'0009','Test Patient','2026-12-03'),($1,'0003','Test Patient','2026-12-03')",[pharmacy]);
  await fail(()=>register('0009').then(resolve));
  await db.query("INSERT INTO patient_insurance_cards(patient_id,card_number,status,source) VALUES($1,'0008','previous','manual')",[other]);
  await db.query("INSERT INTO phif_invoices(pharmacy_id,insurance_card_number,beneficiary_name,dispensing_date) VALUES($1,'0008','Test Patient','2026-12-03')",[pharmacy]);
  await fail(()=>register('0008').then(resolve));
  r=await register('0003'); await resolve(r,'rejected');
  await db.query("INSERT INTO phif_invoices(pharmacy_id,insurance_card_number,beneficiary_name,dispensing_date) VALUES($1,'0003','Test Patient','2026-12-04')",[pharmacy]);
  await fail(()=>resolve(r));
  r=await register('0003'); equal(r.decision,'rejected');
  await db.query("UPDATE phif_invoices SET beneficiary_name='Changed evidence' WHERE pharmacy_id=$1 AND insurance_card_number='0003'",[pharmacy]);
  r=await register('0003'); equal(r.decision,'pending');
  await fail(()=>resolve({...r,fingerprint:'0'.repeat(32)}));
  await db.query("UPDATE pharmacy_users SET role='employee' WHERE id=$1",[actor]);
  await fail(()=>resolve(r));
  await db.query("UPDATE pharmacy_users SET role='admin' WHERE id=$1",[actor]);
  await db.query('UPDATE patients SET is_archived=true WHERE id=$1',[patient]);
  await fail(()=>resolve(r));
  await db.exec('SET ROLE authenticated');
  await fail(()=>resolve(r)); await fail(()=>db.query('SELECT * FROM phif_card_change_reviews'));
  await db.exec('RESET ROLE');
  equal((await db.query("SELECT count(*)::int n FROM user_operation_log WHERE action='phif_card_approved'")).rows[0].n,2);
  console.log(`PASS: ${checks} isolated SQL assertions (atomicity, audit, replay, aliases, dates, isolation, privileges, stale snapshots)`);
} finally { await db.close(); }
