# MahiSys Manufacturing ERP — Build Specification for Claude Code

Version 1.0 · 1 Dec 2026 · Owner: Mukul Thuse, MahiSys (OPC) Private Limited, Pune

This file is the single source of truth for building MahiSys Manufacturing ERP from an empty repository. Read it fully before writing code. Where this file and your own preference disagree, this file wins. Where this file is silent, choose the simplest option that satisfies section 2 and record the choice in `docs/DECISIONS.md`.

Reference designs live in `design/` (HTML source, PNG renders and `app.css` tokens). Screens you build must match them.

---

## 1. What we are building

An ERP for owner-led Indian manufacturers of roughly 20 to 500 people (machining, auto components, fabrication, moulding, castings, FMCG, engineer-to-order, job shops), mostly in the Pune / Maharashtra belt.

The product differs from other ERPs in one way that shapes the whole architecture:

> **Every transaction creates the next person's task, with an owner, a due time, reminders and an escalation path.**

Most target customers already have Tally and Excel. Their problem is follow-up, not record-keeping. So the task engine (section 6) is a core service that every module uses, not an add-on.

### 1.1 Scope: 17 modules and 2 portals

| # | Module | # | Module |
| --- | --- | --- | --- |
| 1 | Sales and CRM | 10 | Maintenance and tooling |
| 2 | Estimation and costing | 11 | Dispatch and logistics |
| 3 | Engineering and master data | 12 | Finance operations and job costing |
| 4 | Planning (PPC / MRP) | 13 | People (integration with MahiSys HRMS) |
| 5 | Purchase | 14 | Compliance and documents |
| 6 | Stores and inventory | 15 | Owner dashboard and MIS |
| 7 | Production and shop floor | 16 | Accounts (general ledger, trial balance, P&L, balance sheet) |
| 8 | Subcontracting and job work | 17 | GST e-invoice with live IRN, and e-way bill |
| 9 | Quality | | Portals: customer portal, vendor portal |

Platform layer under all modules: auth and roles, organisation structure, task and workflow engine, notifications (WhatsApp first), customisation engine (custom fields, forms, print templates, number series, reports), audit trail, import/export, search.

### 1.2 Production modes (set per item or per order, never per company)

- Make to order: work orders tied to sales order lines.
- Make to stock: forecast and min-max levels drive the plan; batch and expiry.
- Engineer to order: project BOM that evolves, milestone billing.
- Job work for others: customer-owned material, per-piece or per-kg billing.
- Process / batch: formula instead of BOM, yield, by-products, batch genealogy.

### 1.3 Out of scope for v1

Payroll calculation (comes from MahiSys HRMS), fixed-asset depreciation schedules beyond a simple register, multi-currency (structure the schema for it, do not build UI), consolidation across companies, direct GST return filing (prepare data only).

---

## 2. Non-negotiable rules

1. **Enter once.** A quotation becomes the order; the order becomes work orders; the dispatch becomes the invoice, e-invoice and e-way bill. Never ask a user to retype data that exists upstream. Every document stores `source_type` and `source_id`.
2. **Every state change emits a domain event**, and the task engine subscribes to events. Modules never create tasks or send messages directly.
3. **Every task has a role-based owner, a due time from an SLA rule, reminders and an escalation ladder.** Tasks close automatically when the underlying document moves. No manual "mark done" for system tasks.
4. **Double-entry accounting is automatic.** Every stock or money movement posts a balanced voucher through the posting service (section 9). No module writes ledger rows directly. `sum(debit) = sum(credit)` is enforced in the database.
5. **Stock is a ledger, never a number.** Quantity on hand is always derived from `stock_ledger_entry`. No table stores a mutable "current stock" except as a cache rebuilt from the ledger.
6. **Nothing statutory is hard-coded.** GST rates, e-invoice and e-way bill thresholds, MSME day limits, TDS sections, due dates and SLA hours are rows in settings tables with effective dates.
7. **Configurable without code.** Custom fields, forms, approval matrix, workflows, print formats and number series are metadata, editable in the UI by a customer admin.
8. **Permissions are enforced on the server** for every endpoint, scoped by company, plant, warehouse and role. The UI hiding a button is not security.
9. **Full audit trail** on every write: who, when, old value, new value, source IP/device.
10. **Shop-floor screens work on a phone or tablet**, in English, Marathi and Hindi, with large touch targets, and tolerate short network drops (queue and sync).
11. **Indian formats everywhere:** ₹ with lakh/crore grouping, `DD Mon YYYY` dates, IST, financial year April to March, GSTIN and HSN validation.
12. **Match the design.** Use only the tokens in `design/app.css`. Do not introduce new hex values, fonts or component styles.
13. **Tests are part of the work.** A module is not done without the tests in section 17.
14. **Never invent business rules silently.** If a rule is missing here, implement the simplest version, mark it `// ASSUMPTION:` in code and list it in `docs/DECISIONS.md`.

---

## 3. Architecture

### 3.1 Deployment model

**One instance per customer** (own database, own domain), the same model as MahiSys HRMS. Do not build multi-tenancy. A customer may have several companies, plants, warehouses and GSTINs inside its instance.

> Open decision for MahiSys: confirm single-instance. If multi-tenant is chosen later, every table already carries `company_id`.

### 3.2 Recommended stack

If the MahiSys HRMS repository exists and is available, **use the same stack and conventions as HRMS** so the two products share components and operations. Otherwise use:

| Layer | Choice |
| --- | --- |
| Language | TypeScript everywhere, strict mode |
| Backend | NestJS (modular monolith), REST + OpenAPI |
| Database | PostgreSQL 16, Prisma ORM, SQL migrations checked in |
| Jobs and timers | Redis + BullMQ (SLA timers, reminders, MRP runs, imports, integrations) |
| Web app | Next.js (App Router), React, Tailwind configured from `design/app.css` tokens, TanStack Query, TanStack Table |
| Shop-floor app | Same Next.js app as an installable PWA; offline queue in IndexedDB |
| Files | S3-compatible object storage (MinIO in dev) |
| PDF | Server-side HTML to PDF (Playwright/Chromium) from print templates |
| Search | PostgreSQL full-text + trigram; no separate search engine in v1 |
| Auth | Email or mobile + password, OTP login for shop-floor roles, optional TOTP for admins; sessions in Redis |
| Observability | Structured JSON logs, request IDs, health endpoints, error tracking hook |
| Packaging | Docker Compose for dev and for single-server customer installs |

### 3.3 Modular monolith layout

```
/apps
  /api            NestJS app
  /web            Next.js app (office UI, shop-floor PWA, portals)
/packages
  /db             Prisma schema, migrations, seed
  /domain         Pure business logic (costing, MRP, posting rules, tax) with no I/O
  /ui             Shared React components built from design tokens
  /i18n           en, mr, hi message catalogues
  /integrations   Adapters: whatsapp, email, sms, gsp (e-invoice/e-way bill), tally, bank, hrms
/design           Reference screens (html, png) and app.css
/docs             SPEC (this file), DECISIONS.md, API.md, RUNBOOK.md
```

