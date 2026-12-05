-- TARGET: original Ai Hooomes source database, not Ai-data's application database.
-- A private read model over the COMPLETE investor_history table. No LIMIT or sample
-- participates in eligibility, identity grouping, totals, or filter facets.
CREATE SCHEMA IF NOT EXISTS ai_data_trader_v1;
REVOKE ALL ON SCHEMA ai_data_trader_v1 FROM PUBLIC, anon, authenticated;
GRANT USAGE ON SCHEMA ai_data_trader_v1 TO service_role;

-- Existing source eligibility helper, included for reproducible fresh installs.
CREATE OR REPLACE FUNCTION public.ai_data_trader_exclude_v1(p_name text, p_procedure text)
RETURNS boolean LANGUAGE sql IMMUTABLE AS $function$
SELECT coalesce(p_procedure,'') ~* '(mortgage|رهن|finance registration|lease finance)'
 OR coalesce(p_name,'') ~* '(^|[^[:alpha:]])(bank|banks|banking|بنك|مصرف)([^[:alpha:]]|$)'
 OR upper(btrim(coalesce(p_name,''))) IN (
 'ENBD','NBD','FAB','ADCB','DIB','ADIB','CBD','RAKBANK','HSBC','SCB','MASHREQ',
 'EMIRATES NBD','FIRST ABU DHABI BANK','ABU DHABI COMMERCIAL BANK','DUBAI ISLAMIC BANK',
 'ABU DHABI ISLAMIC BANK','COMMERCIAL BANK OF DUBAI','RAK BANK','MASHREQBANK');
$function$;

CREATE FUNCTION ai_data_trader_v1.norm(v text) RETURNS text
LANGUAGE sql IMMUTABLE PARALLEL SAFE SET search_path = '' AS $$
  SELECT lower(regexp_replace(btrim(coalesce(v,'')), '[[:space:]]+', ' ', 'g'));
$$;

CREATE FUNCTION ai_data_trader_v1.birth_date(v text) RETURNS date
LANGUAGE plpgsql IMMUTABLE PARALLEL SAFE SET search_path = '' AS $$
DECLARE d date; x text:=btrim(coalesce(v,''));
BEGIN
  IF x ~ '^\d{4}-\d{2}-\d{2}([T ].*)?$' THEN d:=left(x,10)::date;
  ELSIF x ~ '^\d{1,2}/\d{1,2}/\d{4}$' THEN
    d:=make_date(split_part(x,'/',3)::int,split_part(x,'/',2)::int,split_part(x,'/',1)::int);
  ELSIF x ~ '^\d{4,5}(\.0+)?$' AND x::numeric BETWEEN 2192 AND 110000 THEN
    d:=date '1899-12-30'+floor(x::numeric)::int;
  END IF;
  RETURN d;
EXCEPTION WHEN OTHERS THEN RETURN NULL;
END;
$$;

CREATE FUNCTION ai_data_trader_v1.land_number(kind text, preferred text[], other_values text[]) RETURNS text
LANGUAGE plpgsql IMMUTABLE PARALLEL SAFE SET search_path = '' AS $$
DECLARE v text; m text[];
BEGIN
  IF coalesce(kind,'') !~* '(\mland\M|\mplot\M|أرض|ارض|أراض|اراض)' THEN RETURN NULL; END IF;
  FOREACH v IN ARRAY preferred LOOP
    v:=btrim(v);
    IF v ~* '^(JVT|JVC|RC-)' AND v ~ '[0-9]' AND v ~* '^[A-Z0-9 ./-]{4,120}$' THEN RETURN v; END IF;
  END LOOP;
  FOREACH v IN ARRAY preferred || other_values LOOP
    FOR m IN SELECT regexp_matches(coalesce(v,''),'\m((?:JVT|JVC)(?: ?[A-Z0-9]+)?(?:[-/.][A-Z0-9]+)*|RC-[A-Z0-9]+(?:[-/.][A-Z0-9]+)*)\M','gi') LOOP
      IF m[1] ~ '[0-9]' THEN RETURN m[1]; END IF;
    END LOOP;
  END LOOP;
  RETURN NULL;
END;
$$;

