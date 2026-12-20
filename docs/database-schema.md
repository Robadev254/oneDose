# OneDose database schema

The numbered [PostgreSQL migrations](../apps/api/migrations) are authoritative. Facility-owned records carry `facility_id`. Composite foreign keys bind linked records to the same facility. Service code checks facility and role before reading or writing a resource.

```mermaid
erDiagram
  FACILITY ||--o{ APP_USER : has
  FACILITY ||--o{ DEPARTMENT : has
  ROLE ||--o{ APP_USER : grants
  APP_USER ||--o{ IDENTITY_SESSION : authenticates
  FACILITY ||--o{ PATIENT : registers
  PATIENT ||--o{ APPOINTMENT : books
  PATIENT ||--o{ VISIT : attends
  APPOINTMENT o|--o{ VISIT : opens
  VISIT ||--o{ QUEUE_TICKET : routes
  VISIT ||--o{ ENCOUNTER_NOTE : documents
  VISIT ||--o{ VITAL_SIGN : records
  PATIENT ||--o{ ALLERGY : has
  VISIT ||--o{ ORDER_ITEM : requests
  ORDER_ITEM ||--o{ SPECIMEN : requests
  SPECIMEN o|--o| SPECIMEN : replaces
  SPECIMEN ||--o{ LAB_RESULT : produces
  LAB_ANALYTE ||--o{ LAB_RESULT : identifies
  ORDER_ITEM ||--o{ IMAGING_STUDY : requests
  IMAGING_STUDY ||--o{ IMAGING_REPORT : produces
  LAB_RESULT o|--o| DIAGNOSTIC_RESULT_REVIEW : receives
  IMAGING_REPORT o|--o| DIAGNOSTIC_RESULT_REVIEW : receives
  ORDER_ITEM ||--o{ PRESCRIPTION : specifies
  PRESCRIPTION ||--o{ PHARMACY_REVIEW_EVENT : records
  PRESCRIPTION ||--o{ DISPENSE : fulfills
  ITEM ||--o{ STOCK_BATCH : groups
  STOCK_BATCH ||--o{ DISPENSE : supplies
  STOCK_BATCH ||--o{ STOCK_MOVEMENT : reconciles
  VISIT ||--o{ INVOICE : billed
  INVOICE ||--o{ INVOICE_LINE : itemizes
  PAYER_PRICE_LIST o|--o{ INVOICE_LINE : prices
  INVOICE ||--o{ PAYMENT : settles
  BILLING_SHIFT o|--o{ PAYMENT : reconciles
  INVOICE ||--o{ BILLING_CREDIT : adjusts
  WARD ||--o{ BED : contains
  VISIT ||--o{ INPATIENT_REQUEST : receives
  VISIT ||--o{ ADMISSION : retains
  INPATIENT_REQUEST o|--o| ADMISSION : confirms
  BED ||--o{ ADMISSION : houses
  ADMISSION ||--o{ INPATIENT_TRANSFER : proposes
  ADMISSION ||--o{ BED_TRANSFER : preserves
  ADMISSION ||--o{ INPATIENT_HANDOFF : assigns
  ADMISSION ||--o{ INPATIENT_DISCHARGE : plans
  ADMISSION ||--o{ TASK : owns
  TASK ||--o{ INPATIENT_TASK_EVENT : records
  SUPPLIER ||--o{ PURCHASE_ORDER : supplies
  PURCHASE_ORDER ||--o{ PURCHASE_ORDER_LINE : contains
  PURCHASE_ORDER_LINE ||--o{ INVENTORY_GOODS_RECEIPT : receives
  STOCK_BATCH ||--o{ STOCK_MOVEMENT : records
  STOCK_BATCH ||--o{ INVENTORY_ADJUSTMENT : reviews
  STOCK_MOVEMENT o|--o| INVENTORY_ADJUSTMENT : posts
  FACILITY ||--o{ TECH_TICKET : scopes
  APP_USER ||--o{ TECH_TICKET : reports
  TECH_TICKET ||--o{ TECH_TICKET_EVENT : records
  FACILITY ||--o{ AUDIT_LOG : records
```

## Data ownership

