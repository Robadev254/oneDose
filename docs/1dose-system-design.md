# 1Dose hospital management system design

**Product and engineering blueprint · Updated 16 December 2026**

1Dose gives each operator a worklist for their next action and a shared record of what happened to the patient. Reception controls access and patient flow. Nurses triage and deliver care. Doctors make and sign clinical decisions. Pharmacists verify and fulfill medication orders. Patients manage visits and see information released to them. Each handoff has an owner, a due time where applicable, and an outcome that the next operator can see.

The companion screen atlas, `1dose-workspaces.html`, renders the screens with synthetic data. Its workspace picker opens each role, its screen picker jumps to any view, and its workflow picker walks through cross-role handoffs. The names and IDs in the screen inventory match the atlas. Buttons illustrate navigation, form checks, and example outcomes.

## Scope and deployment assumptions

| Design choice | Implication |
| --- | --- |
| Start with a general hospital, with support for more facilities in the same organization | One longitudinal patient identity per organization, scoped facility identifiers and access, and location-specific queues, schedules, beds, stock and billing. Keep the tenant boundary between organizations. |
| Cover outpatient, emergency and inpatient care | Support booked appointments, walk-ins, identity unknown on arrival, observation, admission, transfers, ward care, discharge and referrals. General procedure booking, preparation and documentation use the same encounter model. |
| Give operators a web workspace and patients a mobile-first portal | Desktop or tablet for staff, including shared workstations, barcode readers and label printers. Low-bandwidth phone access for patients, with an assisted route through reception. |
| Integrate diagnostics, accounting, payments and identity | The lab information system (LIS) and radiology systems issue diagnostic reports. Accounting and payer services receive approved financial records. The identity provider provisions staff and revokes access. Each integration uses a validated interface contract. |
| Configure policy per deployment | Confirm country, data residency, retention, facility size, source systems, coding and drug catalog licenses, patient identity requirements, consent rules, scope of practice, reimbursement and accessibility languages before activation. Set release and critical escalation policy with clinical leadership. |
| Create a modular foundation for specialty services | ICU flowsheets, theater scheduling and anesthesia, maternity/newborn linkage, blood bank and transfusion, and specialist protocols require dedicated discovery, validation and any necessary additional staff entitlements. Carry their referrals, visits, summaries and signed reports through the core interfaces. |

## Research and design implications

