-- MANUAL APPROVAL REQUIRED. Schema/RPC only: no backfill or imported financial writes.
BEGIN;
-- Private comparison helpers: derive scope from stored evidence, never from a
-- caller's asserted identity. No medication, quantity or financial row is changed.
CREATE FUNCTION public._phif_scope_text(p_value text, p_ingredient boolean DEFAULT false)
RETURNS text LANGUAGE plpgsql IMMUTABLE SET search_path=pg_catalog,pg_temp AS $$
DECLARE v text := lower(normalize(coalesce(p_value,''),NFKC));
BEGIN
  IF p_ingredient THEN
    v := regexp_replace(normalize(v,NFD),U&'[\0300-\036f\064b-\0652\0670\0640]','','g');
    v := translate(v,'أإآٱىؤئة','اااايويه');
    v := regexp_replace(v,'[_‐‑‒–—―]','-','g');
    v := regexp_replace(v,$q$["'`´]$q$,'','g');
    v := regexp_replace(v,'\s*\+\s*',' + ','g');
  END IF;
  RETURN btrim(regexp_replace(v,'\s+',' ','g'));
END $$;

CREATE FUNCTION public._phif_scope_strength(p_value text)
RETURNS text LANGUAGE plpgsql IMMUTABLE SET search_path=pg_catalog,pg_temp AS $$
DECLARE v text := regexp_replace(public._phif_scope_text(p_value),'\s','','g');
  parts text[]; part text; m text[]; result text[] := ARRAY[]::text[]; amount numeric;
BEGIN
  v := replace(replace(v,'µg','mcg'),'μg','mcg');
  m := regexp_match(v,'^([0-9]+(?:\.[0-9]+)?(?:/[0-9]+(?:\.[0-9]+)?)*)(mg|mcg|g)$');
  IF m IS NOT NULL THEN
    SELECT array_agg(x || m[2]) INTO parts FROM unnest(string_to_array(m[1],'/')) x;
  ELSE parts := string_to_array(v,'/'); END IF;
  FOREACH part IN ARRAY parts LOOP
    m := regexp_match(part,'^([0-9]+(?:\.[0-9]+)?)(mg|mcg|g)$');
    IF m IS NULL THEN result := array_append(result,part);
    ELSE
      amount := m[1]::numeric * CASE m[2] WHEN 'g' THEN 1000 WHEN 'mcg' THEN 0.001 ELSE 1 END;
      result := array_append(result,trim_scale(amount)::text || 'mg');
    END IF;
  END LOOP;
  RETURN array_to_string(result,'/');
END $$;

CREATE FUNCTION public._phif_scope_form(p_value text)
RETURNS text LANGUAGE sql IMMUTABLE SET search_path=pg_catalog,pg_temp AS $$
  SELECT CASE
    WHEN k IN ('tab','tabs','tablet','tablets','قرص','قرصًا','أقراص','اقراص') THEN 'tablet'
    WHEN k IN ('cap','caps','capsule','capsules','كبسولة','كبسولات') THEN 'capsule'
    WHEN k IN ('box','boxes','pack','packs','علبة','علب','strip','strips','شريط','أشرطة','اشرطة') THEN NULL
    WHEN k IN ('pen','pens','قلم','أقلام','اقلام') THEN 'pen'
    WHEN k IN ('vial','vials','فيال','فيالات') THEN 'vial'
    WHEN k IN ('amp','amps','ampul','ampoule','ampoules','ampule','ampules','أمبول','امبول') THEN 'ampoule'
    WHEN k IN ('inj','injection','injections','حقنة','حقن') THEN 'injection'
    WHEN k IN ('bottle','bottles','زجاجة','زجاجات','عبوة') THEN 'bottle'
    WHEN k IN ('eyedrop','eyedrops','ophthalmicdrops','drop','drops','قطرةعين','قطراتعين','قطرات') THEN 'drops'
    WHEN k IN ('inhaler','spray','بخاخ') THEN 'inhaler'
    WHEN k IN ('tube','tubes','أنبوب','انبوب') THEN 'tube'
    WHEN k IN ('g','gm','gram','غرام') THEN 'gram'
    WHEN k IN ('ml','مل') THEN 'ml'
    WHEN k IN ('sachet','sachets','كيس') THEN 'sachet'
    ELSE nullif(public._phif_scope_text(p_value),'') END
  FROM (SELECT regexp_replace(public._phif_scope_text(p_value),'[\s._-]','','g') k) n
$$;

CREATE FUNCTION public._phif_scope_item_form(p_item jsonb)
RETURNS text LANGUAGE plpgsql IMMUTABLE SET search_path=pg_catalog,pg_temp AS $$
DECLARE m jsonb := coalesce(p_item->'metadata','{}'); f jsonb := coalesce(p_item->'phif_financial_fields','{}');
  candidates jsonb; forms text[]; count_values integer;
BEGIN
  FOREACH candidates IN ARRAY ARRAY[
    jsonb_build_array(m->>'dosage_form',m->>'dosageForm',m->>'form',m->>'pharmaceuticalForm'),
    jsonb_build_array(m->>'quantity_unit',m->>'quantityUnit',f->>'quantity_unit',f->>'quantityUnit'),
    jsonb_build_array(m->>'unit',f->>'unit'),jsonb_build_array(m->>'dosage_unit',f->>'dosage_unit')
  ] LOOP
    SELECT count(*),array_agg(DISTINCT coalesce(public._phif_scope_form(x),'!unknown')) INTO count_values,forms
      FROM jsonb_array_elements_text(candidates) x WHERE nullif(btrim(x),'') IS NOT NULL;
    IF count_values=0 THEN CONTINUE; END IF;
    IF cardinality(forms)<>1 THEN RETURN '!conflict'; END IF;
    RETURN nullif(forms[1],'!unknown');
  END LOOP;
  RETURN NULL;
END $$;

CREATE FUNCTION public._phif_scope_item_identity(p_pharmacy_id uuid,p_item_id uuid,p_target_id uuid DEFAULT NULL)
RETURNS jsonb LANGUAGE plpgsql STABLE SET search_path=pg_catalog,pg_temp AS $$
DECLARE i public.phif_invoice_items; s public.phif_stock_items; v_ingredient text; v_strength text;
  form text; forms text[];
BEGIN
  SELECT x.* INTO i FROM public.phif_invoice_items x JOIN public.phif_invoices f ON f.id=x.phif_invoice_id
    WHERE x.id=p_item_id AND f.pharmacy_id=p_pharmacy_id;
  IF NOT FOUND THEN RETURN NULL; END IF;
  v_ingredient := public._phif_scope_text(i.active_ingredient,true);
  v_strength := public._phif_scope_strength(i.strength);
  IF v_ingredient='' OR v_strength='' THEN RETURN NULL; END IF;
  form := public._phif_scope_item_form(to_jsonb(i));
  IF form='!conflict' THEN RETURN NULL; END IF;
  IF p_target_id IS NOT NULL THEN
    SELECT * INTO s FROM public.phif_stock_items WHERE id=p_target_id AND pharmacy_id=p_pharmacy_id;
    IF NOT FOUND OR public._phif_scope_strength(s.strength) IS DISTINCT FROM v_strength
      OR public._phif_scope_form(s.dosage_unit) IS NULL
      OR (form IS NOT NULL AND form<>public._phif_scope_form(s.dosage_unit)) THEN RETURN NULL; END IF;
    form := coalesce(form,public._phif_scope_form(s.dosage_unit));
  ELSIF form IS NULL THEN
    -- Same pharmacy, complete scientific identity, unique form evidence only.
    SELECT array_agg(DISTINCT evidence.form) FILTER (WHERE evidence.form IS NOT NULL) INTO forms FROM (
      SELECT public._phif_scope_form(st.dosage_unit) form FROM public.phif_stock_items st
        WHERE st.pharmacy_id=p_pharmacy_id AND st.is_current
          AND public._phif_scope_text(st.active_ingredient,true)=v_ingredient AND public._phif_scope_strength(st.strength)=v_strength
      UNION ALL
      SELECT nullif(public._phif_scope_item_form(to_jsonb(x)),'!conflict') FROM public.phif_invoice_items x
        JOIN public.phif_invoices f ON f.id=x.phif_invoice_id WHERE f.pharmacy_id=p_pharmacy_id
          AND public._phif_scope_text(x.active_ingredient,true)=v_ingredient AND public._phif_scope_strength(x.strength)=v_strength
      UNION ALL
      SELECT public._phif_scope_form(m.dosage_form) FROM public.prescription_items pi JOIN public.medications m ON m.id=pi.medication_id
        WHERE pi.pharmacy_id=p_pharmacy_id AND public._phif_scope_text(m.active_ingredient,true)=v_ingredient
          AND public._phif_scope_strength(m.strength_value::text || m.strength_unit ||
            CASE WHEN m.strength_denominator_value IS NOT NULL AND nullif(m.strength_denominator_unit,'') IS NOT NULL
              THEN '/' || m.strength_denominator_value::text || m.strength_denominator_unit ELSE '' END)=v_strength
    ) evidence;
    IF cardinality(forms) IS DISTINCT FROM 1 THEN RETURN NULL; END IF;
    form := forms[1];
  END IF;
  IF form IS NULL THEN RETURN NULL; END IF;
  RETURN jsonb_build_array(v_ingredient,v_strength,form);
END $$;

CREATE FUNCTION public._phif_scope_actual_identity(p_pharmacy_id uuid,p_item_id uuid,p_target_id uuid)
RETURNS jsonb LANGUAGE plpgsql STABLE SET search_path=pg_catalog,pg_temp AS $$
DECLARE scientific jsonb; brand text;
BEGIN
  SELECT public._phif_scope_text(i.brand) INTO brand FROM public.phif_invoice_items i
    JOIN public.phif_invoices f ON f.id=i.phif_invoice_id WHERE i.id=p_item_id AND f.pharmacy_id=p_pharmacy_id
      AND i.source_classification='actual-supplier';
  IF nullif(brand,'') IS NULL OR p_target_id IS NULL THEN RETURN NULL; END IF;
  scientific := public._phif_scope_item_identity(p_pharmacy_id,p_item_id,p_target_id);
  IF scientific IS NULL THEN RETURN NULL; END IF;
  RETURN jsonb_build_array(scientific,brand);
END $$;

REVOKE ALL ON FUNCTION public._phif_scope_text(text,boolean),public._phif_scope_strength(text),public._phif_scope_form(text),
  public._phif_scope_item_form(jsonb),public._phif_scope_item_identity(uuid,uuid,uuid),
  public._phif_scope_actual_identity(uuid,uuid,uuid) FROM PUBLIC,anon,authenticated,service_role;

ALTER TABLE public.phif_report_box_settings
  ADD COLUMN supplier_quantity_unit text CHECK (supplier_quantity_unit IN
    ('tablet','capsule','strip','box','pen','vial','ampoule','bottle','drops','inhaler','tube','ml','gram','sachet')),
  ADD COLUMN supplier_unit_exceptions jsonb NOT NULL DEFAULT '{}'::jsonb
    CHECK (jsonb_typeof(supplier_unit_exceptions)='object');

CREATE FUNCTION public.set_phif_report_supplier_unit(
  p_pharmacy_id uuid, p_actor_id uuid, p_identity text, p_unit text,
  p_exceptions jsonb, p_expected_version integer
) RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,pg_temp AS $$
DECLARE old_row public.phif_report_box_settings; saved public.phif_report_box_settings; e record;
  scope_identity jsonb; matching_items integer; uncertain_items integer;
BEGIN
  IF p_actor_id IS NULL OR NOT EXISTS (
    SELECT 1 FROM public.pharmacy_users u JOIN public.pharmacies p ON p.id=u.pharmacy_id
    WHERE u.id=p_actor_id AND u.pharmacy_id=p_pharmacy_id AND u.role='admin' AND u.is_active
      AND p.name='صيدلية الترياق الشافي'
  ) THEN RAISE EXCEPTION 'Forbidden'; END IF;
  IF p_expected_version IS NULL OR p_expected_version<1 OR p_identity IS NULL
    OR p_exceptions IS NULL OR jsonb_typeof(p_exceptions)<>'object'
    OR jsonb_typeof(p_identity::jsonb)<>'array' OR jsonb_array_length(p_identity::jsonb)<>3
    OR EXISTS(SELECT 1 FROM jsonb_array_elements(p_identity::jsonb) x WHERE jsonb_typeof(x)<>'string' OR btrim(x#>>'{}')='')
  THEN RAISE EXCEPTION 'Invalid supplier quantity decision'; END IF;
  scope_identity := jsonb_build_array(public._phif_scope_text(p_identity::jsonb->>0,true),
    public._phif_scope_strength(p_identity::jsonb->>1),public._phif_scope_form(p_identity::jsonb->>2));
  IF scope_identity->>2 IS NULL THEN RAISE EXCEPTION 'Incomplete scientific identity'; END IF;
  PERFORM pg_advisory_xact_lock(hashtextextended(p_pharmacy_id::text||':'||p_identity,0));
  SELECT * INTO old_row FROM public.phif_report_box_settings
    WHERE pharmacy_id=p_pharmacy_id AND item_identity=p_identity FOR UPDATE;
  IF old_row.id IS NULL OR old_row.version<>p_expected_version THEN RAISE EXCEPTION 'Version conflict'; END IF;
  IF public._phif_scope_form(old_row.base_unit) IS DISTINCT FROM scope_identity->>2
    THEN RAISE EXCEPTION 'Stored dosage unit conflicts with scientific identity'; END IF;
  IF p_unit IS NOT NULL AND p_unit NOT IN ('box','strip',old_row.base_unit)
    THEN RAISE EXCEPTION 'Quantity unit conflicts with the recorded dosage unit'; END IF;
  FOR e IN SELECT * FROM jsonb_each_text(p_exceptions) LOOP
    SELECT count(*) FILTER (WHERE evidence.identity=scope_identity),count(*) FILTER (WHERE evidence.identity IS NULL)
      INTO matching_items,uncertain_items FROM (
        SELECT public._phif_scope_item_identity(p_pharmacy_id,i.id) identity
        FROM public.phif_invoices f JOIN public.phif_invoice_items i ON i.phif_invoice_id=f.id
        WHERE f.id=e.key::uuid AND f.pharmacy_id=p_pharmacy_id AND i.source_classification='phif-supplier'
          AND public._phif_scope_text(i.active_ingredient,true)=scope_identity->>0
          AND public._phif_scope_strength(i.strength)=scope_identity->>1
      ) evidence;
    IF e.value IS NULL OR e.value NOT IN ('unknown','box','strip',old_row.base_unit)
      OR matching_items<>1 OR uncertain_items<>0
    THEN RAISE EXCEPTION 'Invalid invoice exception'; END IF;
  END LOOP;
  IF old_row.supplier_quantity_unit IS NOT DISTINCT FROM p_unit AND old_row.supplier_unit_exceptions=p_exceptions
    THEN RETURN to_jsonb(old_row); END IF;
  UPDATE public.phif_report_box_settings SET supplier_quantity_unit=p_unit,supplier_unit_exceptions=p_exceptions,
    version=version+1,updated_by=p_actor_id,updated_at=now() WHERE id=old_row.id RETURNING * INTO saved;
  INSERT INTO public.user_operation_log(pharmacy_id,user_id,action,entity,entity_id,metadata)
    VALUES(p_pharmacy_id,p_actor_id,'report_supplier_unit','phif_report_box_settings',saved.id,
      jsonb_build_object('previous',to_jsonb(old_row),'next',to_jsonb(saved)));
  RETURN to_jsonb(saved);
END $$;
REVOKE ALL ON FUNCTION public.set_phif_report_supplier_unit(uuid,uuid,text,text,jsonb,integer) FROM PUBLIC,anon,authenticated;
GRANT EXECUTE ON FUNCTION public.set_phif_report_supplier_unit(uuid,uuid,text,text,jsonb,integer) TO service_role;

ALTER TABLE public.phif_actual_stock_links ADD COLUMN source_identity text
  CHECK (source_identity IS NULL OR (length(source_identity) BETWEEN 5 AND 1500
    AND jsonb_typeof(source_identity::jsonb)='array' AND jsonb_array_length(source_identity::jsonb)=2));
-- Legacy decisions remain intact. Only explicit future edits consolidate their active relationship.
CREATE UNIQUE INDEX phif_actual_active_identity_unique ON public.phif_actual_stock_links(pharmacy_id,source_identity)
  WHERE is_active AND source_identity IS NOT NULL;
REVOKE ALL ON public.phif_actual_stock_links FROM PUBLIC,anon,authenticated,service_role;
GRANT SELECT ON public.phif_actual_stock_links TO service_role;
REVOKE EXECUTE ON FUNCTION public.set_phif_actual_stock_link(uuid,uuid,uuid,text,integer,uuid,text,boolean) FROM PUBLIC,anon,authenticated,service_role;

CREATE FUNCTION public.set_phif_actual_identity_link(
  p_pharmacy_id uuid,p_item_id uuid,p_target_id uuid,p_signature text,p_identity text,
  p_expected_members jsonb,p_user_id uuid,p_actor text,p_revoke boolean DEFAULT false
) RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,pg_temp AS $$
DECLARE member jsonb; old_row public.phif_actual_stock_links; saved public.phif_actual_stock_links;
  source_row public.phif_invoice_items; ids uuid[]:=ARRAY[]::uuid[]; target_row public.phif_stock_items;
  scope_identity jsonb; anchor_target uuid; member_signature jsonb;
BEGIN
  IF p_user_id IS NULL OR NOT EXISTS (
    SELECT 1 FROM public.pharmacy_users u JOIN public.pharmacies p ON p.id=u.pharmacy_id
    WHERE u.id=p_user_id AND u.pharmacy_id=p_pharmacy_id AND u.role='admin' AND u.is_active
      AND p.name='صيدلية الترياق الشافي'
  ) THEN RAISE EXCEPTION 'Forbidden'; END IF;
  IF p_revoke IS NULL OR p_identity IS NULL OR length(p_identity) NOT BETWEEN 5 AND 1500
    OR jsonb_typeof(p_identity::jsonb)<>'array' OR jsonb_array_length(p_identity::jsonb)<>2
    OR jsonb_typeof(p_identity::jsonb->0)<>'array' OR jsonb_array_length(p_identity::jsonb->0)<>3
    OR p_expected_members IS NULL OR jsonb_typeof(p_expected_members)<>'array'
  THEN RAISE EXCEPTION 'Invalid identity scope'; END IF;
  -- Equivalent JSON formatting must share the same lock and unique scope key.
  p_identity := p_identity::jsonb::text;
  PERFORM pg_advisory_xact_lock(hashtextextended(p_pharmacy_id::text||':actual:'||p_identity,0));
  SELECT i.* INTO source_row FROM public.phif_invoice_items i JOIN public.phif_invoices f ON f.id=i.phif_invoice_id
    WHERE i.id=p_item_id AND f.pharmacy_id=p_pharmacy_id AND i.source_classification='actual-supplier' FOR UPDATE OF i;
  IF NOT FOUND OR p_signature IS NULL OR p_signature::jsonb IS DISTINCT FROM
    jsonb_build_array(source_row.brand,source_row.strength,source_row.source_classification,coalesce(source_row.metadata,'{}'::jsonb))
  THEN RAISE EXCEPTION 'Source changed'; END IF;
  IF NOT p_revoke THEN
    SELECT * INTO target_row FROM public.phif_stock_items WHERE id=p_target_id AND pharmacy_id=p_pharmacy_id AND is_current;
    IF NOT FOUND THEN RAISE EXCEPTION 'Current target unavailable'; END IF;
    anchor_target := target_row.id;
  ELSE
    SELECT target_stock_item_id INTO anchor_target FROM public.phif_actual_stock_links
      WHERE pharmacy_id=p_pharmacy_id AND phif_invoice_item_id=p_item_id;
  END IF;
  scope_identity := public._phif_scope_actual_identity(p_pharmacy_id,p_item_id,anchor_target);
  IF scope_identity IS NULL OR scope_identity IS DISTINCT FROM p_identity::jsonb
    THEN RAISE EXCEPTION 'Source identity does not match the requested scope'; END IF;
  FOR member IN SELECT * FROM jsonb_array_elements(p_expected_members) LOOP
    SELECT * INTO old_row FROM public.phif_actual_stock_links WHERE id=(member->>'id')::uuid AND pharmacy_id=p_pharmacy_id FOR UPDATE;
    IF NOT FOUND OR old_row.version IS DISTINCT FROM (member->>'version')::integer
      OR (old_row.source_identity IS NOT NULL AND old_row.source_identity::jsonb IS DISTINCT FROM scope_identity)
      OR old_row.id=ANY(ids) THEN RAISE EXCEPTION 'Link version conflict'; END IF;
    -- Legacy rows have no source_identity. Prove their scope from their own
    -- pharmacy-scoped invoice item, unchanged signature, and saved stock target.
    SELECT jsonb_build_array(i.brand,i.strength,i.source_classification,coalesce(i.metadata,'{}'::jsonb))
      INTO member_signature FROM public.phif_invoice_items i JOIN public.phif_invoices f ON f.id=i.phif_invoice_id
      WHERE i.id=old_row.phif_invoice_item_id AND f.pharmacy_id=p_pharmacy_id AND i.source_classification='actual-supplier'
      FOR SHARE OF i;
    IF member_signature IS NULL OR old_row.source_signature::jsonb IS DISTINCT FROM member_signature
      OR public._phif_scope_actual_identity(p_pharmacy_id,old_row.phif_invoice_item_id,old_row.target_stock_item_id)
        IS DISTINCT FROM scope_identity
    THEN RAISE EXCEPTION 'Member identity does not match the requested scope'; END IF;
    ids:=array_append(ids,old_row.id);
  END LOOP;
  IF EXISTS(SELECT 1 FROM public.phif_actual_stock_links l WHERE l.pharmacy_id=p_pharmacy_id
    AND ((l.is_active AND l.source_identity::jsonb=scope_identity) OR l.phif_invoice_item_id=p_item_id
      OR (public._phif_scope_actual_identity(p_pharmacy_id,l.phif_invoice_item_id,l.target_stock_item_id)=scope_identity
        AND EXISTS(SELECT 1 FROM public.phif_invoice_items i JOIN public.phif_invoices f ON f.id=i.phif_invoice_id
          WHERE i.id=l.phif_invoice_item_id AND f.pharmacy_id=p_pharmacy_id AND l.source_signature::jsonb=
            jsonb_build_array(i.brand,i.strength,i.source_classification,coalesce(i.metadata,'{}'::jsonb)))))
    AND NOT(l.id=ANY(ids)))
  THEN RAISE EXCEPTION 'Relationship changed'; END IF;
  -- Retain every decision and its audit trail. Never update invoices, quantities or costs.
  FOR old_row IN SELECT * FROM public.phif_actual_stock_links WHERE id=ANY(ids) AND is_active LOOP
    UPDATE public.phif_actual_stock_links SET is_active=false,source_identity=p_identity,version=version+1,updated_by=p_user_id,
      updated_actor=p_actor,updated_at=now() WHERE id=old_row.id RETURNING * INTO saved;
    INSERT INTO public.user_operation_log(pharmacy_id,user_id,action,entity,entity_id,metadata)
      VALUES(p_pharmacy_id,p_user_id,'actual_stock_link_revoke','phif_actual_stock_link',saved.id,
        jsonb_build_object('actor',p_actor,'before',to_jsonb(old_row),'after',to_jsonb(saved),'scope',p_identity));
  END LOOP;
  IF p_revoke THEN RETURN jsonb_build_object('revoked',true,'relationships',cardinality(ids)); END IF;
  SELECT * INTO old_row FROM public.phif_actual_stock_links WHERE pharmacy_id=p_pharmacy_id AND phif_invoice_item_id=p_item_id;
  INSERT INTO public.phif_actual_stock_links(pharmacy_id,phif_invoice_item_id,target_stock_item_id,source_signature,source_identity,updated_by,updated_actor)
    VALUES(p_pharmacy_id,p_item_id,p_target_id,p_signature,p_identity,p_user_id,p_actor)
    ON CONFLICT(pharmacy_id,phif_invoice_item_id) DO UPDATE SET target_stock_item_id=excluded.target_stock_item_id,
      source_signature=excluded.source_signature,source_identity=excluded.source_identity,is_active=true,
      version=phif_actual_stock_links.version+1,updated_by=p_user_id,updated_actor=p_actor,updated_at=now()
    RETURNING * INTO saved;
  INSERT INTO public.user_operation_log(pharmacy_id,user_id,action,entity,entity_id,metadata)
    VALUES(p_pharmacy_id,p_user_id,'actual_stock_link_save','phif_actual_stock_link',saved.id,
      jsonb_build_object('actor',p_actor,'before',to_jsonb(old_row),'after',to_jsonb(saved),'scope',p_identity));
  RETURN to_jsonb(saved);
END $$;
REVOKE ALL ON FUNCTION public.set_phif_actual_identity_link(uuid,uuid,uuid,text,text,jsonb,uuid,text,boolean) FROM PUBLIC,anon,authenticated;
GRANT EXECUTE ON FUNCTION public.set_phif_actual_identity_link(uuid,uuid,uuid,text,text,jsonb,uuid,text,boolean) TO service_role;

DO $$
DECLARE tab regclass; routine regprocedure; client_role text;
BEGIN
  FOREACH tab IN ARRAY ARRAY['public.phif_actual_stock_links'::regclass,'public.phif_report_box_settings'::regclass] LOOP
    IF EXISTS(SELECT 1 FROM pg_catalog.pg_roles WHERE rolname='service_role' AND (rolsuper OR rolcreaterole))
      OR pg_catalog.pg_has_role('service_role',(SELECT relowner FROM pg_catalog.pg_class WHERE oid=tab),'MEMBER')
      OR pg_catalog.has_table_privilege('service_role',tab,'INSERT,UPDATE,DELETE,TRUNCATE,REFERENCES,TRIGGER')
      OR pg_catalog.has_any_column_privilege('service_role',tab,'INSERT,UPDATE,REFERENCES')
    THEN RAISE EXCEPTION 'Unsafe service role write privileges'; END IF;
  END LOOP;
  FOREACH routine IN ARRAY ARRAY[
    'public.set_phif_report_supplier_unit(uuid,uuid,text,text,jsonb,integer)'::regprocedure,
    'public.set_phif_actual_identity_link(uuid,uuid,uuid,text,text,jsonb,uuid,text,boolean)'::regprocedure,
    'public._phif_scope_text(text,boolean)'::regprocedure,'public._phif_scope_strength(text)'::regprocedure,
    'public._phif_scope_form(text)'::regprocedure,'public._phif_scope_item_form(jsonb)'::regprocedure,
    'public._phif_scope_item_identity(uuid,uuid,uuid)'::regprocedure,'public._phif_scope_actual_identity(uuid,uuid,uuid)'::regprocedure
  ] LOOP
    FOREACH client_role IN ARRAY ARRAY['anon','authenticated','service_role'] LOOP
      IF pg_catalog.pg_has_role(client_role,(SELECT proowner FROM pg_catalog.pg_proc WHERE oid=routine),'MEMBER')
        OR (client_role<>'service_role' AND pg_catalog.has_function_privilege(client_role,routine,'EXECUTE'))
        OR (routine::text LIKE '%_phif_scope_%' AND pg_catalog.has_function_privilege(client_role,routine,'EXECUTE'))
      THEN RAISE EXCEPTION 'Unsafe scope function ownership or execution privileges'; END IF;
    END LOOP;
  END LOOP;
END $$;
NOTIFY pgrst,'reload schema';
COMMIT;
