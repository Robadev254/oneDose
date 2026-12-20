# OneDose implementation plan

Work on one module at a time. Each increment delivers the operator screens, server actions, migrations, negative permission cases, regression tests and a browser walkthrough.

| Order | Increment | Deliverable and exit criteria | State |
| --- | --- | --- | --- |
| 1 | Identity and Administration | Staff sign-in, session controls, roles and access, staff deletion, facility settings and audit | Implemented |
| 2 | Patient Registration | Search, temporary and permanent registration, duplicate review, contacts, consent and history | Implemented |
| 3 | Appointments and Queues | Booking, check-in and walk-ins, department queue transitions and atomic visit creation | Implemented |
| 4 | Clinical EHR | Role-specific notes, vitals and allergies, signed orders, results reading and independent clinical completion | Implemented |
| 5 | Pharmacy | Review, hold and resume, partial and full fills, medication batch receipts and stock movements | Implemented |
| 6 | Billing and cashier | Price catalogue, invoices, manual payment and credit ledger, printable receipts, shift close-out and reconciliation using synthetic transactions | Implemented |
| 7 | Diagnostics | Nurse and laboratory collection, custody and recollection, independent lab verification, imaging scheduling and signatures, versioned releases, doctor acknowledgement and follow-up | Implemented |
| 8 | Inpatient and tasks | Signed admission requests, requested-ward reservation and arrival, named transfer and handoff acceptance, task ownership, signed discharge and bed turnover | Implemented |
| 9 | Inventory and reporting | Supplier and multi-line purchase orders, independent approval, partial goods receipt, lot history, counts, holds and approved compensating movements, plus live reports and CSV | Implemented |
| 10 | Integrations and portal | Provider sandbox tests, bounded retries and budgets, patient identity and consent, released results and appointment access | Planned |

Tech Services is an implemented cross-cutting support workflow. The staff error entry point, protected ticket queue, ownership transitions and browser walkthrough accompany [migration 0015](../apps/api/migrations/0015_tech_services.sql).

## Delivery gates

1. Define the next operator workflow and its exception paths with the relevant hospital staff. Confirm permissions and source records before adding screens.
2. Add migrations and transactions with old-data and concurrent-operation tests. Define idempotency before connecting retries or provider callbacks.
3. Build worklist and detail views, permission errors, empty screens, signed or immutable states, and accessible confirmations.
4. Run the affected API suite, previous module regressions, the production build, a browser walkthrough, and an upgrade against a disposable copy.
5. Verify the deployment controls, retention policy and restore procedure before onboarding a pilot facility.

## Dependencies and open decisions

- Billing rollout needs an approved service catalogue and self-pay rates. Integrated claims, automated charge capture, and refunds need facility rules and independent authorization.
- Diagnostics rollout needs a facility-approved analyte catalogue, validation on the facility's label printers, radiology signing privileges, and escalation and follow-up coverage. External lab and imaging interfaces, automatic critical-result routing and patient release remain future work.
- Inpatient rollout needs a facility-approved ward and bed inventory, role assignments, placement and overflow rules, and cleanup and handoff procedures. eMAR, structured medication reconciliation, automated escalations and patient discharge release remain planned.
- Inventory rollout needs approved catalogue units, supplier records, placement and lot-disposition procedures, and reporting definitions. Multi-location transfers, provider refund settlement, and automated report delivery remain planned.
- Payments, claims, HIE and notifications need approved service credentials, provider limits and reconciliation processes.
- The portal needs verified account linkage, proxy policy and release decisions at the document version level.

No delivery dates or production cost targets have been approved. Set these after agreeing on the pilot facility, infrastructure, and integration scope.
