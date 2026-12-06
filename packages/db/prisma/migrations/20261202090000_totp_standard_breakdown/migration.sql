-- Two-factor sign-in for admins (SPEC §3.2) and per-element standard cost on work orders (SPEC §8.12).
ALTER TABLE "user" ADD COLUMN totp_enabled BOOLEAN NOT NULL DEFAULT false;
ALTER TABLE "user" ADD COLUMN totp_recovery TEXT[] NOT NULL DEFAULT ARRAY[]::TEXT[];
ALTER TABLE work_order ADD COLUMN standard_breakdown JSONB NOT NULL DEFAULT '{}';