CREATE MATERIALIZED VIEW ai_data_trader_v1.records AS
WITH raw AS MATERIALIZED (
 SELECT h.id, btrim(h.party_name) AS full_name,
   ai_data_trader_v1.norm(h.party_name) AS name_key,
   ai_data_trader_v1.norm(h.nationality) AS nationality_key,
   nullif(btrim(h.nationality),'') AS nationality,
   CASE WHEN length(btrim(coalesce(h.id_number,'')))>=5
     AND btrim(h.id_number) !~* '^(0+|n/?a|none|null|unknown|-)$'
     THEN upper(regexp_replace(btrim(h.id_number),'[[:space:]]','','g')) END AS identity_number,
   nullif(btrim(h.mobile),'0') AS phone, nullif(btrim(h.mobile2),'0') AS phone2, nullif(btrim(h.email),'') AS email,
   ai_data_trader_v1.birth_date(h.birth_date) AS date_of_birth,
   upper(h.party_role) AS client_role, coalesce(nullif(btrim(h.country),''),'Unknown') AS country,
   coalesce(nullif(btrim(h.city),''),'Unknown') AS city, coalesce(nullif(btrim(h.area),''),'Unknown') AS area,
   coalesce(nullif(btrim(h.property_type),''),'Unknown') AS property_type,
   nullif(btrim(h.developer),'') AS master_developer, nullif(btrim(h.project),'') AS project,
   CASE WHEN h.size_sqm>0 THEN h.size_sqm WHEN h.size_sqft>0 THEN h.size_sqft/10.76391041671 END AS size_m2,
   CASE WHEN h.price>0 AND (upper(btrim(h.currency))='AED' OR (h.currency IS NULL AND h.country ILIKE '%arab%emirate%')) THEN h.price END AS price_aed,
   h.reg_date::text AS registration_date, nullif(btrim(h.building),'') AS building_name,
   nullif(btrim(h.building_no),'') AS building_id, nullif(btrim(h.unit),'') AS unit_number,
   coalesce(nullif(btrim(h.plot_prereg_no),''),nullif(btrim(h.land_no),''),nullif(btrim(h.dld_no),'')) AS original_property_number,
   nullif(btrim(h.municipality_full_no),'') AS original_municipality_number,
   ai_data_trader_v1.land_number(h.property_type,
     ARRAY[h.municipality_full_no,h.plot_prereg_no,h.land_no,h.land_sub_no,h.dld_no,h.dld_sub],
     ARRAY[h.building,h.project,h.im_name,h.entry_name,h.rg_for]) AS land_code
 FROM public.investor_history h
 WHERE h.party_role IN ('Buyer','Seller')
   AND length(btrim(coalesce(h.party_name,'')))>0
   AND h.party_name NOT ILIKE '%bank%' AND h.party_name NOT LIKE '%بنك%' AND h.party_name NOT LIKE '%مصرف%'
   AND NOT public.ai_data_trader_exclude_v1(h.party_name,h.procedure_en)
), identities AS (
 SELECT name_key,nationality_key,count(DISTINCT identity_number) AS identities,
   min(identity_number) AS only_identity FROM raw GROUP BY name_key,nationality_key
), keyed AS (
 SELECT r.*, i.identities,
   CASE WHEN r.identity_number IS NOT NULL THEN 'id:'||r.identity_number
        WHEN i.identities=1 THEN 'id:'||i.only_identity
        WHEN i.identities>1 THEN 'unresolved:'||coalesce(nullif(r.phone,''),nullif(r.phone2,''),nullif(r.email,''),r.id)
        ELSE 'recorded-name' END AS identity_discriminator
 FROM raw r JOIN identities i USING(name_key,nationality_key)
)
SELECT id AS source_id,
 'src_'||md5(jsonb_build_array(name_key,nationality_key,identity_discriminator)::text) AS investor_id,
 full_name,nationality,phone,phone2,email,date_of_birth,
 CASE WHEN identity_discriminator LIKE 'id:%' THEN 'SOURCE_ID'
      WHEN identities>1 THEN 'AMBIGUOUS' ELSE 'RECORDED_NAME' END AS identity_confidence,
 client_role,country,city,area,property_type,master_developer,project,size_m2,price_aed,registration_date,
 building_name,building_id,unit_number,
 coalesce(land_code,original_property_number) AS property_number,
 coalesce(land_code,original_municipality_number) AS municipality_number,
 CASE WHEN property_type ~* '(\mland\M|\mplot\M|أرض|ارض|أراض|اراض)'
      THEN CASE WHEN coalesce(land_code,original_municipality_number) IS NOT NULL
           THEN 'land:'||country||':'||city||':'||area||':'||coalesce(land_code,original_municipality_number) END END AS property_id
FROM keyed WITH NO DATA;

