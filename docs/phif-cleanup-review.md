# PHIF-only cleanup: pre-deletion review

Status: production access unavailable; no records deleted, no backup exported,
and no actual production counts verified. Lovable requires reauthentication.
The accompanying SQL is SELECT-only and has not been executed against production.

## Confirmed application behavior

- Tiryaq patient statuses, history and due tracks use saved PHIF invoices/items.
  Manual dispensing remains available through a separate archive.
- PHIF import writes phif_invoices/phif_invoice_items, not dispensing_transactions.
- The quality page's no-history group means last_dispensing_date is empty.
  Tiryaq derives that field from dated PHIF item movements, not invoice existence.
- The current reconciliation helper can label one manual row and one invoice on
  the same date as matched. This is not enough evidence to delete a duplicate.
- A manual row can lack item-level drug identity; items_dispensed is a count.
  Such rows cannot be clinically matched from date and patient identity alone.
- loadPhifStatusProfiles fetches invoice items in 300-invoice batches without
  item pagination. A batch exceeding the API row cap can omit items. This is a
  code-level risk for no-history results, not a proven cause for the four reported
  patients. The per-patient detail path also has invoice limits and an unpaged
  item query. Compare complete SQL counts with the actual server response.
- The original due-track FK uses ON DELETE SET NULL for source_transaction_id.
  Deletion would detach those tracks. Back up their full rows, not just transactions.
- Cycles can have transactions from more than one pharmacy. Do not delete or
  rebuild cycles or shared due tracks as part of a Tiryaq-only transaction cleanup.

## Read-only review

Run the numbered sections of phif-cleanup-readonly.sql individually after checking
the live schema. The first query must return exactly one Tiryaq pharmacy.
Compare live FK and trigger definitions with repository migrations before planning
any write. Never run an old recalculate-tracks migration: those rebuild manual tracks.

Section 3 distinguishes provenance evidence from PHIF-like/external rows and
unresolved origins. Only non-cancelled Completed rows with explicit manual evidence
are candidates for review. Rows imported from Excel may have only a batch audit
record and must remain unresolved until additional provenance is verified.
The candidate list includes every date; no arbitrary date is used to define old.
Any later approval must refer to an exact immutable list of IDs and row hashes.

Associated invoices mean explicit patient links or exact confirmed text-card
matches, not proof of the same dispensing event. Never match by beneficiary name.
Leading-zero differences are review candidates only, never automatic links.
The no-history SQL is a diagnostic comparison, not a replacement for the live
server response; ambiguous card ownership and pagination limits need comparison.

## Backup gate and restore procedure

1. After production access is restored, export section 5 to a private location
   outside this repository, in UTF-8 JSON preserving UUIDs, nulls, numbers, text
   card values and timestamps. This must be an actual file, not only query output.
2. Record SHA-256 of the file, target pharmacy ID, extraction time, application
   commit, exact candidate transaction IDs and counts per table. Compare exported
   IDs/hashes with the approved report and verify the file can be parsed completely.
3. Preserve the original cycles and due-track rows, including both source links
   and stream IDs. Inspect live triggers for additional affected tables and include
   them before declaring the backup complete. Audit rows are never deletion targets.
4. Prove restoration in an isolated database using the live schema and a baseline
   containing the required pharmacy, patient and non-target referenced rows: retain or
   restore parent cycles, reinsert transactions with original IDs and full values,
   then restore due-track references after all transaction/track rows exist. The
   transaction-to-track stream FK can be circular, so an actual restore requires
   restoring with nullable links first and reconnecting them in a transaction.
5. Compare restored full rows and relationships with the backup, not counts alone.
   Do not overwrite a conflicting existing ID. No restore script is approved here.
6. Before any production deletion, refresh the snapshot, compare current row
   hashes with the approved backup and stop on any change. Obtain explicit approval
   for the exact count/list. Apply the later approved deletion atomically, preserving
   PHIF tables, audit logs, patients, pharmacy access and Andalus data.

No backup is currently claimed to be restorable: export and isolated restore
verification remain blocked by missing authenticated production access.

## Post-approval verification

PHIF due dates are calculated at read time from each normalized medication's latest
dated invoice movement plus 28 days. Do not materialize synthetic manual cycles.
Compare pre/post PHIF invoice/item counts and integrity digests, pharmacy access,
Andalus status results and the per-patient PHIF profile. Refresh patient statuses,
patient history, due-track queries and quality queries using their existing keys.
Resolve the no-history cases individually; invoice links or card corrections require
separate identity evidence, never a name-only match. Missing source data requires
an approved source read, not fabricated invoices or dispensing transactions.

Completed deletion should remove only the approved manual transaction IDs. Preserve
Partial, Remaining, cancelled rows, unresolved origins and all other pharmacies.
No runtime code, production data, migration, commit or push is changed in this review.
