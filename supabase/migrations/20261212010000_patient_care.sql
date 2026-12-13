-- Additive patient follow-up only. Never writes invoices, stock or dispensing transactions.
BEGIN;
CREATE TABLE public.patient_special_treatments (
  id uuid PRIMARY KEY,
  pharmacy_id uuid NOT NULL REFERENCES public.pharmacies(id),
  patient_id uuid NOT NULL REFERENCES public.patients(id),
  medicine_name text NOT NULL CHECK (length(btrim(medicine_name)) BETWEEN 1 AND 300),
  strength text CHECK (length(strength)<=150),
  manufacturer text CHECK (length(manufacturer)<=300),
  treatment_type text NOT NULL CHECK (treatment_type IN ('additional','alternative')),
  alternative_for text CHECK (length(alternative_for)<=300),
  notes text CHECK (length(notes)<=2000),
  is_deleted boolean NOT NULL DEFAULT false,
  version integer NOT NULL DEFAULT 1 CHECK (version>0),
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  CHECK (treatment_type<>'alternative' OR length(btrim(alternative_for))>0 AND alternative_for IS NOT NULL)
);
CREATE INDEX patient_special_treatments_scope ON public.patient_special_treatments(pharmacy_id,patient_id,id);
CREATE TABLE public.external_dispensing_events (
  id uuid PRIMARY KEY,
  pharmacy_id uuid NOT NULL REFERENCES public.pharmacies(id),
  patient_id uuid NOT NULL REFERENCES public.patients(id),
  dispensing_date date NOT NULL,
  pharmacy_name text CHECK (length(pharmacy_name)<=300),
  notes text CHECK (length(notes)<=2000),
  is_cancelled boolean NOT NULL DEFAULT false,
  version integer NOT NULL DEFAULT 1 CHECK (version>0),
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now()
);
CREATE UNIQUE INDEX external_dispensing_active_day ON public.external_dispensing_events(pharmacy_id,patient_id,dispensing_date) WHERE NOT is_cancelled;
CREATE INDEX external_dispensing_scope ON public.external_dispensing_events(pharmacy_id,patient_id,id);
ALTER TABLE public.patient_special_treatments ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.external_dispensing_events ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON public.patient_special_treatments,public.external_dispensing_events FROM PUBLIC,anon,authenticated,service_role;
GRANT SELECT ON public.patient_special_treatments,public.external_dispensing_events TO service_role;

CREATE FUNCTION public.mutate_patient_care(p_pharmacy_id uuid,p_patient_id uuid,p_id uuid,
  p_version integer,p_kind text,p_operation text,p_values jsonb,p_actor uuid DEFAULT NULL)
RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER SET search_path=public,pg_temp AS $$
DECLARE t text; prior jsonb; result jsonb; removed text; allowed text[]; field text;
BEGIN
  IF p_pharmacy_id IS NULL OR p_patient_id IS NULL OR p_id IS NULL OR p_version IS NULL OR p_version<0
    OR p_kind IS NULL OR p_kind NOT IN ('treatment','external') OR p_operation IS NULL OR p_operation NOT IN ('save','remove')
    OR p_values IS NULL OR jsonb_typeof(p_values)<>'object' THEN RAISE EXCEPTION 'invalid input'; END IF;
  IF NOT EXISTS (SELECT 1 FROM public.patient_pharmacy_access WHERE pharmacy_id=p_pharmacy_id AND patient_id=p_patient_id)
    THEN RAISE EXCEPTION 'patient not found' USING ERRCODE='42501'; END IF;
  -- Serializes retries and edits for this beneficiary without depending on a worker lock.
  PERFORM pg_advisory_xact_lock(hashtextextended(p_pharmacy_id::text||':'||p_patient_id::text,0));
  IF p_kind='treatment' THEN
    t:='patient_special_treatments'; removed:='is_deleted';
    allowed:=ARRAY['medicine_name','strength','manufacturer','treatment_type','alternative_for','notes'];
  ELSE
    t:='external_dispensing_events'; removed:='is_cancelled';
    allowed:=ARRAY['dispensing_date','pharmacy_name','notes'];
  END IF;
  IF p_values-allowed<>'{}'::jsonb THEN RAISE EXCEPTION 'unknown fields'; END IF;
  FOREACH field IN ARRAY allowed LOOP
    IF p_values ? field AND jsonb_typeof(p_values->field) NOT IN ('string','null') THEN RAISE EXCEPTION 'invalid field type'; END IF;
  END LOOP;
  IF p_operation='save' AND p_kind='external' AND
    (p_values->>'dispensing_date' IS NULL OR p_values->>'dispensing_date' !~ '^\d{4}-\d{2}-\d{2}$'
      OR (p_values->>'dispensing_date')::date>(now() AT TIME ZONE 'Africa/Tripoli')::date) THEN
    RAISE EXCEPTION 'invalid dispensing date';
  END IF;
  EXECUTE format('SELECT to_jsonb(r) FROM public.%I r WHERE id=$1 AND pharmacy_id=$2 AND patient_id=$3 FOR UPDATE',t)
    INTO prior USING p_id,p_pharmacy_id,p_patient_id;
  IF prior IS NOT NULL THEN
    IF p_version=0 AND p_operation='save' AND (prior->>'version')::int=1 AND NOT (prior->>removed)::boolean
      AND prior @> p_values THEN RETURN prior; END IF;
    IF (prior->>'version')::int<>p_version THEN RAISE EXCEPTION 'version conflict' USING ERRCODE='40001'; END IF;
    IF (prior->>removed)::boolean THEN
      IF p_operation='remove' THEN RETURN prior; END IF;
      RAISE EXCEPTION 'record removed';
    END IF;
  ELSIF p_version<>0 OR p_operation<>'save' THEN RAISE EXCEPTION 'record not found' USING ERRCODE='40001';
  END IF;
  IF p_operation='remove' THEN
    EXECUTE format('UPDATE public.%I SET %I=true,version=version+1,updated_at=now() WHERE id=$1 RETURNING to_jsonb(%I.*)',t,removed,t)
      INTO result USING p_id;
  ELSIF p_kind='treatment' THEN
    INSERT INTO public.patient_special_treatments(id,pharmacy_id,patient_id,medicine_name,strength,manufacturer,treatment_type,alternative_for,notes)
    VALUES(p_id,p_pharmacy_id,p_patient_id,p_values->>'medicine_name',p_values->>'strength',p_values->>'manufacturer',p_values->>'treatment_type',p_values->>'alternative_for',p_values->>'notes')
    ON CONFLICT(id) DO UPDATE SET medicine_name=excluded.medicine_name,strength=excluded.strength,manufacturer=excluded.manufacturer,
      treatment_type=excluded.treatment_type,alternative_for=excluded.alternative_for,notes=excluded.notes,
      version=patient_special_treatments.version+1,updated_at=now()
      WHERE patient_special_treatments.pharmacy_id=p_pharmacy_id AND patient_special_treatments.patient_id=p_patient_id AND prior IS NOT NULL
    RETURNING to_jsonb(patient_special_treatments.*) INTO result;
  ELSE
    INSERT INTO public.external_dispensing_events(id,pharmacy_id,patient_id,dispensing_date,pharmacy_name,notes)
    VALUES(p_id,p_pharmacy_id,p_patient_id,(p_values->>'dispensing_date')::date,p_values->>'pharmacy_name',p_values->>'notes')
    ON CONFLICT(id) DO UPDATE SET dispensing_date=excluded.dispensing_date,pharmacy_name=excluded.pharmacy_name,notes=excluded.notes,
      version=external_dispensing_events.version+1,updated_at=now()
      WHERE external_dispensing_events.pharmacy_id=p_pharmacy_id AND external_dispensing_events.patient_id=p_patient_id AND prior IS NOT NULL
    RETURNING to_jsonb(external_dispensing_events.*) INTO result;
  END IF;
  IF result IS NULL THEN RAISE EXCEPTION 'record conflict' USING ERRCODE='40001'; END IF;
  INSERT INTO public.audit_log(pharmacy_id,action,entity,entity_id,"before","after")
    VALUES(p_pharmacy_id,p_operation||'_'||p_kind,t,p_id,prior,result);
  INSERT INTO public.user_operation_log(pharmacy_id,user_id,action,entity,entity_id,metadata)
    VALUES(p_pharmacy_id,p_actor,p_operation||'_'||p_kind,t,p_id,'{}'::jsonb);
  RETURN result;
END;
$$;
REVOKE ALL ON FUNCTION public.mutate_patient_care(uuid,uuid,uuid,integer,text,text,jsonb,uuid) FROM PUBLIC,anon,authenticated;
GRANT EXECUTE ON FUNCTION public.mutate_patient_care(uuid,uuid,uuid,integer,text,text,jsonb,uuid) TO service_role;
COMMIT;