Inside `apps/api/src/modules/` create one folder per module in section 1.1 plus `platform/` (auth, org, tasks, workflow, notifications, customisation, audit, files, import).

Rules:
- Modules talk to each other only through exported services and domain events, never by reaching into another module's tables.
- Business calculations (cost sheet, MRP explosion, weighted-average valuation, GST split, posting rules) live in `packages/domain` as pure functions with unit tests.
- All money is stored as integer paise (`bigint`). All quantities are `numeric(18,4)` with an explicit unit of measure.

### 3.4 Domain events

Every document transition publishes an event inside the same DB transaction (outbox table), delivered to subscribers by a worker.

Event shape: `{ id, type, occurred_at, company_id, plant_id, actor_id, entity_type, entity_id, payload }`.

Naming: `<entity>.<past-tense verb>`, for example `enquiry.logged`, `quotation.sent`, `sales_order.accepted`, `mrp.run_completed`, `work_order.released`, `job_card.completed`, `grn.saved`, `inspection.rejected`, `challan.overdue`, `machine.breakdown_reported`, `invoice.saved`, `einvoice.irn_generated`, `einvoice.rejected`, `payment.due`.

Subscribers: task engine, notification service, posting service, dashboard read models, integrations.

---

## 4. Organisation, users and permissions

### 4.1 Organisation structure

`company` (legal entity, PAN, CIN) → `gst_registration` (GSTIN, state) → `plant` → `warehouse` → `bin`. Also `department`, `work_centre`, `machine`, `shift`, `working_calendar` (per plant, with holidays and shift timings; SLA hours are counted on this calendar).

### 4.2 Roles (seeded, editable)

Owner/Director, Plant Head, Sales, Sales Head, Design/Engineering, Planner (PPC), Purchase Officer, Purchase Head, Storekeeper, Stores Head, Production Supervisor, Operator, Quality Inspector, Quality Head, Maintenance Technician, Maintenance Head, Tool Room, Dispatch Clerk, Accountant, Accounts Head, HR/Admin, Security Gate, System Admin, Customer (portal), Vendor (portal).

### 4.3 Permission model

- Permission = `resource` × `action` (view, create, edit, approve, cancel, delete, export, print) × `scope` (company, plant, warehouse, own records).
- Field-level permissions for sensitive fields (cost, margin, rates, bank details).
- Approval matrix: per document type, by value band, item category and plant, returning an ordered list of approver roles.
- A user holds one or more roles; a shift roster maps role + plant + shift to a person so tasks resolve to "who is on duty", with a named backup.

### 4.4 Each role's home screen

Every role opens to one list: **overdue, due today, awaiting my approval, raised by me**. The Owner's list also shows rupee and delivery-date impact per line and is sorted by impact.

| Role | Home screen content | Device |
| --- | --- | --- |
| Owner | Exceptions ranked by money and delivery date; cash, order book, approvals | Phone, WhatsApp |
| Plant Head | Plan vs actual by line, late jobs, breakdowns, rejection, escalations | Phone, desktop |
| Sales | Open enquiries, quotes to follow up, order status, customer overdue | Phone |
| Planner | Machine loading board, shortages, orders at risk | Desktop |
| Purchase | Indents, RFQs open, deliveries due and late | Desktop, phone |
| Storekeeper | Vehicles at gate, GRNs pending, issue lists, counts due | Handheld/phone |
| Supervisor | Today's jobs per machine, operators, material status | Tablet |
| Operator | My job card: drawing, quantity, start/stop | Tablet/phone, local language |
| Quality Inspector | Inspection queue by priority | Tablet |
| Maintenance | Open breakdowns, PM due today | Phone |
| Dispatch | Orders ready, vehicles booked, documents pending | Desktop |
| Accountant | Bills to book, mismatches, payment plan, collections, statutory dates | Desktop |
| Security | Expected vehicles in and out | Phone |

---

## 5. Customisation engine (metadata-driven)

Build this before the business modules; they depend on it.

| Capability | Requirement |
| --- | --- |
| Custom fields | Add fields (text, number, date, dropdown, lookup, checkbox, file, formula) to any document or master. Stored in a typed JSONB column with a `field_definition` table; indexed when marked searchable. Available in forms, lists, filters, print templates, workflows and reports. |
| Form builder | Drag-and-drop layout per document type and per role: sections, columns, required/read-only rules, conditional visibility. New standalone forms/registers can be created with their own list views. |
| Number series | Per document type, per plant, per financial year: prefix, running number, padding, reset rule. Gap-free for tax documents. |
| Approval matrix | Section 4.3. Editable grid UI. |
| Workflow builder | Section 6.4. Visual rule editor. |
| Print templates | HTML templates with merge fields, tables, conditional blocks, letterhead, signature, QR. One default per document type; customers can clone and edit. Invoice, PO, quotation, challan, GRN, job card (with QR), test certificate, packing list, payment advice. |
| Report builder | Pick a dataset, columns, filters, grouping, totals, pivot and chart; save; schedule to WhatsApp or email; export Excel/PDF. |
| Lists | Every list supports server-side pagination, sort, filter, saved views, column chooser and Excel export. |

---

## 6. Task and workflow engine (core service)

### 6.1 Data model

```
task(id, company_id, plant_id, type, title, entity_type, entity_id,
     owner_role, owner_user_id, backup_user_id,
     status[open|acknowledged|done|cancelled], priority,
     created_at, due_at, done_at, closed_by_event_id,
     impact_amount_paise, impact_date, escalation_level, rule_id)
task_event(id, task_id, kind[created|reminded|escalated|reassigned|acknowledged|rescheduled|closed], at, channel, to_user_id, note)
sla_rule(id, task_type, plant_id?, due_after_minutes, calendar[working|clock],
         reminder_offsets[], escalation_steps[{after_minutes, to_role}], channels[], quiet_hours?, critical bool)
workflow_rule(id, name, trigger_event, conditions jsonb, actions jsonb, active, version)
notification_log(id, channel, to, template, payload, status, provider_ref, sent_at, error)
```

### 6.2 Behaviour

- **Created by an event**, matched by `workflow_rule`. Users may also create ad-hoc tasks.
- **Owner by role, not name.** Resolve role + plant + shift to the rostered user; fall back to the backup, then to the role's head.
- **Due time** = event time + SLA minutes, counted on the plant working calendar unless the rule says clock time.
- **Reminder ladder:** on creation, at configured offsets before due, at due, then repeating while overdue.
- **Escalation ladder:** level 1 department head, level 2 plant head, level 3 owner, each with its own delay. Each escalation message carries context (document, party, amount, affected work orders/orders).
- **One-tap actions** in the message and in the app: approve, reject, acknowledge, reschedule with reason, reassign.
- **Auto-close:** each task type declares the closing event (for example the inspection task closes on `inspection.saved`).
- **Quiet rules:** non-critical messages are held outside shift hours and batched into a digest; `critical` rules (breakdown, safety, line stoppage) always send.
- **Idempotent:** replaying an event never creates a duplicate task or message.
- Timers run as BullMQ delayed jobs; a reconciler job every minute repairs any missed timer.

