// Isolated PostgreSQL (PGlite), never a Cloud connection. Use an external PGlite
// installation via PHIF_TEST_PGLITE_MODULE, or install it in the test environment.
import { readFileSync } from 'node:fs';
import { fileURLToPath, pathToFileURL } from 'node:url';
import assert from 'node:assert/strict';
const modulePath = process.env.PHIF_TEST_PGLITE_MODULE;
const { PGlite } = await import(modulePath ? pathToFileURL(modulePath).href : '@electric-sql/pglite');
const db = new PGlite();
const root = new URL('../migrations/', import.meta.url);
const migration = name => readFileSync(fileURLToPath(new URL(name, root)), 'utf8');
const id = n => `00000000-0000-4000-8000-${n.toString(16).padStart(12, '0')}`;
const pharmacy = id(1), other = id(2), admin = id(3), employee = id(4), foreignAdmin = id(5);
let checks = 0;
const ok = (condition, label) => { assert.ok(condition, label); checks++; };
const denied = async (fn, label, reason) => {
  await assert.rejects(fn, reason ? { message: reason } : undefined, label);
  checks++;
};
try {
  await db.exec(`
    CREATE ROLE service_role NOLOGIN BYPASSRLS; CREATE ROLE anon NOLOGIN; CREATE ROLE authenticated NOLOGIN;
    CREATE TABLE public.pharmacies(id uuid PRIMARY KEY,name text);
    CREATE TABLE public.pharmacy_users(id uuid PRIMARY KEY,pharmacy_id uuid REFERENCES public.pharmacies,role text,is_active boolean);
    CREATE TABLE public.phif_invoices(id uuid PRIMARY KEY,pharmacy_id uuid REFERENCES public.pharmacies);
    CREATE TABLE public.phif_invoice_items(id uuid PRIMARY KEY,phif_invoice_id uuid REFERENCES public.phif_invoices,
      brand text,active_ingredient text,strength text,source_classification text,metadata jsonb,quantity numeric,phif_financial_fields jsonb);
    CREATE TABLE public.phif_stock_items(id uuid PRIMARY KEY,pharmacy_id uuid REFERENCES public.pharmacies,is_current boolean,
      cost_price numeric,brand_name text,active_ingredient text,strength text,dosage_unit text);
    CREATE TABLE public.medications(id uuid PRIMARY KEY,active_ingredient text,strength_value numeric,strength_unit text,
      strength_denominator_value numeric,strength_denominator_unit text,dosage_form text);
    CREATE TABLE public.prescription_items(id uuid PRIMARY KEY,pharmacy_id uuid REFERENCES public.pharmacies,medication_id uuid REFERENCES public.medications);
    CREATE TABLE public.user_operation_log(id uuid PRIMARY KEY DEFAULT gen_random_uuid(),pharmacy_id uuid,user_id uuid,
      action text,entity text,entity_id uuid,metadata jsonb,created_at timestamptz DEFAULT now());
  `);
  await db.query('INSERT INTO pharmacies VALUES ($1,$2),($3,$4)', [pharmacy, 'صيدلية الترياق الشافي', other, 'صيدلية الأندلس']);
  await db.query("INSERT INTO pharmacy_users VALUES ($1,$2,'admin',true),($3,$2,'employee',true),($4,$5,'admin',true)",
    [admin, pharmacy, employee, foreignAdmin, other]);
  await db.query("INSERT INTO pharmacy_users VALUES ($1,$2,'admin',false)",[id(70),pharmacy]);
  for (const n of [6,7,17,18,19,22,23,24,25,26,27,28]) await db.query('INSERT INTO phif_invoices VALUES ($1,$2)', [id(n), pharmacy]);
  await db.query('INSERT INTO phif_invoices VALUES ($1,$2)', [id(11), other]);
  const item = (n, invoice, name, strength, source, metadata = {}, brand = name) =>
    db.query('INSERT INTO phif_invoice_items VALUES ($1,$2,$3,$4,$5,$6,$7,30,$8)',
      [id(n), id(invoice), brand, name, strength, source, JSON.stringify(metadata), JSON.stringify({total_amount:61.41,internal_purchase_cost_value:24})]);
  for (const n of [8,9,10]) await item(n,6,'VILDAGLIPTIN','50MG','actual-supplier');
  await item(15,7,'ATORVASTATIN','40MG','phif-supplier',{dosage_form:'TABLETS'});
  await item(16,11,'ATORVASTATIN','40MG','phif-supplier',{dosage_form:'TABLETS'});
  await item(30,17,'ATORVASTATIN','20MG','phif-supplier',{dosage_form:'TAB'});
  await item(31,18,'CLOPIDOGREL','40MG','phif-supplier',{dosage_form:'TAB'});
  await item(32,19,'ATORVASTATIN','40MG','actual-supplier',{dosage_form:'TAB'});
  await item(33,22,'ATORVASTATIN','40MG','phif-supplier',{dosage_form:'CAP'});
  await item(34,23,'ATORVASTATIN','40MG','phif-supplier',{dosage_form:'TAB'});
  await item(35,23,'ATORVASTATIN','40MG','phif-supplier',{dosage_form:'TABLET'});
  await item(36,24,'ATORVASTATIN','40MG','phif-supplier'); // Conflicting tablet/capsule evidence.
  await item(37,25,'ATORVASTATIN','40MG','phif-supplier',{dosage_form:'TAB',form:'CAP'});
  await item(38,26,'ATORVASTATIN','40MG','phif-supplier',{quantityUnit:'TABLETS'});
  await item(39,26,'OTHER','10MG','phif-supplier',{dosage_form:'CAP'}); // Mixed invoice is valid.
  await item(40,27,'TAZIN','400MCG','phif-supplier',{dosage_form:'CAPSULE'});
  await item(41,28,'A + B','160/25MG','phif-supplier',{dosage_form:'TAB'});
  await item(42,6,'DIFFERENT','50MG','actual-supplier',{},'VILDAGLIPTIN');
  await item(43,6,'VILDAGLIPTIN','25MG','actual-supplier');
  await item(44,6,'VILDAGLIPTIN','50MG','actual-supplier',{},'OTHER BRAND');
  await item(45,6,'VILDAGLIPTIN','50MG','actual-supplier',{dosage_form:'CAP'});
  await item(46,11,'VILDAGLIPTIN','50MG','actual-supplier');
  await item(47,6,'VILDAGLIPTIN','50MG','actual-supplier');
  await item(48,6,'VILDAGLIPTIN','50MG','actual-supplier');
  const signature = JSON.stringify(['VILDAGLIPTIN','50MG','actual-supplier',{}]);
  for (const [n, p, strength, form] of [[12,pharmacy,'50MG','TABS'],[13,pharmacy,'50MG','TABLETS'],[14,other,'50MG','TAB'],
    [50,pharmacy,'25MG','TAB'],[51,pharmacy,'50MG','CAP'],[52,pharmacy,'50MG',null]]) {
    await db.query("INSERT INTO phif_stock_items VALUES ($1,$2,true,1.4,'VILDATIC','VILDAGLIPTIN',$3,$4)", [id(n),p,strength,form]);
  }
  await db.exec(migration('20261020010000_add_phif_actual_stock_links.sql'));
  await db.exec(migration('20261022010000_add_report_box_settings.sql'));
  const legacy = async (n, source, target = 12, p = pharmacy, sig) => {
    const row = (await db.query('SELECT * FROM phif_invoice_items WHERE id=$1',[id(source)])).rows[0];
    const signed = sig ?? JSON.stringify([row.brand,row.strength,row.source_classification,row.metadata]);
    await db.query("INSERT INTO phif_actual_stock_links(id,pharmacy_id,phif_invoice_item_id,target_stock_item_id,source_signature,updated_by,updated_actor) VALUES($1,$2,$3,$4,$5,$6,'admin')",
      [id(n),p,id(source),id(target),signed,admin]);
  };
  await legacy(20,8); await legacy(21,9);
  // Legacy records with NULL source_identity must not authorize cross-product consolidation.
  for (const [n,source,target,p,sig] of [[60,42,12],[61,43,50],[62,44,12],[63,45,51],
    [64,46,14,other],[65,47,12,pharmacy,JSON.stringify(['OLD NAME','50MG','actual-supplier',{}])],[66,48,52]]) {
    await legacy(n,source,target,p,sig);
  }
  const snapshot = async table => JSON.stringify((await db.query(`SELECT * FROM ${table} ORDER BY id`)).rows);
  const originals = await snapshot('phif_invoice_items'), stocks = await snapshot('phif_stock_items');
  const untouchedLinks = (await db.query('SELECT * FROM phif_actual_stock_links WHERE id=ANY($1::uuid[]) ORDER BY id',
    [[60,61,62,63,64,65,66].map(id)])).rows;
  await db.exec(migration('20261023010000_scope_supplier_units_and_actual_links.sql'));
  const sql=migration('20261023010000_scope_supplier_units_and_actual_links.sql');
  const guard=sql.slice(sql.lastIndexOf('DO $$'),sql.indexOf("NOTIFY pgrst"));
  for (const unsafe of [
    'GRANT EXECUTE ON FUNCTION public.set_phif_report_supplier_unit(uuid,uuid,text,text,jsonb,integer) TO authenticated',
    'GRANT EXECUTE ON FUNCTION public._phif_scope_actual_identity(uuid,uuid,uuid) TO service_role',
    'ALTER FUNCTION public.set_phif_actual_identity_link(uuid,uuid,uuid,text,text,jsonb,uuid,text,boolean) OWNER TO service_role',
    'ALTER ROLE service_role SUPERUSER'
  ]) {
    await db.exec('BEGIN');
    await db.exec(unsafe);
    await denied(() => db.exec(guard),'unsafe owner/grant/role configuration rejected',/Unsafe/);
    await db.exec('ROLLBACK');
  }
  const key = JSON.stringify(['atorvastatin','40mg','tablet']);
  const box = (key, form) => db.query('SELECT set_phif_report_box_setting($1,$2,$3,30,$4,0)',[pharmacy,admin,key,form]);
  await box(key,'tablet');
  const unit = (exceptions={},version=1,actor=admin,value='tablet',identity=key,p=pharmacy) =>
    db.query('SELECT set_phif_report_supplier_unit($1,$2,$3,$4,$5,$6) AS saved', [p,actor,identity,value,JSON.stringify(exceptions),version]);
  for (const actor of [null,employee,foreignAdmin,id(70)]) await denied(() => unit({},1,actor),'invalid supplier manager rejected',/Forbidden/);
  await denied(() => unit({},1,foreignAdmin,'tablet',key,other),'Andalus writes remain forbidden',/Forbidden/);
  const boxBefore = await snapshot('phif_report_box_settings');
  for (const n of [11,17,18,19,22,23,24,25]) {
    await denied(() => unit({[id(n)]:'tablet'}),`unrelated/ambiguous supplier exception ${n}`,/Invalid invoice exception/);
  }
  await denied(() => unit({[id(7)]:null}),'NULL exception rejected',/Invalid invoice exception/);
  ok(await snapshot('phif_report_box_settings')===boxBefore,'invalid exceptions never mutate settings');
  const decision = await unit({[id(7)]:'unknown',[id(26)]:'tablet'});
  ok(decision.rows[0].saved.supplier_unit_exceptions[id(7)]==='unknown','valid exact-identity exception saved');
  ok(decision.rows[0].saved.units_per_box===30,'existing box size preserved');
  await denied(() => unit(),'stale version rejected',/Version conflict/);
  await denied(() => unit({},2,admin,'pen'),'different unit rejected',/Quantity unit conflicts/);
  for (const form of ['pen','vial']) {
    const identity=JSON.stringify(['sample',form==='pen'?'100iu':'50mg',form]);
    await box(identity,form);
    ok((await unit({},1,admin,form,identity)).rows[0].saved.supplier_quantity_unit===form,form+' supported');
  }
  const mcgKey=JSON.stringify(['TAZIN','0.4MG','CAPS']); await box(mcgKey,'capsule');
  ok((await unit({[id(27)]:'capsule'},1,admin,'capsule',mcgKey)).rows[0].saved.supplier_quantity_unit==='capsule','legacy key and mg/mcg equivalence');
  const combo=JSON.stringify(['a+b','160mg/25mg','tablet']); await box(combo,'tablet');
  ok((await unit({[id(28)]:'tablet'},1,admin,'tablet',combo)).rows[0].saved.supplier_quantity_unit==='tablet','complete compound strength normalized');
  const wrongIdentity=JSON.stringify(['clopidogrel','40mg','tablet']); await box(wrongIdentity,'tablet');
  await denied(() => unit({[id(7)]:'tablet'},1,admin,'tablet',wrongIdentity),'another valid scientific setting cannot claim this invoice',/Invalid invoice exception/);
  // Read and execution permissions are tested with real SET ROLE, including BYPASSRLS.
  for (const role of ['anon','authenticated']) {
    await db.exec(`SET ROLE ${role}`);
    await denied(() => unit({},2),'client cannot spoof a known manager UUID',/permission denied/);
    await db.exec('RESET ROLE');
  }
  await db.exec('SET ROLE service_role');
  await denied(() => db.query('UPDATE phif_report_box_settings SET units_per_box=99'),'BYPASSRLS cannot write settings directly',/permission denied/);
  await denied(() => db.query('UPDATE phif_actual_stock_links SET is_active=false'),'BYPASSRLS cannot write links directly',/permission denied/);
  await denied(() => db.query('SELECT _phif_scope_item_identity($1,$2)',[pharmacy,id(8)]),'private evidence helper inaccessible',/permission denied/);
  ok((await unit({[id(7)]:'unknown',[id(26)]:'tablet'},2)).rows[0].saved.version===2,'service RPC valid manager works and unchanged decision is idempotent');
  await db.exec('RESET ROLE');
  const scope=JSON.stringify([['vildagliptin','50mg','tablet'],'vildagliptin']);
  const members=async () => (await db.query('SELECT id,version FROM phif_actual_stock_links WHERE id=ANY($1::uuid[]) ORDER BY id',[[id(20),id(21)]])).rows;
  const call=(expected,opts={}) => db.query('SELECT set_phif_actual_identity_link($1,$2,$3,$4,$5,$6,$7,$8,$9) AS saved',
    [pharmacy,id(8),opts.target===undefined?id(13):opts.target,signature,opts.scope??scope,JSON.stringify(expected),
      opts.actor===undefined?admin:opts.actor,opts.actorName??'admin',opts.revoke===undefined?false:opts.revoke]);
  const initial=await members();
  const linksBefore=await snapshot('phif_actual_stock_links');
  for (const n of [60,61,62,63,64,65,66]) {
    await denied(() => call([...initial,{id:id(n),version:1}]),`unrelated legacy member ${n} rejected`,/Member identity|Link version conflict/);
  }
  await denied(() => call(initial,{scope:JSON.stringify([['different','50mg','tablet'],'vildagliptin'])}),'forged anchor scientific identity',/Source identity/);
  await denied(() => call(initial,{scope:JSON.stringify([['vildagliptin','50mg','tablet'],'other brand'])}),'forged anchor brand identity',/Source identity/);
  await denied(() => call([initial[0]]),'omitted legacy member detected independently by server',/Relationship changed/);
  await denied(() => call([...initial,initial[0]]),'duplicated expected member rejected',/Link version conflict/);
  for (const target of [14,50,51,52]) await denied(() => call(initial,{target:id(target)}),'foreign/incompatible/unproven stock target',/Current target|Source identity/);
  for (const actor of [null,employee,foreignAdmin,id(70)]) await denied(() => call(initial,{actor}),'invalid link manager rejected',/Forbidden/);
  await denied(() => call(initial,{revoke:null}),'NULL revoke rejected',/Invalid identity scope/);
  ok(await snapshot('phif_actual_stock_links')===linksBefore,'failed attacks leave all legacy links unchanged');
  await db.exec('SET ROLE authenticated');
  await denied(() => call(initial),'client cannot execute link RPC with manager UUID',/permission denied/);
  await db.exec('RESET ROLE; SET ROLE service_role');
  await denied(() => db.query('SELECT set_phif_actual_stock_link($1,$2,$3,$4,0,NULL,$5,false)',
    [pharmacy,id(10),id(12),signature,'spoof']),'legacy RPC cannot bypass verified manager',/permission denied/);
  await call(initial);
  await db.exec('RESET ROLE');
  ok((await db.query('SELECT count(*)::int AS n FROM phif_actual_stock_links WHERE is_active AND id=ANY($1::uuid[])',[[id(20),id(21)]])).rows[0].n===1,'valid legacy consolidation has one active link');
  ok((await db.query("SELECT count(*)::int AS n FROM user_operation_log WHERE entity='phif_actual_stock_link'")).rows[0].n===3,'all successful consolidation changes audited');
  await denied(() => call(initial),'old group versions rejected',/Link version conflict/);
  // A forged non-NULL source_identity is not evidence either.
  await db.query('UPDATE phif_actual_stock_links SET source_identity=$1,is_active=false WHERE id=$2',[scope,id(60)]);
  await denied(async () => call([...(await members()),{id:id(60),version:1}]),'forged stored scope independently checked',/Member identity/);
  await db.query('UPDATE phif_actual_stock_links SET source_identity=NULL,is_active=true WHERE id=$1',[id(60)]);
  const consolidated=await snapshot('phif_actual_stock_links');
  await db.exec(`CREATE FUNCTION reject_audit() RETURNS trigger LANGUAGE plpgsql AS $$ BEGIN
    IF NEW.metadata->>'actor'='reject' THEN RAISE EXCEPTION 'audit failure'; END IF; RETURN NEW; END $$;
    CREATE TRIGGER reject_audit BEFORE INSERT ON user_operation_log FOR EACH ROW EXECUTE FUNCTION reject_audit();`);
  await denied(async () => call(await members(),{target:id(12),actorName:'reject'}),'audit failure blocks link mutation',/audit failure/);
  ok(await snapshot('phif_actual_stock_links')===consolidated,'audit failure rolls back every link mutation');
  await call(await members(),{target:null,revoke:true});
  ok((await db.query('SELECT count(*)::int AS n FROM phif_actual_stock_links WHERE is_active AND id=ANY($1::uuid[])',[[id(20),id(21)]])).rows[0].n===0,'revoke verified identity only');
  await call(await members(),{target:id(12)});
  await call(await members(),{target:id(12),scope:JSON.stringify(JSON.parse(scope),null,2)});
  ok((await db.query('SELECT count(*)::int AS n FROM phif_actual_stock_links WHERE is_active AND source_identity::jsonb=$1::jsonb',[scope])).rows[0].n===1,
    'JSON whitespace does not create a second active scope');
  const stillUntouched=(await db.query('SELECT * FROM phif_actual_stock_links WHERE id=ANY($1::uuid[]) ORDER BY id',[[60,61,62,63,64,65,66].map(id)])).rows;
  assert.deepEqual(stillUntouched,untouchedLinks.map(row=>({...row,source_identity:null})),
    'unrelated/foreign/stale/unverifiable legacy links untouched'); checks++;
  ok(await snapshot('phif_invoice_items')===originals,'all imported invoices and financial values unchanged');
  ok(await snapshot('phif_stock_items')===stocks,'all stock and cost values unchanged');
  console.log(JSON.stringify({localPostgresChecks:checks,cloudWrites:0,migration:'passed'}));
} catch (error) {
  console.error({message:error.message,code:error.code,where:error.where,cause:error.cause?.message});
  process.exitCode=1;
} finally { await db.close(); }
