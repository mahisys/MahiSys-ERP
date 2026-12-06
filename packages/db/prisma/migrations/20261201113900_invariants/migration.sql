-- Database-enforced invariants (SPEC §2.4, §2.5, §9.2).

-- 1. Voucher lines: non-negative, exactly one side.
ALTER TABLE voucher_line
  ADD CONSTRAINT voucher_line_amounts_chk
  CHECK (debit_paise >= 0 AND credit_paise >= 0 AND (debit_paise = 0) <> (credit_paise = 0));

-- 2. sum(debit) = sum(credit) per voucher, checked at COMMIT (deferred constraint trigger).
CREATE OR REPLACE FUNCTION trg_voucher_balanced() RETURNS trigger AS $$
DECLARE
  v_id uuid;
  v_dr numeric;
  v_cr numeric;
  v_cnt int;
BEGIN
  v_id := COALESCE(NEW.voucher_id, OLD.voucher_id);
  SELECT COALESCE(SUM(debit_paise),0), COALESCE(SUM(credit_paise),0), COUNT(*)
    INTO v_dr, v_cr, v_cnt FROM voucher_line WHERE voucher_id = v_id;
  IF v_cnt > 0 AND v_dr <> v_cr THEN
    RAISE EXCEPTION 'Voucher % is not balanced: debit % <> credit %', v_id, v_dr, v_cr
      USING ERRCODE = 'check_violation';
  END IF;
  IF v_cnt > 0 AND v_cnt < 2 THEN
    RAISE EXCEPTION 'Voucher % needs at least two lines', v_id USING ERRCODE = 'check_violation';
  END IF;
  RETURN NULL;
END $$ LANGUAGE plpgsql;

CREATE CONSTRAINT TRIGGER voucher_balanced
  AFTER INSERT OR UPDATE OR DELETE ON voucher_line
  DEFERRABLE INITIALLY DEFERRED
  FOR EACH ROW EXECUTE FUNCTION trg_voucher_balanced();

-- 3. Posted vouchers are immutable: lines can never change; header may only move posted -> reversed.
CREATE OR REPLACE FUNCTION trg_voucher_line_immutable() RETURNS trigger AS $$
BEGIN
  RAISE EXCEPTION 'Voucher lines are immutable; post a reversing voucher instead'
    USING ERRCODE = 'restrict_violation';
END $$ LANGUAGE plpgsql;

CREATE TRIGGER voucher_line_no_update BEFORE UPDATE OR DELETE ON voucher_line
  FOR EACH ROW EXECUTE FUNCTION trg_voucher_line_immutable();

CREATE OR REPLACE FUNCTION trg_voucher_header_immutable() RETURNS trigger AS $$
BEGIN
  IF TG_OP = 'DELETE' THEN
    RAISE EXCEPTION 'Vouchers cannot be deleted' USING ERRCODE = 'restrict_violation';
  END IF;
  IF NEW.status = 'reversed' AND OLD.status = 'posted'
     AND NEW.doc_no = OLD.doc_no AND NEW.doc_date = OLD.doc_date
     AND NEW.voucher_type = OLD.voucher_type AND NEW.company_id = OLD.company_id THEN
    RETURN NEW;
  END IF;
  RAISE EXCEPTION 'Posted voucher % is immutable', OLD.doc_no USING ERRCODE = 'restrict_violation';
END $$ LANGUAGE plpgsql;

CREATE TRIGGER voucher_no_update BEFORE UPDATE OR DELETE ON voucher
  FOR EACH ROW EXECUTE FUNCTION trg_voucher_header_immutable();

-- 4. No posting into a locked accounting period.
CREATE OR REPLACE FUNCTION trg_voucher_period_lock() RETURNS trigger AS $$
BEGIN
  IF EXISTS (SELECT 1 FROM accounting_period p
              WHERE p.company_id = NEW.company_id AND p.locked
                AND NEW.doc_date BETWEEN p.start_date AND p.end_date) THEN
    RAISE EXCEPTION 'Accounting period for % is locked', NEW.doc_date
      USING ERRCODE = 'restrict_violation';
  END IF;
  RETURN NEW;
END $$ LANGUAGE plpgsql;

CREATE TRIGGER voucher_period_lock BEFORE INSERT ON voucher
  FOR EACH ROW EXECUTE FUNCTION trg_voucher_period_lock();

-- 5. Stock ledger is append-only and each entry moves stock one way.
ALTER TABLE stock_ledger_entry
  ADD CONSTRAINT sle_qty_chk CHECK (qty_in >= 0 AND qty_out >= 0 AND (qty_in = 0) <> (qty_out = 0));

CREATE OR REPLACE FUNCTION trg_sle_immutable() RETURNS trigger AS $$
BEGIN
  RAISE EXCEPTION 'Stock ledger entries are append-only' USING ERRCODE = 'restrict_violation';
END $$ LANGUAGE plpgsql;

CREATE TRIGGER sle_no_update BEFORE UPDATE OR DELETE ON stock_ledger_entry
  FOR EACH ROW EXECUTE FUNCTION trg_sle_immutable();

-- 6. Audit log is append-only.
CREATE TRIGGER audit_no_update BEFORE UPDATE OR DELETE ON audit_log
  FOR EACH ROW EXECUTE FUNCTION trg_sle_immutable();

-- 7. Only one released drawing revision per drawing, one released BOM per item.
CREATE UNIQUE INDEX drawing_one_released ON drawing_revision (drawing_id) WHERE status = 'released';
CREATE UNIQUE INDEX bom_one_released ON bom (item_id) WHERE status = 'released';

-- 8. Search (SPEC §3.2): trigram indexes on the most searched names / numbers.
CREATE EXTENSION IF NOT EXISTS pg_trgm;
CREATE INDEX item_search_trgm ON item USING gin ((code || ' ' || name) gin_trgm_ops);
CREATE INDEX customer_search_trgm ON customer USING gin (name gin_trgm_ops);
CREATE INDEX vendor_search_trgm ON vendor USING gin (name gin_trgm_ops);
CREATE INDEX so_search_trgm ON sales_order USING gin (doc_no gin_trgm_ops);
CREATE INDEX wo_search_trgm ON work_order USING gin (doc_no gin_trgm_ops);
