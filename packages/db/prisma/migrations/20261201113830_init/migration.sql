-- CreateTable
CREATE TABLE "company" (
    "id" UUID NOT NULL,
    "name" TEXT NOT NULL,
    "legal_name" TEXT NOT NULL,
    "pan" TEXT,
    "cin" TEXT,
    "base_currency" TEXT NOT NULL DEFAULT 'INR',
    "einvoice_applicable" BOOLEAN NOT NULL DEFAULT false,
    "allow_negative_stock" BOOLEAN NOT NULL DEFAULT false,
    "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMP(3) NOT NULL,
    "custom" JSONB NOT NULL DEFAULT '{}',

    CONSTRAINT "company_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "gst_registration" (
    "id" UUID NOT NULL,
    "company_id" UUID NOT NULL,
    "gstin" TEXT NOT NULL,
    "state_code" TEXT NOT NULL,
    "state_name" TEXT NOT NULL,
    "legal_name" TEXT NOT NULL,
    "address" TEXT NOT NULL,
    "pincode" TEXT NOT NULL,
    "is_default" BOOLEAN NOT NULL DEFAULT false,
    "gsp_mode" TEXT NOT NULL DEFAULT 'sandbox',
    "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMP(3) NOT NULL,
    "custom" JSONB NOT NULL DEFAULT '{}',

    CONSTRAINT "gst_registration_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "plant" (
    "id" UUID NOT NULL,
    "company_id" UUID NOT NULL,
    "gst_registration_id" UUID NOT NULL,
    "code" TEXT NOT NULL,
    "name" TEXT NOT NULL,
    "address" TEXT,
    "working_calendar_id" UUID,
    "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMP(3) NOT NULL,
    "custom" JSONB NOT NULL DEFAULT '{}',

    CONSTRAINT "plant_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "warehouse" (
    "id" UUID NOT NULL,
    "company_id" UUID NOT NULL,
    "plant_id" UUID NOT NULL,
    "code" TEXT NOT NULL,
    "name" TEXT NOT NULL,
    "kind" TEXT NOT NULL DEFAULT 'stores',
    "party_id" UUID,
    "is_valued" BOOLEAN NOT NULL DEFAULT true,
    "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMP(3) NOT NULL,
    "custom" JSONB NOT NULL DEFAULT '{}',

    CONSTRAINT "warehouse_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "bin" (
    "id" UUID NOT NULL,
    "company_id" UUID NOT NULL,
    "warehouse_id" UUID NOT NULL,
    "code" TEXT NOT NULL,
    "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "bin_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "department" (
    "id" UUID NOT NULL,
    "company_id" UUID NOT NULL,
    "plant_id" UUID,
    "code" TEXT NOT NULL,
    "name" TEXT NOT NULL,
    "head_role" TEXT,
    "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "department_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "working_calendar" (
    "id" UUID NOT NULL,
    "company_id" UUID NOT NULL,
    "name" TEXT NOT NULL,
    "shifts" JSONB NOT NULL,
    "working_weekdays" INTEGER[],
    "holidays" TEXT[],
    "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "working_calendar_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "shift" (
    "id" UUID NOT NULL,
    "company_id" UUID NOT NULL,
    "plant_id" UUID NOT NULL,
    "code" TEXT NOT NULL,
    "name" TEXT NOT NULL,
    "start_time" TEXT NOT NULL,
    "end_time" TEXT NOT NULL,
    "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "shift_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "work_centre" (
    "id" UUID NOT NULL,
    "company_id" UUID NOT NULL,
    "plant_id" UUID NOT NULL,
    "code" TEXT NOT NULL,
    "name" TEXT NOT NULL,
    "hourly_rate_paise" BIGINT NOT NULL DEFAULT 0,
    "labour_rate_paise" BIGINT NOT NULL DEFAULT 0,
    "is_outside" BOOLEAN NOT NULL DEFAULT false,
    "available_minutes_per_day" INTEGER NOT NULL DEFAULT 960,
    "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMP(3) NOT NULL,
    "custom" JSONB NOT NULL DEFAULT '{}',

    CONSTRAINT "work_centre_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "machine" (
    "id" UUID NOT NULL,
    "company_id" UUID NOT NULL,
    "plant_id" UUID NOT NULL,
    "work_centre_id" UUID NOT NULL,
    "parent_id" UUID,
    "code" TEXT NOT NULL,
    "name" TEXT NOT NULL,
    "status" TEXT NOT NULL DEFAULT 'running',
    "run_hours" DECIMAL(18,4) NOT NULL DEFAULT 0,
    "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMP(3) NOT NULL,
    "custom" JSONB NOT NULL DEFAULT '{}',

    CONSTRAINT "machine_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "user" (
    "id" UUID NOT NULL,
    "company_id" UUID NOT NULL,
    "name" TEXT NOT NULL,
    "email" TEXT,
    "mobile" TEXT,
    "password_hash" TEXT,
    "totp_secret" TEXT,
    "locale" TEXT NOT NULL DEFAULT 'en',
    "realm" TEXT NOT NULL DEFAULT 'staff',
    "party_id" UUID,
    "active" BOOLEAN NOT NULL DEFAULT true,
    "digest_time" TEXT,
    "last_login_at" TIMESTAMP(3),
    "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMP(3) NOT NULL,
    "custom" JSONB NOT NULL DEFAULT '{}',

    CONSTRAINT "user_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "role" (
    "id" UUID NOT NULL,
    "company_id" UUID NOT NULL,
    "code" TEXT NOT NULL,
    "name" TEXT NOT NULL,
    "head_role" TEXT,
    "is_system" BOOLEAN NOT NULL DEFAULT true,
    "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "role_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "permission" (
    "id" UUID NOT NULL,
    "role_id" UUID NOT NULL,
    "resource" TEXT NOT NULL,
    "action" TEXT NOT NULL,
    "scope" TEXT NOT NULL DEFAULT 'company',

    CONSTRAINT "permission_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "field_permission" (
    "id" UUID NOT NULL,
    "company_id" UUID NOT NULL,
    "role_code" TEXT NOT NULL,
    "resource" TEXT NOT NULL,
    "field" TEXT NOT NULL,
    "access" TEXT NOT NULL,

    CONSTRAINT "field_permission_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "role_assignment" (
    "id" UUID NOT NULL,
    "company_id" UUID NOT NULL,
    "user_id" UUID NOT NULL,
    "role_code" TEXT NOT NULL,
    "plant_id" UUID,
    "warehouse_id" UUID,

    CONSTRAINT "role_assignment_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "roster" (
    "id" UUID NOT NULL,
    "company_id" UUID NOT NULL,
    "plant_id" UUID NOT NULL,
    "role_code" TEXT NOT NULL,
    "shift_code" TEXT,
    "user_id" UUID NOT NULL,
    "backup_user_id" UUID,
    "valid_from" DATE NOT NULL,
    "valid_to" DATE,

    CONSTRAINT "roster_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "session" (
    "id" TEXT NOT NULL,
    "user_id" UUID NOT NULL,
    "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "expires_at" TIMESTAMP(3) NOT NULL,
    "ip" TEXT,
    "device" TEXT,

    CONSTRAINT "session_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "otp_challenge" (
    "id" UUID NOT NULL,
    "mobile" TEXT NOT NULL,
    "code_hash" TEXT NOT NULL,
    "expires_at" TIMESTAMP(3) NOT NULL,
    "attempts" INTEGER NOT NULL DEFAULT 0,
    "consumed" BOOLEAN NOT NULL DEFAULT false,
    "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "otp_challenge_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "audit_log" (
    "id" BIGSERIAL NOT NULL,
    "company_id" UUID,
    "at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "actor_id" UUID,
    "entity_type" TEXT NOT NULL,
    "entity_id" TEXT NOT NULL,
    "action" TEXT NOT NULL,
    "old_value" JSONB,
    "new_value" JSONB,
    "ip" TEXT,
    "device" TEXT,
    "request_id" TEXT,

    CONSTRAINT "audit_log_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "setting" (
    "id" UUID NOT NULL,
    "company_id" UUID NOT NULL,
    "key" TEXT NOT NULL,
    "value" JSONB NOT NULL,
    "effective_from" DATE NOT NULL,
    "effective_to" DATE,
    "needs_verification" BOOLEAN NOT NULL DEFAULT false,
    "note" TEXT,
    "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "setting_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "tax_rate" (
    "id" UUID NOT NULL,
    "company_id" UUID NOT NULL,
    "code" TEXT NOT NULL,
    "gst_percent" DECIMAL(7,4) NOT NULL,
    "cess_percent" DECIMAL(7,4) NOT NULL DEFAULT 0,
    "effective_from" DATE NOT NULL,
    "effective_to" DATE,
    "needs_verification" BOOLEAN NOT NULL DEFAULT true,

    CONSTRAINT "tax_rate_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "field_definition" (
    "id" UUID NOT NULL,
    "company_id" UUID NOT NULL,
    "entity_type" TEXT NOT NULL,
    "key" TEXT NOT NULL,
    "label" TEXT NOT NULL,
    "type" TEXT NOT NULL,
    "options" JSONB,
    "required" BOOLEAN NOT NULL DEFAULT false,
    "searchable" BOOLEAN NOT NULL DEFAULT false,
    "sort_order" INTEGER NOT NULL DEFAULT 0,
    "active" BOOLEAN NOT NULL DEFAULT true,
    "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "field_definition_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "form_layout" (
    "id" UUID NOT NULL,
    "company_id" UUID NOT NULL,
    "entity_type" TEXT NOT NULL,
    "role_code" TEXT,
    "layout" JSONB NOT NULL,
    "version" INTEGER NOT NULL DEFAULT 1,
    "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "form_layout_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "number_series" (
    "id" UUID NOT NULL,
    "company_id" UUID NOT NULL,
    "doc_type" TEXT NOT NULL,
    "plant_id" UUID,
    "prefix" TEXT NOT NULL,
    "separator" TEXT NOT NULL DEFAULT '-',
    "padding" INTEGER NOT NULL DEFAULT 4,
    "include_fy" BOOLEAN NOT NULL DEFAULT false,
    "reset_rule" TEXT NOT NULL DEFAULT 'never',
    "current_fy" TEXT,
    "current_value" INTEGER NOT NULL DEFAULT 0,
    "gap_free" BOOLEAN NOT NULL DEFAULT false,

    CONSTRAINT "number_series_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "print_template" (
    "id" UUID NOT NULL,
    "company_id" UUID NOT NULL,
    "doc_type" TEXT NOT NULL,
    "name" TEXT NOT NULL,
    "html" TEXT NOT NULL,
    "is_default" BOOLEAN NOT NULL DEFAULT false,
    "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "print_template_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "saved_view" (
    "id" UUID NOT NULL,
    "company_id" UUID NOT NULL,
    "user_id" UUID,
    "entity_type" TEXT NOT NULL,
    "name" TEXT NOT NULL,
    "config" JSONB NOT NULL,
    "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "saved_view_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "report_definition" (
    "id" UUID NOT NULL,
    "company_id" UUID NOT NULL,
    "name" TEXT NOT NULL,
    "dataset" TEXT NOT NULL,
    "config" JSONB NOT NULL,
    "schedule" JSONB,
    "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "report_definition_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "approval_rule" (
    "id" UUID NOT NULL,
    "company_id" UUID NOT NULL,
    "doc_type" TEXT NOT NULL,
    "plant_id" UUID,
    "category" TEXT,
    "min_paise" BIGINT NOT NULL DEFAULT 0,
    "max_paise" BIGINT,
    "approver_roles" TEXT[],
    "active" BOOLEAN NOT NULL DEFAULT true,

    CONSTRAINT "approval_rule_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "approval_request" (
    "id" UUID NOT NULL,
    "company_id" UUID NOT NULL,
    "entity_type" TEXT NOT NULL,
    "entity_id" UUID NOT NULL,
    "level" INTEGER NOT NULL DEFAULT 1,
    "approver_roles" TEXT[],
    "status" TEXT NOT NULL DEFAULT 'pending',
    "decided_by" UUID,
    "decided_at" TIMESTAMP(3),
    "note" TEXT,
    "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "approval_request_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "file" (
    "id" UUID NOT NULL,
    "company_id" UUID NOT NULL,
    "entity_type" TEXT,
    "entity_id" UUID,
    "name" TEXT NOT NULL,
    "mime" TEXT NOT NULL,
    "size" INTEGER NOT NULL,
    "storage_key" TEXT NOT NULL,
    "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "created_by" UUID,

    CONSTRAINT "file_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "import_job" (
    "id" UUID NOT NULL,
    "company_id" UUID NOT NULL,
    "kind" TEXT NOT NULL,
    "status" TEXT NOT NULL DEFAULT 'queued',
    "total_rows" INTEGER NOT NULL DEFAULT 0,
    "ok_rows" INTEGER NOT NULL DEFAULT 0,
    "errors" JSONB NOT NULL DEFAULT '[]',
    "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "created_by" UUID,

    CONSTRAINT "import_job_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "outbox_event" (
    "id" UUID NOT NULL,
    "type" TEXT NOT NULL,
    "occurred_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "company_id" UUID NOT NULL,
    "plant_id" UUID,
    "actor_id" UUID,
    "entity_type" TEXT NOT NULL,
    "entity_id" TEXT NOT NULL,
    "payload" JSONB NOT NULL DEFAULT '{}',
    "dispatched_at" TIMESTAMP(3),
    "attempts" INTEGER NOT NULL DEFAULT 0,
    "last_error" TEXT,

    CONSTRAINT "outbox_event_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "event_consumption" (
    "event_id" UUID NOT NULL,
    "consumer" TEXT NOT NULL,
    "at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "event_consumption_pkey" PRIMARY KEY ("event_id","consumer")
);

-- CreateTable
CREATE TABLE "task" (
    "id" UUID NOT NULL,
    "company_id" UUID NOT NULL,
    "plant_id" UUID,
    "type" TEXT NOT NULL,
    "title" TEXT NOT NULL,
    "entity_type" TEXT,
    "entity_id" TEXT,
    "owner_role" TEXT NOT NULL,
    "owner_user_id" UUID,
    "backup_user_id" UUID,
    "status" TEXT NOT NULL DEFAULT 'open',
    "priority" TEXT NOT NULL DEFAULT 'normal',
    "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "created_by" UUID,
    "due_at" TIMESTAMP(3) NOT NULL,
    "done_at" TIMESTAMP(3),
    "closed_by_event_id" UUID,
    "source_event_id" UUID,
    "closes_on" TEXT[],
    "impact_amount_paise" BIGINT,
    "impact_date" TIMESTAMP(3),
    "escalation_level" INTEGER NOT NULL DEFAULT 0,
    "rule_id" UUID,
    "next_reminder_at" TIMESTAMP(3),
    "next_escalation_at" TIMESTAMP(3),
    "actions" TEXT[],
    "context" JSONB NOT NULL DEFAULT '{}',

    CONSTRAINT "task_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "task_event" (
    "id" UUID NOT NULL,
    "task_id" UUID NOT NULL,
    "kind" TEXT NOT NULL,
    "at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "channel" TEXT,
    "to_user_id" UUID,
    "note" TEXT,

    CONSTRAINT "task_event_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "sla_rule" (
    "id" UUID NOT NULL,
    "company_id" UUID NOT NULL,
    "task_type" TEXT NOT NULL,
    "plant_id" UUID,
    "due_after_minutes" INTEGER NOT NULL,
    "calendar" TEXT NOT NULL DEFAULT 'working',
    "reminder_offsets" INTEGER[],
    "overdue_repeat_minutes" INTEGER NOT NULL DEFAULT 240,
    "escalation_steps" JSONB NOT NULL,
    "channels" TEXT[],
    "quiet_hours" BOOLEAN NOT NULL DEFAULT true,
    "critical" BOOLEAN NOT NULL DEFAULT false,

    CONSTRAINT "sla_rule_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "workflow_rule" (
    "id" UUID NOT NULL,
    "company_id" UUID NOT NULL,
    "key" TEXT NOT NULL,
    "name" TEXT NOT NULL,
    "trigger_event" TEXT NOT NULL,
    "conditions" JSONB NOT NULL DEFAULT '[]',
    "actions" JSONB NOT NULL DEFAULT '[]',
    "active" BOOLEAN NOT NULL DEFAULT true,
    "version" INTEGER NOT NULL DEFAULT 1,
    "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "created_by" UUID,

    CONSTRAINT "workflow_rule_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "notification_log" (
    "id" UUID NOT NULL,
    "company_id" UUID NOT NULL,
    "channel" TEXT NOT NULL,
    "to" TEXT NOT NULL,
    "template" TEXT NOT NULL,
    "payload" JSONB NOT NULL,
    "status" TEXT NOT NULL DEFAULT 'queued',
    "provider_ref" TEXT,
    "sent_at" TIMESTAMP(3),
    "error" TEXT,
    "dedupe_key" TEXT,
    "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "notification_log_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "uom" (
    "id" UUID NOT NULL,
    "company_id" UUID NOT NULL,
    "code" TEXT NOT NULL,
    "name" TEXT NOT NULL,
    "decimals" INTEGER NOT NULL DEFAULT 0,

    CONSTRAINT "uom_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "item_category" (
    "id" UUID NOT NULL,
    "company_id" UUID NOT NULL,
    "code" TEXT NOT NULL,
    "name" TEXT NOT NULL,
    "inventory_account_key" TEXT NOT NULL DEFAULT 'inventory_raw',

    CONSTRAINT "item_category_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "item" (
    "id" UUID NOT NULL,
    "company_id" UUID NOT NULL,
    "code" TEXT NOT NULL,
    "name" TEXT NOT NULL,
    "type" TEXT NOT NULL,
    "category_id" UUID,
    "uom" TEXT NOT NULL,
    "uom_conversions" JSONB NOT NULL DEFAULT '[]',
    "hsn" TEXT,
    "gst_percent" DECIMAL(7,4) NOT NULL DEFAULT 18,
    "valuation_method" TEXT NOT NULL DEFAULT 'weighted_average',
    "inspection_required" BOOLEAN NOT NULL DEFAULT false,
    "reorder_level" DECIMAL(18,4) NOT NULL DEFAULT 0,
    "min_qty" DECIMAL(18,4) NOT NULL DEFAULT 0,
    "max_qty" DECIMAL(18,4) NOT NULL DEFAULT 0,
    "safety_stock" DECIMAL(18,4) NOT NULL DEFAULT 0,
    "lead_time_days" INTEGER NOT NULL DEFAULT 0,
    "lot_sizing" JSONB NOT NULL DEFAULT '{"kind":"lot_for_lot"}',
    "make_or_buy" TEXT NOT NULL DEFAULT 'buy',
    "production_mode" TEXT NOT NULL DEFAULT 'make_to_order',
    "tracking" TEXT NOT NULL DEFAULT 'lot',
    "shelf_life_days" INTEGER,
    "standard_cost_paise" BIGINT NOT NULL DEFAULT 0,
    "rejection_limit_percent" DECIMAL(7,4) NOT NULL DEFAULT 2,
    "last_purchase_rate_paise" BIGINT NOT NULL DEFAULT 0,
    "active" BOOLEAN NOT NULL DEFAULT true,
    "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "created_by" UUID,
    "updated_at" TIMESTAMP(3) NOT NULL,
    "updated_by" UUID,
    "custom" JSONB NOT NULL DEFAULT '{}',

    CONSTRAINT "item_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "bom" (
    "id" UUID NOT NULL,
    "company_id" UUID NOT NULL,
    "item_id" UUID NOT NULL,
    "revision" INTEGER NOT NULL DEFAULT 1,
    "kind" TEXT NOT NULL DEFAULT 'bom',
    "base_qty" DECIMAL(18,4) NOT NULL DEFAULT 1,
    "yield_percent" DECIMAL(7,4) NOT NULL DEFAULT 100,
    "status" TEXT NOT NULL DEFAULT 'draft',
    "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "bom_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "bom_line" (
    "id" UUID NOT NULL,
    "bom_id" UUID NOT NULL,
    "child_item_id" UUID NOT NULL,
    "qty" DECIMAL(18,4) NOT NULL,
    "uom" TEXT NOT NULL,
    "scrap_percent" DECIMAL(7,4) NOT NULL DEFAULT 0,
    "line_kind" TEXT NOT NULL DEFAULT 'made',
    "operation_seq" INTEGER,
    "alternates" UUID[],

    CONSTRAINT "bom_line_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "routing" (
    "id" UUID NOT NULL,
    "company_id" UUID NOT NULL,
    "item_id" UUID NOT NULL,
    "revision" INTEGER NOT NULL DEFAULT 1,
    "status" TEXT NOT NULL DEFAULT 'released',
    "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "routing_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "routing_operation" (
    "id" UUID NOT NULL,
    "routing_id" UUID NOT NULL,
    "seq" INTEGER NOT NULL,
    "name" TEXT NOT NULL,
    "work_centre_id" UUID NOT NULL,
    "setup_minutes" DECIMAL(18,4) NOT NULL DEFAULT 0,
    "cycle_minutes" DECIMAL(18,4) NOT NULL DEFAULT 0,
    "is_outside" BOOLEAN NOT NULL DEFAULT false,
    "jobwork_vendor_id" UUID,
    "jobwork_rate_paise" BIGINT NOT NULL DEFAULT 0,
    "inspection_plan_id" UUID,
    "is_inspection_point" BOOLEAN NOT NULL DEFAULT false,

    CONSTRAINT "routing_operation_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "drawing" (
    "id" UUID NOT NULL,
    "company_id" UUID NOT NULL,
    "item_id" UUID NOT NULL,
    "number" TEXT NOT NULL,
    "title" TEXT NOT NULL,
    "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "drawing_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "drawing_revision" (
    "id" UUID NOT NULL,
    "drawing_id" UUID NOT NULL,
    "revision" TEXT NOT NULL,
    "status" TEXT NOT NULL DEFAULT 'draft',
    "file_id" UUID,
    "released_at" TIMESTAMP(3),
    "ecn_id" UUID,
    "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "drawing_revision_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "ecn" (
    "id" UUID NOT NULL,
    "company_id" UUID NOT NULL,
    "doc_no" TEXT NOT NULL,
    "doc_date" DATE NOT NULL,
    "item_id" UUID NOT NULL,
    "description" TEXT NOT NULL,
    "from_revision" TEXT,
    "to_revision" TEXT NOT NULL,
    "status" TEXT NOT NULL DEFAULT 'draft',
    "wip_decision" TEXT NOT NULL DEFAULT 'use_up',
    "impact" JSONB NOT NULL DEFAULT '{}',
    "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "created_by" UUID,
    "custom" JSONB NOT NULL DEFAULT '{}',

    CONSTRAINT "ecn_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "customer" (
    "id" UUID NOT NULL,
    "company_id" UUID NOT NULL,
    "code" TEXT NOT NULL,
    "name" TEXT NOT NULL,
    "gstin" TEXT,
    "state_code" TEXT NOT NULL,
    "billing_address" TEXT,
    "shipping_address" TEXT,
    "pincode" TEXT,
    "credit_limit_paise" BIGINT NOT NULL DEFAULT 0,
    "credit_days" INTEGER NOT NULL DEFAULT 30,
    "margin_floor_percent" DECIMAL(7,4),
    "whatsapp" TEXT,
    "email" TEXT,
    "ledger_account_id" UUID,
    "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMP(3) NOT NULL,
    "custom" JSONB NOT NULL DEFAULT '{}',

    CONSTRAINT "customer_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "customer_contact" (
    "id" UUID NOT NULL,
    "customer_id" UUID NOT NULL,
    "name" TEXT NOT NULL,
    "mobile" TEXT,
    "email" TEXT,
    "role" TEXT,

    CONSTRAINT "customer_contact_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "customer_item_map" (
    "id" UUID NOT NULL,
    "company_id" UUID NOT NULL,
    "customer_id" UUID NOT NULL,
    "item_id" UUID NOT NULL,
    "customer_part_no" TEXT NOT NULL,

    CONSTRAINT "customer_item_map_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "vendor" (
    "id" UUID NOT NULL,
    "company_id" UUID NOT NULL,
    "code" TEXT NOT NULL,
    "name" TEXT NOT NULL,
    "gstin" TEXT,
    "state_code" TEXT NOT NULL,
    "address" TEXT,
    "msme_category" TEXT,
    "udyam_no" TEXT,
    "has_written_payment_agreement" BOOLEAN NOT NULL DEFAULT false,
    "agreed_credit_days" INTEGER NOT NULL DEFAULT 30,
    "tds_section" TEXT,
    "pan" TEXT,
    "whatsapp" TEXT,
    "email" TEXT,
    "rating_score" DECIMAL(7,2),
    "on_time_percent" DECIMAL(7,2),
    "quality_ppm" INTEGER,
    "ledger_account_id" UUID,
    "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMP(3) NOT NULL,
    "custom" JSONB NOT NULL DEFAULT '{}',

    CONSTRAINT "vendor_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "transporter" (
    "id" UUID NOT NULL,
    "company_id" UUID NOT NULL,
    "code" TEXT NOT NULL,
    "name" TEXT NOT NULL,
    "gstin" TEXT,
    "whatsapp" TEXT,

    CONSTRAINT "transporter_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "price_list" (
    "id" UUID NOT NULL,
    "company_id" UUID NOT NULL,
    "party_type" TEXT NOT NULL,
    "party_id" UUID NOT NULL,
    "item_id" UUID NOT NULL,
    "rate_paise" BIGINT NOT NULL,
    "valid_from" DATE NOT NULL,
    "valid_to" DATE,
    "is_rate_contract" BOOLEAN NOT NULL DEFAULT false,

    CONSTRAINT "price_list_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "tool" (
    "id" UUID NOT NULL,
    "company_id" UUID NOT NULL,
    "code" TEXT NOT NULL,
    "name" TEXT NOT NULL,
    "kind" TEXT NOT NULL,
    "life_limit" INTEGER NOT NULL,
    "life_unit" TEXT NOT NULL,
    "used_life" INTEGER NOT NULL DEFAULT 0,
    "warn_percent" INTEGER NOT NULL DEFAULT 90,
    "status" TEXT NOT NULL DEFAULT 'active',
    "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "tool_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "employee_ref" (
    "id" UUID NOT NULL,
    "company_id" UUID NOT NULL,
    "code" TEXT NOT NULL,
    "name" TEXT NOT NULL,
    "user_id" UUID,
    "skills" TEXT[],
    "hourly_cost_paise" BIGINT NOT NULL DEFAULT 0,
    "hrms_ref" TEXT,

    CONSTRAINT "employee_ref_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "fiscal_year" (
    "id" UUID NOT NULL,
    "company_id" UUID NOT NULL,
    "code" TEXT NOT NULL,
    "start_date" DATE NOT NULL,
    "end_date" DATE NOT NULL,
    "closed" BOOLEAN NOT NULL DEFAULT false,

    CONSTRAINT "fiscal_year_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "accounting_period" (
    "id" UUID NOT NULL,
    "company_id" UUID NOT NULL,
    "start_date" DATE NOT NULL,
    "end_date" DATE NOT NULL,
    "locked" BOOLEAN NOT NULL DEFAULT false,
    "locked_by" UUID,
    "locked_at" TIMESTAMP(3),

    CONSTRAINT "accounting_period_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "account_group" (
    "id" UUID NOT NULL,
    "company_id" UUID NOT NULL,
    "code" TEXT NOT NULL,
    "name" TEXT NOT NULL,
    "nature" TEXT NOT NULL,
    "parent_id" UUID,
    "is_gross_profit" BOOLEAN NOT NULL DEFAULT false,
    "sort_order" INTEGER NOT NULL DEFAULT 0,

    CONSTRAINT "account_group_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "ledger_account" (
    "id" UUID NOT NULL,
    "company_id" UUID NOT NULL,
    "code" TEXT NOT NULL,
    "name" TEXT NOT NULL,
    "group_id" UUID NOT NULL,
    "key" TEXT,
    "party_type" TEXT,
    "party_id" UUID,
    "is_control" BOOLEAN NOT NULL DEFAULT false,
    "is_bank" BOOLEAN NOT NULL DEFAULT false,
    "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "ledger_account_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "cost_centre" (
    "id" UUID NOT NULL,
    "company_id" UUID NOT NULL,
    "code" TEXT NOT NULL,
    "name" TEXT NOT NULL,

    CONSTRAINT "cost_centre_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "voucher" (
    "id" UUID NOT NULL,
    "company_id" UUID NOT NULL,
    "plant_id" UUID,
    "doc_no" TEXT NOT NULL,
    "doc_date" DATE NOT NULL,
    "voucher_type" TEXT NOT NULL,
    "narration" TEXT,
    "status" TEXT NOT NULL DEFAULT 'posted',
    "source_type" TEXT,
    "source_id" TEXT,
    "posting_event" TEXT,
    "reversal_of" UUID,
    "idempotency_key" TEXT,
    "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "created_by" UUID,

    CONSTRAINT "voucher_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "voucher_line" (
    "id" UUID NOT NULL,
    "voucher_id" UUID NOT NULL,
    "company_id" UUID NOT NULL,
    "doc_date" DATE NOT NULL,
    "account_id" UUID NOT NULL,
    "debit_paise" BIGINT NOT NULL DEFAULT 0,
    "credit_paise" BIGINT NOT NULL DEFAULT 0,
    "party_type" TEXT,
    "party_id" UUID,
    "cost_centre_id" UUID,
    "source_type" TEXT,
    "source_id" TEXT,
    "narration" TEXT,

    CONSTRAINT "voucher_line_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "posting_rule" (
    "id" UUID NOT NULL,
    "company_id" UUID NOT NULL,
    "account_key" TEXT NOT NULL,
    "category_code" TEXT,
    "plant_id" UUID,
    "account_id" UUID NOT NULL,

    CONSTRAINT "posting_rule_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "bank_account" (
    "id" UUID NOT NULL,
    "company_id" UUID NOT NULL,
    "ledger_account_id" UUID NOT NULL,
    "bank_name" TEXT NOT NULL,
    "account_no_masked" TEXT NOT NULL,
    "ifsc" TEXT NOT NULL,

    CONSTRAINT "bank_account_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "bank_statement_line" (
    "id" UUID NOT NULL,
    "company_id" UUID NOT NULL,
    "bank_account_id" UUID NOT NULL,
    "txn_date" DATE NOT NULL,
    "description" TEXT NOT NULL,
    "reference" TEXT,
    "debit_paise" BIGINT NOT NULL DEFAULT 0,
    "credit_paise" BIGINT NOT NULL DEFAULT 0,
    "matched_voucher_line_id" UUID,
    "imported_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "bank_statement_line_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "lot" (
    "id" UUID NOT NULL,
    "company_id" UUID NOT NULL,
    "item_id" UUID NOT NULL,
    "lot_no" TEXT NOT NULL,
    "heat_no" TEXT,
    "serial_no" TEXT,
    "mfg_date" DATE,
    "expiry_date" DATE,
    "qc_status" TEXT NOT NULL DEFAULT 'not_required',
    "source_type" TEXT,
    "source_id" TEXT,
    "parent_lot_ids" UUID[],
    "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "lot_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "stock_ledger_entry" (
    "id" BIGSERIAL NOT NULL,
    "company_id" UUID NOT NULL,
    "posting_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "doc_date" DATE NOT NULL,
    "item_id" UUID NOT NULL,
    "warehouse_id" UUID NOT NULL,
    "bin_id" UUID,
    "lot_id" UUID,
    "heat_no" TEXT,
    "qty_in" DECIMAL(18,4) NOT NULL DEFAULT 0,
    "qty_out" DECIMAL(18,4) NOT NULL DEFAULT 0,
    "rate_paise" BIGINT NOT NULL DEFAULT 0,
    "value_in_paise" BIGINT NOT NULL DEFAULT 0,
    "value_out_paise" BIGINT NOT NULL DEFAULT 0,
    "balance_qty" DECIMAL(18,4) NOT NULL DEFAULT 0,
    "balance_value_paise" BIGINT NOT NULL DEFAULT 0,
    "ref_type" TEXT NOT NULL,
    "ref_id" TEXT NOT NULL,
    "ref_line_id" TEXT,
    "idempotency_key" TEXT,
    "created_by" UUID,

    CONSTRAINT "stock_ledger_entry_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "stock_balance_cache" (
    "item_id" UUID NOT NULL,
    "warehouse_id" UUID NOT NULL,
    "lot_id" UUID NOT NULL,
    "company_id" UUID NOT NULL,
    "qty" DECIMAL(18,4) NOT NULL,
    "value_paise" BIGINT NOT NULL,
    "updated_at" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "stock_balance_cache_pkey" PRIMARY KEY ("item_id","warehouse_id","lot_id")
);

-- CreateTable
CREATE TABLE "gate_entry" (
    "id" UUID NOT NULL,
    "company_id" UUID NOT NULL,
    "plant_id" UUID NOT NULL,
    "doc_no" TEXT NOT NULL,
    "doc_date" DATE NOT NULL,
    "direction" TEXT NOT NULL,
    "vehicle_no" TEXT NOT NULL,
    "driver_name" TEXT,
    "party_type" TEXT,
    "party_id" UUID,
    "against_type" TEXT,
    "against_id" UUID,
    "party_doc_no" TEXT,
    "weight_kg" DECIMAL(18,4),
    "status" TEXT NOT NULL DEFAULT 'at_gate',
    "in_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "out_at" TIMESTAMP(3),
    "created_by" UUID,
    "custom" JSONB NOT NULL DEFAULT '{}',

    CONSTRAINT "gate_entry_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "grn" (
    "id" UUID NOT NULL,
    "company_id" UUID NOT NULL,
    "plant_id" UUID NOT NULL,
    "doc_no" TEXT NOT NULL,
    "doc_date" DATE NOT NULL,
    "vendor_id" UUID NOT NULL,
    "warehouse_id" UUID NOT NULL,
    "gate_entry_id" UUID,
    "vendor_invoice_no" TEXT,
    "status" TEXT NOT NULL DEFAULT 'draft',
    "source_type" TEXT,
    "source_id" TEXT,
    "revision" INTEGER NOT NULL DEFAULT 1,
    "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "created_by" UUID,
    "updated_at" TIMESTAMP(3) NOT NULL,
    "custom" JSONB NOT NULL DEFAULT '{}',

    CONSTRAINT "grn_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "grn_line" (
    "id" UUID NOT NULL,
    "grn_id" UUID NOT NULL,
    "po_line_id" UUID,
    "item_id" UUID NOT NULL,
    "ordered_qty" DECIMAL(18,4) NOT NULL DEFAULT 0,
    "received_qty" DECIMAL(18,4) NOT NULL,
    "accepted_qty" DECIMAL(18,4) NOT NULL DEFAULT 0,
    "rejected_qty" DECIMAL(18,4) NOT NULL DEFAULT 0,
    "uom" TEXT NOT NULL,
    "rate_paise" BIGINT NOT NULL,
    "lot_id" UUID,
    "heat_no" TEXT,
    "qc_status" TEXT NOT NULL DEFAULT 'not_required',

    CONSTRAINT "grn_line_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "material_issue" (
    "id" UUID NOT NULL,
    "company_id" UUID NOT NULL,
    "plant_id" UUID NOT NULL,
    "doc_no" TEXT NOT NULL,
    "doc_date" DATE NOT NULL,
    "work_order_id" UUID,
    "warehouse_id" UUID NOT NULL,
    "status" TEXT NOT NULL DEFAULT 'issued',
    "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "created_by" UUID,

    CONSTRAINT "material_issue_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "material_issue_line" (
    "id" UUID NOT NULL,
    "issue_id" UUID NOT NULL,
    "item_id" UUID NOT NULL,
    "lot_id" UUID,
    "qty" DECIMAL(18,4) NOT NULL,
    "value_paise" BIGINT NOT NULL DEFAULT 0,

    CONSTRAINT "material_issue_line_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "stock_transfer" (
    "id" UUID NOT NULL,
    "company_id" UUID NOT NULL,
    "doc_no" TEXT NOT NULL,
    "doc_date" DATE NOT NULL,
    "from_warehouse_id" UUID NOT NULL,
    "to_warehouse_id" UUID NOT NULL,
    "item_id" UUID NOT NULL,
    "lot_id" UUID,
    "qty" DECIMAL(18,4) NOT NULL,
    "status" TEXT NOT NULL DEFAULT 'done',
    "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "created_by" UUID,

    CONSTRAINT "stock_transfer_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "cycle_count" (
    "id" UUID NOT NULL,
    "company_id" UUID NOT NULL,
    "doc_no" TEXT NOT NULL,
    "doc_date" DATE NOT NULL,
    "warehouse_id" UUID NOT NULL,
    "status" TEXT NOT NULL DEFAULT 'scheduled',
    "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "cycle_count_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "cycle_count_line" (
    "id" UUID NOT NULL,
    "cycle_count_id" UUID NOT NULL,
    "item_id" UUID NOT NULL,
    "lot_id" UUID,
    "book_qty" DECIMAL(18,4) NOT NULL,
    "counted_qty" DECIMAL(18,4),

    CONSTRAINT "cycle_count_line_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "stock_reservation" (
    "id" UUID NOT NULL,
    "company_id" UUID NOT NULL,
    "item_id" UUID NOT NULL,
    "warehouse_id" UUID NOT NULL,
    "lot_id" UUID,
    "qty" DECIMAL(18,4) NOT NULL,
    "ref_type" TEXT NOT NULL,
    "ref_id" UUID NOT NULL,
    "status" TEXT NOT NULL DEFAULT 'active',

    CONSTRAINT "stock_reservation_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "indent" (
    "id" UUID NOT NULL,
    "company_id" UUID NOT NULL,
    "plant_id" UUID NOT NULL,
    "doc_no" TEXT NOT NULL,
    "doc_date" DATE NOT NULL,
    "origin" TEXT NOT NULL DEFAULT 'manual',
    "status" TEXT NOT NULL DEFAULT 'draft',
    "required_by" DATE,
    "value_paise" BIGINT NOT NULL DEFAULT 0,
    "source_type" TEXT,
    "source_id" TEXT,
    "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "created_by" UUID,
    "custom" JSONB NOT NULL DEFAULT '{}',

    CONSTRAINT "indent_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "indent_line" (
    "id" UUID NOT NULL,
    "indent_id" UUID NOT NULL,
    "item_id" UUID NOT NULL,
    "qty" DECIMAL(18,4) NOT NULL,
    "uom" TEXT NOT NULL,
    "est_rate_paise" BIGINT NOT NULL DEFAULT 0,
    "ordered_qty" DECIMAL(18,4) NOT NULL DEFAULT 0,

    CONSTRAINT "indent_line_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "rfq" (
    "id" UUID NOT NULL,
    "company_id" UUID NOT NULL,
    "doc_no" TEXT NOT NULL,
    "doc_date" DATE NOT NULL,
    "indent_id" UUID,
    "deadline" TIMESTAMP(3) NOT NULL,
    "status" TEXT NOT NULL DEFAULT 'open',
    "lines" JSONB NOT NULL,
    "vendor_ids" UUID[],
    "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "rfq_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "vendor_quote" (
    "id" UUID NOT NULL,
    "company_id" UUID NOT NULL,
    "rfq_id" UUID NOT NULL,
    "vendor_id" UUID NOT NULL,
    "item_id" UUID NOT NULL,
    "rate_paise" BIGINT NOT NULL,
    "lead_time_days" INTEGER NOT NULL,
    "freight_paise" BIGINT NOT NULL DEFAULT 0,
    "received_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "vendor_quote_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "purchase_order" (
    "id" UUID NOT NULL,
    "company_id" UUID NOT NULL,
    "plant_id" UUID NOT NULL,
    "doc_no" TEXT NOT NULL,
    "doc_date" DATE NOT NULL,
    "vendor_id" UUID NOT NULL,
    "status" TEXT NOT NULL DEFAULT 'draft',
    "revision" INTEGER NOT NULL DEFAULT 1,
    "payment_terms" TEXT,
    "committed_date" DATE,
    "acknowledged_at" TIMESTAMP(3),
    "total_paise" BIGINT NOT NULL DEFAULT 0,
    "source_type" TEXT,
    "source_id" TEXT,
    "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "created_by" UUID,
    "updated_at" TIMESTAMP(3) NOT NULL,
    "custom" JSONB NOT NULL DEFAULT '{}',

    CONSTRAINT "purchase_order_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "po_line" (
    "id" UUID NOT NULL,
    "po_id" UUID NOT NULL,
    "item_id" UUID NOT NULL,
    "qty" DECIMAL(18,4) NOT NULL,
    "uom" TEXT NOT NULL,
    "rate_paise" BIGINT NOT NULL,
    "gst_percent" DECIMAL(7,4) NOT NULL,
    "due_date" DATE NOT NULL,
    "received_qty" DECIMAL(18,4) NOT NULL DEFAULT 0,
    "indent_line_id" UUID,

    CONSTRAINT "po_line_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "vendor_bill" (
    "id" UUID NOT NULL,
    "company_id" UUID NOT NULL,
    "plant_id" UUID NOT NULL,
    "doc_no" TEXT NOT NULL,
    "doc_date" DATE NOT NULL,
    "vendor_id" UUID NOT NULL,
    "vendor_invoice_no" TEXT NOT NULL,
    "vendor_invoice_date" DATE NOT NULL,
    "acceptance_date" DATE NOT NULL,
    "po_id" UUID,
    "taxable_paise" BIGINT NOT NULL,
    "cgst_paise" BIGINT NOT NULL DEFAULT 0,
    "sgst_paise" BIGINT NOT NULL DEFAULT 0,
    "igst_paise" BIGINT NOT NULL DEFAULT 0,
    "tds_paise" BIGINT NOT NULL DEFAULT 0,
    "total_paise" BIGINT NOT NULL,
    "due_date" DATE NOT NULL,
    "match_status" TEXT NOT NULL DEFAULT 'pending',
    "match_result" JSONB NOT NULL DEFAULT '{}',
    "status" TEXT NOT NULL DEFAULT 'booked',
    "paid_paise" BIGINT NOT NULL DEFAULT 0,
    "kind" TEXT NOT NULL DEFAULT 'purchase',
    "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "created_by" UUID,
    "custom" JSONB NOT NULL DEFAULT '{}',

    CONSTRAINT "vendor_bill_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "vendor_bill_line" (
    "id" UUID NOT NULL,
    "bill_id" UUID NOT NULL,
    "po_line_id" UUID,
    "grn_line_id" UUID,
    "item_id" UUID NOT NULL,
    "qty" DECIMAL(18,4) NOT NULL,
    "rate_paise" BIGINT NOT NULL,
    "gst_percent" DECIMAL(7,4) NOT NULL,

    CONSTRAINT "vendor_bill_line_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "payment" (
    "id" UUID NOT NULL,
    "company_id" UUID NOT NULL,
    "doc_no" TEXT NOT NULL,
    "doc_date" DATE NOT NULL,
    "direction" TEXT NOT NULL,
    "party_type" TEXT NOT NULL,
    "party_id" UUID NOT NULL,
    "bank_ledger_id" UUID NOT NULL,
    "amount_paise" BIGINT NOT NULL,
    "tds_paise" BIGINT NOT NULL DEFAULT 0,
    "reference" TEXT,
    "allocations" JSONB NOT NULL DEFAULT '[]',
    "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "created_by" UUID,

    CONSTRAINT "payment_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "enquiry" (
    "id" UUID NOT NULL,
    "company_id" UUID NOT NULL,
    "plant_id" UUID NOT NULL,
    "doc_no" TEXT NOT NULL,
    "doc_date" DATE NOT NULL,
    "customer_id" UUID NOT NULL,
    "channel" TEXT NOT NULL DEFAULT 'manual',
    "status" TEXT NOT NULL DEFAULT 'open',
    "required_by" DATE,
    "owner_user_id" UUID,
    "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "created_by" UUID,
    "custom" JSONB NOT NULL DEFAULT '{}',

    CONSTRAINT "enquiry_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "enquiry_line" (
    "id" UUID NOT NULL,
    "enquiry_id" UUID NOT NULL,
    "item_id" UUID,
    "description" TEXT NOT NULL,
    "qty" DECIMAL(18,4) NOT NULL,
    "uom" TEXT NOT NULL,
    "needs_feasibility" BOOLEAN NOT NULL DEFAULT false,

    CONSTRAINT "enquiry_line_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "cost_sheet" (
    "id" UUID NOT NULL,
    "company_id" UUID NOT NULL,
    "enquiry_line_id" UUID,
    "item_id" UUID NOT NULL,
    "version" INTEGER NOT NULL DEFAULT 1,
    "quantity" DECIMAL(18,4) NOT NULL,
    "input" JSONB NOT NULL,
    "result" JSONB NOT NULL,
    "unit_price_paise" BIGINT NOT NULL,
    "margin_percent" DECIMAL(7,4) NOT NULL,
    "margin_below_floor" BOOLEAN NOT NULL DEFAULT false,
    "status" TEXT NOT NULL DEFAULT 'draft',
    "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "created_by" UUID,

    CONSTRAINT "cost_sheet_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "quotation" (
    "id" UUID NOT NULL,
    "company_id" UUID NOT NULL,
    "plant_id" UUID NOT NULL,
    "doc_no" TEXT NOT NULL,
    "doc_date" DATE NOT NULL,
    "revision" INTEGER NOT NULL DEFAULT 1,
    "customer_id" UUID NOT NULL,
    "enquiry_id" UUID,
    "valid_until" DATE NOT NULL,
    "payment_terms" TEXT,
    "status" TEXT NOT NULL DEFAULT 'draft',
    "total_paise" BIGINT NOT NULL DEFAULT 0,
    "sent_at" TIMESTAMP(3),
    "source_type" TEXT,
    "source_id" TEXT,
    "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "created_by" UUID,
    "custom" JSONB NOT NULL DEFAULT '{}',

    CONSTRAINT "quotation_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "quotation_line" (
    "id" UUID NOT NULL,
    "quotation_id" UUID NOT NULL,
    "item_id" UUID NOT NULL,
    "qty" DECIMAL(18,4) NOT NULL,
    "uom" TEXT NOT NULL,
    "rate_paise" BIGINT NOT NULL,
    "gst_percent" DECIMAL(7,4) NOT NULL,
    "delivery_date" DATE NOT NULL,
    "cost_sheet_id" UUID,

    CONSTRAINT "quotation_line_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "customer_po" (
    "id" UUID NOT NULL,
    "company_id" UUID NOT NULL,
    "customer_id" UUID NOT NULL,
    "quotation_id" UUID,
    "po_no" TEXT NOT NULL,
    "po_date" DATE NOT NULL,
    "payment_terms" TEXT,
    "lines" JSONB NOT NULL,
    "comparison" JSONB NOT NULL DEFAULT '[]',
    "status" TEXT NOT NULL DEFAULT 'captured',
    "file_id" UUID,
    "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "customer_po_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "sales_order" (
    "id" UUID NOT NULL,
    "company_id" UUID NOT NULL,
    "plant_id" UUID NOT NULL,
    "doc_no" TEXT NOT NULL,
    "doc_date" DATE NOT NULL,
    "customer_id" UUID NOT NULL,
    "customer_po_id" UUID,
    "quotation_id" UUID,
    "status" TEXT NOT NULL DEFAULT 'draft',
    "production_mode" TEXT NOT NULL DEFAULT 'make_to_order',
    "payment_terms" TEXT,
    "total_paise" BIGINT NOT NULL DEFAULT 0,
    "promised_date" DATE,
    "at_risk" BOOLEAN NOT NULL DEFAULT false,
    "source_type" TEXT,
    "source_id" TEXT,
    "revision" INTEGER NOT NULL DEFAULT 1,
    "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "created_by" UUID,
    "updated_at" TIMESTAMP(3) NOT NULL,
    "custom" JSONB NOT NULL DEFAULT '{}',

    CONSTRAINT "sales_order_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "sales_order_line" (
    "id" UUID NOT NULL,
    "sales_order_id" UUID NOT NULL,
    "item_id" UUID NOT NULL,
    "qty" DECIMAL(18,4) NOT NULL,
    "uom" TEXT NOT NULL,
    "rate_paise" BIGINT NOT NULL,
    "gst_percent" DECIMAL(7,4) NOT NULL,
    "delivery_date" DATE NOT NULL,
    "dispatched_qty" DECIMAL(18,4) NOT NULL DEFAULT 0,

    CONSTRAINT "sales_order_line_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "mrp_run" (
    "id" UUID NOT NULL,
    "company_id" UUID NOT NULL,
    "plant_id" UUID NOT NULL,
    "kind" TEXT NOT NULL DEFAULT 'regenerative',
    "trigger" TEXT NOT NULL,
    "status" TEXT NOT NULL DEFAULT 'running',
    "progress" INTEGER NOT NULL DEFAULT 0,
    "result" JSONB NOT NULL DEFAULT '{}',
    "started_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "completed_at" TIMESTAMP(3),

    CONSTRAINT "mrp_run_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "planned_order" (
    "id" UUID NOT NULL,
    "company_id" UUID NOT NULL,
    "mrp_run_id" UUID NOT NULL,
    "item_id" UUID NOT NULL,
    "kind" TEXT NOT NULL,
    "qty" DECIMAL(18,4) NOT NULL,
    "start_date" DATE NOT NULL,
    "due_date" DATE NOT NULL,
    "pegged_to" TEXT[],
    "status" TEXT NOT NULL DEFAULT 'planned',
    "converted_type" TEXT,
    "converted_id" UUID,

    CONSTRAINT "planned_order_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "schedule_slot" (
    "id" UUID NOT NULL,
    "company_id" UUID NOT NULL,
    "machine_id" UUID NOT NULL,
    "kind" TEXT NOT NULL DEFAULT 'job',
    "job_card_id" UUID,
    "ref_id" UUID,
    "start_at" TIMESTAMP(3) NOT NULL,
    "end_at" TIMESTAMP(3) NOT NULL,
    "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "schedule_slot_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "work_order" (
    "id" UUID NOT NULL,
    "company_id" UUID NOT NULL,
    "plant_id" UUID NOT NULL,
    "doc_no" TEXT NOT NULL,
    "doc_date" DATE NOT NULL,
    "item_id" UUID NOT NULL,
    "qty" DECIMAL(18,4) NOT NULL,
    "uom" TEXT NOT NULL,
    "good_qty" DECIMAL(18,4) NOT NULL DEFAULT 0,
    "rejected_qty" DECIMAL(18,4) NOT NULL DEFAULT 0,
    "bom_id" UUID,
    "routing_id" UUID,
    "sales_order_id" UUID,
    "sales_order_line_id" UUID,
    "planned_start" DATE,
    "planned_end" DATE,
    "status" TEXT NOT NULL DEFAULT 'draft',
    "fg_lot_id" UUID,
    "standard_cost_paise" BIGINT NOT NULL DEFAULT 0,
    "actual_cost" JSONB NOT NULL DEFAULT '{}',
    "source_type" TEXT,
    "source_id" TEXT,
    "revision" INTEGER NOT NULL DEFAULT 1,
    "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "created_by" UUID,
    "updated_at" TIMESTAMP(3) NOT NULL,
    "custom" JSONB NOT NULL DEFAULT '{}',

    CONSTRAINT "work_order_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "work_order_material" (
    "id" UUID NOT NULL,
    "work_order_id" UUID NOT NULL,
    "item_id" UUID NOT NULL,
    "required_qty" DECIMAL(18,4) NOT NULL,
    "issued_qty" DECIMAL(18,4) NOT NULL DEFAULT 0,
    "uom" TEXT NOT NULL,

    CONSTRAINT "work_order_material_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "job_card" (
    "id" UUID NOT NULL,
    "company_id" UUID NOT NULL,
    "plant_id" UUID NOT NULL,
    "doc_no" TEXT NOT NULL,
    "work_order_id" UUID NOT NULL,
    "seq" INTEGER NOT NULL,
    "operation_name" TEXT NOT NULL,
    "work_centre_id" UUID NOT NULL,
    "machine_id" UUID,
    "is_outside" BOOLEAN NOT NULL DEFAULT false,
    "is_inspection_point" BOOLEAN NOT NULL DEFAULT false,
    "planned_qty" DECIMAL(18,4) NOT NULL,
    "good_qty" DECIMAL(18,4) NOT NULL DEFAULT 0,
    "rework_qty" DECIMAL(18,4) NOT NULL DEFAULT 0,
    "reject_qty" DECIMAL(18,4) NOT NULL DEFAULT 0,
    "setup_minutes" DECIMAL(18,4) NOT NULL DEFAULT 0,
    "cycle_minutes" DECIMAL(18,4) NOT NULL DEFAULT 0,
    "planned_start" TIMESTAMP(3),
    "planned_end" TIMESTAMP(3),
    "actual_start" TIMESTAMP(3),
    "actual_end" TIMESTAMP(3),
    "status" TEXT NOT NULL DEFAULT 'pending',
    "drawing_revision_id" UUID,
    "qr_token" TEXT NOT NULL,
    "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "job_card_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "production_entry" (
    "id" UUID NOT NULL,
    "company_id" UUID NOT NULL,
    "job_card_id" UUID NOT NULL,
    "operator_id" UUID,
    "machine_id" UUID,
    "start_at" TIMESTAMP(3) NOT NULL,
    "end_at" TIMESTAMP(3) NOT NULL,
    "good_qty" DECIMAL(18,4) NOT NULL,
    "rework_qty" DECIMAL(18,4) NOT NULL DEFAULT 0,
    "reject_qty" DECIMAL(18,4) NOT NULL DEFAULT 0,
    "reject_reason" TEXT,
    "client_entry_id" TEXT,
    "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "production_entry_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "downtime_entry" (
    "id" UUID NOT NULL,
    "company_id" UUID NOT NULL,
    "machine_id" UUID NOT NULL,
    "job_card_id" UUID,
    "reason_code" TEXT NOT NULL,
    "start_at" TIMESTAMP(3) NOT NULL,
    "end_at" TIMESTAMP(3),
    "note" TEXT,
    "client_entry_id" TEXT,
    "created_by" UUID,

    CONSTRAINT "downtime_entry_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "shift_handover" (
    "id" UUID NOT NULL,
    "company_id" UUID NOT NULL,
    "plant_id" UUID NOT NULL,
    "shift_code" TEXT NOT NULL,
    "date" DATE NOT NULL,
    "notes" TEXT NOT NULL,
    "created_by" UUID,
    "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "shift_handover_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "jobwork_challan" (
    "id" UUID NOT NULL,
    "company_id" UUID NOT NULL,
    "plant_id" UUID NOT NULL,
    "doc_no" TEXT NOT NULL,
    "doc_date" DATE NOT NULL,
    "vendor_id" UUID NOT NULL,
    "job_card_id" UUID,
    "process" TEXT NOT NULL,
    "expected_return" DATE NOT NULL,
    "goods_kind" TEXT NOT NULL DEFAULT 'inputs',
    "status" TEXT NOT NULL DEFAULT 'draft',
    "rate_per_unit_paise" BIGINT NOT NULL DEFAULT 0,
    "eway_bill_no" TEXT,
    "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "created_by" UUID,
    "custom" JSONB NOT NULL DEFAULT '{}',

    CONSTRAINT "jobwork_challan_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "jobwork_challan_line" (
    "id" UUID NOT NULL,
    "challan_id" UUID NOT NULL,
    "item_id" UUID NOT NULL,
    "lot_id" UUID,
    "qty_sent" DECIMAL(18,4) NOT NULL,
    "qty_received" DECIMAL(18,4) NOT NULL DEFAULT 0,
    "process_loss" DECIMAL(18,4) NOT NULL DEFAULT 0,
    "scrap_returned" DECIMAL(18,4) NOT NULL DEFAULT 0,
    "value_paise" BIGINT NOT NULL DEFAULT 0,

    CONSTRAINT "jobwork_challan_line_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "jobwork_receipt" (
    "id" UUID NOT NULL,
    "company_id" UUID NOT NULL,
    "doc_no" TEXT NOT NULL,
    "doc_date" DATE NOT NULL,
    "challan_id" UUID NOT NULL,
    "challan_line_id" UUID NOT NULL,
    "qty_received" DECIMAL(18,4) NOT NULL,
    "process_loss" DECIMAL(18,4) NOT NULL DEFAULT 0,
    "scrap_returned" DECIMAL(18,4) NOT NULL DEFAULT 0,
    "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "jobwork_receipt_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "inspection_plan" (
    "id" UUID NOT NULL,
    "company_id" UUID NOT NULL,
    "item_id" UUID NOT NULL,
    "stage" TEXT NOT NULL,
    "sampling" JSONB NOT NULL DEFAULT '{}',

    CONSTRAINT "inspection_plan_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "inspection_plan_char" (
    "id" UUID NOT NULL,
    "plan_id" UUID NOT NULL,
    "parameter" TEXT NOT NULL,
    "nominal" DECIMAL(18,4) NOT NULL,
    "lower_tol" DECIMAL(18,4) NOT NULL,
    "upper_tol" DECIMAL(18,4) NOT NULL,
    "unit" TEXT NOT NULL,
    "method" TEXT,
    "gauge_type" TEXT,

    CONSTRAINT "inspection_plan_char_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "inspection_record" (
    "id" UUID NOT NULL,
    "company_id" UUID NOT NULL,
    "plant_id" UUID NOT NULL,
    "doc_no" TEXT NOT NULL,
    "doc_date" DATE NOT NULL,
    "stage" TEXT NOT NULL,
    "item_id" UUID NOT NULL,
    "lot_id" UUID,
    "ref_type" TEXT NOT NULL,
    "ref_id" UUID NOT NULL,
    "qty" DECIMAL(18,4) NOT NULL,
    "accepted_qty" DECIMAL(18,4) NOT NULL DEFAULT 0,
    "rejected_qty" DECIMAL(18,4) NOT NULL DEFAULT 0,
    "result" TEXT NOT NULL DEFAULT 'pending',
    "inspector_id" UUID,
    "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "inspection_record_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "inspection_reading" (
    "id" UUID NOT NULL,
    "record_id" UUID NOT NULL,
    "char_id" UUID,
    "parameter" TEXT NOT NULL,
    "value" DECIMAL(18,4) NOT NULL,
    "pass" BOOLEAN NOT NULL,
    "instrument_id" UUID,

    CONSTRAINT "inspection_reading_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "ncr" (
    "id" UUID NOT NULL,
    "company_id" UUID NOT NULL,
    "plant_id" UUID NOT NULL,
    "doc_no" TEXT NOT NULL,
    "doc_date" DATE NOT NULL,
    "item_id" UUID NOT NULL,
    "lot_id" UUID,
    "source_type" TEXT NOT NULL,
    "source_id" TEXT NOT NULL,
    "vendor_id" UUID,
    "qty" DECIMAL(18,4) NOT NULL,
    "defect" TEXT NOT NULL,
    "cost_paise" BIGINT NOT NULL DEFAULT 0,
    "disposition" TEXT,
    "status" TEXT NOT NULL DEFAULT 'open',
    "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "created_by" UUID,

    CONSTRAINT "ncr_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "capa" (
    "id" UUID NOT NULL,
    "company_id" UUID NOT NULL,
    "doc_no" TEXT NOT NULL,
    "ncr_id" UUID,
    "complaint_id" UUID,
    "root_cause" TEXT,
    "action" TEXT,
    "owner_user_id" UUID,
    "due_date" DATE,
    "effectiveness_due" DATE,
    "status" TEXT NOT NULL DEFAULT 'open',
    "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "capa_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "customer_complaint" (
    "id" UUID NOT NULL,
    "company_id" UUID NOT NULL,
    "doc_no" TEXT NOT NULL,
    "doc_date" DATE NOT NULL,
    "customer_id" UUID NOT NULL,
    "item_id" UUID,
    "invoice_id" UUID,
    "description" TEXT NOT NULL,
    "status" TEXT NOT NULL DEFAULT 'open',
    "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "customer_complaint_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "instrument" (
    "id" UUID NOT NULL,
    "company_id" UUID NOT NULL,
    "code" TEXT NOT NULL,
    "name" TEXT NOT NULL,
    "calibration_due" DATE NOT NULL,
    "status" TEXT NOT NULL DEFAULT 'active',

    CONSTRAINT "instrument_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "calibration_record" (
    "id" UUID NOT NULL,
    "company_id" UUID NOT NULL,
    "instrument_id" UUID NOT NULL,
    "calibrated_on" DATE NOT NULL,
    "next_due" DATE NOT NULL,
    "certificate_file_id" UUID,
    "result" TEXT NOT NULL,

    CONSTRAINT "calibration_record_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "pm_schedule" (
    "id" UUID NOT NULL,
    "company_id" UUID NOT NULL,
    "machine_id" UUID NOT NULL,
    "name" TEXT NOT NULL,
    "basis" TEXT NOT NULL,
    "interval_days" INTEGER,
    "interval_hours" INTEGER,
    "last_done_at" TIMESTAMP(3),
    "last_done_hours" DECIMAL(18,4),
    "next_due" DATE,
    "duration_minutes" INTEGER NOT NULL DEFAULT 120,
    "checklist" JSONB NOT NULL DEFAULT '[]',

    CONSTRAINT "pm_schedule_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "breakdown_ticket" (
    "id" UUID NOT NULL,
    "company_id" UUID NOT NULL,
    "plant_id" UUID NOT NULL,
    "doc_no" TEXT NOT NULL,
    "machine_id" UUID NOT NULL,
    "reported_by" UUID,
    "reported_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "attended_at" TIMESTAMP(3),
    "closed_at" TIMESTAMP(3),
    "symptom" TEXT NOT NULL,
    "cause" TEXT,
    "photo_file_id" UUID,
    "status" TEXT NOT NULL DEFAULT 'open',
    "spares" JSONB NOT NULL DEFAULT '[]',
    "downtime_entry_id" UUID,

    CONSTRAINT "breakdown_ticket_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "invoice" (
    "id" UUID NOT NULL,
    "company_id" UUID NOT NULL,
    "plant_id" UUID NOT NULL,
    "gst_registration_id" UUID NOT NULL,
    "doc_no" TEXT NOT NULL,
    "doc_date" DATE NOT NULL,
    "doc_type" TEXT NOT NULL DEFAULT 'INV',
    "customer_id" UUID NOT NULL,
    "sales_order_id" UUID,
    "place_of_supply" TEXT NOT NULL,
    "taxable_paise" BIGINT NOT NULL,
    "cgst_paise" BIGINT NOT NULL DEFAULT 0,
    "sgst_paise" BIGINT NOT NULL DEFAULT 0,
    "igst_paise" BIGINT NOT NULL DEFAULT 0,
    "round_off_paise" BIGINT NOT NULL DEFAULT 0,
    "total_paise" BIGINT NOT NULL,
    "due_date" DATE NOT NULL,
    "received_paise" BIGINT NOT NULL DEFAULT 0,
    "status" TEXT NOT NULL DEFAULT 'saved',
    "einvoice_status" TEXT NOT NULL DEFAULT 'not_applicable',
    "transport" JSONB NOT NULL DEFAULT '{}',
    "source_type" TEXT,
    "source_id" TEXT,
    "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "created_by" UUID,
    "custom" JSONB NOT NULL DEFAULT '{}',

    CONSTRAINT "invoice_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "invoice_line" (
    "id" UUID NOT NULL,
    "invoice_id" UUID NOT NULL,
    "item_id" UUID NOT NULL,
    "description" TEXT NOT NULL,
    "hsn" TEXT NOT NULL,
    "qty" DECIMAL(18,4) NOT NULL,
    "uom" TEXT NOT NULL,
    "rate_paise" BIGINT NOT NULL,
    "discount_paise" BIGINT NOT NULL DEFAULT 0,
    "taxable_paise" BIGINT NOT NULL,
    "gst_percent" DECIMAL(7,4) NOT NULL,
    "cgst_paise" BIGINT NOT NULL DEFAULT 0,
    "sgst_paise" BIGINT NOT NULL DEFAULT 0,
    "igst_paise" BIGINT NOT NULL DEFAULT 0,
    "lot_id" UUID,
    "cost_paise" BIGINT NOT NULL DEFAULT 0,

    CONSTRAINT "invoice_line_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "einvoice" (
    "id" UUID NOT NULL,
    "company_id" UUID NOT NULL,
    "doc_type" TEXT NOT NULL,
    "doc_id" UUID NOT NULL,
    "doc_no" TEXT NOT NULL,
    "payload" JSONB NOT NULL,
    "irn" TEXT,
    "ack_no" TEXT,
    "ack_dt" TIMESTAMP(3),
    "signed_invoice" TEXT,
    "signed_qr" TEXT,
    "status" TEXT NOT NULL DEFAULT 'pending',
    "error_code" TEXT,
    "error_message" TEXT,
    "attempts" INTEGER NOT NULL DEFAULT 0,
    "next_retry_at" TIMESTAMP(3),
    "cancelled_at" TIMESTAMP(3),
    "cancel_reason" TEXT,
    "steps" JSONB NOT NULL DEFAULT '[]',
    "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "einvoice_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "eway_bill" (
    "id" UUID NOT NULL,
    "company_id" UUID NOT NULL,
    "ref_type" TEXT NOT NULL,
    "ref_id" UUID NOT NULL,
    "ewb_no" TEXT,
    "ewb_date" TIMESTAMP(3),
    "valid_until" TIMESTAMP(3),
    "distance_km" INTEGER NOT NULL,
    "vehicle_no" TEXT,
    "transporter_id" UUID,
    "status" TEXT NOT NULL DEFAULT 'pending',
    "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "eway_bill_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "gsp_request_log" (
    "id" BIGSERIAL NOT NULL,
    "company_id" UUID NOT NULL,
    "at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "operation" TEXT NOT NULL,
    "request" JSONB NOT NULL,
    "response" JSONB,
    "ok" BOOLEAN NOT NULL,
    "duration_ms" INTEGER NOT NULL,
    "error" TEXT,

    CONSTRAINT "gsp_request_log_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "proof_of_delivery" (
    "id" UUID NOT NULL,
    "company_id" UUID NOT NULL,
    "invoice_id" UUID NOT NULL,
    "received_at" TIMESTAMP(3),
    "file_id" UUID,
    "status" TEXT NOT NULL DEFAULT 'pending',

    CONSTRAINT "proof_of_delivery_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "statutory_calendar_item" (
    "id" UUID NOT NULL,
    "company_id" UUID NOT NULL,
    "name" TEXT NOT NULL,
    "category" TEXT NOT NULL,
    "due_date" DATE NOT NULL,
    "owner_role" TEXT NOT NULL,
    "status" TEXT NOT NULL DEFAULT 'open',
    "proof_file_id" UUID,
    "needs_verification" BOOLEAN NOT NULL DEFAULT true,

    CONSTRAINT "statutory_calendar_item_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "licence" (
    "id" UUID NOT NULL,
    "company_id" UUID NOT NULL,
    "name" TEXT NOT NULL,
    "number" TEXT,
    "expiry_date" DATE NOT NULL,
    "owner_role" TEXT NOT NULL,
    "file_id" UUID,

    CONSTRAINT "licence_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "dashboard_metric" (
    "company_id" UUID NOT NULL,
    "key" TEXT NOT NULL,
    "value" JSONB NOT NULL,
    "updated_at" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "dashboard_metric_pkey" PRIMARY KEY ("company_id","key")
);

-- CreateIndex
CREATE UNIQUE INDEX "gst_registration_company_id_gstin_key" ON "gst_registration"("company_id", "gstin");

-- CreateIndex
CREATE UNIQUE INDEX "plant_company_id_code_key" ON "plant"("company_id", "code");

-- CreateIndex
CREATE UNIQUE INDEX "warehouse_company_id_code_key" ON "warehouse"("company_id", "code");

-- CreateIndex
CREATE UNIQUE INDEX "bin_warehouse_id_code_key" ON "bin"("warehouse_id", "code");

-- CreateIndex
CREATE UNIQUE INDEX "department_company_id_code_key" ON "department"("company_id", "code");

-- CreateIndex
CREATE UNIQUE INDEX "shift_plant_id_code_key" ON "shift"("plant_id", "code");

-- CreateIndex
CREATE UNIQUE INDEX "work_centre_company_id_code_key" ON "work_centre"("company_id", "code");

-- CreateIndex
CREATE UNIQUE INDEX "machine_company_id_code_key" ON "machine"("company_id", "code");

-- CreateIndex
CREATE UNIQUE INDEX "user_email_key" ON "user"("email");

-- CreateIndex
CREATE UNIQUE INDEX "user_mobile_key" ON "user"("mobile");

-- CreateIndex
CREATE UNIQUE INDEX "role_company_id_code_key" ON "role"("company_id", "code");

-- CreateIndex
CREATE UNIQUE INDEX "permission_role_id_resource_action_key" ON "permission"("role_id", "resource", "action");

-- CreateIndex
CREATE UNIQUE INDEX "role_assignment_user_id_role_code_plant_id_key" ON "role_assignment"("user_id", "role_code", "plant_id");

-- CreateIndex
CREATE INDEX "audit_log_entity_type_entity_id_idx" ON "audit_log"("entity_type", "entity_id");

-- CreateIndex
CREATE INDEX "setting_company_id_key_effective_from_idx" ON "setting"("company_id", "key", "effective_from");

-- CreateIndex
CREATE UNIQUE INDEX "field_definition_company_id_entity_type_key_key" ON "field_definition"("company_id", "entity_type", "key");

-- CreateIndex
CREATE UNIQUE INDEX "number_series_company_id_doc_type_plant_id_key" ON "number_series"("company_id", "doc_type", "plant_id");

-- CreateIndex
CREATE INDEX "outbox_event_dispatched_at_occurred_at_idx" ON "outbox_event"("dispatched_at", "occurred_at");

-- CreateIndex
CREATE INDEX "task_company_id_status_due_at_idx" ON "task"("company_id", "status", "due_at");

-- CreateIndex
CREATE INDEX "task_entity_type_entity_id_idx" ON "task"("entity_type", "entity_id");

-- CreateIndex
CREATE UNIQUE INDEX "task_source_event_id_rule_id_type_key" ON "task"("source_event_id", "rule_id", "type");

-- CreateIndex
CREATE UNIQUE INDEX "workflow_rule_company_id_key_version_key" ON "workflow_rule"("company_id", "key", "version");

-- CreateIndex
CREATE UNIQUE INDEX "notification_log_dedupe_key_key" ON "notification_log"("dedupe_key");

-- CreateIndex
CREATE UNIQUE INDEX "uom_company_id_code_key" ON "uom"("company_id", "code");

-- CreateIndex
CREATE UNIQUE INDEX "item_category_company_id_code_key" ON "item_category"("company_id", "code");

-- CreateIndex
CREATE UNIQUE INDEX "item_company_id_code_key" ON "item"("company_id", "code");

-- CreateIndex
CREATE UNIQUE INDEX "bom_item_id_revision_key" ON "bom"("item_id", "revision");

-- CreateIndex
CREATE UNIQUE INDEX "routing_item_id_revision_key" ON "routing"("item_id", "revision");

-- CreateIndex
CREATE UNIQUE INDEX "drawing_company_id_number_key" ON "drawing"("company_id", "number");

-- CreateIndex
CREATE UNIQUE INDEX "drawing_revision_drawing_id_revision_key" ON "drawing_revision"("drawing_id", "revision");

-- CreateIndex
CREATE UNIQUE INDEX "ecn_company_id_doc_no_key" ON "ecn"("company_id", "doc_no");

-- CreateIndex
CREATE UNIQUE INDEX "customer_company_id_code_key" ON "customer"("company_id", "code");

-- CreateIndex
CREATE UNIQUE INDEX "customer_item_map_customer_id_item_id_key" ON "customer_item_map"("customer_id", "item_id");

-- CreateIndex
CREATE UNIQUE INDEX "vendor_company_id_code_key" ON "vendor"("company_id", "code");

-- CreateIndex
CREATE UNIQUE INDEX "transporter_company_id_code_key" ON "transporter"("company_id", "code");

-- CreateIndex
CREATE UNIQUE INDEX "tool_company_id_code_key" ON "tool"("company_id", "code");

-- CreateIndex
CREATE UNIQUE INDEX "employee_ref_company_id_code_key" ON "employee_ref"("company_id", "code");

-- CreateIndex
CREATE UNIQUE INDEX "fiscal_year_company_id_code_key" ON "fiscal_year"("company_id", "code");

-- CreateIndex
CREATE UNIQUE INDEX "account_group_company_id_code_key" ON "account_group"("company_id", "code");

-- CreateIndex
CREATE UNIQUE INDEX "ledger_account_company_id_code_key" ON "ledger_account"("company_id", "code");

-- CreateIndex
CREATE UNIQUE INDEX "cost_centre_company_id_code_key" ON "cost_centre"("company_id", "code");

-- CreateIndex
CREATE UNIQUE INDEX "voucher_idempotency_key_key" ON "voucher"("idempotency_key");

-- CreateIndex
CREATE INDEX "voucher_source_type_source_id_idx" ON "voucher"("source_type", "source_id");

-- CreateIndex
CREATE UNIQUE INDEX "voucher_company_id_doc_no_key" ON "voucher"("company_id", "doc_no");

-- CreateIndex
CREATE INDEX "voucher_line_account_id_doc_date_idx" ON "voucher_line"("account_id", "doc_date");

-- CreateIndex
CREATE INDEX "voucher_line_party_id_idx" ON "voucher_line"("party_id");

-- CreateIndex
CREATE UNIQUE INDEX "lot_company_id_item_id_lot_no_key" ON "lot"("company_id", "item_id", "lot_no");

-- CreateIndex
CREATE UNIQUE INDEX "stock_ledger_entry_idempotency_key_key" ON "stock_ledger_entry"("idempotency_key");

-- CreateIndex
CREATE INDEX "stock_ledger_entry_item_id_warehouse_id_id_idx" ON "stock_ledger_entry"("item_id", "warehouse_id", "id");

-- CreateIndex
CREATE INDEX "stock_ledger_entry_lot_id_idx" ON "stock_ledger_entry"("lot_id");

-- CreateIndex
CREATE INDEX "stock_ledger_entry_ref_type_ref_id_idx" ON "stock_ledger_entry"("ref_type", "ref_id");

-- CreateIndex
CREATE UNIQUE INDEX "gate_entry_company_id_doc_no_key" ON "gate_entry"("company_id", "doc_no");

-- CreateIndex
CREATE UNIQUE INDEX "grn_company_id_doc_no_key" ON "grn"("company_id", "doc_no");

-- CreateIndex
CREATE UNIQUE INDEX "material_issue_company_id_doc_no_key" ON "material_issue"("company_id", "doc_no");

-- CreateIndex
CREATE UNIQUE INDEX "stock_transfer_company_id_doc_no_key" ON "stock_transfer"("company_id", "doc_no");

-- CreateIndex
CREATE UNIQUE INDEX "cycle_count_company_id_doc_no_key" ON "cycle_count"("company_id", "doc_no");

-- CreateIndex
CREATE UNIQUE INDEX "indent_company_id_doc_no_key" ON "indent"("company_id", "doc_no");

-- CreateIndex
CREATE UNIQUE INDEX "rfq_company_id_doc_no_key" ON "rfq"("company_id", "doc_no");

-- CreateIndex
CREATE UNIQUE INDEX "purchase_order_company_id_doc_no_key" ON "purchase_order"("company_id", "doc_no");

-- CreateIndex
CREATE UNIQUE INDEX "vendor_bill_company_id_doc_no_key" ON "vendor_bill"("company_id", "doc_no");

-- CreateIndex
CREATE UNIQUE INDEX "payment_company_id_doc_no_key" ON "payment"("company_id", "doc_no");

-- CreateIndex
CREATE UNIQUE INDEX "enquiry_company_id_doc_no_key" ON "enquiry"("company_id", "doc_no");

-- CreateIndex
CREATE UNIQUE INDEX "quotation_company_id_doc_no_revision_key" ON "quotation"("company_id", "doc_no", "revision");

-- CreateIndex
CREATE UNIQUE INDEX "sales_order_company_id_doc_no_key" ON "sales_order"("company_id", "doc_no");

-- CreateIndex
CREATE UNIQUE INDEX "work_order_company_id_doc_no_key" ON "work_order"("company_id", "doc_no");

-- CreateIndex
CREATE UNIQUE INDEX "job_card_qr_token_key" ON "job_card"("qr_token");

-- CreateIndex
CREATE UNIQUE INDEX "job_card_company_id_doc_no_key" ON "job_card"("company_id", "doc_no");

-- CreateIndex
CREATE UNIQUE INDEX "production_entry_client_entry_id_key" ON "production_entry"("client_entry_id");

-- CreateIndex
CREATE UNIQUE INDEX "downtime_entry_client_entry_id_key" ON "downtime_entry"("client_entry_id");

-- CreateIndex
CREATE UNIQUE INDEX "jobwork_challan_company_id_doc_no_key" ON "jobwork_challan"("company_id", "doc_no");

-- CreateIndex
CREATE UNIQUE INDEX "jobwork_receipt_company_id_doc_no_key" ON "jobwork_receipt"("company_id", "doc_no");

-- CreateIndex
CREATE UNIQUE INDEX "inspection_record_company_id_doc_no_key" ON "inspection_record"("company_id", "doc_no");

-- CreateIndex
CREATE UNIQUE INDEX "ncr_company_id_doc_no_key" ON "ncr"("company_id", "doc_no");

-- CreateIndex
CREATE UNIQUE INDEX "capa_company_id_doc_no_key" ON "capa"("company_id", "doc_no");

-- CreateIndex
CREATE UNIQUE INDEX "customer_complaint_company_id_doc_no_key" ON "customer_complaint"("company_id", "doc_no");

-- CreateIndex
CREATE UNIQUE INDEX "instrument_company_id_code_key" ON "instrument"("company_id", "code");

-- CreateIndex
CREATE UNIQUE INDEX "breakdown_ticket_company_id_doc_no_key" ON "breakdown_ticket"("company_id", "doc_no");

-- CreateIndex
CREATE UNIQUE INDEX "invoice_company_id_doc_no_key" ON "invoice"("company_id", "doc_no");

-- CreateIndex
CREATE UNIQUE INDEX "einvoice_doc_id_key" ON "einvoice"("doc_id");

-- CreateIndex
CREATE UNIQUE INDEX "einvoice_irn_key" ON "einvoice"("irn");

-- AddForeignKey
ALTER TABLE "permission" ADD CONSTRAINT "permission_role_id_fkey" FOREIGN KEY ("role_id") REFERENCES "role"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "role_assignment" ADD CONSTRAINT "role_assignment_user_id_fkey" FOREIGN KEY ("user_id") REFERENCES "user"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "task_event" ADD CONSTRAINT "task_event_task_id_fkey" FOREIGN KEY ("task_id") REFERENCES "task"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "bom_line" ADD CONSTRAINT "bom_line_bom_id_fkey" FOREIGN KEY ("bom_id") REFERENCES "bom"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "routing_operation" ADD CONSTRAINT "routing_operation_routing_id_fkey" FOREIGN KEY ("routing_id") REFERENCES "routing"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "drawing_revision" ADD CONSTRAINT "drawing_revision_drawing_id_fkey" FOREIGN KEY ("drawing_id") REFERENCES "drawing"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "customer_contact" ADD CONSTRAINT "customer_contact_customer_id_fkey" FOREIGN KEY ("customer_id") REFERENCES "customer"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "voucher_line" ADD CONSTRAINT "voucher_line_voucher_id_fkey" FOREIGN KEY ("voucher_id") REFERENCES "voucher"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "grn_line" ADD CONSTRAINT "grn_line_grn_id_fkey" FOREIGN KEY ("grn_id") REFERENCES "grn"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "material_issue_line" ADD CONSTRAINT "material_issue_line_issue_id_fkey" FOREIGN KEY ("issue_id") REFERENCES "material_issue"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "cycle_count_line" ADD CONSTRAINT "cycle_count_line_cycle_count_id_fkey" FOREIGN KEY ("cycle_count_id") REFERENCES "cycle_count"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "indent_line" ADD CONSTRAINT "indent_line_indent_id_fkey" FOREIGN KEY ("indent_id") REFERENCES "indent"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "po_line" ADD CONSTRAINT "po_line_po_id_fkey" FOREIGN KEY ("po_id") REFERENCES "purchase_order"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "vendor_bill_line" ADD CONSTRAINT "vendor_bill_line_bill_id_fkey" FOREIGN KEY ("bill_id") REFERENCES "vendor_bill"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "enquiry_line" ADD CONSTRAINT "enquiry_line_enquiry_id_fkey" FOREIGN KEY ("enquiry_id") REFERENCES "enquiry"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "quotation_line" ADD CONSTRAINT "quotation_line_quotation_id_fkey" FOREIGN KEY ("quotation_id") REFERENCES "quotation"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "sales_order_line" ADD CONSTRAINT "sales_order_line_sales_order_id_fkey" FOREIGN KEY ("sales_order_id") REFERENCES "sales_order"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "work_order_material" ADD CONSTRAINT "work_order_material_work_order_id_fkey" FOREIGN KEY ("work_order_id") REFERENCES "work_order"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "job_card" ADD CONSTRAINT "job_card_work_order_id_fkey" FOREIGN KEY ("work_order_id") REFERENCES "work_order"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "jobwork_challan_line" ADD CONSTRAINT "jobwork_challan_line_challan_id_fkey" FOREIGN KEY ("challan_id") REFERENCES "jobwork_challan"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "inspection_plan_char" ADD CONSTRAINT "inspection_plan_char_plan_id_fkey" FOREIGN KEY ("plan_id") REFERENCES "inspection_plan"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "inspection_reading" ADD CONSTRAINT "inspection_reading_record_id_fkey" FOREIGN KEY ("record_id") REFERENCES "inspection_record"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "invoice_line" ADD CONSTRAINT "invoice_line_invoice_id_fkey" FOREIGN KEY ("invoice_id") REFERENCES "invoice"("id") ON DELETE CASCADE ON UPDATE CASCADE;
