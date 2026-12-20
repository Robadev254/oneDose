# OneDose application flow

## Outpatient journey

```mermaid
flowchart LR
    SignIn["Staff sign in"] --> Find["Reception finds or registers patient"]
    Find --> Intake{"Appointment or walk-in?"}
    Intake -->|"Appointment"| Booking["Book or open appointment"]
    Intake -->|"Walk-in"| Arrival["Check in"]
    Booking --> Arrival
    Arrival --> Visit["Visit and department ticket"]
    Visit --> Queue["Call, serve or route ticket"]
    Queue --> Chart["Nurse or doctor opens chart"]
    Chart --> Notes["Observations, allergies and signed notes"]
    Chart --> Order["Doctor signs order or prescription"]
    Order --> Review["Pharmacist verifies prescription"]
    Order --> Lab["Nurse or lab technologist records specimen collection"]
    Lab --> Custody{"Laboratory accepts label?"}
    Custody -->|"Reject and recollect"| Lab
    Custody -->|"Receive"| Verify["Lab drafts result and second technologist verifies"]
    Order --> Imaging["Radiology schedules and performs study"]
    Imaging --> Sign["Radiology drafts and signs report"]
    Verify --> Results["Doctor reviews current release in Results inbox"]
    Sign --> Results
    Results --> FollowUp["Acknowledge and record follow-up if needed"]
    FollowUp --> Outcome["Record the follow-up outcome"]
    Review -->|"Hold"| Hold["Record reason and resume review when resolved"]
    Hold --> Review
    Review --> Handover["Confirm identity, lot and quantity"]
    Handover --> Fill{"Remaining quantity?"}
    Fill -->|"Yes"| Review
    Fill -->|"No"| Complete["Dispensed and stock ledger updated"]
    Notes --> Clinical["Doctor records clinical completion"]
    Visit --> Invoice["Billing officer issues a priced invoice"]
    Invoice --> Pay["Record cash or an externally confirmed M-Pesa payment"]
    Pay --> Receipt["Print receipt and reconcile shift"]
    Invoice --> Credit["Request credit against unpaid balance"]
    Credit --> Decision["Administrator approves or rejects"]
```

Clinical completion and service completion are independent. Outstanding orders stay available to their responsible teams.

## Inpatient journey

```mermaid
flowchart LR
    Open["Checked-in visit"] --> Signed["Doctor signs admission request"]
    Signed --> Reserved["Reception or nursing reserves available bed in requested ward"]
    Reserved --> Arrival["Nurse verifies two identifiers and accepts arrival"]
    Arrival --> Stay["Inpatient stay on the same visit"]
    Stay --> Task["Doctor or nurse assigns care task"]
    Stay --> Transfer["Current nurse reserves destination and sends transfer"]
    Transfer -->|Named nurse accepts| Move["Occupy destination and mark former bed for cleaning"]
    Transfer -->|Declined or cancelled| Stay
    Stay --> Handoff["Current nurse sends shift handoff"]
    Handoff -->|Named nurse accepts| Owner["Move nursing custody and sender's active tasks"]
    Stay --> Plan["Doctor signs discharge plan"]
    Plan --> Departure["Responsible nurse verifies patient and records departure"]
    Departure --> Cleaning["Close visit and mark bed for cleaning"]
    Move --> Turnover["Nurse confirms bed readiness"]
    Cleaning --> Turnover
```

## Screen and action map

