-- Local only: atomic card promotion + invoice linking, using the existing card registry.
BEGIN;
CREATE TABLE public.phif_card_change_reviews (
  pharmacy_id uuid NOT NULL REFERENCES public.pharmacies(id),
  card_number text NOT NULL CHECK (card_number = btrim(card_number) AND length(card_number) BETWEEN 1 AND 60),
  patient_id uuid NOT NULL REFERENCES public.patients(id),
  snapshot jsonb NOT NULL,
  fingerprint text NOT NULL,
  decision text NOT NULL DEFAULT 'pending' CHECK (decision IN ('pending','rejected','deferred','approved')),
  updated_at timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY(pharmacy_id,card_number)
);
ALTER TABLE public.phif_card_change_reviews ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON public.phif_card_change_reviews FROM PUBLIC,anon,authenticated;
GRANT SELECT ON public.phif_card_change_reviews TO service_role;

CREATE FUNCTION public.phif_card_review_authorize(p_pharmacy uuid,p_actor uuid)
RETURNS void LANGUAGE plpgsql SECURITY DEFINER SET search_path=public,pg_temp AS $$
BEGIN
  IF p_pharmacy IS DISTINCT FROM '11111111-1111-1111-1111-111111111111'::uuid
    OR NOT EXISTS(SELECT 1 FROM public.pharmacy_users WHERE id=p_actor AND pharmacy_id=p_pharmacy
      AND is_active AND (role='admin' OR permissions->>'dispensing_write'='true')) THEN
    RAISE EXCEPTION 'Forbidden' USING ERRCODE='42501';
  END IF;
END $$;

-- Serialize only identity-related writes, before any row locks. Reads remain unblocked.
-- Every participating DML path below takes the same transaction lock.
CREATE FUNCTION public.lock_phif_card_identity() RETURNS trigger
LANGUAGE plpgsql SECURITY DEFINER SET search_path=public,pg_temp AS $$
BEGIN
  PERFORM pg_advisory_xact_lock(hashtextextended('phif-card-identity',0));
  RETURN NULL;
END $$;
CREATE TRIGGER lock_phif_card_identity BEFORE INSERT OR UPDATE OF insurance_card_number OR DELETE ON public.patients
  FOR EACH STATEMENT EXECUTE FUNCTION public.lock_phif_card_identity();
CREATE TRIGGER lock_phif_card_identity BEFORE INSERT OR UPDATE OR DELETE ON public.patient_insurance_cards
  FOR EACH STATEMENT EXECUTE FUNCTION public.lock_phif_card_identity();
CREATE TRIGGER lock_phif_card_identity BEFORE INSERT OR UPDATE OR DELETE ON public.phif_invoices
  FOR EACH STATEMENT EXECUTE FUNCTION public.lock_phif_card_identity();

-- Invoice IDs, dates and counts are confirmation freshness, not identity evidence.
CREATE FUNCTION public.phif_card_identity_evidence(s jsonb) RETURNS jsonb
LANGUAGE sql IMMUTABLE SET search_path=public,pg_temp AS $$
  SELECT jsonb_build_object('patient',s->'patient','card',s->'card','names',
    (SELECT jsonb_agg(name ORDER BY name) FROM (SELECT DISTINCT value->>'beneficiary_name' name
      FROM jsonb_array_elements(s->'invoices')) names));
$$;

-- A read-only snapshot binds confirmation to patient and invoice facts, not just names.
CREATE FUNCTION public.phif_card_review_snapshot(p_pharmacy uuid,p_patient uuid,p_card text)
RETURNS jsonb LANGUAGE sql STABLE SET search_path=public,pg_temp AS $$
  SELECT jsonb_build_object('patient',
    (SELECT jsonb_build_object('id',id,'patient_name',patient_name,'insurance_card_number',insurance_card_number,
      'is_archived',is_archived,'review_status',review_status) FROM public.patients WHERE id=p_patient),
    'card',p_card,'invoices',COALESCE((SELECT jsonb_agg(jsonb_build_object('id',id,
      'insurance_card_number',insurance_card_number,'beneficiary_name',beneficiary_name,
      'dispensing_date',dispensing_date,'patient_id',patient_id,'review_status',review_status) ORDER BY id)
      FROM public.phif_invoices WHERE pharmacy_id=p_pharmacy AND insurance_card_number=p_card),'[]'::jsonb));
