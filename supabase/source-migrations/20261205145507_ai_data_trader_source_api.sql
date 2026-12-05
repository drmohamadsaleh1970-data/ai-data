-- TARGET: original Ai Hooomes source database. Every RPC is service-role only.
CREATE FUNCTION public.ai_data_source_traders_v1(
 p_filters jsonb DEFAULT '{}'::jsonb, p_after jsonb DEFAULT NULL, p_limit integer DEFAULT 50,
 p_ids text[] DEFAULT NULL, p_excluded text[] DEFAULT '{}'::text[],
 p_include_counts boolean DEFAULT true, p_order text DEFAULT 'count'
) RETURNS jsonb LANGUAGE plpgsql STABLE SECURITY INVOKER
SET search_path='' SET statement_timeout='50s' AS $$
DECLARE
 f jsonb:=coalesce(p_filters,'{}'::jsonb); w text:='true'; iw text:='true';
 k text; c text; n integer:=greatest(1,least(coalesce(p_limit,50),5000));
 minimum integer:=greatest(1,least(coalesce((f->>'min_transactions')::int,2),1000000));
 q text; totals text; after_clause text:=''; ordering text; result jsonb; cover jsonb;
 day date:=(now() AT TIME ZONE 'Asia/Dubai')::date;
BEGIN
 IF jsonb_typeof(f)<>'object' OR (p_ids IS NOT NULL AND cardinality(p_ids)>100) OR cardinality(p_excluded)>50000 THEN
   RAISE EXCEPTION 'Invalid source filter';
 END IF;
 SELECT to_jsonb(x) - 'singleton' INTO cover FROM ai_data_trader_v1.coverage x WHERE singleton;
 IF cover IS NULL THEN RAISE EXCEPTION 'Source index not ready'; END IF;
 iw:=iw||format(' AND ic.id <> ALL(%L::text[])',coalesce(p_excluded,'{}'::text[]));
 IF p_ids IS NOT NULL THEN iw:=iw||format(' AND ic.id = ANY(%L::text[])',p_ids); END IF;
 IF f ? 'nationality' THEN
   iw:=iw||format(' AND ic.nationality IN (SELECT jsonb_array_elements_text(%L::jsonb))',f->'nationality');
 END IF;
 IF coalesce((f->>'has_phone')::boolean,false) THEN iw:=iw||' AND ic.has_phone'; END IF;
 IF coalesce((f->>'has_email')::boolean,false) THEN iw:=iw||' AND ic.has_email'; END IF;
 IF f ? 'age_min' THEN iw:=iw||format(' AND extract(year FROM age(%L::date,ic.date_of_birth)) >= %s',day,(f->>'age_min')::int); END IF;
 IF f ? 'age_max' THEN iw:=iw||format(' AND extract(year FROM age(%L::date,ic.date_of_birth)) <= %s',day,(f->>'age_max')::int); END IF;
 FOREACH k IN ARRAY ARRAY['country','city','area','project','master_developer','property_type'] LOOP
   IF f ? k THEN w:=w||format(' AND t.%I IN (SELECT jsonb_array_elements_text(%L::jsonb))',k,f->k); END IF;
 END LOOP;
 IF f->>'client_role' IN ('BUYER','SELLER') THEN w:=w||format(' AND t.client_role=%L',f->>'client_role'); END IF;
 FOR k,c IN SELECT * FROM (VALUES ('price_min','price_aed >= '),('price_max','price_aed <= '),('size_min','size_m2 >= '),('size_max','size_m2 <= ')) v(k,c) LOOP
   IF f ? k THEN w:=w||format(' AND t.%s%s',c,(f->>k)::numeric); END IF;
 END LOOP;
 IF f ? 'year_from' THEN w:=w||format(' AND t.registration_date >= %L',(f->>'year_from')::int||'-01-01'); END IF;
 IF f ? 'year_to' THEN w:=w||format(' AND t.registration_date <= %L',(f->>'year_to')::int||'-12-31'); END IF;
 IF f ? 'property_number' THEN
   w:=w||format(' AND lower(coalesce(t.property_number,'''')||'' ''||coalesce(t.municipality_number,'''')) LIKE %L ESCAPE ''!''',
    '%'||replace(replace(replace(lower(f->>'property_number'),'!','!!'),'%','!%'),'_','!_')||'%');
 END IF;
 q:=format('SELECT t.* FROM ai_data_trader_v1.records t JOIN ai_data_trader_v1.investors ic ON ic.id=t.investor_id WHERE %s AND %s',w,iw);
 IF w='true' THEN
   totals:=format('SELECT ic.id AS investor_id,transaction_count,purchase_count,sale_count,total_value_aed,priced_transactions,psf_value_aed,psf_area_sqft,psf_transactions,last_registration_date FROM ai_data_trader_v1.investors ic WHERE %s',iw);
 ELSE
   totals:='SELECT investor_id,count(*) AS transaction_count,count(*) FILTER(WHERE client_role=''BUYER'') AS purchase_count,
    count(*) FILTER(WHERE client_role=''SELLER'') AS sale_count,sum(price_aed) AS total_value_aed,count(price_aed) AS priced_transactions,
    sum(price_aed) FILTER(WHERE price_aed>0 AND size_m2>0) AS psf_value_aed,
    sum(size_m2*10.76391041671) FILTER(WHERE price_aed>0 AND size_m2>0) AS psf_area_sqft,
    count(*) FILTER(WHERE price_aed>0 AND size_m2>0) AS psf_transactions,max(registration_date) AS last_registration_date
    FROM matching GROUP BY investor_id';
 END IF;
 ordering:=CASE WHEN p_order='id' THEN 'investor_id ASC' ELSE 'transaction_count DESC,investor_id DESC' END;
 IF p_after IS NOT NULL THEN
   IF coalesce(p_after->>'id','') !~ '^src_[a-f0-9]{32}$' THEN RAISE EXCEPTION 'Invalid source cursor'; END IF;
   IF p_order='id' THEN after_clause:=format(' AND investor_id>%L',p_after->>'id');
   ELSE after_clause:=format(' AND (transaction_count,investor_id)<(%s,%L)',(p_after->>'count')::bigint,p_after->>'id'); END IF;
 END IF;
 EXECUTE format($q$
 WITH matching AS NOT MATERIALIZED (%1$s), raw_totals AS NOT MATERIALIZED (%2$s), totals AS NOT MATERIALIZED (
   SELECT * FROM raw_totals WHERE transaction_count >= %3$s %4$s
 ), selected AS MATERIALIZED (SELECT * FROM totals WHERE true %5$s ORDER BY %6$s LIMIT %7$s),
 page AS MATERIALIZED (SELECT * FROM selected ORDER BY %6$s LIMIT %8$s),
 output AS (
   SELECT p.*,to_jsonb(ic)||to_jsonb(p)||jsonb_build_object(
     'age',CASE WHEN ic.date_of_birth BETWEEN %9$L::date-interval '121 years' AND %9$L::date
       THEN extract(year FROM age(%9$L::date,ic.date_of_birth))::int END,
     'age_source',CASE WHEN ic.date_of_birth IS NOT NULL THEN 'DATE_OF_BIRTH' END,
     'age_as_of',%9$L,'top_purchase_areas',coalesce(a.items,'[]'::jsonb),
     'developers',coalesce(d.items,'[]'::jsonb),'property_numbers',coalesce(numbers.props,'[]'::jsonb),
     'municipality_numbers',coalesce(numbers.munis,'[]'::jsonb)
   ) AS data
   FROM page p JOIN ai_data_trader_v1.investors ic ON ic.id=p.investor_id
   LEFT JOIN LATERAL (
     SELECT jsonb_agg(to_jsonb(s) ORDER BY s.transactions DESC,s.name) AS items FROM (
       SELECT area AS name,city,country,count(*) AS transactions FROM matching
       WHERE investor_id=p.investor_id AND client_role='BUYER' AND area NOT IN ('','Unknown')
       GROUP BY area,city,country ORDER BY count(*) DESC,area LIMIT 5
     ) s
   ) a ON true
   LEFT JOIN LATERAL (
     SELECT jsonb_agg(to_jsonb(s) ORDER BY s.transactions DESC,s.name) AS items FROM (
       SELECT master_developer AS name,count(*) AS transactions FROM matching
       WHERE investor_id=p.investor_id AND master_developer IS NOT NULL AND master_developer NOT IN ('','Unknown')
       GROUP BY master_developer
     ) s
   ) d ON true
   LEFT JOIN LATERAL (
     SELECT jsonb_agg(DISTINCT property_number) FILTER(WHERE property_number IS NOT NULL) AS props,
       jsonb_agg(DISTINCT municipality_number) FILTER(WHERE municipality_number IS NOT NULL) AS munis
     FROM matching WHERE investor_id=p.investor_id
   ) numbers ON true
 ) SELECT jsonb_build_object(
   'results',coalesce((SELECT jsonb_agg(data ORDER BY %6$s) FROM output),'[]'::jsonb),
   'has_more',(SELECT count(*) FROM selected)>%8$s,
   'counts',%10$s
 )
 $q$,q,totals,minimum,CASE WHEN f->>'client_role'='BOTH' THEN 'AND purchase_count>0 AND sale_count>0' ELSE '' END,
 after_clause,ordering,n+1,n,day,
 CASE WHEN p_include_counts THEN '(SELECT jsonb_build_object(''total'',count(*),''transactions'',coalesce(sum(transaction_count),0),''total_value_aed'',sum(total_value_aed),''average_price_sqft_aed'',sum(psf_value_aed)/nullif(sum(psf_area_sqft),0)) FROM totals)' ELSE 'NULL' END)
 INTO result;
 RETURN result||jsonb_build_object('coverage',cover,'as_of',day);
