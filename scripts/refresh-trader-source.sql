-- TARGET ONLY: original source project nfeuoznhaemgrfumrcfb (Ai Hooomes).
-- Run as the database owner after the source migrations, and after a source
-- import when a new Trader snapshot is required. This never changes source rows.
-- Normal refresh holds read locks until commit: use a maintenance window.
BEGIN;
SET TRANSACTION ISOLATION LEVEL REPEATABLE READ;
SET LOCAL statement_timeout = '300s';
SELECT pg_advisory_xact_lock(hashtextextended('ai-data-trader-v1-refresh', 0));
REFRESH MATERIALIZED VIEW ai_data_trader_v1.records;
REFRESH MATERIALIZED VIEW ai_data_trader_v1.investors;
REFRESH MATERIALIZED VIEW ai_data_trader_v1.facets;
INSERT INTO ai_data_trader_v1.coverage (
 singleton,indexed_at,source_records,transaction_records,investor_profiles,
 repeated_profiles,both_roles_profiles,source_version,identity_basis,
 dated_transaction_records,undated_transaction_records
)
SELECT true,clock_timestamp(),(SELECT count(*) FROM public.investor_history),
 (SELECT count(*) FROM ai_data_trader_v1.records),count(*),
 count(*) FILTER (WHERE transaction_count>=2),
 count(*) FILTER (WHERE purchase_count>0 AND sale_count>0),
 to_char(clock_timestamp() AT TIME ZONE 'UTC','YYYYMMDDHH24MISSUS'),
 'normalized_name_and_nationality_plus_recorded_identity_when_available; unresolved_conflicts_separated',
 (SELECT count(*) FROM ai_data_trader_v1.records WHERE registration_date IS NOT NULL),
 (SELECT count(*) FROM ai_data_trader_v1.records WHERE registration_date IS NULL)
FROM ai_data_trader_v1.investors
ON CONFLICT(singleton) DO UPDATE SET
 indexed_at=excluded.indexed_at,source_records=excluded.source_records,
 transaction_records=excluded.transaction_records,investor_profiles=excluded.investor_profiles,
 repeated_profiles=excluded.repeated_profiles,both_roles_profiles=excluded.both_roles_profiles,
 source_version=excluded.source_version,identity_basis=excluded.identity_basis,
 dated_transaction_records=excluded.dated_transaction_records,
 undated_transaction_records=excluded.undated_transaction_records;
COMMIT;