CREATE UNIQUE INDEX records_source_id ON ai_data_trader_v1.records(source_id);
CREATE INDEX records_investor ON ai_data_trader_v1.records(investor_id,registration_date,source_id);
CREATE INDEX records_area ON ai_data_trader_v1.records(area,investor_id);
CREATE INDEX records_project ON ai_data_trader_v1.records(project,investor_id);
CREATE INDEX records_developer ON ai_data_trader_v1.records(master_developer,investor_id);
CREATE INDEX records_type ON ai_data_trader_v1.records(property_type,investor_id);
CREATE INDEX records_date ON ai_data_trader_v1.records(registration_date,investor_id);
CREATE INDEX records_property_search ON ai_data_trader_v1.records USING gin
 (lower(coalesce(property_number,'')||' '||coalesce(municipality_number,'')) public.gin_trgm_ops);

CREATE MATERIALIZED VIEW ai_data_trader_v1.investors AS
SELECT investor_id AS id,min(full_name) AS full_name,min(nationality) AS nationality,
 min(identity_confidence) AS identity_confidence,
 CASE WHEN count(DISTINCT date_of_birth)=1 THEN min(date_of_birth) END AS date_of_birth,
 array_remove(array_agg(DISTINCT nullif(phone,'')),NULL) AS phones_raw,
 array_remove(array_agg(DISTINCT nullif(phone2,'')),NULL) AS phones2_raw,
 array_remove(array_agg(DISTINCT email),NULL) AS emails_raw,
 array_agg(DISTINCT country) AS countries,
 bool_or(length(regexp_replace(coalesce(phone,phone2,''),'[^0-9]','','g'))>=8) AS has_phone,
 bool_or(coalesce(email,'') ~ '^[^@[:space:]]+@[^@[:space:]]+\.[^@[:space:]]+$') AS has_email,
 count(*) AS transaction_count,
 count(*) FILTER(WHERE client_role='BUYER') AS purchase_count,
 count(*) FILTER(WHERE client_role='SELLER') AS sale_count,
 sum(price_aed) AS total_value_aed,count(price_aed) AS priced_transactions,
 sum(price_aed) FILTER(WHERE price_aed>0 AND size_m2>0) AS psf_value_aed,
 sum(size_m2*10.76391041671) FILTER(WHERE price_aed>0 AND size_m2>0) AS psf_area_sqft,
 count(*) FILTER(WHERE price_aed>0 AND size_m2>0) AS psf_transactions,
 max(registration_date) AS last_registration_date
FROM ai_data_trader_v1.records GROUP BY investor_id WITH NO DATA;
CREATE UNIQUE INDEX investors_id ON ai_data_trader_v1.investors(id);
CREATE INDEX investors_count ON ai_data_trader_v1.investors(transaction_count DESC,id DESC);
CREATE INDEX investors_nationality ON ai_data_trader_v1.investors(nationality);
CREATE INDEX investors_dob ON ai_data_trader_v1.investors(date_of_birth);

CREATE MATERIALIZED VIEW ai_data_trader_v1.facets AS
SELECT d.key,d.value,count(DISTINCT r.investor_id) AS investors
FROM ai_data_trader_v1.records r CROSS JOIN LATERAL (VALUES
 ('country',r.country),('city',r.city),('area',r.area),('project',r.project),
 ('master_developer',r.master_developer),('nationality',r.nationality),('property_type',r.property_type)
) d(key,value) WHERE d.value IS NOT NULL AND d.value NOT IN ('','Unknown')
GROUP BY d.key,d.value WITH NO DATA;
CREATE UNIQUE INDEX facets_key_value ON ai_data_trader_v1.facets(key,value);

CREATE TABLE ai_data_trader_v1.coverage (
 singleton boolean PRIMARY KEY DEFAULT true CHECK(singleton), indexed_at timestamptz NOT NULL,
 source_records bigint NOT NULL, transaction_records bigint NOT NULL, investor_profiles bigint NOT NULL,
 repeated_profiles bigint NOT NULL, both_roles_profiles bigint NOT NULL,
 source_version text NOT NULL, identity_basis text NOT NULL
);
ALTER TABLE ai_data_trader_v1.coverage ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON ALL TABLES IN SCHEMA ai_data_trader_v1 FROM PUBLIC,anon,authenticated;
REVOKE ALL ON ALL FUNCTIONS IN SCHEMA ai_data_trader_v1 FROM PUBLIC,anon,authenticated;
GRANT SELECT ON ALL TABLES IN SCHEMA ai_data_trader_v1 TO service_role;
GRANT EXECUTE ON ALL FUNCTIONS IN SCHEMA ai_data_trader_v1 TO service_role;

COMMENT ON SCHEMA ai_data_trader_v1 IS 'Ai-data full-source Trader index. Private server-to-server access; no public contacts. Refresh records, investors, facets and coverage atomically.';