$$;

CREATE FUNCTION public.register_phif_card_reviews(p_pharmacy uuid,p_actor uuid,p_reviews jsonb)
RETURNS SETOF public.phif_card_change_reviews LANGUAGE plpgsql SECURITY DEFINER SET search_path=public,pg_temp AS $$
DECLARE r jsonb; pid uuid; card text; actual jsonb;
BEGIN
  PERFORM public.phif_card_review_authorize(p_pharmacy,p_actor);
  PERFORM pg_advisory_xact_lock(hashtextextended('phif-card-identity',0));
  IF jsonb_typeof(p_reviews)<>'array' THEN RAISE EXCEPTION 'Invalid reviews'; END IF;
  FOR r IN SELECT value FROM jsonb_array_elements(p_reviews) ORDER BY value->>'card' LOOP
    pid:=(r->'patient'->>'id')::uuid; card:=r->>'card';
    PERFORM pg_advisory_xact_lock(hashtextextended('phif-card:'||card,0));
    IF NOT EXISTS(SELECT 1 FROM public.patient_pharmacy_access WHERE pharmacy_id=p_pharmacy AND patient_id=pid) THEN
      RAISE EXCEPTION 'Patient not found' USING ERRCODE='42501';
    END IF;
    actual:=public.phif_card_review_snapshot(p_pharmacy,pid,card);
    IF actual IS DISTINCT FROM r THEN CONTINUE; END IF;
    IF jsonb_array_length(actual->'invoices')=0 THEN CONTINUE; END IF;
    INSERT INTO public.phif_card_change_reviews(pharmacy_id,card_number,patient_id,snapshot,fingerprint)
      VALUES(p_pharmacy,card,pid,actual,md5(actual::text))
      ON CONFLICT(pharmacy_id,card_number) DO UPDATE SET patient_id=excluded.patient_id,
        snapshot=excluded.snapshot,fingerprint=excluded.fingerprint,
        decision=CASE WHEN phif_card_change_reviews.decision IN('rejected','deferred')
          AND public.phif_card_identity_evidence(phif_card_change_reviews.snapshot)=public.phif_card_identity_evidence(excluded.snapshot)
          THEN phif_card_change_reviews.decision ELSE 'pending' END,updated_at=now()
      WHERE phif_card_change_reviews.fingerprint<>excluded.fingerprint;
    RETURN QUERY SELECT * FROM public.phif_card_change_reviews WHERE pharmacy_id=p_pharmacy AND card_number=card;
  END LOOP;
END $$;

