# OneDose product requirements

## Product outcome

Give a small or mid-sized Kenyan hospital one record for each patient's visit, from registration and arrival through clinical documentation, diagnostics, medicine handover and billing. Staff can see the next action and trace who performed it. Inpatient stays extend the same visit with bed location, care tasks, transfers, handoffs and discharge. Patient self-service remains planned.

## Users and access

| Operator | Main task | Product boundary |
| --- | --- | --- |
| Receptionist | Find the patient, maintain registration, book and check in, manage arrival queues | Works within the current facility and sees registration and operational data. |
| Nurse | Document care, collect specimens, receive inpatients, manage custody and record departure | Works with clinical records in the current facility. |
| Doctor | Sign notes and orders, request admission, sign discharge, and acknowledge and follow up released diagnostic results | Owns clinical signing and acknowledgement. Covering doctors can close an open follow-up with an outcome. |
| Lab technologist | Collect, receive, reject, recollect, enter results, and independently verify releases | Works from signed facility lab orders. The result author and verifier are distinct. |
| Radiology | Schedule and perform studies, then draft and sign reports and addenda | Works from signed facility imaging orders and records the accession and study reference. |
| Pharmacist | Review the signed prescription, resolve a hold, confirm handover, and update medicine stock | Sees prescription-specific patient context and medication stock. |
| Billing officer | Issue invoices for checked-in visits, collect payments, print receipts, and reconcile cash shifts | Works within the facility and records credits for administrator review. |
| Tech Services | Review facility support tickets, assign work, record updates and resolve issues | Support staff see the technical queue for their facility. Staff reporters see their own tickets. |
| Patient | Manage personal appointments and access records the facility has released | Planned portal with verified identity, consent, and explicit proxy access. |
| Administrator | Provision staff, manage the facility, review audit and credit requests, and set self-pay rates | Facility administration, access oversight, and financial review. |
| Store officer | Maintain suppliers and purchase orders, receive approved goods, count and manage stock | Works with the facility catalogue and submits changes for independent review. |
| Facility manager | Approve procurement and stock changes and review live facility reports | Measures and CSV are facility-scoped. |

## Functional requirements

| ID | Requirement | Acceptance criteria | Status |
| --- | --- | --- | --- |
| PR-01 | Staff access and administration | Staff sign in, change temporary credentials, and see their allowed workspaces. A protected administrator can create, disable, reset and delete staff accounts. Deletion revokes sessions and preserves record attribution. | Implemented |
| PR-02 | Patient identity and consent | Staff can locate a patient by MRN or name, register a permanent or temporary record, review duplicates, and update demographics, contacts and consent. An unused duplicate can be linked to a verified record with an audit trail. | Implemented |
| PR-03 | Outpatient booking and intake | Staff can book or reschedule by date, department and optional clinician, and record cancellation or no-show. A walk-in or appointment arrival creates or reuses one visit and queue ticket. Retrying an appointment arrival returns the original ticket. | Implemented |
| PR-04 | Department queues | Staff can find a ticket, call the next patient, start or complete service, route, skip, recall and cancel according to role. A routed ticket remains linked to the same visit. | Implemented |
| PR-05 | Clinical documentation | The chart shows the patient and visit context, allergies, vitals, notes, prior visits, orders and signed diagnostic results where available. Signed notes are preserved and amendments have their own author and time. | Implemented |
| PR-06 | Clinical orders | A doctor can sign laboratory, imaging, procedure or medication orders from the facility catalogue. A prescription records exact directions and the allergy list reviewed. Clinical completion preserves outstanding orders. | Implemented |
| PR-07 | Pharmacy handover and basic stock | Pharmacists can verify, hold and resume a prescription, review batch availability, and confirm patient identity at handover. Full or partial fills update the order, prescription and linked stock movement together. Stock receipt and lot history are available. | Implemented |
| PR-08 | Inpatient care and tasks | Doctors sign admission requests and discharge plans. Front-office staff or nurses reserve a bed in the requested ward. Nurses verify patient identity, transfer custody, manage bed turnover and maintain ownership of active ward tasks. | Implemented |
| PR-09 | Local billing and cashier reconciliation | Billing officers issue priced self-pay invoices, record cash and manual M-Pesa payments, generate receipts and reconcile shifts. An administrator approves credits against the unpaid balance. | Implemented |
| PR-10 | Patient portal | Patients can view and manage permitted appointments, documents, results and balances after account linkage. Every release respects consent, facility policy and the latest artifact version. | Planned |
| PR-11 | Integrated finance and reporting | Provider payments, refunds, insurer claims, and live reports reconcile to approved source records. The facility defines authorization, reporting measures and provider contracts. | Planned |
| PR-12 | Diagnostic fulfillment and clinical review | Two identifiers protect collection and performance. Lab users track custody and release results with independent verification. Radiology releases signed reports. Clinicians see the exact release, can review critical flags, and record acknowledgement and follow-up. Corrections preserve earlier releases and reopen review. | Implemented |
| PR-13 | Technical issue reporting and support | Staff can submit an impact-rated report and track replies. Unexpected server failures provide a safe reference. Tech Services and administrators can claim, release and resolve work. Reporters can confirm closure or reopen a recurring issue. | Implemented |
| PR-14 | Procurement, stock reconciliation and returns | Store officers and pharmacists receive approved purchase orders, track lot movements, and request stock counts, returns, reversals and disposal. Managers and administrators decide requests independently. Recovered handover stock is quarantined. | Implemented |
| PR-15 | Live facility reports | Staff with reporting access select a date range and export allowed aggregate measures. Managers and administrators can see inventory and financial activity, with money grouped by currency. | Implemented |

## Pilot success measures

Measure the proportion of arrivals that create one visit and one ticket, the time from check-in to first service, completed encounters with signed documentation, prescription fulfillment turnaround, diagnostic release-to-acknowledgement time, unresolved diagnostic follow-ups, admission-to-bed time, pending custody and task age, lot reconciliation differences, and unresolved duplicate records. Establish a pilot baseline before setting targets. During acceptance testing, require zero cross-facility disclosures, duplicate debits on retries, and lost signed records in the tested scenarios.

## Release boundary

The current workspace supports synthetic development and workflow review. Live operation requires facility-approved clinical workflows, role review, backups and restore exercises, a restricted deployment, and verification of privacy and integration obligations. The dashboard reads arrival, booking, bed, queue and collection totals from the signed-in facility. Collection totals are grouped by currency.
