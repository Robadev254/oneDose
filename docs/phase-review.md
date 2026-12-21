# OneDose phase review

This review checks the completed increments against their delivery scope and maps the remaining work in the hospital design. The application can run the workflows below with synthetic data. Live rollout has separate clinical, deployment and facility acceptance gates.

| Increment | Workflow present in the current application | Remaining work in the wider design |
| --- | --- | --- |
| Identity and Administration | Staff sign-in, temporary password change, lockout, session revocation, roles, facility settings, account deletion and audit | Staff MFA, patient accounts and proxy access, and production identity policy |
| Patient Registration | Facility patient search, permanent and temporary records, contacts, consent, duplicate review, and linkage for unused duplicate records | Supervised reconciliation of used records, printing, and external identity and eligibility verification |
| Appointments and Queues | Appointments, check-in and walk-ins, operational queue calls and routing, visit and ticket history | Clinician availability calendars, resource reservations, reminders, and specialized triage and public queue displays |
| Clinical EHR | Patient and visit context, notes, vitals, allergies, signed orders and amendments, independent clinical completion and clinical review of released results | Coded problem lists and specialized inpatient and referral workflows |
| Pharmacy and basic stock | Signed prescription review, holds, verification, receipts into stock, batch selection, partial and full dispensing, movement history and audit | Returns and reversals, barcode handover, procurement, administration and licensed clinical decision support |
| Billing and Cashier | Effective-dated rates, self-pay invoices, cash and manual M-Pesa receipts, independently reviewed credits and cash reconciliation | Automatic charge capture, provider confirmation, refunds, claims and formal financial reporting |
| Diagnostics | Signed-order worklists, nurse and laboratory custody, printable specimen labels, independent lab verification, signed imaging reports, release history, critical flags and doctor acknowledgement and follow-up | External lab or PACS interfaces, facility printer validation, automated escalation, and patient release |
| Inpatient and Tasks | Admission request, reservation and arrival, ward board, accepted transfers and handoffs, signed discharge, bed cleaning, task assignment and history | Structured placement rules, eMAR, medication reconciliation, automated escalation and patient release |
| Inventory and Reporting | Purchase orders, supplier receipts, stock adjustments and reversals, quarantine and recall, live facility reports and CSV | Multi-location transfers, external procure-to-pay, automated reports and integrated refunds |
| Tech Services | Staff error reporting, facility queue, assignment, updates, resolution, reopening, safe API error references, and a role-scoped unresolved-ticket indicator | Facilities provide an external support channel for outages |
| Notifications | Support alerts and a facility delivery queue with status filters and fictional delivery records | External delivery, managed templates, and delivery preferences |
| Patient Portal | Administrator preview of a fictional patient's appointments, released results, invoice and account | Verified patient sign-in, proxy access, and live record release |

Use [implementation plan](implementation-plan.md) for the remaining increments and [security review](security-review.md) for deployment controls. The [system design](1dose-system-design.md) and original [design inputs](../docs1/files) remain references for planned scope.

Before Billing work, the six existing suites passed all 70 API tests on disposable PostgreSQL using the restricted runtime grants. The reviewed phases meet the development scope above. The remaining design items are still tracked in the implementation plan.

After Billing was added, all 79 API tests passed with restricted runtime grants. A browser walkthrough covered check-in to invoice, a priced charge, issuance, payment, receipt, and balanced cash close. An upgrade from migration 0012 preserved existing invoice and payment amounts and could run again without changes.

## Diagnostics verification

- 89 API tests passed against disposable PostgreSQL with the restricted runtime grants, including 10 Diagnostics tests. Diagnostics covered role and facility boundaries, specimen custody and concurrent recollection, independent result verification, stale drafts, report addenda, critical filtering, acknowledgement, follow-up and release history.
- A browser walkthrough exercised nursing collection, laboratory rejection, recollection, receipt and two-account verification, Radiology scheduling and signature, and doctor acknowledgement and follow-up closure. A signed imaging addendum reopened review and preserved the prior report. The results screen fit a mobile viewport.
- The upgrade from migration 0013 preserved existing verified lab results and signed imaging reports. Repeat migration and seed commands succeeded. Both Diagnostics workspaces rendered in the 195-screen atlas and every screen ID matched the written inventory.

## Tech Services verification

- All 96 API tests passed with restricted PostgreSQL grants. The seven new Tech Services tests covered generated request references, staff access, facility isolation, impact ordering, replay-safe submission, concurrent claims, stale updates and the ticket lifecycle.
- A browser walkthrough captured an API error reference, submitted a report, claimed and resolved it as support staff, then closed and reopened it as the reporter. The reference matched the server log and the ticket fit the mobile viewport.
- Migration 0015 added the support role and tables while preserving the existing fixture facility. Reapplying the migration succeeded. The Tech Services screens rendered in the 201-screen atlas.

## Inpatient and Tasks verification

- All 108 API tests passed on disposable PostgreSQL with restricted runtime grants. Twelve Phase 8 tests cover authorization, facility isolation, concurrent reservations, clinical chart links, patient identity, transfer acceptance and decline, bed cleaning, task ownership, handoff, departure and replay safety.
- The browser walkthrough covers the admission request, bed reservation, nursing arrival, transfer, handoff, task ownership and completion, doctor discharge signature, nursing departure and bed readiness.
- Upgrading from migration 0015 preserved legacy admission and task records and synchronized active bed occupancy. Reapplying migration and seed succeeded. The mobile ward board and the admission-to-discharge walkthrough rendered in the 208-screen atlas.

## Inventory and Reporting verification

- All 115 API tests passed on disposable PostgreSQL with restricted runtime grants. The seven new tests covered role and facility access, independent order approval, partial and concurrent receipts, stale counts, capped returns and reversals, quarantine, recall eligibility, disposal, and live report totals by currency.
- The TypeScript checks and production build passed. The 218 atlas screen IDs match the written screen inventory.
- The browser walkthrough covered purchase approval, goods receipt, a physical count, independent reconciliation, the live inventory report, CSV download and the updated atlas.
- The upgrade from migration 0016 preserved a legacy lot balance and its ledger movement. Repeating the migration and seed succeeded.
