-- TARGET: Ai-data application database (nxzdtfryrblkuqozsftp), NOT the source.
CREATE TABLE IF NOT EXISTS public.trader_source_note (
 investor_id text PRIMARY KEY CHECK(investor_id ~ '^src_[a-f0-9]{32}$'),
 broker_name text NOT NULL DEFAULT '', comment text NOT NULL DEFAULT '',
 is_bank integer NOT NULL DEFAULT 0 CHECK(is_bank IN (0,1)),
 updated_by integer REFERENCES public.platform_user(id), updated_at text NOT NULL
);
ALTER TABLE public.trader_source_note ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON public.trader_source_note FROM anon,authenticated;
GRANT ALL ON public.trader_source_note TO service_role;
