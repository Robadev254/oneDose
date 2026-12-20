# OneDose technical requirements

## Architecture and ownership

OneDose uses a pnpm monorepo with a React and TypeScript web client, a NestJS modular API, and PostgreSQL 16. The workstation uses a local Compose database, Redis, and an S3-compatible object store. Supported workflows currently persist to PostgreSQL. Redis and object storage are available for future workflow implementations.

| Boundary | Owner and contract |
| --- | --- |
| Web | `apps/web` owns rendering, navigation, role-aware UI, and request state. TanStack Query keys carry the session or facility scope for sensitive views. |
| API | `apps/api` owns validation, authentication, authorizations, workflow transitions, transactions, and audit. Routes are versioned below `/api/v1`. |
| Shared | `packages/shared` owns the API prefix, role names, module catalogue and facility defaults. Shared metadata informs navigation. API guards enforce actual access. |
| Storage | The database owns durable state, concurrency constraints and workflow provenance. Each external adapter owns its retries and response mapping when enabled. |
| Deployment | The web client and API share one HTTPS origin in production. A reverse proxy serves built assets and forwards API traffic to the loopback backend. |

## API and data requirements

| ID | Requirement | Acceptance check |
| --- | --- | --- |
| TR-01 | Derive staff role and facility from the server session. Scope resource lookups and joins by facility. Verify action-specific rights in the API. | Exercise normal, anonymous, wrong-role, expired-session and cross-facility requests. |
| TR-02 | Validate request shape, keys, field limits, UUIDs, date and state transitions. Bind data as PostgreSQL parameters. Render untrusted text through React. | Reject malformed/unexpected input. Confirm punctuation and free-text notes round-trip correctly. |
| TR-03 | Execute check-in, routing and dispensing as transactions. Use row locks, constraints and stable command IDs for concurrent or retried writes. | Run parallel conflicting writes and compare resulting row counts, event history and stock. |
| TR-04 | Keep operational visit, queue ticket, clinical completion, prescription fulfillment and financial settlement as separate states. | Complete one lifecycle and verify others advance only through their own commands. |
| TR-05 | Preserve signed notes and record authorship. Protect private identifiers using authenticated encryption and facility-bound lookup fingerprints. | Verify signed rows reject replacement and registration never returns plaintext private identifiers. |
| TR-06 | Default to same-origin API use, bounded request bodies, request throttling and non-cacheable responses containing protected data. | Test response headers, origin checks, cookie attributes, throttling and unsupported body formats. |
| TR-07 | Run production with separate runtime and migration credentials. Grant only required schema access and audit insert/read permissions. | Verify the runtime role cannot create schema objects or update audit history and can run existing workflows. |
| TR-08 | Test upgrades and fresh databases. Keep migrations checksum-stable and seed data repeatable. | Apply all migrations, rerun them, test the runtime and exercise a sample upgrade. |
| TR-09 | Represent billing commands in integer KES minor units. Snapshot the effective price on an invoice line, keep finalized receipts and shift counts immutable, and enforce independent credit review. | Race concurrent settlements, repeat commands, change a service price and confirm historical amounts and active balances remain consistent. |
| TR-10 | Scope diagnostics by facility and discipline. Keep draft edits revision-checked, preserve verified and signed releases, and bind clinical acknowledgement to one published version. | Attempt stale or same-user verification, concurrent recollection and acknowledgement, cross-facility reads, and direct mutation of released rows. Verify that corrections reopen review while earlier open follow-ups remain visible. |
| TR-11 | Issue server-generated references for API requests. Log the reference and HTTP status on server failure. Scope technical reports by facility and reporter or support entitlement. | Verify spoofed request identifiers are replaced and role, facility, submission replay, stale update and concurrent claim checks. |
| TR-12 | Admit into a single bed, require named acceptance for changes in nursing custody, and preserve task and discharge history. | Race bed reservations, verify both identifiers, reject stale custody actions, and retry state changes without duplicate effects. |
| TR-13 | Commit receipts and approved compensating movements using exact quantities and scoped sources. Generate reports using facility calendar boundaries. | Race receipts, replay commands, reject stale counts and excess returns, confirm quarantine and reconcile report aggregates by currency. |

## Resource groups

| API group | Current purpose |
| --- | --- |
| `auth`, `identity` | Session, password, user administration and audit |
| `patients` | Patient index, profile, duplicate review, consent and registration |
| `scheduling` | Department/clinician options, appointments, check-in and service queues |
| `ehr` | Visit worklist and chart, observations, allergies, notes, clinical completion, orders, nursing specimen collection, released results and doctor review inbox |
| `lab` | Signed order worklist, analyte search, specimen custody, drafts, amendments and verification |
| `radiology` | Signed order worklist, study scheduling and performance, report drafts, signatures and addenda |
| `pharmacy` | Prescription review and history, handovers, batch receipts and stock movements |
| `billing` | Billable visits, invoices and price snapshots, manual payments, credits, service prices, cash shifts and reconciliation |
| `adt` | Ward board, requests, reservation, admission, transfers, shift handoffs, discharge, and bed turnover |
| `tasks` | Personal and admission care tasks, assignment, status and history |
| `inventory` | Supplier catalogue, purchase orders, goods receipts, batch history, safety holds and stock approvals |
| `reports` | Facility-scoped operational, stock and financial aggregates for a selected date range |
| `tech-services` | Staff reports, facility support queue, ticket detail, claim, updates, resolution and reopening |
| `health`, `ready`, `catalogue` | Process health, schema readiness and module metadata |

