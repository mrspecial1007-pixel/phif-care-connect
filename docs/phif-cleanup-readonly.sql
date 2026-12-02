-- REVIEW ONLY. Run each numbered SELECT separately in an authorized SQL editor.
-- No mutations, temporary tables, patient-name matching or numeric card casts.
-- Do not approve deletion until actual outputs and a verified backup are available.

-- 1. Confirm a unique target, types, dependencies and delete-trigger behavior.
SELECT id, name FROM public.pharmacies
WHERE name = 'صيدلية الترياق الشافي';

SELECT table_name, column_name, data_type
FROM information_schema.columns
WHERE table_schema = 'public' AND table_name IN
  ('dispensing_transactions', 'dispensing_cycles', 'dispensing_due_tracks',
   'phif_invoices', 'phif_invoice_items', 'patient_pharmacy_access',
   'patient_insurance_cards', 'audit_log')
ORDER BY table_name, ordinal_position;

SELECT c.conname, c.conrelid::regclass AS referencing_table,
       c.confrelid::regclass AS referenced_table, pg_get_constraintdef(c.oid) AS definition
FROM pg_constraint c
WHERE c.contype = 'f' AND
  (c.confrelid = 'public.dispensing_transactions'::regclass OR
   c.conrelid = 'public.dispensing_transactions'::regclass);

SELECT t.tgrelid::regclass AS table_name, t.tgname,
       pg_get_triggerdef(t.oid) AS definition,
       pg_get_functiondef(t.tgfoid) AS function_definition
FROM pg_trigger t
WHERE NOT t.tgisinternal AND t.tgrelid IN
  ('public.dispensing_transactions'::regclass, 'public.dispensing_due_tracks'::regclass,
   'public.dispensing_cycles'::regclass);

-- 2. Pharmacy-level counts. An invoice is not a dispensing_transactions row.
SELECT p.id AS pharmacy_id, p.name,
  (SELECT count(*) FROM public.dispensing_transactions t WHERE t.pharmacy_id = p.id) AS transaction_rows,
  (SELECT count(*) FROM public.dispensing_transactions t WHERE t.pharmacy_id = p.id AND t.transaction_type::text = 'Completed') AS completed_rows,
  (SELECT count(*) FROM public.phif_invoices i WHERE i.pharmacy_id = p.id) AS phif_invoices,
  (SELECT count(*) FROM public.phif_invoice_items x JOIN public.phif_invoices i ON i.id = x.phif_invoice_id WHERE i.pharmacy_id = p.id) AS phif_items
FROM public.pharmacies p ORDER BY p.name;

-- 3. Classify every Tiryaq transaction. Provenance is independent of dates.
-- Same-day PHIF invoices are candidates, never proof of the same clinical event.
WITH target AS (
  SELECT id FROM public.pharmacies WHERE name = 'صيدلية الترياق الشافي'
), classified AS (
  SELECT t.*,
    CASE
      WHEN lower(coalesce(to_jsonb(t)->>'source', '')) LIKE '%phif%'
        OR nullif(to_jsonb(t)->>'phif_invoice_id', '') IS NOT NULL
        OR nullif(to_jsonb(t)->>'invoice_key', '') IS NOT NULL
        OR nullif(to_jsonb(t)->>'external_ref', '') IS NOT NULL
        THEN 'hold_external_or_phif_reference'
      WHEN lower(coalesce(to_jsonb(t)->>'source', '')) = 'manual'
        OR EXISTS (
          SELECT 1 FROM public.audit_log a
          WHERE a.entity_id = t.id AND a.pharmacy_id = t.pharmacy_id
            AND a.entity = 'dispensing_transaction' AND a.action = 'record_dispensing'
        ) THEN 'manual_provenance_evidence'
      ELSE 'unresolved_origin'
    END AS provenance
  FROM public.dispensing_transactions t WHERE t.pharmacy_id = (SELECT id FROM target)
), report AS (
  SELECT t.id, t.patient_id, t.dispensing_date, t.transaction_type, t.provenance,
    coalesce(t.is_cancelled, false) AS is_cancelled,
    t.provenance = 'manual_provenance_evidence'
      AND t.transaction_type::text = 'Completed'
      AND NOT coalesce(t.is_cancelled, false) AS candidate_for_review,
    (SELECT count(*) FROM public.phif_invoices i
      WHERE i.pharmacy_id = t.pharmacy_id AND (
        i.patient_id = t.patient_id OR
        i.insurance_card_number IN (
          SELECT p.insurance_card_number FROM public.patients p WHERE p.id = t.patient_id
          UNION SELECT pc.card_number FROM public.patient_insurance_cards pc
            WHERE pc.patient_id = t.patient_id AND pc.status IN ('current', 'previous')
        )
      )) AS associated_phif_invoices,
    (SELECT count(*) FROM public.dispensing_due_tracks d
      WHERE d.source_transaction_id = t.id) AS tracks_detached_if_deleted
  FROM classified t
)
SELECT jsonb_build_object(
  'target_pharmacy_count', (SELECT count(*) FROM target),
  'transaction_count', count(*),
  'manual_provenance_count', count(*) FILTER (WHERE provenance = 'manual_provenance_evidence'),
  'held_external_count', count(*) FILTER (WHERE provenance = 'hold_external_or_phif_reference'),
  'unresolved_origin_count', count(*) FILTER (WHERE provenance = 'unresolved_origin'),
  'candidate_completed_count', count(*) FILTER (WHERE candidate_for_review),
  'affected_patients', count(DISTINCT patient_id) FILTER (WHERE candidate_for_review),
  'candidates_with_saved_phif', count(*) FILTER (WHERE candidate_for_review AND associated_phif_invoices > 0),
  'candidates_without_saved_phif', count(*) FILTER (WHERE candidate_for_review AND associated_phif_invoices = 0),
  'records', coalesce(jsonb_agg(to_jsonb(report) ORDER BY id), '[]'::jsonb)
) AS review_report FROM report;