CREATE FUNCTION public.resolve_phif_card_review(p_pharmacy uuid,p_actor uuid,p_card text,p_fingerprint text,p_decision text)
RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER SET search_path=public,pg_temp AS $$
DECLARE r public.phif_card_change_reviews; p public.patients; actual jsonb; old_card text; n integer; historical boolean;
BEGIN
  PERFORM public.phif_card_review_authorize(p_pharmacy,p_actor);
  PERFORM pg_advisory_xact_lock(hashtextextended('phif-card-identity',0));
  IF p_decision NOT IN ('approved','rejected','deferred') THEN RAISE EXCEPTION 'Invalid decision'; END IF;
  -- Serialize confirmations of a number across pharmacies and devices.
  PERFORM pg_advisory_xact_lock(hashtextextended('phif-card:'||p_card,0));
  SELECT * INTO r FROM public.phif_card_change_reviews WHERE pharmacy_id=p_pharmacy AND card_number=p_card FOR UPDATE;
  IF NOT FOUND OR r.fingerprint<>p_fingerprint THEN RAISE EXCEPTION 'Review changed' USING ERRCODE='40001'; END IF;
  IF NOT EXISTS(SELECT 1 FROM public.patient_pharmacy_access WHERE pharmacy_id=p_pharmacy AND patient_id=r.patient_id) THEN
    RAISE EXCEPTION 'Patient not found' USING ERRCODE='42501';
  END IF;
  SELECT * INTO p FROM public.patients WHERE id=r.patient_id FOR UPDATE;
  IF NOT FOUND OR p.is_archived OR p.review_status::text<>'ok' THEN RAISE EXCEPTION 'Patient needs review'; END IF;
  IF r.decision='approved' THEN
    IF p_decision<>'approved' THEN RAISE EXCEPTION 'Already approved'; END IF;
    RETURN jsonb_build_object('ok',true,'patient_id',p.id,'linked_invoices',0,'already_applied',true);
  END IF;
  -- Keep the confirmed invoice set stable through the write and the audit insert.
  -- Statement triggers serialize all invoice/card writers with this transaction.
  actual:=public.phif_card_review_snapshot(p_pharmacy,p.id,p_card);
  IF actual IS DISTINCT FROM r.snapshot THEN RAISE EXCEPTION 'Review changed' USING ERRCODE='40001'; END IF;
  IF p_decision='approved' THEN
    IF EXISTS(SELECT 1 FROM public.patient_insurance_cards WHERE card_number IN(p_card,p.insurance_card_number) AND patient_id<>p.id)
      OR EXISTS(SELECT 1 FROM public.patients WHERE insurance_card_number=p_card AND id<>p.id) THEN
      RAISE EXCEPTION 'Card owned by another patient' USING ERRCODE='23505';
    END IF;
    IF EXISTS(SELECT 1 FROM public.phif_invoices WHERE pharmacy_id=p_pharmacy AND insurance_card_number=p_card
      AND ((patient_id IS NULL AND review_status='pending') OR (patient_id=p.id AND review_status='linked')) IS NOT TRUE) THEN
      RAISE EXCEPTION 'Invoices need review';
    END IF;
    IF EXISTS(SELECT 1 FROM public.patient_insurance_cards WHERE patient_id=p.id AND status='current' AND card_number IS DISTINCT FROM p.insurance_card_number) THEN
      RAISE EXCEPTION 'Conflicting current card';
    END IF;
    SELECT EXISTS(SELECT 1 FROM public.patient_insurance_cards WHERE card_number=p_card AND patient_id=p.id AND status='previous') INTO historical;
    old_card:=p.insurance_card_number;
    -- Linking an old invoice to its historical alias must never promote that alias.
    IF NOT historical THEN
      UPDATE public.patient_insurance_cards SET status='previous',retired_at=now() WHERE patient_id=p.id AND status='current' AND card_number<>p_card;
      IF old_card IS NOT NULL AND btrim(old_card)<>'' AND old_card<>p_card THEN
        INSERT INTO public.patient_insurance_cards(patient_id,card_number,status,source,retired_at)
          VALUES(p.id,old_card,'previous','phif_review',now()) ON CONFLICT(card_number) DO NOTHING;
      END IF;
      INSERT INTO public.patient_insurance_cards(patient_id,card_number,status,source)
        VALUES(p.id,p_card,'current','phif_review') ON CONFLICT(card_number) DO UPDATE SET status='current',retired_at=NULL,source='phif_review';
      UPDATE public.patients SET insurance_card_number=p_card WHERE id=p.id;
    END IF;
    UPDATE public.phif_invoices SET patient_id=p.id,review_status='linked',review_note=NULL,reviewed_at=now()
      WHERE pharmacy_id=p_pharmacy AND insurance_card_number=p_card AND patient_id IS NULL AND review_status='pending';
    GET DIAGNOSTICS n=ROW_COUNT;
    IF n=0 THEN RAISE EXCEPTION 'No pending invoices'; END IF;
  END IF;
  UPDATE public.phif_card_change_reviews SET decision=p_decision,updated_at=now() WHERE pharmacy_id=p_pharmacy AND card_number=p_card;
  INSERT INTO public.audit_log(pharmacy_id,action,entity,entity_id,"before","after")
    VALUES(p_pharmacy,'phif_card_'||p_decision,'patient',p.id,
      jsonb_build_object('card',p.insurance_card_number),jsonb_build_object('card',CASE WHEN p_decision='approved' AND NOT historical THEN p_card ELSE p.insurance_card_number END,'linked_invoices',COALESCE(n,0)));
  INSERT INTO public.user_operation_log(pharmacy_id,user_id,action,entity,entity_id,metadata)
    VALUES(p_pharmacy,p_actor,'phif_card_'||p_decision,'patient',p.id,jsonb_build_object('linked_invoices',COALESCE(n,0)));
  RETURN jsonb_build_object('ok',true,'patient_id',p.id,'linked_invoices',COALESCE(n,0));