| Domain | Main relations | Invariants |
| --- | --- | --- |
| Identity | `facility`, `department`, `role`, `app_user`, `staff`, `identity_session`, `identity_login_attempt`, `identity_login_bucket` | Credentials are hashed. Sessions store token hashes and expiry. Account deletion retains stable user attribution and reserves the username. |
| Registration | `patient`, `next_of_kin`, `consent`, `payer` | MRNs are unique by facility. Identity document fingerprints are keyed per facility and encrypted document values are separate. Consent events remain historical. |
| Scheduling | `appointment`, `visit`, `queue_ticket`, `scheduling_queue_counter` | Active clinician slots cannot overlap. Check-in couples the visit and ticket. Ticket numbering is scoped to facility, department and service day. |
| EHR | `encounter_note`, `vital_sign`, `allergy`, `allergy_status_change`, `order_item` | Signed notes are immutable. Addenda are new versions. Clinical completion is recorded on `visit` independently of administrative status. |
| Pharmacy | `prescription`, `pharmacy_review_event`, `item`, `stock_batch`, `dispense`, `stock_movement` | A dispense records a batch and positive quantity. A transaction posts the debit and advances fulfillment. Receipt and dispense command IDs deduplicate retries. |
| Billing | `payer_price_list`, `invoice`, `invoice_line`, `payment`, `billing_credit`, `billing_shift` | Charges retain their price snapshot. The invoice lock serializes payments and approved credits against the current balance. Receipts, credit decisions and closed shifts retain their recorded values and actors. |
| Diagnostics | `specimen`, `lab_analyte`, `lab_result`, `imaging_study`, `imaging_report`, `diagnostic_result_review` | Facility-scoped references retain custody, release versions and clinical review actors. Released rows reject updates and deletes. Each review targets one specific release. |
| Tech Services | `tech_ticket`, `tech_ticket_event` | Reporter, assignee and event actor references stay within the facility. Submission and event command IDs deduplicate retries. Events record ticket revisions and are append-only for the runtime role. |
| Inpatient and tasks | `ward`, `bed`, `admission`, `bed_transfer`, `inpatient_request`, `inpatient_transfer`, `inpatient_handoff`, `inpatient_discharge`, `inpatient_custody_claim`, `task`, `inpatient_task_event`, `inpatient_command` | Active occupancy and accepted moves are durable. Custody decisions and task ownership remain attributed. Bed revisions protect stale actions and the command ledger prevents duplicate effects. |
| Inventory | `supplier`, `purchase_order`, `purchase_order_line`, `inventory_goods_receipt`, `stock_batch`, `stock_movement`, `inventory_adjustment`, `inventory_batch_event`, `inventory_command` | Lot updates and their source movements commit together. Approval, replay, return quantities and changed stock revisions protect the ledger. |
| Future operations | `claim`, `integration_outbox` | The schema includes foundations for these workflows. Their application services and acceptance tests are pending. |
| Audit | `audit_log` and its partitions | Preserve actor, facility, action and resource identifiers. Reject edits and truncation. Keep clinical narrative and credential values out of general audit details. |

The [Diagnostics migration](../apps/api/migrations/0014_diagnostics.sql) extends the original lab and imaging tables with application-user attribution. Legacy staff references remain available. Specimen replacements stay within the same order. The `released_diagnostic_version` view selects released evidence, marks the latest version within each reporting sequence, and exposes review state. The API locks patient, visit and order in that sequence for diagnostic writes, then checks the current state within the transaction.

[Migration 0016](../apps/api/migrations/0016_inpatient.sql) preserves legacy admissions, bed moves and tasks and synchronizes active bed occupancy. Legacy active admissions without an assigned nurse can use a two-identifier custody claim. Taken and released beds, the responsible nurse and staff decisions update in the same transaction.

## Migration and tenancy rules

Create a new numbered migration for changes to an installed schema. Preserve legacy actor links when adding provenance and verify constraints against populated data. Apply migrations with a separate schema-owner login. Use application SQL scope and composite references for current facility isolation. Any future PostgreSQL row-level policies must cover session lookup, pooled connections, background jobs and cross-facility access before becoming part of the runtime contract.
