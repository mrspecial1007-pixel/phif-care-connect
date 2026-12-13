<!-- LOVABLE:BEGIN -->
> [!IMPORTANT]
> This project is connected to [Lovable](https://lovable.dev). Avoid rewriting
> published git history — force pushing, or rebasing/amending/squashing commits
> that are already pushed — as it rewrites history on Lovable's side and the
> user will likely lose their project history.
>
> Commits you push to the connected branch sync back to Lovable and show up in
> the editor, so keep the branch in a working state.
<!-- LOVABLE:END -->

- Keep reporting as pharmacy-scoped server reads; profit analysis requires server-verified stock-cost permission so private costs never leak through official exports.
- Store PHIF Supplier purchase unit prices in existing invoice-item financial fields, leaving imported invoice and sale values untouched for auditability.
- Keep consumption sorting in the shared display/export selector using documented box totals and unknown totals last, so screen and export order agree without altering calculations.
- Cockpit reuses authorized patient and analytics reads and saved sync metadata; never substitute dispensing totals for unavailable inventory history.
- Management cockpit inherits the management Gate rather than nesting a second AppShell, to keep one header and one bottom navigation.
- Preparation conversions live in the shared preparation helper so grouped totals and beneficiary details follow the same unit convention without changing report calculations.
- Patient-care UI uses the existing patient-care query/mutation hooks, stable record UUIDs and saved versions; external history must never enter internal dispensing editors.
- Mount patient-care sheets only on demand; list cards reuse server-provided treatment counts to avoid per-card patient-care reads.
