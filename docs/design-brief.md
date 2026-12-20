# OneDose design brief

## Design goal

Give each operator a clear worklist and make patient identity, current status, and the next allowed action obvious. Use compact desktop layouts in reception, pharmacy, and nursing stations. Preserve readable tables and full-width forms on smaller screens.

## Shared visual system

| Element | Design decision |
| --- | --- |
| Brand | Use the OneDose mark and the existing navy, teal, mint, coral and mist palette. Preserve Inter and the current shell. |
| Navigation | Group permitted workspaces into Front office, Clinical, Departments, Operations, and System. Show the active facility and signed-in account in the header. |
| Worklists | Use labeled table columns ordered for scanning. Include search, meaningful filters, status text, and a named action per row. |
| Patient context | Keep patient name, MRN and date of birth together. Show visit and department in clinical workspaces and active allergies in the chart and pharmacy review. |
| Forms | Use visible labels, units and facility time. Validate on the server and show field or action feedback in context. Use confirmation for irreversible clinical or account actions. |
| States | Give text labels to status colors. Provide loading, empty, unavailable, validation, stale edit and success states with keyboard focus and screen reader announcements. |
| Responsive layout | Let tables scroll in a labeled region. Reflow form fields and navigation for narrow viewports without hiding primary actions. |

## Workspace composition

| Operator | First view | Detail view |
| --- | --- | --- |
| Receptionist | Search or daily arrivals with prominent patient lookup and check-in | Demographics and duplicate evidence in Registration, booking and queue status in Appointments, requested ward and reservation state in Inpatient ADT |
| Nurse | Service queue and Clinical EHR worklist | Persistent patient context above vitals, notes and specimen collection. Ward cards expose bed status, and admission cards show custody, handoffs, care tasks and departure. |
| Doctor | Clinical worklist with visit state and recent context | Results review in the chart and inbox. Inpatient views show requested placement, current ward, care tasks, signed discharge and follow-up. |
| Pharmacist | Prescription queue with patient, product, urgency and remaining quantity | Signed directions and allergy context alongside review, lot selection and handover history |
| Lab technologist | Signed-order worklist with priority and progress | Patient and order banner, labeled custody cards, analyte picker, visible draft and verified versions with explicit release action |
| Radiology | Signed-order worklist with scheduling and reporting progress | Patient and order banner, accession and facility-time schedule, performance confirmation, findings and impression, sign or addendum actions |
| Billing officer | Invoice worklist and checked-in visit search | Patient and invoice context, draft charges, posted balance, receipts, and separate cash and manual mobile totals |
| Tech Services | Facility queue organized by impact with status and assignment filters | Ticket summary, reference, reporter and assignee, attributed history, and status actions |
| Store officer | Lot and expiry worklist with purchase orders and approvals nearby | Ordered and received quantities, movement history, lot state and recorded balance |
| Facility manager | Reports with period filters and stock approval queue | Current indicators are labeled separately from period totals. Financial amounts carry their original currency. |
| Administrator | Staff controls, facility settings, audit, service prices and pending credit review | Named account confirmation or an invoice-specific credit decision with the original request and current balance |
| Patient | Planned mobile-first appointments and released records | Plain-language status, visible patient or proxy context, help and accessible forms |

## Design acceptance

Verify keyboard access, visible focus, readable contrast, screen-reader names, mobile overflow, and the order of information in every workflow. Use synthetic records to exercise similar patient names, temporary identities, missing fields, allergens, long text and large table results. Review high-risk screens with the staff role that will use them. Refer to the [interactive atlas](1dose-workspaces.html) and [source assets](../docs1/files/OneDose_Design_Assets).
