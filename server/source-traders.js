import crypto from 'node:crypto';
import { getDb } from './db.js';
import { config } from './config.js';
import { phoneValues, emailValues } from './investor-details.js';
import { analyzeTransactions } from './trader-analytics.js';
import { HttpError, audit, iso, dubaiDay } from './util.js';

export const isSourceInvestorId = (id) => typeof id === 'string' && /^src_[a-f0-9]{32}$/.test(id);
// A partially configured source must fail closed, never fall back to the old sample.
export const sourceTradersConfigured = () => !!(config.traderSource.url || config.traderSource.token);
const summaries = new Map();
let facetsCache = null;
let restrictionCache = null;
const digest = (value) => crypto.createHash('sha256').update(JSON.stringify(value)).digest('hex').slice(0, 24);

export async function sourceRpc(action, params = {}) {
  if (!config.traderSource.url || !config.traderSource.token) throw new HttpError(503, 'TRADER_SOURCE_NOT_CONNECTED');
  let response;
  try {
    response = await fetch(config.traderSource.url, {
      method: 'POST', headers: { Authorization: `Bearer ${config.traderSource.token}`, 'Content-Type': 'application/json' },
      body: JSON.stringify({ action, params }), signal: AbortSignal.timeout(60_000),
    });
  } catch { throw new HttpError(503, 'TRADER_SOURCE_UNAVAILABLE'); }
  if (!response.ok) {
    console.error('[traders] source failed', action, response.status);
    throw new HttpError(503, 'TRADER_SOURCE_UNAVAILABLE');
  }
  const result = await response.json();
  if (result?.error) throw new HttpError(503, 'TRADER_SOURCE_UNAVAILABLE');
  return result;
}

async function exclusions() {
  const db = getDb();
  const excluded = db.prepare('SELECT investor_id FROM trader_source_note WHERE is_bank=1 ORDER BY investor_id').all().map((r) => r.investor_id);
  // Respect restrictions already applied to the original imported contacts too.
  const sourceIds = db.prepare(`SELECT DISTINCT t.source_txn_id FROM investor_contact ic
    JOIN investor_transaction t ON t.investor_id=ic.id WHERE t.source_txn_id LIKE 'AIH-%'
    AND (ic.rights_status='DENIED' OR ic.suppressed=1 OR ic.is_bank=1) ORDER BY t.source_txn_id`).all()
    .map((r) => r.source_txn_id.slice(4).replace(/-P-[a-f0-9]{20}$/, ''));
  if (!sourceIds.length) return excluded;
  const hash = digest(sourceIds);
  if (!restrictionCache || restrictionCache.hash !== hash || Date.now() - restrictionCache.at > 300_000) {
    const ids = [];
    for (let start = 0; start < sourceIds.length; start += 5000) {
      const matches = await sourceRpc('locate', { p_source_ids: sourceIds.slice(start, start + 5000) });
      ids.push(...matches.map((r) => r.id));
    }
    restrictionCache = { hash, ids, at: Date.now() };
  }
  return [...new Set([...excluded, ...restrictionCache.ids])].sort();
}

function present(rows, ownerView) {
  const ids = rows.map((r) => r.id);
  const notes = new Map(ids.length ? getDb().prepare(`SELECT * FROM trader_source_note WHERE investor_id IN (${ids.map(() => '?').join(',')})`)
    .all(...ids).map((r) => [r.investor_id, r]) : []);
  return rows.map((r) => {
    // These are source records awaiting subscriber-rights review. An owner can read
    // them; a subscriber cannot gain PII simply by switching to the source tab.
    const countries = r.countries || [];
    const defaultCountry = countries.length && countries.every((c) => /^(AE|UAE|United Arab Emirates?s?)$/i.test(c)) ? 'AE' : null;
    const note = notes.get(r.id);
    return {
      id: r.id, name: ownerView ? r.full_name : null,
      phones: ownerView ? phoneValues([r.phones_raw || [], r.phones2_raw || []], defaultCountry) : [],
      emails: ownerView ? emailValues(r.emails_raw || []) : [],
      nationality: ownerView ? r.nationality : null, age: ownerView ? r.age : null,
      age_source: ownerView ? r.age_source : null, age_as_of: ownerView ? r.age_as_of : null,
      transaction_count: Number(r.transaction_count), purchase_count: Number(r.purchase_count), sale_count: Number(r.sale_count),
      total_value_aed: r.total_value_aed == null ? null : Number(r.total_value_aed),
      average_price_sqft_aed: Number(r.psf_area_sqft) > 0 ? Number(r.psf_value_aed) / Number(r.psf_area_sqft) : null,
      priced_transactions: Number(r.priced_transactions), psf_transactions: Number(r.psf_transactions),
      last_registration_date: r.last_registration_date, rights_status: 'RESTRICTED_PENDING_REVIEW',
      identity_confidence: r.identity_confidence, suppressed: false,
      broker_name: ownerView ? note?.broker_name || '' : null, comment: ownerView ? note?.comment || '' : null,
      top_purchase_areas: r.top_purchase_areas || [], developers: r.developers || [],
      property_numbers: ownerView ? r.property_numbers || [] : [], municipality_numbers: ownerView ? r.municipality_numbers || [] : [],
    };
  });
}

