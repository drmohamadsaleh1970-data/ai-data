-- Additive PostgreSQL migration for Trader. Mirrors server/db.js schema version 4.
-- Existing rows, source rights, accounts, subscriptions and CRM records are preserved.
ALTER TABLE public.investor_contact
  ADD COLUMN IF NOT EXISTS source_investor_id TEXT,
  ADD COLUMN IF NOT EXISTS date_of_birth TEXT,
  ADD COLUMN IF NOT EXISTS reported_age INTEGER,
  ADD COLUMN IF NOT EXISTS age_recorded_on TEXT,
  ADD COLUMN IF NOT EXISTS entity_type TEXT,
  ADD COLUMN IF NOT EXISTS is_bank INTEGER NOT NULL DEFAULT 0;

ALTER TABLE public.investor_transaction
  ADD COLUMN IF NOT EXISTS property_id TEXT,
  ADD COLUMN IF NOT EXISTS building_id TEXT,
  ADD COLUMN IF NOT EXISTS building_name TEXT,
  ADD COLUMN IF NOT EXISTS unit_number TEXT,
  ADD COLUMN IF NOT EXISTS property_number TEXT,
  ADD COLUMN IF NOT EXISTS municipality_number TEXT,
  ADD COLUMN IF NOT EXISTS ownership_share REAL;

CREATE TABLE IF NOT EXISTS public.investor_contact_point (
  investor_id INTEGER NOT NULL REFERENCES public.investor_contact(id) ON DELETE CASCADE,
  kind TEXT NOT NULL CHECK (kind IN ('PHONE','EMAIL')),
  value TEXT NOT NULL,
  created_at TEXT NOT NULL,
  PRIMARY KEY (investor_id,kind,value)
);
CREATE INDEX IF NOT EXISTS ix_investor_contact_point_lookup
  ON public.investor_contact_point(kind,value);
CREATE INDEX IF NOT EXISTS ix_investor_source_identity
  ON public.investor_contact(provenance_id,source_investor_id);

CREATE TABLE IF NOT EXISTS public.trader_investor_note (
  investor_id INTEGER PRIMARY KEY REFERENCES public.investor_contact(id) ON DELETE CASCADE,
  broker_name TEXT NOT NULL DEFAULT '',
  comment TEXT NOT NULL DEFAULT '',
  updated_by INTEGER NOT NULL REFERENCES public.platform_user(id),
  updated_at TEXT NOT NULL
);
ALTER TABLE public.investor_contact_point ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.trader_investor_note ENABLE ROW LEVEL SECURITY;
-- The authenticated Express server is the only access path. No anonymous or
-- authenticated Supabase client policies are added for these private tables.

INSERT INTO public.schema_migrations(version,applied_at)
  VALUES (4, to_char(now() AT TIME ZONE 'UTC','YYYY-MM-DD"T"HH24:MI:SS.MS"Z"'))
  ON CONFLICT(version) DO NOTHING;