Every mutation defines who may perform it, prerequisites, resulting state and an audit event. Report a stale revision or conflicting transition as HTTP 409 and keep a refreshed state available. Any new external integration must keep credentials server-side, verify incoming responses, deduplicate repeat deliveries, and expose reconciliation status.

## Diagnostics contracts

- Lab custody starts from a signed order. Collection uses MRN and date of birth, or full name when the chart has no date of birth. Receipt and rejection require a matching label. A rejected specimen can have one direct replacement, and a replacement can itself be rejected and recollected.
- Laboratory drafts copy unit and reference values from the facility analyte. Amendments use the release's existing snapshot. Flags are entered by operators. Verification is independent, uses the revision reviewed, and records the account. Repeating a successful verification or signature for the same version and account keeps one release and audit event.
- Radiology scheduling accepts facility wall time or a time with an explicit offset. Performance verifies the patient and accession and records the study reference. Signing releases the reviewed draft revision.
- The doctor inbox includes the latest release per specimen/analyte or study, with a critical filter and review states. An optional follow-up plan is attributed to the acknowledging doctor. Any authorized doctor at the facility can close an open item with an outcome, including a superseded release's outstanding follow-up.

## Tech Services contracts

`POST /api/v1/tech-services/tickets` creates a report with a stable submission ID. `GET` lists and reads tickets within the reporter or facility queue scope. `PATCH` applies an attributed, revision-checked action and appends ticket history. Session roles and facility scope come from identity. The active assignee records the resolution. The reporter or support staff can close or reopen the ticket.

The API sends an `X-Request-ID` on its responses. On a server error, operational logs record the identifier and status. A connection failure can produce an error report without a server reference. Application logs and general audit keep ticket narrative separate. Staff submissions use text fields without attachments. The browser auto-fills only the affected area and the available reference.

## Inpatient and Tasks contracts

- The API locks patient, visit and admission before applying custody or task changes. Transfers lock both beds in ID order. The command ledger makes repeat submissions return the original outcome for the same command and inputs. Constraints enforce facility relationships and unique active bed occupancy.
- A doctor signs a request against an open visit. Reception or nursing reserves in the requested ward. Accepting arrival records the responsible nurse, converts the existing visit to inpatient and retires outpatient queue tickets for that visit.
- Transfer and shift handoff requests are named and explicit. While pending, the current nurse retains custody. Transfer reserves the destination, then moves occupancy and marks the source bed for cleaning at acceptance. Decline or cancellation releases the pending destination. A nurse verifies two identifiers before taking custody.
- Doctors and nurses assign care tasks with optional facility-local deadlines. Only the owner records progress or completion. The owner or creator can reassign or cancel. Acceptance moves only the sending nurse’s active tasks for that stay. Ongoing tasks keep their owner after departure.
- A doctor signs the discharge plan and can withdraw it before departure. Withdrawal preserves that version. The responsible nurse records departure against the current signed plan after resolving any pending custody. Departure closes the visit and sends the last bed to cleaning. Nursing confirmation makes it available.
- Reception sees placement, identity and occupancy details. Clinical users can view discharge, handoff and task narratives. General audit stores action and record identifiers.

## Inventory and reporting contracts

- Purchase order approval records the independent approver. Receipt serializes against remaining ordered quantity and commits the lot balance, immutable movement and source receipt together.
- Batch revisions advance whenever stock quantity, lot status or expiry changes, including Pharmacy movements. Count approval rejects a stale revision. Supplier returns and receipt reversals share the receipt quantity limit. Receipt reversals reduce the purchase line’s received balance.
- Physical returns and handover corrections share the original dispense quantity limit and create separate quarantine lots. The original handover and financial records retain their provenance. Lot recall blocks Pharmacy eligibility as soon as it commits.
- Reports use inclusive facility dates and a maximum 90-day range. Current stock and queues are point-in-time counts. Financial activity separates invoiced patient amounts, settled collections by method, and approved credits by currency. CSV uses the same aggregate values.

## Operational acceptance

Use Node.js 24 and the repository's pinned pnpm version. Check the build and all API suites using isolated PostgreSQL databases. Exercise at least one browser journey across roles for each release. Pilot availability, latency, recovery point and recovery time targets are measured on the actual deployment and approved before launch. Measure check-in, chart read and dispensing under concurrency, and verify audit, backup restore and downtime reconciliation with facility staff. See [production runbook](production-runbook.md) and [security review](security-review.md).