END;
$$;

CREATE FUNCTION public.ai_data_source_trader_history_v1(p_ids text[],p_after text DEFAULT '',p_limit integer DEFAULT 2000)
RETURNS jsonb LANGUAGE sql STABLE SECURITY INVOKER SET search_path='' SET statement_timeout='40s' AS $$
 WITH selected AS MATERIALIZED (
   SELECT t.*,t.source_id AS id,'AIH-'||t.source_id AS source_txn_id,'AIHOME_FULL_SOURCE' AS provenance_id,
     NULL::numeric AS ownership_share
   FROM ai_data_trader_v1.records t
   WHERE t.investor_id=ANY(p_ids) AND cardinality(p_ids)<=100 AND t.source_id>coalesce(p_after,'')
   ORDER BY t.source_id LIMIT greatest(1,least(p_limit,5000))+1
 ), page AS (SELECT * FROM selected ORDER BY source_id LIMIT greatest(1,least(p_limit,5000)))
 SELECT jsonb_build_object('rows',coalesce((SELECT jsonb_agg(to_jsonb(p) - ARRAY['phone','phone2','email','date_of_birth']) FROM page p),'[]'::jsonb),
   'has_more',(SELECT count(*) FROM selected)>greatest(1,least(p_limit,5000)),
   'next',(SELECT max(source_id) FROM page));