| Reference | Observed pattern | 1Dose design decision |
| --- | --- | --- |
| OpenMRS 3 | Configurable patient registration, appointment states, service queues, bed management and chart navigation. | Provide separate operational queue views over one patient identity and timeline. Keep appointment, queue ticket and encounter lifecycles independent. [Patient management](https://o3-docs.openmrs.org/en-US/docs/configure-o3/configure-patient-management/), [Patient chart](https://o3-docs.openmrs.org/en-US/docs/configure-o3/configure-the-patient-chart/) |
| Bahmni | Configurable inpatient dashboards group nursing tasks, vitals and medication administration. Pharmacy stock and billing have dedicated workflows. | Put ward tasks and the electronic medication administration record (eMAR) at the point of care. Post inventory on the confirmed physical movement and originate charges from accepted care and dispensing events. [Inpatient management](https://www.bahmni.org/inpatient-management), [Medication administration](https://bahmni.atlassian.net/wiki/spaces/BAH/pages/3719561222/Medication%2BAdministration%2BAnd%2BNon%2BMedication%2BTasks), [Stock management](https://www.bahmni.org/stock-management) |
| Frappe Healthcare | Links appointments, encounters, inpatient admissions and facility movement to the surrounding ERP. | Give clinical and financial records separate owners and reconcile them through explicit service and charge references. [Healthcare module](https://docs.frappe.io/erpnext/frappe-healthcare) |
| Epic MyChart | Offers booking, visit history, released results, payments and delegated access. | Organize the portal around appointments, records, medication, messages and bills. Display the active patient or dependent at the top of every protected portal view. [Portal features](https://www.mychart.org/l/en-us/explore/), [Proxy access](https://www.mychart.org/l/en-us/help/proxy/) |
| ASTP SAFER Guides | Identify EHR risks around patient identification, computerized order entry, test follow-up, communication and outages. | Add explicit identity checks, versioned order signing, assigned results with escalation, handoff acceptance and downtime reconciliation. [2025 SAFER Guides](https://healthit.gov/clinical-quality-and-safety/safer-guides), [Test results follow-up](https://www.healthit.gov/wp-content/uploads/2025/06/SAFER-Guide-8.-Test-Results-Reporting-Final.pdf#page=13) |
| Bedside barcode medication administration research | A before-and-after study at an academic medical center found fewer administration errors after barcode eMAR implementation. | Verify patient and medication scans against the current order, with separate visible, attributed exception paths and simulation of scan failures. Validate device, labeling and workflow together at the pilot site. [Poon et al., 2010](https://pubmed.ncbi.nlm.nih.gov/20445181/) |

## Roles and authorization

The five roles are starting points for permissions. Evaluate actor, tenant, facility, location, active care relationship or assignment, purpose, patient and record sensitivity, and time-bound delegation on every read, action, search, subscription and export. Keep staff and portal sessions distinct. Apply the same policy to APIs, background jobs and access from integrated tools.

| Capability | Receptionist | Nurse | Doctor | Pharmacist | Patient |
| --- | --- | --- | --- | --- | --- |
| Identity and access | Search assigned sites, register, verify demographics, queue proposed links, manage administrative contacts | Verify at point of care, raise discrepancy, start temporary ID in emergency scope | Verify at point of care, raise discrepancy | Verify at dispensing, raise discrepancy | Verify own account linkage, request corrections, manage permitted proxies |
| Booking and patient flow | Book, reschedule, check in, route, manage service queues and administrative admission | Triage and reprioritize under protocol, receive transfers, coordinate beds and care | Start consult, set clinical disposition, sign admission, referral and discharge | View routed medication work | Book, reschedule, cancel or pre-check in where allowed, see own token |
| Chart read | Administrative fields and receipt data | Assigned care chart with need-to-know restrictions | Assigned or otherwise authorized care chart | Medication-relevant chart, allergies, applicable observations and indication | Released information for self or active proxy scope |
| Clinical record | Register administrative documents and consents | Record assessments, observations, specimen collection, nursing notes and eMAR outcomes | Record clinical assessment, diagnoses, orders, signatures, result review and amendments | Document pharmacist review, intervention, supply and counseling | Submit questionnaires and messages as patient-reported data |
| Medication | Show pickup status where required | Document medication history and administration for authorized orders | Sign, change or stop prescriptions and order versions | Verify, clarify, prepare, dispense, return and trace lots | View released instructions and send refill requests |
| Billing and stock | View invoices and eligibility, collect or adjust with explicit cash permissions | View operational readiness for care | Record clinical services and refer billing questions | Manage assigned stock, receive stock and request or approve adjustments per entitlement | View bills, pay, download receipts and query charges |

- **Delegated work.** Grant `identity.reconcile`, `ward.bed.manage`, `finance.collect`, `finance.adjust.approve`, `pharmacy.stock.approve` and `result.review.delegate` to qualified people for the relevant site and period. Resolve identity merges, refund approvals and sensitive stock adjustments with a separate reviewer and recorded rationale. A user working in two capacities selects the active workspace and site explicitly. Recheck permissions on every commit.
- **Emergency access.** Scope a reasoned, patient-specific, time-limited grant to an authorized clinician and permitted emergency actions. Require step-up where it can be completed safely. Apply the facility's continuity procedure if authentication is unavailable. Record the actor, patient, reason, grant expiry and actions, notify privacy review, and expire the grant on schedule. Normal privileges continue to govern chart signatures, exports and administrative changes.
- **Facility operations.** Use managed identity and restricted deployment tooling for user provisioning, role grants, catalogs, connector credentials, policy and audit review. Assign named owners for privacy, clinical safety, finance and integration incidents. Access to an operating workspace grants only its configured capabilities.
- **Patient and proxy.** Invite or request a verified linkage and bind it to the correct patient identity through identity proofing. Grant a named proxy a scoped, time-bounded relationship. Apply policy at category and record level for minors, sensitive records and revocation. Check grants on every access and cached retrieval. Keep consent, access delegation, messaging preferences and lawful processing purpose as separate records.

## End-to-end care workflows

### Outpatient appointment and walk-in

1. The patient books a service, facility and time, or reception checks capacity for a walk-in. Reserve a slot with a short expiry during booking. Commit the slot and appointment together. Offer assisted booking, accessible status and a booking reference.
2. Reception searches the patient index before creating a patient. Show possible duplicates with minimum identifying data. Confirm two facility-approved identifiers such as name and date of birth or medical record number (MRN). Give the patient the correct facility identifier and print a wristband or label where required. Start a separate identity review if matching is uncertain.
3. Check-in atomically opens or reuses one encounter and issues a ticket in the appropriate queue. The nurse calls the ticket, confirms identity, records observations and triage, and routes to a doctor. Priorities are protocol-controlled and a manual change requires a reason. Clinical screens show wait time, location and status.
4. The doctor opens the encounter from their worklist, reviews relevant history and signs new findings and orders. A test may create a specimen or scheduling task. A prescription enters pharmacist review. A referral is tracked to acceptance. The encounter can end while assigned follow-up work remains open.
5. The pharmacist verifies and dispenses authorized items. Reception can issue or settle the invoice and print or share a receipt. The patient sees their next visit, released summary, applicable pickup status and balance. Administrative closure and clinical completion have separate timestamps.

### Emergency arrival and unknown identity

1. An authorized nurse or receptionist creates a temporary identity and emergency encounter using the minimum data and a uniquely issued wristband. Start clinical triage immediately. Record arrival time, source and identity confidence. Coverage questions and payment belong to later administrative follow-up.
2. Route based on nurse-assigned acuity and facility escalation rules. Show a prominent temporary identity banner and live location in all linked screens. Handle reassessment, observation, transfer, admission and discharge with timestamps and owner.
3. Reconcile identity when reliable evidence is available. The reviewer compares proposed records, linked encounters, active orders, labels and external identifiers. Preserve original identifiers as aliases, publish the crosswalk and require affected services to acknowledge reconciliation where applicable. Replace physical labels through controlled re-identification and retain provenance. An identity conflict that affects a label, specimen or dose stops the affected action and alerts its owner.

### Admission, ward care and discharge

The current Inpatient and Tasks build implements the requested ward, bed reservation, bedside arrival, accepted transfer and shift handoff, task ownership, signed discharge and bed turnover. The broader design describes structured medication rounds and site-specific escalation. [Current inpatient workflow](application-flow.md#inpatient-journey).

1. A doctor signs admission and level-of-care request. The bed coordinator reserves a compatible available bed for the patient. The receiving nurse validates the patient and accepts. Admission or transfer records prior and new locations, responsible team, effective time and acceptance.
2. Ward nurses open an assignment view and a patient-specific task list. Record assessments, vitals, input and output, samples and handover. The signed medication order feeds pharmacy verification or a policy-authorized emergency pathway. eMAR schedules and bedside checks use current order versions.
3. For shift or location changes, the sender signs a handoff with current condition, pending orders and results, time-sensitive tasks, medication risks and next actions. The receiver accepts explicitly. Unaccepted tasks remain with the current owner and escalate by policy. On transfer, update bed occupancy atomically and send the vacated bed to cleaning.
4. The doctor reconciles pre-admission, inpatient and discharge medicines, signs the discharge summary, documents follow-up owners and sends any authorized supplies to pharmacy. Nursing confirms education, transport, devices and belongings and records departure. Release the bed on departure, mark it Cleaning, and let the bed coordinator return it to Available after confirmation. Share the released summary and follow-up plan with the authorized portal user.

### Orders, diagnostic results and referrals

The [current Diagnostics build](application-flow.md#screen-and-action-map) implements the facility worklists, manual collection and performance, released report versions and in-app clinician review. The design below also describes external interfaces, escalation and patient release for later increments.

1. Use a site-approved catalog for medication, lab, imaging, procedure and referral requests. Sign the order against encounter and current patient context. Track its fulfillment as separate tasks with destination, owner, priority and due time. Require specialty fields such as specimen type or imaging safety checklist only when appropriate to the selected service.
2. For nurse-collected specimens, confirm two identifiers and link the order and label at collection. Capture collector, time, type, collection site where needed and handoff. The lab confirms receipt or rejects with a structured reason. Recollection opens a linked task. Imaging staff schedule and execute imaging in their system and return a report with study reference.
3. Match incoming reports by source patient identifier, order/accession and expected facility. Route unmatched, conflicting and unmapped messages to an authorized reconciliation worklist. Show exact source units, reference interval, interpretation, preliminary/final/corrected status, clinically relevant time and verified author. Compare trends only across compatible units, methods and reference context.
4. Assign the ordering clinician and a coverage pool. Separate technical receipt, clinical acknowledgment, plan/action, patient communication and closure. A critical flag routes immediately per hospital policy, with a due timer, a backup owner and out-of-band procedure. An amended result creates a new version, flags the previous version as superseded, reopens review and reconciles portal release. Show today's and overdue work in the results inbox.
5. Referrals track recipient, reason, urgency, minimum approved documentation, acceptance, scheduled date and returned report. The owner follows up on a rejection, missed appointment or missing response. Mark actions complete with actual outcomes.

### Medication prescribing, dispensing and administration

1. Record medication concept, coded product where relevant, form, strength, structured dose and unit, route, frequency or schedule, duration, indication and quantity where relevant. Review reconciled medicines, allergies and relevant clinical context. Use a maintained, licensed clinical rules source and site-reviewed order sets. Record review and any policy-permitted override with a reason. Preserve previous signed orders when an order is changed, held or stopped.
2. Pharmacy reviews the current version and patient identifiers. Request clarification with a question and owner, hold the affected line, and verify again after the signed amendment. Support policy-authorized, documented substitutions and patient counseling. Allocate eligible stock using first-expiring-first-out with units, location and lot constraints.
3. Scan and validate product/lot at pick and handover. Check current verification, remaining quantity, eligibility, recall, expiry and recipient identity at handover. In one transaction finalize the dispense and lot debit. A partial fill leaves an outstanding balance linked to the order. A failed print is retryable from the committed record. A reversal or eligible return creates an explicit compensating record with stock disposition and financial credit if applicable.
4. At administration scan the wristband and product, display the actual ordered medication, dose, route, time and current status, and validate against the scheduled occurrence and active order. Capture given, held, refused, omitted or emergency protocol outcome with actual time and actor. Record a second check when required. Rejected scans block routine recording. An authorized exception records the identity checks, reason, specific policy path and any follow-up. Flag a stopped or revised order at commit and refresh the eMAR.
5. Track supply and clinical administration independently, including ward stock. Preserve a trace from product/lot to dispense or ward issue and bedside consumption when captured. Quarantine affected lot balances on recall, prevent further allocation and create authorized follow-up tasks for affected handovers. Publish stock, reservation, expiry and investigation counts without exposing patient lists outside the recall entitlement. [GS1 DataMatrix guidance](https://support.gs1.org/support/solutions/articles/43000734222/)

### Charges, coverage and payment

The current implementation provides a [Billing and Cashier workspace](application-flow.md#screen-and-action-map) with effective-dated self-pay rates, invoices, manual receipts, independent credit decisions, and cash shift close-out. The detailed design below also covers the planned provider, claims and refund workflows.

Capture coverage verification with source, result, time and expiry. Publish an estimate with assumptions and expiry. Create charge candidates from accepted services, supplies and dispenses, apply a versioned price list and coverage rules, and post invoice lines with money in minor units, currency and payer allocation. Show patient and insurer balances separately. Prepayments and invoices reconcile through explicit allocations.

Use an external payment service for hosted online checkout. Validate provider callback identity and deduplicate on provider transaction ID, payment intent and settlement reference. Show Pending if acknowledgment is uncertain and query provider status before offering a second attempt. Keep cash drawer, receipts, adjustments, credit notes, refunds and reconciliations in an append-only ledger. A refund tracks its approval, provider status and compensation. An entitlement can submit claims if a contracted payer interface is enabled. Review rejections, correct with an auditable resubmission, and apply remittance to the invoice. Finance controls support clinical continuity, including emergency care and discharge readiness.

### Patient communication and release

Use a release decision tied to each chart artifact version. Evaluate patient/proxy scope, facility and jurisdiction rules, sensitive categories, and any permitted release hold or override. Separate release eligibility and follow-up obligation. Give the patient a plain-language status, visit or result date, instructions from the care team, and a contact path. Record consent forms, secure threads, the active patient context and notification preferences. Use generic external notifications with a link to sign in. Give incoming messages and refill requests an owner, queue, expected response time and escalation. Display a facility-configured emergency contact route in portal help and message compose.

## State and ownership

These application states are the basis for command validation. Adapters translate to the status codes of each connected system and preserve source states for reconciliation.

| Record | State transitions and constraints | Owner |
| --- | --- | --- |
| Appointment / slot | Held with expiry → Booked → Checked in → Fulfilled. Cancelled, no-show and rescheduled retain history and free capacity per policy. Compare slot version on commit. | Scheduling |
| Encounter | Open → In progress → Clinically complete → Closed. Cancel or enter in error with review. Admission, queue tickets and financial settlement progress independently. | Clinical |
| Queue ticket | Waiting → Called → In service → Completed or Routed. Skipped or cancelled tickets retain reasons. Place the next service ticket in the same transaction as routing. | Patient flow |
| Bed / admission | Available → Reserved → Occupied → Cleaning → Available. Maintenance blocks allocation. Admission proceeds Requested → Accepted → Admitted → Departed or Transferred. Protect a single active bed occupancy per encounter and bed. | Inpatient |
| Clinical note / order | Draft → Signed → Amended, superseded, stopped or entered in error as appropriate. Keep signer, version and reason. Distinguish a request's clinical status from fulfillment status. | Clinical |
| Specimen / diagnostic result | Collect → Handoff → Accepted or rejected, with recollect task as needed. Report version is Preliminary, Final, Corrected or entered in error. A separate owner-tracked review task runs Unread → Acknowledged → Actioned → Closed. | Diagnostics / reviewing clinician |
| Prescription fulfillment | Pending review → Verified → Prepared → Partially dispensed or Dispensed. Clarification, hold, rejection or cancellation interrupt fulfillment. Verify again after amendment. | Pharmacy |
| eMAR occurrence | Scheduled → Given, Refused, Held, Omitted or Not applicable with actual performer and time where relevant. Mark due/overdue by schedule and record corrections as compensating entries. | Nursing |
| Stock lot / movement | Available, reserved, quarantined, recalled, expired or disposed by location and quantity. Committed receipts, transfers, adjustments and dispenses use ledger entries. Transfer in transit and receipt are separate custody steps. | Pharmacy inventory |
| Invoice / payment / claim | Draft → Issued → Part paid → Paid, with approved credits/voids as ledger records. Payment initiated → Pending → Succeeded, failed or reversed. Claim ready → Submitted → Accepted, rejected, resubmitted or settled. | Billing |
| Referral / handoff | Requested → Assigned → Accepted → In progress → Completed, with Declined or Escalated exceptions and preserved ownership history. | Sending and receiving teams |
| Release / proxy | Assess → Release, defer with review, supersede or revoke as policy allows. Proxy request → Verified grant → Active → Expired or revoked. Keep independent source and release versions. | Privacy and clinical policy |

## Information architecture and interaction design

### Staff workspaces

Use a navy-teal sidebar for role-specific modules, a quiet top band for facility, worklist date, patient search and inbox, and a light canvas for the working screen. Teal marks the primary action, amber marks work needing review, red is reserved for critical or blocking conditions, and neutral grey handles routine information. Pair every color with a label and where useful an icon. On chart screens, keep the patient name, two identifiers, active encounter, assigned location and key safety flags visible above the content. Show sensitive data and controls by role. Move the identifier banner into dialogs for signing, dispensing, transfer and administration.

| Operator | First screen | Main workspace pattern |
| --- | --- | --- |
| Receptionist | Front desk | Time, patient, service and status in an arrivals table. Put patient search, booking and check-in within one action of today's list. Show privacy-safe tickets and a reconciliation/finance path alongside scheduling. |
| Nurse | Nursing station | Assigned tasks and priority queues, followed by ward and eMAR. Use text-labeled bed states and a drawer or detail page for patient-specific tasks. Put scan match and exceptions together at point of care. |
| Doctor | Clinical worklist | Prioritized patient list and a separate outstanding-results count. Chart has a stable identity header, summary, timeline and focused panels for encounter, orders, medication and results. Keep sign/compare steps visible at the end of editing. |
| Pharmacist | Prescription queue | Filter by service, priority and fulfillment state. Keep the signed prescription and safety context alongside verification, product/lot picking and counseling. Use separate stock ledger views. |
| Patient | Portal home | A next-visit card, tasks requiring attention and recent releases. Move the most frequent routes into a short navigation bar. Profile, settings and proxy context stay easy to reach. |

### Visual system

- **Base tokens.** System sans typography with 14 px staff body text, 15–16 px portal body text, 12–13 px supporting metadata and tabular time/quantity values. Use a 4 px spacing base with 8, 12, 16, 24 and 32 px group spacing. Example light palette uses ink `#152b33`, canvas `#f4f7f7`, white surfaces, deep teal navigation `#153237` and action teal `#00695d`. Verify contrast for each actual foreground/background pair in both appearances.
- **Queues and records.** Use dense, labeled tables for scanning and predictable row actions. Put priority, state, owner, wait and next action in the reading order. Pin identity and main action where screen space allows. Use timelines when sequence matters. For vital trends, group by observation type and show timestamps, units and source context alongside the values.
- **Forms and dialogs.** Group related fields, keep labels persistent and expose units and requirements inline. Preserve unsaved work on recoverable validation errors. On destructive or signed actions, show the patient context, changed fields and consequences with an explicit confirmation. For a failed request show whether the commit is known, pending or safe to retry.
- **Patient-facing content.** Use full-width actions on narrow screens, plain-language dates and statuses, text alternatives for documents and a contact route. Show the active patient or dependent and access scope. Ensure the portal can load with constrained bandwidth and supports assisted routes for verification, scheduling and accessibility.
- **Responsive and accessible.** Target WCAG 2.2 AA. Keep keyboard focus visible, provide screen reader status updates, error summaries and programmatic labels, and preserve reflow at 320 CSS px. Allow horizontal scroll inside essential data grids with accessible labels and alternatives. Validate keyboard, touch, 200% zoom, 400% reflow, assistive technology, reduced motion and contrast in both appearances. Use touch-sized controls at the bedside and on the portal. [WCAG 2.2](https://www.w3.org/TR/WCAG22/)
- **Shared degraded states.** Provide screens for expired sessions, empty results, denied access, unknown commit outcome, read-only downtime and competing edits. Show data freshness and source for delayed external status. Require a new identity check on stale-dose, stale-order or changed-patient context. Maintain a written fallback for scanner and printer failure. Use public queue displays with ticket numbers and destinations only.

## Architecture

Start with one modular application for the transactional core, separate staff and patient web entry points, and workers for authorized integration and notification delivery. Use a managed relational database such as PostgreSQL for transactional records and an encrypted object store for documents, scanned attachments and immutable archive exports. Keep reference catalogs, workflow rules and facility settings versioned. Add physical service boundaries when scale, integration isolation or independently operated teams justify them.

```mermaid
flowchart LR
    Staff["Staff workspaces"] --> API["1Dose application API"]
    Portal["Patient portal"] --> API
    API --> Auth["Unique identity, policy and audit"]
    API --> Core["Patients, scheduling, care, pharmacy and billing"]
    Core --> DB[("Relational records and outbox")]
    Auth --> DB
    Core --> Files[("Encrypted document storage")]
    DB --> Workers["Integration and notification workers"]
    Workers <--> Lab["LIS and RIS/PACS"]
    Workers <--> Payers["Payment, payer and accounting"]
    Workers --> Messages["SMS/email gateway"]
    Workers --> Ops["De-identified operational measures"]
```

### Core data and relationships

| Domain | Main entities and relationships | Integrity boundary |
| --- | --- | --- |
| Organization and security | Tenant → Facility → Location/Unit/Bed. Account → role grant and scope. Patient account → person link / proxy grant. Care team assignment, consent and security event. | Immutable internal IDs, tenant-qualified joins, effective dates on role grants and assignments, periodic review and immediate revocation. |
| Patient identity | Person/patient → identifiers, demographics history, related people, contacts, identity review and alias crosswalk. A patient may have many appointments and encounters. | Unique identifier by assigning authority and tenant. Maintain searchable aliases. Limit list/search data. Approve merges and enable auditable unmerge/reconciliation. |
| Scheduling and flow | Service, clinician/resource schedule → Slot → Appointment. Encounter → service queue tickets. Admission → bed assignment/location intervals. | One active allocation per capacity unit and compatible slot, one intake encounter per valid check-in, one open same-service ticket per encounter by policy, one active occupancy per bed and per admission. |
| Care | Encounter → NoteVersion, Observation, Condition, Allergy, Procedure, Task, CareTeam and discharge summary. Service order → fulfillment task → specimen/report/observation. Referral → acceptance and outcome. | Author, effective time, entry time, version, source and reason retained. Signed versions remain readable. Critical result queue persists separately from report status. |
| Medicines | Medication concept/product → PrescriptionVersion and pharmacy verification. Prescription → dispense and lot allocations. Active order → dose occurrence → administration events. | Dispense quantity bounded by authorized remainder. Medication order version checked on verify/pick/handover/administration. Stock ledger never permits eligible balance below zero. One current outcome per scheduled dose occurrence with versioned corrections. |
| Stock and finance | Store + product + lot → inventory movements and reservation. Charge → invoice line and invoice → allocations, payments, credits and claims. | Ledgers store typed transaction and source IDs, currencies, quantities and units. Reservation expiry and quarantine recheck at commitment. Deduplicate charges by business source key. |
| Portal and integration | ReleaseDecision refers to artifact version and record category. Secure conversation → messages and assigned task. Connector message/inbox, outbox and attempt → external IDs and reconciliation. | Authorize each version and file retrieval. Correlate outgoing, incoming and compensating events. Retain source, validation failures, retries and reviewer decisions. |

Store canonical timestamps in UTC with facility time zone and original offset when relevant. Distinguish measured, collected, entered, verified and updated times. Store date-only facts such as birth dates without timezone conversion. Use local display time and an explicit timezone when crossing facilities. Represent clinical quantities as decimal values with coded units and preserve supplied text for source review. Keep identifiers opaque in URLs and logs. Version payer, clinical, release and terminology rules for reproducibility.

### Commands, consistency and failure handling

- **Control writes.** Validate payload, role, tenant, patient, current state and version inside the command transaction. Use optimistic version checks for clinical edits. Serialize exclusive resources at commit through row locks and constraints or equivalent transactions. A conflict returns the latest state with a safe next action.
- **Make retries safe.** Accept command IDs scoped to tenant, operation and caller. Persist the payload fingerprint and authoritative outcome with the business transaction. Reject a reused ID with a different payload. Return the previous outcome on an identical retry. Where a device loses acknowledgment, query by command ID before offering another action.
- **Record and deliver.** Commit the domain change, audit intent and outbox event in one transaction. Deliver at least once. Each consumer uses an inbox receipt keyed by event and source, and processes messages in entity-version order or reconciles gaps. Distinguish transport acceptance from business acceptance. Retry transient failures with backoff, route exhausted or invalid messages to a worklist, and alert on age and backlog. Replay from the recorded source with the same identity.
- **Example command boundaries.** Check-in commits encounter and queue ticket together. Bed transfer ends the prior assignment and begins the accepted assignment in one transaction. A dispense commits the medication fulfillment and lot debit together. Reception sees the invoice update from a separate, deduplicated charge event. Reconcile expected charges, payments and stock movements against their originating events.
- **Version results.** Store source system, order identifier, accession, report ID and version. Accept a repeated version idempotently, flag conflicting payloads and handle late versions as historical. Apply a newer correction to the review and release queues in the same logical workflow. Create a due task for missing expected results after the agreed service window.
- **Keep read models current.** Use push events or polling for worklists and invalidate counts after writes. Detect missed updates via cursor and reload from authoritative state. Display freshness and last refresh. Always re-evaluate live order and lot state on signing, verification, dispense and administration regardless of cached data on screen.

Representative API commands include `POST /appointments/{id}/check-in`, `POST /encounters/{id}/orders/{id}/sign`, `POST /results/{id}/versions/{version}/review`, `POST /prescriptions/{id}/dispenses`, `POST /dose-occurrences/{id}/outcomes`, `POST /admissions/{id}/transfers` and `POST /invoices/{id}/payment-intents`. Use typed problem details for validation, scope, version conflict and transient dependency failure. Return a correlation ID that support can trace without exposing record contents.

### Integration contracts

| Interface | Design |
| --- | --- |
| Clinical interoperability | Use a published HL7 FHIR R4 profile set where partners support R4. Map Patient, RelatedPerson, PractitionerRole, Location, Schedule/Slot, Appointment, Encounter, Observation, Condition, AllergyIntolerance, ServiceRequest, Specimen, DiagnosticReport, MedicationRequest, MedicationDispense, MedicationAdministration, Task, DocumentReference, Consent, Provenance and AuditEvent where applicable. Publish the CapabilityStatement, profiles, search support, terminology versions and error contracts. Use SMART App Launch where required for authorized embedded tools. [FHIR workflow](https://hl7.org/fhir/R4/workflow.html), [FHIR REST](https://hl7.org/fhir/R4/http.html), [SMART App Launch](https://hl7.org/fhir/smart-app-launch/) |
| LIS and imaging | Contract ADT/order/result message profiles or FHIR equivalents with each partner. Validate patient, encounter, ordering ID, specimen/accession, code systems, status, version and timestamps. Use report links with purpose-based access to RIS/PACS and DICOMweb where supported. The receiving system acknowledges data and business outcome. [DICOM PS3.18](https://dicom.nema.org/medical/dicom/current/output/html/part18.html) |
| Terminology | Use site-approved, versioned mappings for diagnoses, observations, lab codes, units and formulary products. Select ICD edition and extensions per jurisdiction, LOINC for appropriate observations, and UCUM units in exchanged quantities. Track unmapped local codes for review and preserve originals. [LOINC guide](https://loinc.org/kb/users-guide/introduction) |
| Identity and notification | Federate staff authentication with the hospital identity provider and maintain separate patient identities. Store per-channel consent and generic notification templates in supported languages. Verify connector authenticity and log delivery statuses with minimal metadata. [NIST Authentication and Authenticator Management](https://csrc.nist.gov/pubs/sp/800/63/B/4/final) |
| Finance and devices | Map billing codes, payer rules and currency by contract. Settle through payment, payer and ledger references. Validate barcode, wristband and printer behavior at each site, with observed failure drills and a documented fallback. |

## Security, continuity and operating targets

- **Privacy and security.** Encrypt network connections and storage with managed keys. Use staff single sign-on and phishing-resistant MFA, short sessions and a shared-workstation lock. Require patient step-up on sensitive changes and carefully verify account recovery. Protect service identities with short-lived credentials and scoped access. Use server-side authorization, tenant-scoped queries, rate limits, request validation and security testing. Keep health data out of telemetry, error pages and third-party analytics by default. Use private object access with short-lived authorized file delivery, malware checks and versioned audit evidence for download and export. [FHIR security and privacy](https://hl7.org/fhir/R4/security.html)
- **Audit and record integrity.** Log actor, acting role, facility, patient reference, resource/action, version, purpose, timestamp, request ID and outcome for chart reads, searches where required, signing, exports, consent changes, access exceptions and administrative changes. Separate clinical provenance from access audit. Export to an access-controlled, tamper-evident retention store. Monitor break-glass use, unusual access and privilege changes. Restrict cross-tenant and bulk export access. Apply the site-approved retention and legal hold policy to replicated and backup data.
- **Downtime.** Show a clear read-only indicator and last validated snapshot time on designated, managed stations if the site deploys a read-only backup. Activate facility-approved paper forms, identity and label process, and an independent contact tree. Record original event time and author on recovery. Reconcile by unique downtime item, patient and encounter, checking pre-existing orders and duplicate administrations before closing the recovery queue. Re-establish source interfaces and compare counts and versions. [SAFER Contingency Planning](https://healthit.gov/resources/2025-safer-guide-contingency-planning/)
- **Pilot service targets.** Propose 99.9% monthly core availability, p95 under 2 seconds for patient lookup, queue transitions and chart opening on the pilot network, and queue refresh under 5 seconds p95. Propose core recovery point objective of 5 minutes and recovery time objective of 60 minutes, with a separate clinical downtime plan and partner-specific recovery targets. Test on measured concurrent workloads, scan devices and realistic data volume before setting commitments.
- **Clinical operations.** Observe unacknowledged critical results, unlabeled or rejected specimens, queue age, eMAR omissions, encounter-to-invoice discrepancies, retained payment callbacks, stock variance, recall exposure and connector backlog. Route exceptions to a responsible team with escalation. Limit reporting rows and exports by entitlement. Publish aggregated operational indicators with clear definitions, period, time zone and freshness.
- **Reliability and migration.** Restore encrypted backups into an isolated environment on a regular schedule. Test failover, credential rotation and recovery from a bad deployment. Rehearse legacy migration with identity crosswalk, signed-document provenance, counts and sampling. Use synthetic data in development. Protect launch with backward-compatible schema changes, signed configuration versions, feature flags per facility and rollback procedures that preserve committed records.

## Delivery and acceptance

| Implementation stage | Complete when |
| --- | --- |
| Foundation and outpatient pilot | Facility/IAM and patient identity are validated. Reception, nursing and doctor can complete booking and walk-in flows. Pharmacy can safely verify and hand over prescriptions. Billing and portal can show consistent status. Scope pilot services to live dependencies that have passed testing. |
| Inpatient and urgent care | Emergency temporary identity, admission, transfer, ward tasks, eMAR, handoff, discharge and downtime reconciliation pass realistic shift, device failure and user-role simulations. |
| Integrated operations | LIS/RIS and payer interfaces pass version, retry, failover and reconciliation tests. Lot recall, stock counts, remittance, portal release and proxy revocation have end-to-end evidence. |
| Facility expansion | Validate site policies, catalog and schedule variants, localization and usable performance on each facility's devices and network. Require role-specific training and owner sign-off on operational exceptions. |

Acceptance should include these observable outcomes.

| Scenario | Required evidence |
| --- | --- |
| Two concurrent bookings or check-ins | One appointment per exclusive slot and one encounter/ticket for a replayed check-in. UI shows the authoritative status after retry. |
| Similar patient names and identity unknown | Search surfaces possible matches and the correct two identifiers. Emergency care starts on a temporary MRN. A reviewed merge retains aliases, orders, audit and specimen traceability. |
| Critical or corrected result after discharge | Owner and coverage route persist. Escalation occurs for an unacknowledged critical report. A correction reopens the clinical task and updates the released view under policy. |
| Pharmacy clarification, partial fill and printed-label failure | Revised order needs verification. Committed dispense and stock movement occur once. Remaining quantity remains available and reprinting uses the committed record. |
| Bed transfer and dose given during a connection loss | One current bed assignment, pending handoff visible, correct scheduled dose state on return and no second dose due to an uncertain acknowledgment. Downtime reconciliation retains original time and signer. |
| Recalled lot or stale medication order | Allocation, dispense and routine administration stop on current-state conflict. A recall links active stock and affected past movements. |
| Payer decline, duplicate callback or refund | Balance, settlement, receipt and credits agree with cleared transactions. Duplicate messages are idempotent and adjustment approval is independent. |
| Privacy boundary and account revocation | Test cross-patient, proxy, facility and tenant access including searches, URLs, files, exports and push updates. Expired and revoked grants terminate access. Audit shows approved unusual access and review. |
| Accessibility and downtime drill | Operators complete tasks via keyboard and assistive technology. Staff can pause, recover and reconcile paper work after a simulated outage. Patient portal remains usable on a narrow phone and constrained link. |

## Screen inventory

Each entry below is a distinct prototype layout, workspace, decision or recovery state. Staff chart views retain their authorized patient context. The shared views illustrate facility-wide identity, communication and failure handling. Fine-grained clinical templates and catalogs vary by facility, specialty and policy.

### Receptionist (35)

| Screen | ID | Layout | Main content and action |
| --- | --- | --- | --- |
| Front desk | `r-desk` | Worklist | Today’s arrivals · Register patient |
| Patient directory | `r-search` | Worklist | Matches · Register patient |
| Register patient | `r-register` | Form | Patient identity · Review possible matches |
| Patient administration | `r-profile` | Record | Identity and contacts · Start check-in |
| Edit demographics | `r-edit` | Form | Contact and preferences · Save correction |
| Possible duplicate | `r-match` | Comparison | A possible match needs review · Open verified record |
| Identity reconciliation | `r-identity` | Form | Review evidence · Record decision |
| Approve identity reconciliation | `r-identity-approve` | Form | Identity decision · Record identity approval |
| Emergency intake | `r-emergency` | Form | Arrival · Issue wristband and open visit |
| Appointments | `r-calendar` | Calendar | Friday, 4 December · Main campus · New appointment |
| Book appointment | `r-book` | Form | Service and time · Confirm booking |
| Appointment details | `r-appt` | Record | Booking · Check in |
| Change appointment | `r-reschedule` | Form | Change request · Confirm change |
| Clinic availability | `r-availability` | Form | Slot rules · Save availability |
| Check in patient | `r-checkin` | Form | Arrival · Check in and issue ticket |
| Service queues | `r-queue` | Worklist | Active tickets · Check in patient |
| Route queue ticket | `r-route` | Form | Routing action · Update ticket |
| Admission requests | `r-admit` | Worklist | Signed requests and ward placement |
| Reserve bed | `r-admission` | Form | Available beds in the requested ward |
| Consent and documents | `r-docs` | Form | Document record · Record document |
| Portal invitation | `r-invite` | Form | Verify delivery · Issue invitation |
| Coverage and eligibility | `r-coverage` | Form | Coverage check · Record verification |
| Visit estimate | `r-estimate` | Record | Estimated services · Open billing |
| Invoices | `r-bills` | Worklist | Account balances · Open patient account |
| Invoice INV-1842 | `r-invoice` | Record | Posted charges · Collect payment |
| Collect payment | `r-payment` | Form | Payment details · Record payment |
| Payment receipt | `r-receipt` | Receipt | Allocation · Preview reprint |
| Administrative checkout | `r-checkout` | Form | Visit checkout · Complete administrative checkout |
| Request refund or credit | `r-adjust` | Form | Adjustment request · Submit for review |
| Review financial adjustment | `r-approval` | Form | Approval · Record decision |
| Claims worklist | `r-claims` | Worklist | Claims |
| Claim CLM-4904 | `r-claim` | Form | Payer response and correction · Submit corrected claim |
| Cash session close | `r-closeout` | Form | End-of-shift count · Submit reconciliation |
| Daily operations | `r-ops` | Worklist | Exception worklist and support entry |
| Report a problem | `r-tech-report` | Form | Area, impact and safe technical details |

### Billing officer (8)

| Screen | ID | Layout | Main content and action |
| --- | --- | --- | --- |
| Invoice list | `b-home` | Worklist | Status and balance · Find a visit |
| Find a checked-in visit | `b-visits` | Worklist | Patient identity and visit · Open or create invoice |
| Invoice detail | `b-invoice` | Record | Charges and patient balance · Record payment or request credit |
| Record a payment | `b-payment` | Form | Cash or manual M-Pesa · Record amount |
| Cash receipt | `b-receipt` | Receipt | Recorded payment · Print |
| Request an invoice credit | `b-credit` | Form | Unpaid balance · Submit for administrator review |
| Reconcile a cash shift | `b-shift` | Form | Expected and counted cash · Close shift |
| Self-pay service prices | `b-prices` | Worklist | Current and scheduled rates |

### Lab technologist (7)

| Screen | ID | Layout | Main content and action |
| --- | --- | --- | --- |
| Laboratory worklist | `lab-home` | Worklist | Signed orders · Patient and priority filters |
| Specimens and results | `lab-order` | Record | Custody, replacement chain and result versions |
| Receive specimen | `lab-receive` | Form | Match the specimen label · Record receipt |
| Reject specimen | `lab-reject` | Form | Match the label · Enter rejection reason |
| Enter result | `lab-result-draft` | Form | Analyte, value, unit and flag · Save draft |
| Verify result | `lab-review` | Record | Review exact draft and author · Release |
| Amend verified result | `lab-amend` | Form | Enter correction reason · Save new draft |

### Radiology (7)

| Screen | ID | Layout | Main content and action |
| --- | --- | --- | --- |
| Radiology worklist | `rad-home` | Worklist | Signed orders · Patient and status filters |
| Imaging study and reports | `rad-study` | Record | Accession, schedule, performance and report history |
| Schedule study | `rad-schedule` | Form | Accession, modality and facility-time schedule |
| Record study performance | `rad-perform` | Form | Verify patient and accession · Record study reference |
| Draft imaging report | `rad-draft` | Form | Findings, impression and critical flag |
| Sign imaging report | `rad-sign` | Record | Review exact draft · Sign and release |
| Create imaging addendum | `rad-addendum` | Form | Enter addendum reason · Save new draft |

### Nurse (32)

| Screen | ID | Layout | Main content and action |
| --- | --- | --- | --- |
| Nursing station | `n-home` | Worklist | My next actions · Open triage |
| Triage queue | `n-triage` | Worklist | Waiting and in assessment · Emergency board |
| Triage assessment | `n-assess` | Form | Identity and reason for visit · Complete triage and route |
| Emergency board | `n-ed` | Worklist | Active emergency visits · Open emergency arrival |
| Urgent temporary registration | `n-temp` | Form | Minimum arrival identifiers · Open emergency encounter |
| Emergency reassessment | `n-ed-assess` | Form | Reassessment · Record reassessment |
| Ward board | `n-ward` | Bed board | Occupied, reserved, cleaning and available beds |
| Mark bed ready | `n-bed` | Record | Confirm cleaning and return bed to availability |
| Accept arrival | `n-transfer` | Form | Verify patient and confirm the reserved bed |
| Propose transfer | `n-transfer-offer` | Form | Reserve destination and name receiving nurse |
| Accept transfer | `n-transfer-decision` | Form | Verify patient and move occupancy |
| Ward and custody | `n-patient` | Record | Current bed, nurse, admission and custody actions |
| Record observations | `n-vitals` | Form | Bedside observations · Save observations |
| Observation history | `n-vital-trend` | Record | Recorded observations · Record observations |
| Admission care tasks | `n-tasks` | Worklist | Owner, deadline, priority and state |
| New care task | `n-task-new` | Form | Record task, owner and optional due time |
| Care task details | `n-task-detail` | Record | Status actions and ownership history |
| Nursing note and care plan | `n-note` | Form | Assessment and care · Sign nursing note |
| Specimens on a signed lab order | `n-specimens` | Worklist | Custody within the clinical chart |
| Collect specimen | `n-collect` | Form | Confirm two identifiers and label · Record collection |
| Specimen custody | `n-specimen-handoff` | Record | Collection, label and pending lab receipt |
| Recollect specimen | `n-recollect` | Form | Confirm identifiers and link the replacement label |
| Medication administration record | `n-emar` | Medication grid | Dose schedule · Scan next due dose |
| Bedside administration | `n-admin` | Scan and verify | Document outcome · Record given |
| Medication exception | `n-dose-exception` | Form | Exception details · Record exception and notify |
| Handoffs | `n-handoffs` | Worklist | Incoming and outgoing transfer and shift handoff requests |
| Send shift handoff | `n-handoff` | Form | Named nurse, situation and next actions |
| Accept shift handoff | `n-handoff-accept` | Form | Verify identifiers and accept nursing custody |
| Claim nursing custody | `n-custody-claim` | Form | Recover unassigned or unavailable ownership |
| Confirm departure | `n-discharge` | Form | Verify identifiers and record actual departure |
| Procedure preparation | `n-procedure` | Form | Pre-procedure verification · Record preparation |
| Downtime reconciliation | `n-reconcile` | Form | Recovery entry · Submit reconciled entry |

### Doctor (33)

| Screen | ID | Layout | Main content and action |
| --- | --- | --- | --- |
| Clinical worklist | `d-home` | Worklist | Consult queue · Find patient |
| Find patient chart | `d-search` | Worklist | Authorized patients |
| Chart overview | `d-chart` | Record | Clinical summary · Continue encounter |
| History and timeline | `d-history` | Record | Record · Open documents |
| Outpatient encounter | `d-encounter` | Form | Assessment · Review and sign note |
| Allergies and intolerance | `d-allergies` | Form | Review allergy entry · Save allergy review |
| Problem list | `d-problems` | Form | Problem entry · Save problem |
| Orders and fulfillment | `d-orders` | Worklist | Requests for this encounter · Order lab test |
| Order laboratory test | `d-lab` | Form | Test selection · Review lab order |
| Order imaging study | `d-imaging` | Form | Study request · Review imaging order |
| Prescribe medication | `d-rx` | Form | Medication and directions · Review prescription |
| Review and sign orders | `d-sign-orders` | Form | Signing review · Sign and send order |
| Results inbox | `d-result-inbox` | Worklist | Results requiring action |
| Patient results | `d-patient-results` | Worklist | Diagnostic reports |
| Imaging report | `d-imaging-report` | Record | Report · Open sample study viewer |
| Review diagnostic result | `d-result` | Record | Report observations · Acknowledge and plan |
| Acknowledge diagnostic result | `d-followup` | Form | Reviewed version · Optional follow-up plan |
| Close result follow-up | `d-followup-close` | Form | Completed actions · Close follow-up task |
| Medication list | `d-meds` | Worklist | Medication records · New prescription |
| Respond to pharmacist | `d-clarify` | Form | Prescriber response · Review amendment |
| Admissions | `d-ward` | Worklist | Ward stays, placement and discharge entry |
| Request admission | `d-admit` | Form | Admission order · Sign admission request |
| Ward round note | `d-round` | Form | Progress and plan · Sign progress note |
| Medication reconciliation | `d-reconcile` | Comparison | Review pre-admission, current and discharge medications. · Confirm reconciliation |
| Sign discharge plan | `d-discharge` | Form | Summary and follow-up |
| Withdraw discharge plan | `d-discharge-withdraw` | Form | Record reason and preserve original plan |
| Referral and follow-up | `d-referral` | Form | Referral request · Sign and send referral |
| Referral status | `d-referral-status` | Record | Current responsibility · Review referral request |
| Procedure request and record | `d-procedure` | Form | Procedure · Review and sign |
| Review and sign encounter | `d-sign` | Form | Signature review · Sign note |
| Amend signed record | `d-amend` | Form | Amendment · Sign amendment |
| Clinical documents | `d-docs` | Record | Documents · Review signed summary |
| Signed visit summary | `d-document` | Record | Summary · Back to documents |

### Pharmacist (21)

| Screen | ID | Layout | Main content and action |
| --- | --- | --- | --- |
| Prescription queue | `ph-home` | Worklist | Assigned prescriptions · Open stock |
| Verify prescription | `ph-verify` | Form | Signed order · Verify and select stock |
| Request prescription clarification | `ph-clarify` | Form | Question to prescriber · Send and hold line |
| Pick and scan medication | `ph-pick` | Scan and verify | Stock pick · Review dispense |
| Review partial fill | `ph-dispense` | Record | Preparation · Proceed to counseling |
| Counsel and prepare label | `ph-counsel` | Form | Patient directions and counseling · Review handover |
| Confirm medication handover | `ph-handover` | Form | Handover checks · Record handover |
| Dispense history | `ph-history` | Worklist | Dispense events |
| Dispense DSP-4909 | `ph-dispense-detail` | Record | Traceability · Preview label reprint |
| Return or reverse dispense | `ph-return` | Form | Return details · Record return |
| Stock by product and lot | `ph-stock` | Worklist | Lot balances · Receive stock |
| Lot L248 | `ph-lot` | Record | Movement ledger · Move stock |
| Receive pharmacy stock | `ph-receive` | Form | Receipt and lot · Post receipt |
| Transfer pharmacy stock | `ph-move` | Form | Movement · Record transfer |
| Stock count and adjustment | `ph-count` | Form | Counted stock · Submit variance for review |
| Review stock variance | `ph-stock-approval` | Form | Variance decision · Record approval decision |
| Recalls and quarantine | `ph-recall` | Worklist | Open safety alerts |
| Recall response · Lot L240 | `ph-recall-action` | Form | Recall action · Record recall action |
| Formulary and product lookup | `ph-formulary` | Worklist | Products |
| Formulary product detail | `ph-formulary-detail` | Record | Product mapping · View stock |
| Ward supply | `ph-ward` | Worklist | Ward supply requests · Record stock transfer |

### Patient (37)

| Screen | ID | Layout | Main content and action |
| --- | --- | --- | --- |
| Sign in to your portal | `p-login` | Access | Your account · Sign in |
| Link your hospital record | `p-link` | Access | Verify your details · Continue verification |
| Recover portal access | `p-recover` | Access | Recovery · Continue |
| Your care | `p-home` | Portal home | Updates for you · Book a visit |
| Appointments | `p-appointments` | Record | Upcoming · Book an appointment |
| Book an appointment | `p-book` | Form | Find a visit · Review appointment |
| Confirm your appointment | `p-book-review` | Record | Booking summary · Confirm appointment |
| Appointment details | `p-appt` | Record | Before your visit · Complete pre-check-in |
| Change your appointment | `p-change` | Form | Appointment change · Confirm change |
| Pre-check-in | `p-checkin` | Form | Visit details · Send pre-check-in |
| Your place in the queue | `p-queue` | Queue ticket | Main campus · Updated 09:12 · View appointment |
| Visit history | `p-visits` | Record | Completed visits · View recent summary |
| Your visit summary | `p-summary` | Record | Your next steps · Preview summary export |
| Test results | `p-results` | Record | Released results · Message the care team |
| Follow-up lab report | `p-result` | Record | Results · Back to test results |
| Medications | `p-meds` | Record | Current prescriptions · Request a refill |
| Prescription details | `p-med` | Record | Pickup and directions · Ask pharmacy |
| Request a refill | `p-refill` | Form | Refill request · Send refill request |
| Referrals and follow-up | `p-referrals` | Record | Your next step · Contact care team |
| Health records | `p-records` | Record | Available records · Request a copy or correction |
| Messages | `p-messages` | Record | Care team conversations · New message |
| Your follow-up visit | `p-thread` | Record | General medicine care team · Secure conversation · Reply |
| Send a message | `p-compose` | Form | Message · Send message |
| Bills and receipts | `p-bills` | Record | Your statements · View current bill |
| Your visit bill | `p-bill` | Record | Charges · Continue to payment |
| Review payment | `p-pay` | Form | Payment summary · Continue to checkout |
| Payment confirmation pending | `p-pay-pending` | Status | We’re checking your payment · Check payment status |
| Your payment receipt | `p-receipt` | Receipt | RCT-9920 · Online payment · Preview receipt |
| Account and preferences | `p-account` | Record | Manage your portal · Sign out |
| Contact and notifications | `p-notices` | Form | Your preferences · Save preferences |
| Family and proxy access | `p-proxy` | Record | Access relationships · Back to account |
| Leo Patel’s appointments | `p-dependent` | Record | Upcoming · Return to my profile |
| Invite a proxy | `p-proxy-invite` | Form | Grant access · Request proxy invitation |
| Review proxy access | `p-proxy-review` | Form | Current grant · Confirm access decision |
| Access history and requests | `p-access` | Record | Recent activity · Request copy or correction |
| Request records or a correction | `p-privacy` | Form | Request details · Submit request |
| Help and hospital contacts | `p-help` | Record | Hospital support · Back to your care |

### Store officer (6)

| Screen | ID | Layout | Main content and action |
| --- | --- | --- | --- |
| Stock and expiry | `inv-stock` | Worklist | Lot balances, filter and expiry |
| Lot history | `inv-lot` | Record | Physical balance, ledger balance and safety history |
| Purchase orders | `inv-orders` | Worklist | Supplier, order and approval status |
| New purchase order | `inv-draft` | Form | Supplier and item lines |
| Receive goods | `inv-receive` | Form | Lot and quantity against an approved line |
| Request stock change | `inv-request` | Form | Count, source-backed return, reversal or disposal |

### Facility manager (4)

| Screen | ID | Layout | Main content and action |
| --- | --- | --- | --- |
| Stock approvals | `mgr-approve` | Worklist | Independent reviews and posted outcomes |
| Operations report | `mgr-reports` | Worklist | Visit, queue and care activity |
| Inventory report | `mgr-stock` | Worklist | Lot risks, reconciliation and stock movement counts |
| Financial activity | `mgr-finance` | Worklist | Invoices, collected payments and credits by currency |

### Tech Services (4)

| Screen | ID | Layout | Main content and action |
| --- | --- | --- | --- |
| Tech Services | `ts-home` | Worklist | Facility queue and assignment filters |
| My reports | `ts-mine` | Worklist | Reporter’s own tickets and statuses |
| Ticket details | `ts-ticket` | Record | Impact, assignee, updates and history |
| Resolve ticket | `ts-resolve` | Form | Record the fix and verification |

### Shared screens and exceptions (24)

| Screen | ID | Layout | Main content and action |
| --- | --- | --- | --- |
| Technical error | `s-tech-error` | Record | Safe reference, report action and downtime contact |
| Staff sign-in | `s-login` | Access | Single sign-on · Continue with hospital sign-in |
| Verify staff identity | `s-mfa` | Access | Verification · Complete verification |
| Staff access recovery | `s-recover` | Access | Recovery options · Back to sign-in |
| Choose facility and workspace | `s-select` | Access | Active work context · Open workspace |
| Workstation locked | `s-locked` | Access | Protected session · Unlock workstation |
| Patient quick search | `s-search` | Worklist | Results · Review scoped access |
| Staff inbox | `s-inbox` | Worklist | Assigned items · Staff preferences |
| Secure care team thread | `s-thread` | Form | Reply and responsibility · Send and update task |
| Staff preferences | `s-preferences` | Form | Workspace settings · Save preferences |
| Emergency chart access | `s-emergency` | Form | Purpose and scope · Request temporary access |
| Emergency encounter access | `s-emergency-record` | Record | Emergency encounter · End temporary access |
| Access restricted | `s-denied` | Status | Your current workspace cannot open this record · Choose workspace |
| Read-only downtime | `s-downtime` | Status | Continuity steps · Check recovery status |
| Connection restored | `s-sync` | Status | Recovery queue · Open priority work |
| Record changed during review | `s-conflict` | Comparison | A newer signed version exists · Open current version |
| No matching patients | `s-empty` | Status | Search returned zero visible records · Edit search |
| Loading workspace | `s-loading` | Loading | Retrieving the latest assigned work. · View available work |
| Save outcome unknown | `s-error` | Status | Connection interrupted after submission · Check transaction status |
| Label and printer recovery | `s-print` | Status | Printer did not confirm completion · Preview verified reprint |
| Interface exceptions | `s-interfaces` | Worklist | Requires review |
| Resolve unmatched report | `s-interface-resolve` | Form | Reconciliation evidence · Record reconciliation |
| Review patient release | `s-release` | Form | Release decision · Record release decision |
| Now calling | `s-public` | Public display | Harbor General Hospital · Main campus |
