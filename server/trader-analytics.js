// Descriptive analysis of recorded transactions, never an inference of live ownership.
const DAY_MS = 86400000;
const keyText = (v) => String(v ?? '').trim().toLowerCase().replace(/\s+/g, ' ');
const known = (v) => v != null && !['', '0', 'null', 'none', 'unknown', 'n/a', '-', '—', 'not available'].includes(keyText(v));
const positive = (v) => typeof v === 'number' && Number.isFinite(v) && v > 0;
function dateTime(value) {
  const s = String(value || '').slice(0, 10);
  const ms = Date.parse(`${s}T00:00:00Z`);
  return /^\d{4}-\d{2}-\d{2}$/.test(s) && Number.isFinite(ms) && new Date(ms).toISOString().slice(0, 10) === s ? ms : null;
}

export function propertyKey(row) {
  const scope = [row.provenance_id, keyText(row.country), keyText(row.city)];
  if (known(row.property_id)) return JSON.stringify([...scope, 'property', keyText(row.property_id)]);
  // Project/area alone cannot identify an apartment. Building numbers also repeat
  // between districts, so a composite requires country, city, area and building.
  if ([row.country, row.city, row.area, row.project, row.building_name, row.unit_number].every(known)) {
    return JSON.stringify([...scope, 'unit', keyText(row.area), keyText(row.project), keyText(row.building_name), keyText(row.unit_number)]);
  }
  return null;
}

function comparable(buy, sell) {
  if ((buy.ownership_share != null || sell.ownership_share != null)
    && !(positive(buy.ownership_share) && positive(sell.ownership_share) && Math.abs(buy.ownership_share - sell.ownership_share) < 0.00001)) return false;
  if (positive(buy.size_m2) && positive(sell.size_m2) && Math.abs(buy.size_m2 - sell.size_m2) / buy.size_m2 > 0.02) return false;
  return true;
}

export function analyzeTransactions(input, asOf, { allowIdentityLink = true } = {}) {
  const rows = [...new Map(input.map((r) => [r.id, { ...r }])).values()]
    .sort((a, b) => String(a.registration_date).localeCompare(String(b.registration_date)) || String(a.id).localeCompare(String(b.id), 'en', { numeric: true }));
  const groups = new Map();
  const timeline = new Map(rows.map((r) => [r.id, { ...r, match_status: allowIdentityLink ? 'UNLINKED_PROPERTY' : 'REVIEW_REQUIRED', available_for_sale: 'UNCONFIRMED' }]));
  const cycles = [];
  const open = [];
  for (const r of rows) {
    const k = propertyKey(r);
    if (allowIdentityLink && k && dateTime(r.registration_date) != null && dateTime(r.registration_date) <= dateTime(asOf)) {
      if (!groups.has(k)) groups.set(k, []);
      groups.get(k).push(r);
    }
  }
  for (const [key, group] of groups) {
    let previousBuy = false;
    const seenDates = new Set();
    const ambiguous = group.some((r) => {
      const duplicateDate = seenDates.has(r.registration_date);
      seenDates.add(r.registration_date);
      const repeatedBuy = r.client_role === 'BUYER' && previousBuy;
      previousBuy = r.client_role === 'BUYER';
      return duplicateDate || repeatedBuy;
    });
    if (ambiguous) {
      for (const r of group) timeline.get(r.id).match_status = 'REVIEW_REQUIRED';
      continue;
    }
    let buy = null;
    for (const r of group) {
      if (r.client_role === 'BUYER') { buy = r; continue; }
      if (!buy) { timeline.get(r.id).match_status = 'NO_PRIOR_PURCHASE'; continue; }
      if (!comparable(buy, r)) {
        timeline.get(buy.id).match_status = 'AREA_OR_SHARE_MISMATCH';
        timeline.get(r.id).match_status = 'AREA_OR_SHARE_MISMATCH';
        buy = null;
        continue;
      }
      const days = Math.round((dateTime(r.registration_date) - dateTime(buy.registration_date)) / DAY_MS);
      const pricesKnown = positive(buy.price_aed) && positive(r.price_aed);
      const gain = pricesKnown ? r.price_aed - buy.price_aed : null;
      const cycle = {
        property_key: key, property_id: r.property_id || null, building_id: r.building_id || null, building_name: r.building_name || null,
        unit_number: r.unit_number || null, property_number: r.property_number || null, municipality_number: r.municipality_number || null,
        area: r.area, city: r.city, project: r.project, developer: r.master_developer,
        purchase_transaction_id: buy.id, sale_transaction_id: r.id, purchase_date: buy.registration_date, sale_date: r.registration_date,
        purchase_price_aed: buy.price_aed, sale_price_aed: r.price_aed, holding_days: days,
        gross_price_gain_aed: gain, exit_return_pct: pricesKnown ? 100 * gain / buy.price_aed : null,
        share_basis: buy.ownership_share == null ? 'SHARE_NOT_RECORDED' : 'MATCHED_RECORDED_SHARE',
      };
      cycles.push(cycle);
      timeline.get(buy.id).match_status = 'SOLD_MATCHED';
      timeline.get(r.id).match_status = 'SOLD_MATCHED';
      buy = null;
    }
    if (buy) {
      timeline.get(buy.id).match_status = 'NO_LATER_SALE_RECORDED';
      open.push({ ...buy, days_since_purchase: Math.round((dateTime(asOf) - dateTime(buy.registration_date)) / DAY_MS), available_for_sale: 'UNCONFIRMED' });
    }
  }
  const priced = cycles.filter((c) => c.exit_return_pct != null);
  const avgDays = cycles.length ? cycles.reduce((n, c) => n + c.holding_days, 0) / cycles.length : null;
  const totalGain = priced.length ? priced.reduce((n, c) => n + c.gross_price_gain_aed, 0) : null;
  const purchaseBase = priced.reduce((n, c) => n + c.purchase_price_aed, 0);
  const annual = new Map();
  for (const r of rows) {
    const year = dateTime(r.registration_date) == null ? 'UNDATED' : r.registration_date.slice(0, 4);
    if (!annual.has(year)) annual.set(year, { year, purchases: 0, sales: 0, purchase_value_aed: null, sale_value_aed: null });
    const a = annual.get(year), buyer = r.client_role === 'BUYER';
    a[buyer ? 'purchases' : 'sales']++;
    if (positive(r.price_aed)) { const key = buyer ? 'purchase_value_aed' : 'sale_value_aed'; a[key] = (a[key] ?? 0) + r.price_aed; }
  }
  return {
    as_of: asOf, cycles, open_holdings: open, timeline: [...timeline.values()], annual: [...annual.values()],
    metrics: {
      completed_cycles: cycles.length, priced_cycles: priced.length,
      average_holding_days: avgDays,
      average_exit_return_pct: priced.length ? priced.reduce((n, c) => n + c.exit_return_pct, 0) / priced.length : null,
      weighted_exit_return_pct: purchaseBase > 0 ? 100 * totalGain / purchaseBase : null,
      gross_price_gain_aed: totalGain,
      holding_style: avgDays == null ? 'INSUFFICIENT_LINKED_DATA' : avgDays <= 180 ? 'SHORT' : avgDays <= 730 ? 'MEDIUM' : 'LONG',
      matched_transaction_count: cycles.length * 2,
      total_transaction_count: rows.length,
      undated_transaction_count: rows.filter((r) => dateTime(r.registration_date) == null).length,
      unlinked_transaction_count: rows.filter((r) => !propertyKey(r)).length,
      purchases_without_later_sale: open.length,
    },
  };
}