| Workspace | Screens in the current build | Key transitions |
| --- | --- | --- |
| Shared | Sign in, required password change, dashboard, technical error, unavailable workspace | Authenticate, open the allowed workspace, report an error or contact the facility desk during an outage. |
| Inpatient ADT | Ward board, admission requests, bed reservation, admission record, transfers, handoff inbox, discharge | Reserve, accept arrival, pass custody to a named nurse, sign discharge and record departure. |
| Tasks | Personal worklist, admission task list, assignment, task detail and history | Assign, start, reassign, complete or cancel care work. |
| Inventory | Stock and expiry, lot history, purchase orders, goods receipt and stock approvals | Approve and receive goods, count stock, quarantine or recall lots, and record reviewed returns and reversals. |
| Reports | Operations, Inventory, Financial activity and CSV | Select facility dates, run the report and download allowed aggregate values. |
| Tech Services | New report, My reports, facility queue, assigned queue, ticket details and history | Submit, claim, comment, resolve, close or reopen a ticket. |
| Administration | Users, user editor, deletion confirmation, roles, facility settings, audit history | Create or edit access, revoke an account, review its audit events. |
| Registration | Search, new patient, duplicate review, profile, edit, consent and link review | Select existing record, confirm possible match, register, update, or link an unused duplicate. |
| Appointments | Daily appointments, booking, appointment actions, queues, walk-in check-in | Book, check in, reschedule, mark no-show, call, route or finish service. |
| Clinical EHR | Worklist, chart, notes, vitals, allergies, history, orders, nursing specimens, results and doctor inbox | Sign orders, collect with two identifiers, review current or previous releases, acknowledge and close follow-up. |
| Laboratory | Signed order worklist, specimen custody, analyte search, result draft, verification and amendment | Receive or reject by label, link a replacement, enter results and release with an independent lab verifier. |
| Radiology | Signed order worklist, study schedule and performance, draft report, signature and addendum | Confirm patient and accession, record study reference, sign the report or release a subsequent addendum. |
| Pharmacy | Prescription queue, review, verification and hold, batch pick and handover, dispense history, stock, receipt and movement ledger | Review current signature and allergies, verify, confirm handover, handle remaining balance and view lot movements. |
| Billing & Cashier | Invoice list, visit search, draft and posted invoice, receipt, service prices, pending credit review, cash shifts | Price and issue an invoice, record payment, review an outstanding credit, and reconcile the cash drawer. |

## Alternate and recovery paths

| Event | Screen behavior and outcome |
| --- | --- |
| Server or connection error | Report a problem from the staff header, or attach the shown server reference from the error banner. During an outage, contact the facility desk through its existing support channel. |
| Session expired or revoked | Return to sign-in when the API returns 401. Keep sensitive API requests out of the service-worker cache. |
| Temporary identity | Show the temporary identity status and the facility MRN. Keep verification and corrections visible in Registration. |
| Possible duplicate | Show candidate matches before registration and require an acknowledgment when continuing. |
| Concurrent edit | Show the conflict and allow the operator to refresh the current record before another attempt. |
| Held prescription or changed allergy list | Show the review action and reason. Restore current pharmacist verification before handover. |
| No eligible stock | Display available context and keep the quantity outstanding. Record a receipt before issuing stock. |
| Unknown dispense or receipt outcome | Retry the same pending command or confirm the movement in the ledger. New commands receive distinct IDs. |
| Uncertain payment submission | Retry the same payment command or check the invoice's receipt list before sending another payment. |
| Cash shift difference | Show the expected and counted cash, and require the cashier's reason for a difference before closing. |
| Rejected specimen | Show the reason and original label. Recollection requires both patient identifiers and a new label linked to the rejected specimen. |
| Corrected diagnostic release | Keep the earlier version and review history. Open review for the new release and keep earlier open follow-ups available until closed. |
| Pending transfer or shift handoff | The current nurse keeps custody until the named nurse accepts. A declined or cancelled transfer releases its destination. |
| Arrival or departure identity mismatch | The inpatient action stops. The prior bed and custody state stay in place. |
| Stale physical count | A movement changes the lot revision. Independent review can reject the old count before staff submit a recount. |
| Recalled or returned medication | Pharmacy eligibility blocks recalled and quarantined lots. Accepted returns create a traceable quarantine lot. |
| Restricted workspace | Show access denied or record unavailable without exposing records from another facility. |

Future journeys include external diagnostic interfaces, structured inpatient medication workflows, integrated payments and claims, and patient-controlled viewing of released information. Their screens and handoffs are mapped in the [screen inventory](1dose-system-design.md#screen-inventory) and [atlas](1dose-workspaces.html).