$$;

CREATE FUNCTION public.ai_data_source_trader_facets_v1() RETURNS jsonb
LANGUAGE sql STABLE SECURITY INVOKER SET search_path='' SET statement_timeout='10s' AS $$
 WITH dimensions AS (SELECT key,jsonb_agg(value ORDER BY value) AS vals,jsonb_object_agg(value,investors) AS counts
 FROM ai_data_trader_v1.facets GROUP BY key)
 SELECT coalesce(jsonb_object_agg(key,vals),'{}'::jsonb)||jsonb_build_object('counts',jsonb_object_agg(key,counts),
 'coverage',(SELECT to_jsonb(c)-'singleton' FROM ai_data_trader_v1.coverage c WHERE singleton)) FROM dimensions;
$$;

CREATE FUNCTION public.ai_data_source_trader_locate_v1(p_source_ids text[]) RETURNS jsonb
LANGUAGE sql STABLE SECURITY INVOKER SET search_path='' SET statement_timeout='10s' AS $$
 SELECT coalesce(jsonb_agg(jsonb_build_object('source_id',source_id,'id',investor_id)),'[]'::jsonb)
 FROM ai_data_trader_v1.records WHERE source_id=ANY(p_source_ids) AND cardinality(p_source_ids)<=5000;
$$;

REVOKE ALL ON FUNCTION public.ai_data_source_traders_v1(jsonb,jsonb,integer,text[],text[],boolean,text) FROM PUBLIC,anon,authenticated;
REVOKE ALL ON FUNCTION public.ai_data_source_trader_history_v1(text[],text,integer) FROM PUBLIC,anon,authenticated;
REVOKE ALL ON FUNCTION public.ai_data_source_trader_facets_v1() FROM PUBLIC,anon,authenticated;
REVOKE ALL ON FUNCTION public.ai_data_source_trader_locate_v1(text[]) FROM PUBLIC,anon,authenticated;
GRANT EXECUTE ON FUNCTION public.ai_data_source_traders_v1(jsonb,jsonb,integer,text[],text[],boolean,text) TO service_role;
GRANT EXECUTE ON FUNCTION public.ai_data_source_trader_history_v1(text[],text,integer) TO service_role;
GRANT EXECUTE ON FUNCTION public.ai_data_source_trader_facets_v1() TO service_role;
GRANT EXECUTE ON FUNCTION public.ai_data_source_trader_locate_v1(text[]) TO service_role;
NOTIFY pgrst,'reload schema';
