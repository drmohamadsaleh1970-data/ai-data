// Prepare an auditable, additive backfill from an authorized exact-ID source extract.
// This script DOES NOT connect to a database or execute SQL. Its output contains
// personal data and must remain private, outside the Git repository.
// node scripts/prepare-trader-enrichment.js input.json /private/output.json
import fs from 'node:fs';
import { phoneValues, emailValues } from '../server/investor-details.js';
import { extractMunicipalityNumber } from '../server/property-numbers.js';
import { parseDate } from '../server/source-aihome.js';

const [inputPath, outputPath] = process.argv.slice(2);
if (!inputPath || !outputPath) throw new Error('Specify the private input and output JSON paths');
const { source, existing } = JSON.parse(fs.readFileSync(inputPath, 'utf8'));
const identity = (v) => String(v || '').normalize('NFKC').toLowerCase().replace(/[^\p{L}\p{N}]+/gu, ' ').trim().replace(/\s+/g, ' ');
const usable = (v) => v != null && !/^(?:0|null|unknown|n\/?a|none|-|—)?$/i.test(String(v).trim()) ? String(v).trim().slice(0, 200) : null;
const sourceById = new Map(source.map((r) => [r.id, r]));
const stats = { source_rows: source.length, existing_rows: existing.length, verified_rows: 0, missing_source: 0, identity_mismatch: 0, role_mismatch: 0, with_building_and_unit: 0, prefix_property_numbers: 0, phones: 0, emails: 0, investors_with_multiple_phones: 0 };
const points = new Map(), rows = [];
for (const current of existing) {
  const s = sourceById.get(String(current.source_txn_id).replace(/^AIH-/, ''));
  if (!s) { stats.missing_source++; continue; }
  if (identity(current.full_name) !== identity(s.party_name)) { stats.identity_mismatch++; continue; }
  const role = /^(buyer|buy|purchaser|مشتري)$/i.test(s.party_role) ? 'BUYER' : /^(seller|sell|vendor|بائع)$/i.test(s.party_role) ? 'SELLER' : null;
  if (role !== current.client_role) { stats.role_mismatch++; continue; }
  const prefix = extractMunicipalityNumber(s, s.property_type);
  const phones = phoneValues([s.mobile, s.mobile2], /^(UAE|AE|United Arab Emirates)$/i.test(s.country) ? 'AE' : null);
  const emails = emailValues(s.email);
  const dob = parseDate(s.birth_date);
  const row = { transaction_id: current.id, investor_id: current.investor_id, source_txn_id: current.source_txn_id,
    current_full_name: current.full_name, client_role: current.client_role, provenance_id: current.provenance_id,
    building_id: usable(s.building_no), building_name: usable(s.building), unit_number: usable(s.unit),
    property_id: prefix, property_number: prefix || usable(s.plot_prereg_no), municipality_number: prefix || usable(s.municipality_full_no),
    date_of_birth: dob && dob >= '1900-01-01' && dob <= new Date().toISOString().slice(0, 10) ? dob : null, phones, emails };
  rows.push(row); stats.verified_rows++;
  if (row.building_name && row.unit_number) stats.with_building_and_unit++;
  if (prefix) stats.prefix_property_numbers++;
  if (!points.has(row.investor_id)) points.set(row.investor_id, { phones: new Set(), emails: new Set() });
  for (const phone of phones) points.get(row.investor_id).phones.add(phone);
  for (const email of emails) points.get(row.investor_id).emails.add(email);
}
for (const p of points.values()) { stats.phones += p.phones.size; stats.emails += p.emails.size; if (p.phones.size > 1) stats.investors_with_multiple_phones++; }

const queries = [];
for (let offset = 0; offset < rows.length; offset += 300) {
  const data = JSON.stringify(rows.slice(offset, offset + 300)).replaceAll("'", "''");
  queries.push(`WITH source_rows AS (
    SELECT * FROM jsonb_to_recordset('${data}'::jsonb) AS s(transaction_id integer,investor_id integer,source_txn_id text,
      current_full_name text,client_role text,provenance_id integer,building_id text,building_name text,unit_number text,
      property_id text,property_number text,municipality_number text,date_of_birth text,phones jsonb,emails jsonb)
  ), verified AS (
    SELECT s.* FROM source_rows s JOIN public.investor_transaction t ON t.id=s.transaction_id AND t.source_txn_id=s.source_txn_id
      AND t.investor_id=s.investor_id AND t.client_role=s.client_role AND t.provenance_id=s.provenance_id
    JOIN public.investor_contact ic ON ic.id=s.investor_id AND ic.full_name=s.current_full_name
  ), properties AS (
    UPDATE public.investor_transaction t SET
      building_id=COALESCE(NULLIF(t.building_id,''),s.building_id),building_name=COALESCE(NULLIF(t.building_name,''),s.building_name),
      unit_number=COALESCE(NULLIF(t.unit_number,''),s.unit_number),property_id=COALESCE(NULLIF(t.property_id,''),s.property_id),
      property_number=COALESCE(NULLIF(t.property_number,''),s.property_number),municipality_number=COALESCE(NULLIF(t.municipality_number,''),s.municipality_number)
    FROM verified s WHERE t.id=s.transaction_id RETURNING t.id
  ), new_phones AS (
    INSERT INTO public.investor_contact_point(investor_id,kind,value,created_at)
      SELECT DISTINCT s.investor_id,'PHONE',v.value,to_char(now() AT TIME ZONE 'UTC','YYYY-MM-DD"T"HH24:MI:SS.MS"Z"')
      FROM verified s CROSS JOIN LATERAL jsonb_array_elements_text(s.phones) v(value)
      ON CONFLICT(investor_id,kind,value) DO NOTHING RETURNING investor_id
  ), new_emails AS (
    INSERT INTO public.investor_contact_point(investor_id,kind,value,created_at)
      SELECT DISTINCT s.investor_id,'EMAIL',v.value,to_char(now() AT TIME ZONE 'UTC','YYYY-MM-DD"T"HH24:MI:SS.MS"Z"')
      FROM verified s CROSS JOIN LATERAL jsonb_array_elements_text(s.emails) v(value)
      ON CONFLICT(investor_id,kind,value) DO NOTHING RETURNING investor_id
  ), birth_dates AS (
    UPDATE public.investor_contact ic SET date_of_birth=s.date_of_birth
      FROM (SELECT investor_id,min(date_of_birth) AS date_of_birth FROM verified WHERE date_of_birth IS NOT NULL
        GROUP BY investor_id HAVING count(DISTINCT date_of_birth)=1) s
      WHERE ic.id=s.investor_id AND ic.date_of_birth IS NULL RETURNING ic.id
  ) SELECT (SELECT count(*) FROM verified) AS verified_transactions,(SELECT count(*) FROM properties) AS enriched_transactions,
    (SELECT count(*) FROM new_phones) AS added_phones,(SELECT count(*) FROM new_emails) AS added_emails,(SELECT count(*) FROM birth_dates) AS added_birth_dates;`);
}
fs.writeFileSync(outputPath, JSON.stringify({ stats, queries }), { mode: 0o600 });
console.log(JSON.stringify(stats));