function decodeCursor(cursor, hash) {
  if (!cursor) return null;
  let c;
  try { c = JSON.parse(Buffer.from(String(cursor), 'base64url').toString()); } catch { throw new HttpError(400, 'INVALID_CURSOR'); }
  if (c?.filter !== hash || !isSourceInvestorId(c.id) || !Number.isSafeInteger(c.count) || c.count < 1 || !c.version) throw new HttpError(400, 'INVALID_CURSOR');
  return c;
}

export async function searchSourceTraders({ filter, cursor, limit = 25, ownerView = false }) {
  const excluded = await exclusions();
  const hash = digest([filter, excluded]);
  const after = decodeCursor(cursor, hash);
  const cached = summaries.get(hash);
  const reusable = cached && Date.now() - cached.at < 300_000;
  const result = await sourceRpc('search', {
    p_filters: filter, p_after: after ? { id: after.id, count: after.count } : null,
    p_limit: Math.min(50, Math.max(1, Math.floor(Number(limit) || 25))), p_excluded: excluded, p_include_counts: !reusable,
  });
  if (!result.coverage || !Array.isArray(result.results)) throw new HttpError(503, 'TRADER_SOURCE_UNAVAILABLE');
  if (after && after.version !== result.coverage.source_version) throw new HttpError(409, 'TRADER_INDEX_CHANGED');
  // Counts are cached only for the same complete filter and source generation.
  if (!result.counts && cached?.version !== result.coverage.source_version) {
    summaries.delete(hash);
    return searchSourceTraders({ filter, cursor, limit, ownerView });
  }
  const counts = result.counts || cached.counts;
  if (result.counts) {
    if (summaries.size > 100) summaries.clear();
    summaries.set(hash, { counts, version: result.coverage.source_version, at: Date.now() });
  }
  const last = result.results.at(-1);
  return {
    filter, as_of: result.as_of, counts,
    coverage: { kind: 'FULL_SOURCE_INDEX', ...result.coverage },
    results: present(result.results, ownerView),
    next_cursor: result.has_more && last ? Buffer.from(JSON.stringify({ id: last.id, count: Number(last.transaction_count), filter: hash, version: result.coverage.source_version })).toString('base64url') : null,
  };
}

export async function sourceTraderFacets() {
  if (facetsCache && Date.now() - facetsCache.at < 300_000) return facetsCache.value;
  const value = await sourceRpc('facets');
  facetsCache = { at: Date.now(), value };
  return value;
}

export async function updateSourceTraderNote({ investorId, brokerName, comment, isBank, user }) {
  if (!isSourceInvestorId(investorId) || typeof brokerName !== 'string' || typeof comment !== 'string' || brokerName.length > 200
    || comment.length > 4000 || (isBank != null && typeof isBank !== 'boolean')) throw new HttpError(400, 'INVALID_NOTE');
  const found = await sourceRpc('search', { p_ids: [investorId], p_filters: { min_transactions: 1 }, p_include_counts: false, p_limit: 1 });
  if (found.results?.length !== 1) throw new HttpError(404, 'TRADER_NOT_FOUND');
  const stamp = iso();
  getDb().prepare(`INSERT INTO trader_source_note(investor_id,broker_name,comment,is_bank,updated_by,updated_at) VALUES(?,?,?,?,?,?)
    ON CONFLICT(investor_id) DO UPDATE SET broker_name=excluded.broker_name,comment=excluded.comment,
      is_bank=CASE WHEN excluded.is_bank=1 THEN 1 ELSE trader_source_note.is_bank END,updated_by=excluded.updated_by,updated_at=excluded.updated_at`)
    .run(investorId, brokerName.trim(), comment.trim(), isBank === true ? 1 : 0, user.id, stamp);
  summaries.clear();
  audit({ actor: user.id, action: 'TRADER_SOURCE_NOTE_UPDATED', target: `investor:${investorId}`, meta: { bank_excluded: isBank === true } });
  return { ok: true, updated_at: stamp };
}