-- 4. No-PHIF-history diagnostics, using exact text card matches and explicit links.
-- No patient names, phones or complete card numbers are returned.
-- Explicit links to another visible patient take precedence, as in reads.functions.ts.
WITH target AS (
  SELECT id FROM public.pharmacies WHERE name = 'صيدلية الترياق الشافي'
), scoped_patients AS (
  SELECT p.id, p.insurance_card_number
  FROM public.patients p JOIN public.patient_pharmacy_access a ON a.patient_id = p.id
  WHERE a.pharmacy_id = (SELECT id FROM target)
), cards AS (
  SELECT id AS patient_id, insurance_card_number AS card FROM scoped_patients
  WHERE insurance_card_number IS NOT NULL
  UNION
  SELECT c.patient_id, c.card_number FROM public.patient_insurance_cards c
  JOIN scoped_patients p ON p.id = c.patient_id WHERE c.status IN ('current', 'previous')
), owner_counts AS (
  SELECT card, count(DISTINCT patient_id) AS owners FROM cards GROUP BY card
), candidates AS (
  SELECT p.id AS patient_id,
    coalesce(bool_or(oc.owners > 1), false) AS conflicting_card_owners,
    (SELECT count(*) FROM public.phif_invoices i
      WHERE i.pharmacy_id = (SELECT id FROM target)
        AND (i.patient_id = p.id OR i.insurance_card_number IN
          (SELECT card FROM cards c2 WHERE c2.patient_id = p.id))) AS exact_invoice_candidates,
    (SELECT count(*) FROM public.phif_invoices i
      WHERE i.pharmacy_id = (SELECT id FROM target) AND i.patient_id IS NULL
        AND i.insurance_card_number IN
          (SELECT card FROM cards c2 WHERE c2.patient_id = p.id)) AS unlinked_exact_card_invoices,
    (SELECT count(*) FROM public.phif_invoices i
      WHERE i.pharmacy_id = (SELECT id FROM target)
        AND i.patient_id IS DISTINCT FROM p.id AND i.patient_id IS NOT NULL
        AND i.insurance_card_number IN
          (SELECT card FROM cards c2 WHERE c2.patient_id = p.id)) AS linked_elsewhere_invoices,
    (SELECT count(*) FROM public.phif_invoices i
      WHERE i.pharmacy_id = (SELECT id FROM target)
        AND NOT EXISTS (SELECT 1 FROM cards c2 WHERE c2.patient_id = p.id AND c2.card = i.insurance_card_number)
        AND EXISTS (SELECT 1 FROM cards c2 WHERE c2.patient_id = p.id
          AND c2.card ~ '^[0-9]+$' AND i.insurance_card_number ~ '^[0-9]+$'
          AND ltrim(c2.card, '0') <> ''
          AND ltrim(c2.card, '0') = ltrim(i.insurance_card_number, '0'))
    ) AS leading_zero_difference_candidates,
    (SELECT count(*) FROM public.phif_invoices i
      JOIN public.phif_invoice_items x ON x.phif_invoice_id = i.id
      WHERE i.pharmacy_id = (SELECT id FROM target)
        AND (i.patient_id = p.id OR (
          NOT EXISTS (SELECT 1 FROM scoped_patients other WHERE other.id = i.patient_id)
          AND i.insurance_card_number IN (SELECT card FROM cards c2 WHERE c2.patient_id = p.id)
        ))) AS item_count,
    (SELECT count(*) FROM public.phif_invoices i
      JOIN public.phif_invoice_items x ON x.phif_invoice_id = i.id
      WHERE i.pharmacy_id = (SELECT id FROM target) AND i.dispensing_date IS NOT NULL
        AND (i.patient_id = p.id OR (
          NOT EXISTS (SELECT 1 FROM scoped_patients other WHERE other.id = i.patient_id)
          AND i.insurance_card_number IN (SELECT card FROM cards c2 WHERE c2.patient_id = p.id)
        ))) AS dated_item_count
  FROM scoped_patients p LEFT JOIN cards c ON c.patient_id = p.id
  LEFT JOIN owner_counts oc ON oc.card = c.card GROUP BY p.id
)
SELECT *, CASE
  WHEN conflicting_card_owners THEN 'ambiguous_card_ownership_review_required'
  WHEN linked_elsewhere_invoices > 0 THEN 'explicit_invoice_link_conflicts_with_card'
  WHEN exact_invoice_candidates = 0 AND leading_zero_difference_candidates > 0 THEN 'card_format_difference_candidate_only'
  WHEN exact_invoice_candidates = 0 THEN 'no_saved_invoice_for_confirmed_identity'
  WHEN item_count = 0 THEN 'saved_invoice_without_visible_items'
  ELSE 'invoice_items_without_dispensing_date'