END $$;

-- Guard the existing add-beneficiary path as well as the invoice-review path.
CREATE FUNCTION public.guard_pending_phif_card_patient() RETURNS trigger
LANGUAGE plpgsql SECURITY DEFINER SET search_path=public,pg_temp AS $$
BEGIN
  IF NEW.insurance_card_number IS NOT NULL THEN
    PERFORM pg_advisory_xact_lock(hashtextextended('phif-card:'||NEW.insurance_card_number,0));
    IF EXISTS(SELECT 1 FROM public.phif_card_change_reviews WHERE card_number=NEW.insurance_card_number AND decision IN('pending','deferred')
        AND (TG_OP='INSERT' OR patient_id<>NEW.id))
      OR EXISTS(SELECT 1 FROM public.patient_insurance_cards WHERE card_number=NEW.insurance_card_number AND patient_id<>NEW.id) THEN
      RAISE EXCEPTION 'Insurance card requires review' USING ERRCODE='23505';
    END IF;
  END IF;
  RETURN NEW;
END $$;
CREATE TRIGGER guard_pending_phif_card_patient BEFORE INSERT OR UPDATE OF insurance_card_number ON public.patients FOR EACH ROW EXECUTE FUNCTION public.guard_pending_phif_card_patient();

-- Registry ownership is permanent; a previous alias cannot be reassigned or erased.
CREATE FUNCTION public.guard_phif_card_owner() RETURNS trigger
LANGUAGE plpgsql SECURITY DEFINER SET search_path=public,pg_temp AS $$
BEGIN
  IF TG_OP='DELETE' THEN
    IF EXISTS(SELECT 1 FROM public.patients WHERE id=OLD.patient_id) THEN
      RAISE EXCEPTION 'Cannot remove an insurance alias' USING ERRCODE='23505';
    END IF;
    RETURN OLD;
  END IF;
  IF TG_OP='UPDATE' AND (OLD.patient_id<>NEW.patient_id OR OLD.card_number<>NEW.card_number) THEN
    RAISE EXCEPTION 'Cannot transfer an insurance alias' USING ERRCODE='23505';
  END IF;
  IF EXISTS(SELECT 1 FROM public.patients WHERE insurance_card_number=NEW.card_number AND id<>NEW.patient_id) THEN
    RAISE EXCEPTION 'Card owned by another patient' USING ERRCODE='23505';
  END IF;
  RETURN NEW;
END $$;
CREATE TRIGGER guard_phif_card_owner BEFORE INSERT OR UPDATE OR DELETE ON public.patient_insurance_cards
  FOR EACH ROW EXECUTE FUNCTION public.guard_phif_card_owner();