export async function sourceInvestorReportBatch({ investorIds, filter }) {
  const ids = [...new Set(investorIds)];
  if (!ids.length || ids.length > 100 || ids.some((id) => !isSourceInvestorId(id))) throw new HttpError(400, 'INVALID_INVESTOR');
  const selected = await sourceRpc('search', { p_ids: ids, p_filters: filter, p_excluded: await exclusions(), p_limit: 100, p_include_counts: false });
  if (selected.results.length !== ids.length) throw new HttpError(404, 'TRADER_NOT_FOUND');
  const full = await sourceRpc('search', { p_ids: ids, p_filters: { min_transactions: 1 }, p_limit: 100, p_include_counts: false });
  const investors = present(full.results, true);
  const grouped = new Map(ids.map((id) => [id, []]));
  let after = '';
  do {
    const history = await sourceRpc('history', { p_ids: ids, p_after: after, p_limit: 5000 });
    for (const row of history.rows) grouped.get(row.investor_id).push(row);
    if (!history.has_more) break;
    if (!history.next || history.next === after) throw new HttpError(502, 'TRADER_SOURCE_PAGINATION_ERROR');
    after = history.next;
  } while (true);
  return investors.map((investor) => ({ investor, selection_filter: filter, history_scope: 'FULL_RECORDED_HISTORY',
    coverage: { kind: 'FULL_SOURCE_INDEX', ...full.coverage },
    ...analyzeTransactions(grouped.get(investor.id), dubaiDay(), { allowIdentityLink: investor.identity_confidence !== 'AMBIGUOUS' }) }));
}

export async function* sourceTraderExportBatches(filter, batchSize = 1000, { offset = 0, maxRows = null } = {}) {
  const excluded = await exclusions();
  let after = offset ? { offset } : null, version = null, emitted = 0;
  do {
    const result = await sourceRpc('search', { p_filters: filter, p_after: after, p_order: 'id',
      p_limit: Math.min(5000, Math.max(1, batchSize), maxRows == null ? 5000 : maxRows - emitted), p_excluded: excluded, p_include_counts: false });
    if (version && version !== result.coverage.source_version) throw new HttpError(409, 'TRADER_INDEX_CHANGED');
    version = result.coverage.source_version;
    if (!result.results.length) return;
    yield present(result.results, true);
    emitted += result.results.length;
    if (maxRows != null && emitted >= maxRows) return;
    if (!result.has_more) return;
    const last = result.results.at(-1);
    if (last.id === after?.id) throw new HttpError(502, 'TRADER_SOURCE_PAGINATION_ERROR');
    after = { id: last.id };
  } while (true);
}

// Called during a controlled deployment to preserve already-written local notes.
// It reads only IDs and notes from the authorized application database.
export async function carrySourceNotes() {
  const db = getDb();
  const rows = db.prepare(`SELECT n.*,ic.is_bank,t.source_txn_id FROM trader_investor_note n
    JOIN investor_contact ic ON ic.id=n.investor_id JOIN investor_transaction t ON t.investor_id=n.investor_id
    WHERE t.source_txn_id LIKE 'AIH-%'`).all();
  if (!rows.length) return { copied: 0 };
  const matches = await sourceRpc('locate', { p_source_ids: [...new Set(rows.map((r) => r.source_txn_id.slice(4)))].slice(0, 5000) });
  const bySource = new Map(matches.map((r) => [r.source_id, r.id]));
  let copied = 0;
  for (const r of rows) {
    const id = bySource.get(r.source_txn_id.slice(4));
    if (!id) continue;
    const result = db.prepare(`INSERT INTO trader_source_note(investor_id,broker_name,comment,is_bank,updated_by,updated_at)
      VALUES(?,?,?,?,?,?) ON CONFLICT(investor_id) DO NOTHING`).run(id, r.broker_name, r.comment, r.is_bank, r.updated_by, r.updated_at);
    copied += result.changes;
  }
  return { copied };
}