END AS reason
FROM candidates WHERE dated_item_count = 0 OR conflicting_card_owners
ORDER BY patient_id;

-- 5. Backup-export preparation ONLY. This SELECT does not create a backup file.
-- Export the complete result locally; it contains private dispensing records.
-- Candidate predicate matches section 3. Do not treat this as an approved delete list.
WITH target AS (
  SELECT id FROM public.pharmacies WHERE name = 'صيدلية الترياق الشافي'
), candidates AS (
  SELECT t.* FROM public.dispensing_transactions t
  WHERE t.pharmacy_id = (SELECT id FROM target)
    AND t.transaction_type::text = 'Completed' AND NOT coalesce(t.is_cancelled, false)
    AND lower(coalesce(to_jsonb(t)->>'source', '')) NOT LIKE '%phif%'
    AND nullif(to_jsonb(t)->>'phif_invoice_id', '') IS NULL
    AND nullif(to_jsonb(t)->>'invoice_key', '') IS NULL
    AND nullif(to_jsonb(t)->>'external_ref', '') IS NULL
    AND (lower(coalesce(to_jsonb(t)->>'source', '')) = 'manual' OR EXISTS (
      SELECT 1 FROM public.audit_log a WHERE a.entity_id = t.id AND a.pharmacy_id = t.pharmacy_id
        AND a.entity = 'dispensing_transaction' AND a.action = 'record_dispensing'
    ))
), backup_rows AS (
  SELECT 'dispensing_transactions' AS table_name, t.id, to_jsonb(t) AS payload FROM candidates t
  UNION ALL
  SELECT 'dispensing_due_tracks', d.id, to_jsonb(d) FROM public.dispensing_due_tracks d
    WHERE d.source_transaction_id IN (SELECT id FROM candidates)
       OR d.id::text IN (SELECT to_jsonb(t)->>'stream_id' FROM candidates t)
       OR d.stream_id IN (SELECT id FROM candidates)
  UNION ALL
  SELECT 'dispensing_cycles', c.id, to_jsonb(c) FROM public.dispensing_cycles c
    WHERE c.id IN (SELECT cycle_id FROM candidates)
)
SELECT table_name, id, payload, md5(payload::text) AS row_integrity_digest,
  count(*) OVER (PARTITION BY table_name) AS table_row_count,
  transaction_timestamp() AS exported_at
FROM backup_rows ORDER BY table_name, id;