### 6.3 Channels

| Channel | Use | Notes |
| --- | --- | --- |
| WhatsApp Business API | Tasks, approvals, alerts, documents to staff, customers and vendors | Template messages with quick-reply buttons; inbound webhook maps button taps and free-text replies back to actions (for example a vendor's return date). Provider behind an adapter interface. |
| App push / in-app | Task list, shop floor | Web push for the PWA |
| Email | Formal documents, statements, review packs | SMTP adapter |
| SMS | Fallback and OTP | Adapter |
| Shop-floor display | Live plan vs actual, machine status | Read-only full-screen route |
| Daily digest | Morning summary per role | Scheduled per user time |

Also build a simple WhatsApp query handler: "Where is SO-2284?" returns order status. Keep it rule-based with entity lookup first; an LLM may be added behind a feature flag.

### 6.4 Workflow builder

Visual editor producing `workflow_rule` rows. Blocks: Trigger (document event, date reached, threshold crossed), Condition (if/else on any field including custom fields), Task, Approval, Message, Reminder, Escalation, Update field (status, hold, block). Must support "Test on a sample document" (dry run showing who would get what, when) and version history. Changes apply to new events only.

### 6.5 Seeded rules (defaults; every value editable)

| Event | Task owner | Also notified | Default SLA | Escalates to |
| --- | --- | --- | --- | --- |
| New enquiry logged | Sales | Sales Head | Quote in 24 working hours | Sales Head, then Owner |
| Quote sent, no reply | Sales | — | Follow up day 3, 7, 14 | Sales Head after day 14 |
| Customer PO differs from quote | Sales | Accounts | 4 h | Sales Head |
| Order blocked on credit | Accounts Head | Sales, Owner | 4 h | Owner |
| Margin below floor | Owner | Sales Head | 8 h | none; order stays held |
| Delivery date at risk | Planner | Sales, Plant Head | Same day | Plant Head, then Owner |
| Indent awaiting approval | Approver by value | Requester | 8 h | Next approval level |
| RFQ quote deadline near | Vendor | Purchase | 1 day before | Purchase follows up |
| PO not acknowledged | Purchase | — | 24 h | Purchase Head |
| PO delivery due | Vendor | Purchase | Reminders 3 days and 1 day before | Purchase Head when overdue; Planner with affected jobs |
| Vehicle at gate | Stores | Quality | Unload in 2 h | Stores Head |
| GRN saved, inspection pending | Incoming Inspector | Stores, Planner | 8 h | Quality Head |
| Material rejected at incoming | Purchase | Vendor, Accounts, Planner | Disposition in 24 h | Purchase Head |
| Stock below reorder level | Purchase | Stores | Indent auto-raised | Purchase Head if not ordered in 24 h |
| Material not issued for released job | Stores | Supervisor | 2 h | Stores Head, then Plant Head |
| Job not started by planned time | Supervisor | Planner | 1 h | Production Head |
| Rejection above limit on an operation | Quality Engineer | Supervisor, Production Head | Immediate | Quality Head |
| Machine breakdown | Maintenance Technician | Supervisor, Planner | Attend in 15 min (critical) | Maintenance Head, then Plant Head |
| Preventive maintenance due | Maintenance | Planner | Within the scheduled week | Maintenance Head, then Plant Head |
| Tool or die near life limit | Tool Room | Planner | Before next loading | Production Head |
| Job-work material overdue | Purchase | Vendor, Planner | Reminder on due date, then every 2 days | Purchase Head; Accounts as the GST limit nears |
| Final inspection pending | Final Inspector | Dispatch | 4 h | Quality Head |
| Goods ready, not dispatched | Dispatch | Sales | 24 h | Plant Head |
| Invoice without IRN | Accountant | Accounts Head | Same day | Owner, well before the reporting window closes |
| E-way bill expiring in transit | Dispatch | Transporter | Before expiry | Accounts Head |
| Proof of delivery pending | Transporter | Dispatch | 3 days after expected delivery | Dispatch Head |
| Customer payment due | Customer | Sales, Accounts | 7 days before, on due date, then weekly | Sales Head at 15 days overdue; Owner at 30 |
| Vendor bill mismatch (PO, GRN, bill) | Purchase | Accounts | 24 h | Purchase Head |
| MSME vendor payment nearing limit | Accounts | Owner | 10 days and 3 days before | Owner |
| Customer complaint logged | Quality Head | Sales, Owner | Containment 24 h; CAPA by set date | Owner |
| Calibration due | Quality | Instrument user | 15 days before | Quality Head |
| Licence, certificate or statutory date due | Named owner | Accounts/HR Head | 30, 15, 7 days before | Owner |
| Cycle count scheduled | Storekeeper | Accounts | Same day | Stores Head |
| Shift ended | — | Plant Head, Owner | Report within 15 min | — |

---

## 7. Data model (core entities)

Common columns on every table: `id (uuid)`, `company_id`, `created_at`, `created_by`, `updated_at`, `updated_by`, `custom jsonb`. Documents add: `doc_no`, `doc_date`, `plant_id`, `status`, `source_type`, `source_id`, `revision`.

| Group | Entities |
| --- | --- |
| Masters | item (type: raw, bought-out, semi-finished, finished, consumable, tool, service; UoM and conversions; HSN; valuation method; inspection required; reorder/min/max; lead time; batch/serial/heat tracking; shelf life), item_category, uom, bom, bom_line (qty, scrap %, operation link, alternates), routing, routing_operation (work centre, setup time, cycle time, inside/outside, inspection plan), drawing, drawing_revision, ecn, customer, customer_contact, customer_item_map (customer part no.), vendor (MSME category, Udyam no., GSTIN, TDS section), price_list, tax_rate, hsn, work_centre, machine, tool (life limit and unit), employee_ref, shift, working_calendar, transporter |
| Sales | lead, enquiry, enquiry_line, cost_sheet, cost_sheet_line, quotation (revisions), quotation_line, customer_po, sales_order, sales_order_line, delivery_schedule, credit_hold, sales_return |
| Planning | forecast, mps, mrp_run, mrp_requirement, planned_order, capacity_load, schedule_slot |
| Production | work_order, work_order_material, job_card (one per WO operation), production_entry (good, rework, reject, operator, machine, start, end), downtime_entry (reason code), shift_handover |
| Purchase | indent, indent_line, rfq, rfq_vendor, vendor_quote, purchase_order, po_line, po_schedule, rate_contract, vendor_rating |
| Stores | gate_entry, grn, grn_line, stock_ledger_entry (item, warehouse, bin, lot, heat_no, qty in/out, rate, value, ref doc), lot, material_issue, material_return, stock_transfer, cycle_count, cycle_count_line, stock_reservation |
| Job work | jobwork_order, jobwork_challan (outward), jobwork_challan_line, jobwork_receipt, material_at_vendor_ledger, inward_jobwork (customer-owned material) |
| Quality | inspection_plan, inspection_plan_char (parameter, spec, tolerance, method, gauge type, sampling), inspection_record, inspection_reading, ncr, disposition, capa, customer_complaint, instrument, calibration_record, test_certificate |
| Maintenance | pm_schedule, pm_task, pm_checklist_item, breakdown_ticket, spare_consumption, tool_life_log, amc_contract |
| Dispatch | dispatch_plan, packing_list, packing_line, invoice, invoice_line, eway_bill, lr_detail, proof_of_delivery |
| Finance ops | vendor_bill, vendor_bill_line, three_way_match, payment_proposal, payment, receipt, allocation, debit_note, credit_note, tds_entry, job_cost, cost_centre, budget |
| Accounts | account_group, ledger_account, voucher, voucher_line, fiscal_year, accounting_period (lock), bank_account, bank_statement_line, bank_reconciliation, opening_balance |
| E-invoice | einvoice (doc ref, payload, irn, ack_no, ack_dt, signed_invoice, signed_qr, status, error, cancelled_at, cancel_reason), gsp_request_log |
| Compliance | statutory_calendar_item, licence, document_vault_item, audit_checklist |
| Platform | user, role, permission, role_assignment, roster, approval_rule, approval_request, field_definition, form_layout, number_series, print_template, saved_view, report_definition, task, sla_rule, workflow_rule, notification_log, audit_log, file, import_job, outbox_event, setting |

Traceability requirement: from any invoice the user can walk back to dispatch, finished lot, work order, job cards, issued raw-material lots and heat numbers, GRN, PO and vendor; and forward from a raw-material heat number to every finished lot and customer that received it.

---

## 8. Modules

For each module: features to build, automations (events and tasks), key screens and acceptance checks. "Screen ref" names a file in `design/screens/`.

### 8.1 Sales and CRM

Features: leads; enquiry/RFQ register with attachments (drawings); feasibility request to engineering; quotation with revisions, terms, validity; customer PO capture; order acceptance; rate contracts; delivery schedules (including OEM schedule import from Excel); customer price lists; credit limits; order status tracking.

Automations:
- Enquiry intake from a monitored mailbox and WhatsApp number: create a draft enquiry, attach files, propose the customer by sender; a person confirms.
- Response clock per enquiry (SLA rule). Quote follow-ups on days 3, 7, 14 until won, lost or revised.
- Customer PO versus quotation comparison line by line (rate, quantity, tax, payment terms, delivery date); mismatches create a task for Sales.
- Credit check at order acceptance: limit and overdue invoices; a block creates an approval for Accounts Head/Owner.
- `sales_order.accepted` triggers MRP and drafts work orders.
- Delivery-date promise: check capacity (section 8.4) and material lead time before the date is saved; warn if not feasible.

Screens: enquiry register; quotation with cost sheet tab (ref `sales.html`); sales order; order tracking timeline; customer 360.

Accept when: a quotation converts to an order without retyping; a PO mismatch is detected in tests; an order over the credit limit cannot be accepted without approval.

### 8.2 Estimation and costing

Features: cost sheet per enquiry line built from BOM and routing: material (qty × latest purchase rate or price list, with scrap %), machine cost (cycle + setup time × work-centre hourly rate), labour, job work (rate contract), tooling amortisation, packing, freight, overhead %, margin %; what-if on rates; cost sheet versions; margin floor per customer or category.

Automations: pre-fill from last purchase rates and standard cycle times; margin below floor routes to Owner approval and holds the quote.

Accept when: the pure function `computeCostSheet` reproduces a hand-worked example to the paise; changing a raw-material rate recomputes the sheet.

### 8.3 Engineering and master data

Features: item master; multi-level BOM with made / bought / job-work lines, scrap %, alternates, phantom assemblies; routing with operations, work centres, setup and cycle times, outside operations, inspection points; drawing vault with revision control; engineering change notes (ECN) with approval; where-used; customer part-number mapping; formula/recipe variant of BOM for process industries with yield and by-products.

Automations: on revision release, open work orders are flagged and updated per ECN decision; the old drawing is blocked on shop-floor screens; ECN impact list (open orders, WIP, stock, open POs) generated automatically.

Screen ref: `engineering.html`.

Accept when: only one revision is "released" per item at a time; a job card always shows the released drawing.

### 8.4 Planning (PPC)

Features: master production schedule; MRP run (regenerative and net-change): explode BOM, net against on-hand, reserved, on-order, WIP and safety stock, apply lead times and lot-sizing (lot-for-lot, fixed, min/max, multiples); output planned work orders, purchase indents and job-work orders; capacity load per work centre and shift from routing times; finite scheduling board (drag and drop) with machine calendars, PM slots and breakdowns; work-order release; delivery-at-risk detection.

Automations: MRP on every accepted order, order change and nightly; shortage list with indents raised; overload and late-order alerts with a suggested move; work orders drafted from accepted orders; PM slots reserved on the board.

Screen ref: `planning.html`.

Accept when: MRP unit tests cover multi-level BOMs, existing stock, open POs, scrap % and lead-time offset; the board prevents double-booking a machine; moving a job recalculates the promised date.

### 8.5 Purchase

Features: indents (manual, MRP, reorder); approval by matrix; vendor RFQ with deadline; quote comparison (rate, lead time, on-time %, quality %, landed cost); PO with schedules and revisions; rate contracts (auto-PO); vendor master with MSME status; vendor rating computed from delivery and quality data; purchase returns.

Automations: indents from MRP and reorder levels; RFQs sent to approved vendors by email/WhatsApp; PO acknowledgement request; delivery reminders to the vendor; slipped dates alert Purchase and Planner with affected work orders; recommendation on the comparison screen stating why.

Screen ref: `purchase.html`.

Accept when: a rate-contract item goes indent → PO with no human step; vendor rating changes after a late GRN and a rejection.

### 8.6 Stores and inventory

Features: gate entry (inward/outward, vehicle, against PO or challan); GRN with excess/short handling and tolerance; bin locations; batch, lot, serial and heat-number tracking; barcode/QR label printing; issue against work order (FIFO or FEFO suggestion); returns; stock transfer between warehouses and plants; cycle count with variance approval; min-max and reorder; reservations; ageing and non-moving stock; valuation by weighted average (default) or FIFO per item; stock statement.

Automations: labels at GRN; lot placed on QC hold when the item requires inspection; issue list generated on work-order release; shortfall flagged to Planner; reorder indents; scheduled cycle-count tasks; expiry warnings.

Screen ref: `stores.html`.

Accept when: stock on hand equals the sum of the ledger in every test; stock on QC hold cannot be issued; negative stock is impossible unless a setting allows it.

### 8.7 Production and shop floor

Features: work orders; job cards per operation with QR; operator screen: scan, start, pause, complete, enter good/rework/reject with reasons; multi-operator and multi-machine entries; downtime entry with reason codes; shift handover notes; WIP by operation; partial completion and split lots; rework job cards; scrap booking; OEE (availability × performance × quality); operator and machine efficiency; supervisor live board; shop-floor display.

Automations: completing an operation creates the next operation's task (or a job-work challan for outside operations, or a final-inspection task after the last one); rejection above the item's limit opens an NCR; downtime reason routes an alert (breakdown → maintenance ticket, no material → stores, no operator → supervisor); shift-end report to Plant Head; actual cycle time recorded against standard.

Screen ref: `shopfloor.html`. Operator screen is a separate mobile layout: three large actions, quantities as numeric keypad, language switch.

Accept when: an operator can complete an operation in three taps after scanning; offline entries sync without duplicates; WIP value moves operation to operation.

### 8.8 Subcontracting and job work

Features: job-work order and rate; outward delivery challan (GST job-work challan format); material-at-vendor ledger by vendor, item and lot; receipt with processed quantity, process loss and scrap returned; partial receipts; reconciliation; job-work bill matching; inward job work for customer-owned material (receive, process, return, bill per piece/kg) with stock kept off the company's valuation.

Automations: challan drafted when the previous operation completes; expected return date and vendor reminders; overdue escalation; per-challan clock against the statutory return limit (setting; default 1 year for inputs, 3 years for capital goods) with escalation to Accounts and Owner as it nears; ITC-04 data export from the ledger; vendor WhatsApp reply with a date updates the challan.

Screen ref: `jobwork.html`.

Accept when: material at vendors appears in stock reports as a separate location with value; a challan cannot be closed with unexplained quantity.

### 8.9 Quality

Features: inspection plans per item and stage (incoming, in-process, final) with characteristics, specs, tolerances, method, gauge and sampling plan (AQL tables as data); inspection records on tablet with readings, photos and auto pass/fail; lot status (hold, accepted, rejected, accepted under deviation); NCR with cost; disposition (rework, scrap, return to vendor, use as is under deviation with approval); CAPA with root cause, action, owner, due dates and effectiveness check; customer complaints; test certificates generated from readings; instrument master and calibration with certificates; supplier quality (PPM); first-pass yield.

Automations: inspection task on every GRN (when required), at routing inspection points and before dispatch; lot blocked until released; rejection creates NCR, vendor debit-note draft and return task; repeat defect (same item + characteristic N times in a period) suggests a CAPA; calibration reminders; an instrument past its due date cannot be selected in a reading.

Screen ref: `quality.html`.

Accept when: a rejected incoming lot cannot be issued or paid for without a disposition; a test certificate prints readings and heat number.

### 8.10 Maintenance and tooling

Features: machine master and hierarchy; PM schedules by calendar or run-hours (run-hours fed from job cards); PM checklists; breakdown tickets from the operator's phone with photo; spares stock and consumption; AMC and warranty register; machine history, MTBF, MTTR; tool, die and mould master with life by strokes/shots/pieces, counted from production entries; refurbishment records.

Automations: PM tasks generated on schedule and shown as blocked slots on the planning board; breakdown alerts maintenance (critical), starts the downtime clock and triggers rescheduling with delivery-impact notice to Sales; tool-life warning at a configurable % before the next loading; spares reorder.

Screen ref: `maintenance.html`.

### 8.11 Dispatch and logistics

Features: dispatch plan from orders ready; pick and pack; packing list; tax invoice; delivery challan; transporter and LR details; proof of delivery; sales return; freight bill matching.

Automations: one action generates packing list, invoice, e-invoice (section 10), e-way bill and test certificate; customer notified with documents on WhatsApp and email; e-way bill expiry monitored; POD requested from the transporter; receivable created with due date.

Screen ref: `dispatch.html`.

Accept when: an invoice cannot be printed for an e-invoice-applicable company until an IRN exists (setting-controlled); dispatch quantity cannot exceed QC-released finished stock.

### 8.12 Finance operations and job costing

Features: vendor bill booking with three-way match (PO, GRN, bill) and tolerances; bill capture by upload or mailbox with OCR-assisted field extraction for a person to confirm; payment proposals by due date with MSME priority; payments and bank file export; receipts and allocation; debit and credit notes; TDS computation by section; receivables and payables ageing; credit holds; job cost per work order (actual material, machine hours, labour, job work, scrap versus standard) with variance reasons; product, customer and order profitability; budgets by cost centre.

Automations: MSME due date = acceptance date + agreed days capped by the statutory limit (settings; defaults 15 days without written agreement, 45 with); alerts at 10 and 3 days; customer payment reminders; job cost closes with the work order.

Screen ref: `finance.html` (shown in the product as "Costing").

### 8.13 People

Integrate with MahiSys HRMS through an adapter: employee list, attendance, shift roster, overtime, contract labour headcount, skill matrix. The ERP uses these for task ownership, machine loading and labour cost. Provide a minimal built-in employee and roster table so the ERP runs without HRMS.

### 8.14 Compliance and documents

Features: statutory calendar (GST, TDS, PF, ESI, PT and others as recurring items with owner and proof upload); licence and certificate register (factory licence, pollution consent, fire, boiler/pressure vessel, weights and measures, ISO, insurance) with expiry; document vault with versions; audit checklists (ISO 9001, IATF 16949) with findings and actions.

Automations: reminders at 30, 15 and 7 days; missing-document alerts; audit action tasks.

### 8.15 Owner dashboard and MIS

Features: order book, orders at risk, production versus plan, OEE, rejection, on-time delivery, stock value, cash and bank, receivables ageing, payables, pending approvals, machine status; attention panel listing exceptions with impact; ask box for plain-language queries; weekly and monthly review pack (PDF).

Automations: morning digest on WhatsApp; real-time exception alerts.

Screen ref: `dashboard.html`. Build dashboard figures from read models updated by events, not by heavy queries at page load.

### 8.16 Accounts

See section 9.

### 8.17 GST e-invoice and e-way bill

See section 10.

### 8.18 Portals

- Customer portal: order status, delivery schedule, dispatch documents, test certificates, statement, raise a complaint.
- Vendor portal: PO acknowledgement and committed dates, schedules, job-work challans, invoice upload, payment status.

Separate login realm, read access only to the party's own records, WhatsApp deep links into the portal.

---

## 9. Accounts: general ledger, trial balance, P&L, balance sheet

### 9.1 Features

- Chart of accounts: groups (Assets, Liabilities, Equity, Income, Expenses with standard Indian sub-groups) and ledger accounts; party ledgers for every customer and vendor under control accounts; seeded default chart, editable.
- Vouchers: journal, sales, purchase, receipt, payment, contra, debit note, credit note. Manual entry for journals, receipts, payments and contra; all others system-posted.
- General ledger with running balance and drill-down to voucher and source document.
- Day book, cash book, bank book.
- Trial balance (by group, expandable to ledgers) as on any date, with opening, period movement and closing columns.
- Profit and loss for any period, with gross and net profit; comparison with previous period.
- Balance sheet as on any date, vertical format, with drill-down; a "balanced" check shown on screen.
- Bank reconciliation: statement import (CSV/Excel), auto-match by amount, date and reference, manual match, BRS report.
- Cost centres and profit centres on voucher lines.
- Opening balances import (ledgers, parties bill-wise, stock item-wise).
- Period lock and financial-year closing (carry forward balances; transfer P&L to reserves).
- GST registers (outward, inward, HSN summary) and return data exports (GSTR-1, GSTR-3B working, ITC reconciliation with supplier-filed data import).
- Optional Tally export/sync adapter for customers whose CA stays on Tally.

Screen ref: `accounts.html`.

### 9.2 Posting service

All postings go through `PostingService.post(event)`, which maps a business event to a balanced voucher using `posting_rule` rows (configurable account mapping per item category, tax type and plant). Use perpetual inventory.

| Business event | Debit | Credit |
| --- | --- | --- |
| GRN accepted | Inventory (raw/bought-out) | Goods received not invoiced (GRNI) |
| Vendor bill booked | GRNI; GST input (CGST/SGST/IGST) | Vendor payable |
| Rate difference bill vs GRN | Purchase price variance (or inventory if stock still on hand, per setting) | GRNI / Vendor |
| TDS on vendor | Vendor payable | TDS payable |
| Material issued to work order | WIP | Inventory |
| Machine/labour absorption on production entry | WIP | Production overhead absorbed |
| Job-work bill | WIP (job work); GST input | Vendor payable |
| Finished goods received from WIP | Finished goods inventory (standard or actual, per item setting) | WIP |
| Work-order close variance | Production variance | WIP (or reverse) |
| Scrap booked | Scrap and rework loss | WIP |
| Sales invoice | Customer receivable | Sales; GST output |
| Cost of goods sold at invoice | Cost of goods sold | Finished goods inventory |
| Sales return / credit note | Sales return; GST output | Customer receivable (and reverse COGS) |
| Purchase return / debit note | Vendor payable | Inventory; GST input |
| Customer receipt | Bank (TDS receivable if deducted) | Customer receivable |
| Vendor payment | Vendor payable | Bank |
| Stock adjustment (cycle count) | Inventory or Stock adjustment | Stock adjustment or Inventory |
| Stock transfer between GSTINs | Treated as a sale/purchase between registrations with tax, per setting | |

Rules:
- A voucher is immutable once posted; corrections are reversing vouchers.
- Every `voucher_line` carries `source_type`, `source_id`, `cost_centre_id`, `party_id`.
- A DB constraint (deferred trigger) rejects any voucher whose debits and credits differ.
- Postings are blocked in a locked period.
- **Reconciliation invariants, asserted by nightly job and by tests:** inventory ledger balance = stock ledger value; receivable control = sum of open customer documents; payable control = sum of open vendor documents; WIP ledger = WIP by work order.

### 9.3 Accept when

Trial balance always balances; balance sheet assets = liabilities + equity on any date in the seed data; the three invariants hold after running the full end-to-end test in section 11; a locked period rejects posting.

---

## 10. GST e-invoice with live IRN, and e-way bill

> Verify the current API specification, schema version, thresholds and time limits with the chosen GSP's documentation and current GST notifications before coding. Treat the values below as defaults to be confirmed. Never call the government systems directly without a GSP unless MahiSys instructs otherwise.

### 10.1 Design

- `GspAdapter` interface in `packages/integrations/gsp`: `authenticate()`, `generateIrn(payload)`, `cancelIrn(irn, reason, remark)`, `getIrnByDoc(docType, docNo, docDate)`, `generateEwayBill(payload)`, `generateEwayBillByIrn(irn, transportDetails)`, `cancelEwayBill()`, `extendEwayBill()`, `validateGstin(gstin)`.
- Provide `MockGspAdapter` (deterministic fake IRN, ack number, signed QR) for development and tests, and one real adapter chosen by MahiSys. Credentials per GSTIN stored encrypted.
- Sandbox and production modes per GSTIN.

### 10.2 Flow ("live IRN")

1. User saves an invoice, credit note or debit note (usually from dispatch).
2. Pre-validation, synchronously: seller and buyer GSTIN format and status (cached lookup), place of supply, HSN present and valid length, tax split (CGST+SGST for intra-state, IGST for inter-state), line and document totals, rounding, document number format, document date within the allowed window.
3. Build the e-invoice JSON from the document (seller, buyer, dispatch-from, ship-to, document details, item list with HSN, quantity, unit, rate, discount, taxable value, tax rates and amounts, value details, optional e-way bill part).
4. Call `generateIrn` with a short timeout. On success store IRN, acknowledgement number and date, signed invoice and signed QR; set status `generated`; emit `einvoice.irn_generated`.
5. Render the QR and IRN on the invoice print. Generate the e-way bill by IRN when transport details are present.
6. Post the sales voucher (section 9) and add the document to return data.
7. The screen shows each step with a timestamp (see `einvoice.html`).

Target: the user sees the IRN on screen within the same save action in normal conditions. If the GSP is slow or down, the invoice is saved as `irn_pending`, a background job retries with backoff, and a task is raised.

### 10.3 States and rules

`not_applicable` · `pending` · `generated` · `rejected` · `cancelled` · `failed_retrying`.

- Duplicate protection: before retrying, call `getIrnByDoc` so the same document never gets two IRNs.
- Rejections: store the error code and message, show a plain-language reason and the field to fix, and raise a task for the Accountant.
- Cancellation: allowed only within the permitted window (setting; default 24 hours) with a reason code; after that, a credit note is required. Cancelling reverses the voucher.
- Printing or dispatching without an IRN is blocked when e-invoicing applies to the company (setting, with an override permission).
- Applicability and limits are settings with effective dates: turnover threshold for applicability, reporting window in days for larger taxpayers, e-way bill value threshold per state, validity per distance.
- Daily job: list invoices, credit notes and debit notes without an IRN, with their age, and escalate per rule in 6.5.
- Log every request and response in `gsp_request_log` (mask credentials).

### 10.4 E-way bill

Generate with the invoice or job-work challan from distance, transporter and vehicle details; store number and validity; monitor expiry in transit; support Part-B update, extension and cancellation; show consolidated status on dispatch and job-work screens.

### 10.5 Accept when

With the mock adapter: an invoice save returns an IRN and QR in one action; a GSP timeout leaves the invoice `pending` and a retry succeeds without a duplicate IRN; a rejected GSTIN produces a task with the reason; cancellation after the window is refused; the ledger and GST register reflect generation and cancellation.

---

## 11. End-to-end flows (build these as automated scenario tests)

Steps marked (auto) must happen without a user.

**A. Enquiry to cash.** Enquiry logged (auto: assigned, SLA started) → feasibility if new item → (auto) cost sheet drafted → sales confirms price and date ((auto) capacity and margin checks) → quotation sent ((auto) follow-ups) → customer PO captured ((auto) compare) → (auto) credit check → order accepted → (auto) MRP, work orders drafted, indents raised → production and quality → finished goods released → (auto) dispatch task → one action: packing list, invoice, IRN, e-way bill, test certificate → (auto) customer notified, POD requested → (auto) receivable, reminders, escalation, credit hold on next order.

**B. Plan to produce.** MRP explodes and nets → planned orders → planner schedules on the board → work order released ((auto) job cards with QR, issue list to stores, tooling request) → stores issues by scan → operator scans, starts, completes with quantities ((auto) next operation task) → downtime reasons route alerts → final inspection → finished stock → (auto) work order closes with actual cost and variance → (auto) shift report.

**C. Procure to pay.** Indent → approval by matrix → rate-contract PO or RFQ → comparison → PO approved and sent → (auto) acknowledgement and delivery reminders → gate entry → GRN ((auto) labels, QC hold) → inspection → accept/reject ((auto) debit note draft, vendor rating) → vendor bill ((auto) three-way match) → payment plan with MSME clock → payment ((auto) bank file, advice, TDS).

**D. Quality and complaints.** Inspection tasks → readings → out of tolerance → NCR → disposition → rework job card or scrap or return → repeat defect → CAPA with effectiveness check → calibration block.

**E. Maintenance.** PM tasks on schedule → slots on the board → breakdown from operator phone → (auto) alert, downtime clock, reschedule, delivery impact → ticket closed with cause and spares → history and MTBF/MTTR → tool life warning.

**F. Job work.** Outside operation reached → (auto) challan → gate out → material-at-vendor ledger → (auto) vendor reminders → receipt with loss → inspection → next operation → job-work bill matched → statutory clock escalation.

After flows A, B, C and F run on seed data, the accounting invariants in 9.2 must hold and the trial balance must balance.

---

## 12. Integrations

All behind adapter interfaces with a mock implementation each.

| System | Direction | Purpose |
| --- | --- | --- |
| WhatsApp Business API | Two-way | Tasks, approvals, alerts, documents; button taps and replies as actions |
| GSP (e-invoice, e-way bill, GSTIN lookup) | Two-way | Section 10 |
| Email (SMTP out, IMAP/webhook in) | Two-way | Documents out; enquiries, POs and vendor bills in |
| SMS | Out | Fallback and OTP |
| Tally (optional) | Out, limited in | Voucher and master export in Tally XML; outstanding import |
| Bank | Out and in | Payment file formats (configurable templates); statement import |
| MahiSys HRMS | In | Employees, attendance, roster, overtime |
| Barcode/QR printers and scanners | Local | Label templates (ZPL and PDF); camera and keyboard-wedge scanning |
| Weighbridge / scales | In | Serial or HTTP reading into gate entry and scrap booking |
| Machines (PLC / IoT gateway) | In | Piece count and run/stop status via MQTT or REST; optional add-on |
| OCR / document AI | In | Field extraction from POs and bills, always human-confirmed |

---

## 13. Design system

`design/app.css` is the source of truth. Match `design/png/*.png` side by side.

### 13.1 Tokens

| Token | Value | Use |
| --- | --- | --- |
| Deep blue | `#0B1D66` | Sidebar, dark panels, headings on tints |
| Sidebar end | `#081650` | Sidebar gradient end |
| Indigo (primary) | `#1800AD` | Primary buttons, links, active tabs |
| Indigo light | `#3B2FD9` | Gradients |
| Cyan (accent) | `#3DE2E5` | Active nav icon, tags, highlights on dark |
| Page background | `#F3F5FB` | App background |
| Card | `#FFFFFF`, border `#E4E8F3`, radius 16px | All cards |
| Text | `#141A33` primary, `#6B7499` secondary | |
| Success | `#12A46B` text, `#E3F6EE` / `#0E8F5C` pill | OK, released, on time |
| Danger | `#E0364C` text, `#FDE7EA` / `#C8253B` pill | Late, rejected, down |
| Warning | `#C77700` text, `#FFF1DC` / `#B56A00` pill | Watch, pending |
| Info | `#E9E6FF` / `#1800AD` and `#DDF8F9` / `#0B7F86` pills | Neutral states |
| Fonts | Space Grotesk (headings, KPI values), Inter (everything else) | |
| Base size | 15px body, 13.5px table, 26px page title, 30px KPI value | |

Status must never be shown by colour alone; every pill carries a word.

### 13.2 App shell

- Left sidebar 236px, deep-blue gradient, logo block "MahiSys ERP", nav items with rounded-square icons, active item on `#1B2F8A` with a cyan icon, a "CUSTOMISE" group at the bottom (Form Builder, Workflows, Reports). Nav order: Dashboard, Sales, Engineering, Planning, Purchase, Stores, Production, Job Work, Quality, Maintenance, Dispatch, GST e-Invoice, Costing, Accounts.
- Top bar 64px, white: global search (⌘K), company and plant switcher, notifications bell, user avatar.
- Page padding 24px 28px; 16px gaps.

### 13.3 Page patterns

1. **Dashboard page:** title + actions, KPI row (4 cards), main row (chart or table + dark attention panel), secondary row.
2. **List page:** title + actions, KPI row (optional), table card with filters, right-side context card.
3. **Document page:** header card (icon tile, title, subtitle, status pills, actions), tabs, two-column body (lines table + side panel).
4. **Board page:** grid/board (planning, shop floor) with a side panel.
5. **Builder page:** block palette, dotted canvas, properties panel (workflow and form builders).
6. **Operator mobile page:** single column, large buttons, numeric keypad, language switch.

### 13.4 Components

Button (default, primary, cyan), Card, KPI card, Pill, Table (uppercase 12px headers, 10px cell padding, right-aligned numbers), Tabs (underline), Field display box, Progress bar (gradient, amber, red), Dark panel with tag and action rows, List item with subtitle and right slot, Stepper/timeline with check marks, Board chip, Form controls, Modal, Drawer, Toast, Empty state.

### 13.5 Reference screens

`dashboard`, `sales`, `engineering`, `planning`, `purchase`, `stores`, `shopfloor`, `jobwork`, `quality`, `maintenance`, `dispatch`, `einvoice`, `finance` (Costing), `accounts`, `workflow`, `whatsapp` (message style). For screens without a reference, compose from the page patterns above.

---

## 14. Non-functional requirements

- **Performance:** list pages under 1.5 s at 100,000 rows with pagination; document save under 1 s excluding external calls; MRP for 5,000 items and 500 open orders as a background job with progress; dashboard under 1 s from read models.
- **Reliability:** outbox pattern for events; idempotent consumers; retry with backoff for integrations; nightly consistency checks (9.2 invariants, stock ledger vs cache).
- **Security:** hashed passwords (argon2), rate limiting, CSRF protection, input validation on client and server, encrypted secrets and integration credentials, signed URLs for files, session timeout, IP/device log, least-privilege defaults.
- **Privacy:** personal data limited to what is needed; export and delete procedures documented.
- **Backups:** daily database and file backups with a tested restore script; point-in-time recovery where the host allows.
- **Internationalisation:** all UI strings in catalogues; en, mr, hi for shop-floor, stores, gate and operator flows at minimum.
- **Accessibility:** keyboard navigation in office screens; contrast per tokens; touch targets ≥ 44px on mobile.
- **Data import:** Excel/CSV templates with validation and error reports for items, BOM, routing, customers, vendors, opening stock (lot-wise), open sales and purchase orders, ledgers and bill-wise outstanding.

---

## 15. Seed and demo data

Create a demo company used by all tests and by sales demos, matching the reference screens:

- Company: **Precision Components Pvt Ltd**, Chakan Plant, Maharashtra (GSTIN placeholder in state code 27). Two shifts.
- Machines: CNC-1, CNC-2, VMC-3, VMC-4, Press-2, Grinder-1, Bandsaw BS-1, Drill D-2.
- Items: Flange assembly FA-80 (BOM: Flange body 80NB from EN8 round bar 110 dia with routing 10 Sawing, 20 CNC turning, 30 VMC drilling, 40 Zinc plating outside, 50 Final inspection; Stud M16 x 60; Gasket spiral wound 80NB; packing box), Impeller casing SS316, Gear blank, Shaft, Housing, Bracket.
- Fictional parties as in the screens: customers Norvex Pumps, Tarkon Tractors; vendors Halvora Steels, Quorra Castings (MSME), Brixel Platers (MSME), Zentiq Fasteners, Mivon Heat Treat.
- Documents: the orders, work orders, challans, NCR and invoice numbers shown in the screens (SO-2284, SO-2291, WO-1042, JC-0611, NCR-0193, INV-1127 and so on), with accounting figures that produce a balanced trial balance.

All names and numbers are fictional sample data.

---

## 16. Build order

Everything in section 1.1 is in scope. Build in this order because later steps depend on earlier ones. Finish each step's tests before starting the next.

1. **Foundation:** repo, tooling, CI, Docker Compose, design tokens, UI kit, app shell, auth, roles and permissions, organisation structure, audit log, files, settings, i18n.
2. **Customisation engine:** custom fields, number series, form layouts, print templates, saved views, list framework, import framework.
3. **Event outbox, task engine, notifications, workflow builder** with mock channel adapters; role home screens.
4. **Masters and engineering:** items, BOM, routing, drawings, ECN, customers, vendors, price lists, taxes.
5. **Stores core:** stock ledger, lots, warehouses, valuation, GRN, issue, transfer, counts.
6. **Accounts core:** chart of accounts, vouchers, posting service, ledger, trial balance, P&L, balance sheet, period lock. Wire stores postings.
7. **Purchase:** indent → RFQ → PO → gate → GRN → bill → three-way match → payment, with tasks and postings.
8. **Sales and costing:** enquiry → cost sheet → quotation → PO compare → order, credit check.
9. **Planning:** MRP, capacity, scheduling board, work-order release.
10. **Production and shop floor:** job cards, operator PWA with offline queue, downtime, OEE, WIP postings, job costing.
11. **Job work**, then **Quality**, then **Maintenance and tooling**.
12. **Dispatch, invoice, GST e-invoice and e-way bill** with the mock GSP adapter, then the real adapter.
13. **Finance operations:** receivables, payables, MSME clock, TDS, bank reconciliation, GST registers and return data.
14. **Owner dashboard, MIS, report builder, WhatsApp digest and query handler.**
15. **Compliance module, portals, HRMS adapter, optional Tally adapter, machine/weighbridge adapters.**
16. **Hardening:** performance, security review, backup/restore, customer provisioning script, RUNBOOK.

After each step: run all tests, compare screens to `design/png/` side by side, fix visual differences, update `docs/DECISIONS.md` and `docs/API.md`.

---

## 17. Testing and definition of done

### 17.1 Required tests

- **Unit (packages/domain):** cost sheet, MRP explosion and netting, lot sizing, weighted-average and FIFO valuation, GST split and rounding, posting rules (each row of 9.2), SLA due-time on working calendars, MSME due date, OEE, e-way bill validity, number series.
- **Integration (API + DB):** each module's document lifecycle, permissions per role, approval matrix, event → task → reminder → escalation with a fake clock, idempotent event replay, e-invoice with the mock GSP including timeout and duplicate protection.
- **End-to-end (browser):** flows A to F in section 11 on seed data; operator PWA offline then online.
- **Invariants:** trial balance balances; inventory ledger = stock value; control accounts = open documents; stock never negative; one released revision per item.

### 17.2 Definition of done per module

- [ ] Screens match the design tokens, page patterns and reference screens
- [ ] Server-side permissions on every action and scope
- [ ] Custom fields, form layouts, print templates and workflows work on its documents
- [ ] Domain events emitted for every transition; seeded task rules fire and auto-close
- [ ] Postings (where applicable) balanced and reconciled
- [ ] Audit trail on all writes
- [ ] Lists have pagination, sort, filter, saved views and Excel export
- [ ] Import template (where the module has masters or opening data)
- [ ] Shop-floor facing text available in en / mr / hi
- [ ] Unit, integration and end-to-end tests pass
- [ ] Seed data present for demo

---

## 18. Decisions MahiSys still needs to make

Proceed with the stated default; do not block on these.

| # | Decision | Default used in this spec |
| --- | --- | --- |
| 1 | Single instance per customer or multi-tenant | Single instance (as HRMS) |
| 2 | Standalone product or the manufacturing pack of MahiSys Business OS | Standalone, own repo |
| 3 | Technology stack | Same as HRMS if available, else section 3.2 |
| 4 | GST Suvidha Provider for e-invoice and e-way bill | Mock adapter until chosen |
| 5 | WhatsApp provider (BSP or direct Meta Cloud API) | Mock adapter until chosen |
| 6 | Keep Tally sync as an option | Yes, optional adapter, built last |
| 7 | Machine / IoT integration in v1 or paid add-on | Add-on, adapter interface only in v1 |
| 8 | First sub-sector preset to polish for demos | Machined and auto components |
| 9 | Shop-floor languages at launch | English, Marathi, Hindi |
| 10 | A chartered accountant to verify statutory defaults (GST, e-invoice, e-way bill, MSME, TDS) | Required before any customer go-live |

---

## 19. How to work on this repository (instructions to Claude Code)

- Start every session by reading this file and `docs/DECISIONS.md`.
- Work one build-order step at a time. Propose a short plan for the step, then implement, then run tests, then summarise what changed.
- Keep pull requests small and scoped to one module or service.
- Write migrations for every schema change; never edit an applied migration.
- Do not add dependencies without a line in `docs/DECISIONS.md` saying why.
- Do not weaken a rule in section 2 to make a test pass; fix the code.
- When a statutory value is needed, read it from settings and seed a default flagged `needs_verification = true`.
- When the design is silent, reuse an existing page pattern; do not invent a new layout.
- Never commit secrets. Use `.env.example` for configuration keys.
