/** Shapes of the API rows the screens use (subset of each Prisma row). Money: paise strings. */
export type Paise = string;
export type Qty = string;

export interface Task {
  id: string;
  type: string;
  title: string;
  entity_type: string | null;
  entity_id: string | null;
  owner_role: string;
  owner_user_id: string | null;
  backup_user_id: string | null;
  status: 'open' | 'acknowledged' | 'done' | 'cancelled';
  priority: string;
  created_at: string;
  due_at: string;
  impact_amount_paise: Paise | null;
  impact_date: string | null;
  escalation_level: number;
  actions: string[];
  context?: { event?: string; payload?: Record<string, unknown> };
}

export interface HomeLists {
  overdue: Task[];
  dueToday: Task[];
  awaitingApproval: Task[];
  raisedByMe: Task[];
  now: string;
}

export interface DashboardData {
  metrics: {
    order_book?: { paise: Paise; open_orders: number; at_risk: number };
    receivables_overdue?: { paise: Paise; invoices: number; oldest_days: number };
    pending_approvals?: { count: number };
    machines?: Record<string, number>;
    delivery?: { customer_on_time_percent: number | null; vendor_on_time_percent: number | null };
  };
  attention: Task[];
  approvals: Task[];
  production: Record<string, { actual: number; plan?: number }>;
}

export interface DocRow {
  id: string;
  doc_no: string;
  doc_date: string;
  status: string;
  plant_id: string;
  created_at?: string;
  /** Names the API adds next to the ids on every document list. */
  vendor_name?: string | null;
  customer_name?: string | null;
  item_code?: string | null;
  item_name?: string | null;
  machine_code?: string | null;
}

export interface SalesOrder extends DocRow {
  customer_id: string;
  total_paise: Paise;
  promised_date: string | null;
  at_risk: boolean;
  payment_terms: string | null;
  quotation_id: string | null;
  lines?: SalesOrderLine[];
}
export interface SalesOrderLine { id: string; item_id: string; qty: Qty; uom: string; rate_paise: Paise; gst_percent: string; delivery_date: string; dispatched_qty: Qty }

export interface Quotation extends DocRow {
  customer_id: string;
  revision: number;
  valid_until: string;
  payment_terms: string | null;
  total_paise: Paise;
  sent_at: string | null;
  enquiry_id: string | null;
  lines: { id: string; item_id: string; qty: Qty; uom: string; rate_paise: Paise; gst_percent: string; delivery_date: string; cost_sheet_id: string | null }[];
  cost_sheets: CostSheet[];
}
export interface CostSheet {
  id: string;
  item_id: string;
  version: number;
  quantity: Qty;
  input: { marginPercent?: number; overheadPercent?: number; marginFloorPercent?: number; operations?: { code: string; cycleMinutes: number; setupMinutes: number }[]; materials?: { itemCode: string; qtyPerUnit: number; ratePaise: string; scrapPercent: number }[] };
  result: {
    lines: { component: string; totalPaise: Paise; perUnitPaise: Paise }[];
    details?: { ref: string; component: string; totalPaise: Paise; perUnitPaise: Paise }[];
    marginPaise?: Paise;
    pricePerUnitPaise?: Paise;
    totalPaise?: Paise;
    marginPercent?: number;
    belowFloor?: boolean;
    [k: string]: unknown;
  };
}

export interface WorkOrder extends DocRow {
  item_id: string;
  qty: Qty;
  uom: string;
  good_qty: Qty;
  rejected_qty: Qty;
  sales_order_id: string | null;
  planned_start: string | null;
  planned_end: string | null;
  standard_cost_paise: Paise;
  actual_cost: Record<string, Paise> | null;
}

export interface JobCard {
  id: string;
  doc_no: string;
  seq: number;
  operation_name: string;
  status: string;
  machine_id: string | null;
  planned_qty: Qty;
  good_qty: Qty;
  reject_qty?: Qty;
  rejected_qty?: Qty;
  cycle_minutes: Qty;
  setup_minutes: Qty;
  planned_start: string | null;
  planned_end: string | null;
  actual_start: string | null;
  is_outside: boolean;
  qr_token: string;
  work_order?: { doc_no: string; item_id?: string; qty?: Qty };
}

export interface Machine { id: string; code: string; name: string; status: string; plant_id: string; work_centre_id: string; jobs?: JobCard[] }