-- Ordinary patient edits/imports use the same registry; preserve aliases atomically.
CREATE FUNCTION public.keep_phif_patient_cards() RETURNS trigger
LANGUAGE plpgsql SECURITY DEFINER SET search_path=public,pg_temp AS $$
BEGIN
  IF TG_OP='UPDATE' AND OLD.insurance_card_number IS NOT DISTINCT FROM NEW.insurance_card_number THEN RETURN NEW; END IF;
  IF TG_OP='UPDATE' AND OLD.insurance_card_number IS DISTINCT FROM NEW.insurance_card_number
    AND NULLIF(btrim(OLD.insurance_card_number),'') IS NOT NULL THEN
    UPDATE public.patient_insurance_cards SET status='previous',retired_at=now()
      WHERE patient_id=NEW.id AND status='current' AND card_number=OLD.insurance_card_number;
    INSERT INTO public.patient_insurance_cards(patient_id,card_number,status,source,retired_at)
      VALUES(NEW.id,OLD.insurance_card_number,'previous','manual',now()) ON CONFLICT(card_number) DO NOTHING;
  END IF;
  IF NULLIF(btrim(NEW.insurance_card_number),'') IS NOT NULL THEN
    UPDATE public.patient_insurance_cards SET status='previous',retired_at=now()
      WHERE patient_id=NEW.id AND status='current' AND card_number<>NEW.insurance_card_number;
    INSERT INTO public.patient_insurance_cards(patient_id,card_number,status,source)
      VALUES(NEW.id,NEW.insurance_card_number,'current','manual') ON CONFLICT(card_number)
      DO UPDATE SET status='current',retired_at=NULL WHERE patient_insurance_cards.patient_id=NEW.id;
  END IF;
  RETURN NEW;
END $$;
CREATE TRIGGER keep_phif_patient_cards AFTER INSERT OR UPDATE OF insurance_card_number ON public.patients
  FOR EACH ROW EXECUTE FUNCTION public.keep_phif_patient_cards();

CREATE FUNCTION public.guard_phif_invoice_owner() RETURNS trigger
LANGUAGE plpgsql SECURITY DEFINER SET search_path=public,pg_temp AS $$
BEGIN
  IF NEW.patient_id IS NOT NULL AND NEW.insurance_card_number IS NOT NULL THEN
    IF NOT EXISTS(SELECT 1 FROM public.patient_pharmacy_access WHERE pharmacy_id=NEW.pharmacy_id AND patient_id=NEW.patient_id)
      OR EXISTS(SELECT 1 FROM public.patient_insurance_cards WHERE card_number=NEW.insurance_card_number AND patient_id<>NEW.patient_id)
      OR EXISTS(SELECT 1 FROM public.patients WHERE insurance_card_number=NEW.insurance_card_number AND id<>NEW.patient_id)
      OR NOT (EXISTS(SELECT 1 FROM public.patient_insurance_cards WHERE card_number=NEW.insurance_card_number AND patient_id=NEW.patient_id)
        OR EXISTS(SELECT 1 FROM public.patients WHERE insurance_card_number=NEW.insurance_card_number AND id=NEW.patient_id)) THEN
      RAISE EXCEPTION 'Invoice card ownership conflict' USING ERRCODE='23505';
    END IF;
  END IF;
  RETURN NEW;
END $$;
CREATE TRIGGER guard_phif_invoice_owner BEFORE INSERT OR UPDATE OF patient_id,insurance_card_number,pharmacy_id ON public.phif_invoices
  FOR EACH ROW EXECUTE FUNCTION public.guard_phif_invoice_owner();
REVOKE ALL ON FUNCTION public.phif_card_review_authorize(uuid,uuid),public.phif_card_review_snapshot(uuid,uuid,text),
  public.register_phif_card_reviews(uuid,uuid,jsonb),public.resolve_phif_card_review(uuid,uuid,text,text,text),public.guard_pending_phif_card_patient() FROM PUBLIC,anon,authenticated;
GRANT EXECUTE ON FUNCTION public.register_phif_card_reviews(uuid,uuid,jsonb),public.resolve_phif_card_review(uuid,uuid,text,text,text) TO service_role;
REVOKE ALL ON FUNCTION public.lock_phif_card_identity(),public.phif_card_identity_evidence(jsonb),public.guard_phif_card_owner(),
  public.keep_phif_patient_cards(),public.guard_phif_invoice_owner() FROM PUBLIC,anon,authenticated;
COMMIT;
