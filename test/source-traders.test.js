import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import http from 'node:http';
import ExcelJS from 'exceljs';
import JSZip from 'jszip';
import { startTestServer, client } from './helpers.js';

// A lazy source larger than both the old 5,000-row import and the local test DB.
// Only the requested page is instantiated, just like the production source API.
const SOURCE_COUNT = 20_010;
const id = (n) => `src_${n.toString(16).padStart(32, '0')}`;
const number = (key) => parseInt(key.slice(4), 16);
const coverage = { source_records: 13_000_000, transaction_records: SOURCE_COUNT * 2, investor_profiles: SOURCE_COUNT,
  source_version: 'fixture-v1', indexed_at: '2026-12-05T12:00:00Z' };
const row = (n) => ({ id: id(n), full_name: `Fictional Source Investor ${n}`, nationality: 'Test Nation', age: 46,
  age_source: 'DATE_OF_BIRTH', age_as_of: '2026-12-05', phones_raw: ['0501234567', '971501234567'],
  phones2_raw: ['447700900123', '9613123456'], emails_raw: [`investor-${n}@example.invalid`], countries: ['UAE'],
  transaction_count: 2, purchase_count: 1, sale_count: 1, total_value_aed: 2200000, priced_transactions: 2,
  psf_value_aed: 2200000, psf_area_sqft: 2000, psf_transactions: 2, last_registration_date: '2021-01-01',
  identity_confidence: 'SOURCE_ID', top_purchase_areas: [{ name: 'Test Bay', city: 'Dubai', country: 'UAE', transactions: 1 }],
  developers: [{ name: 'Fictional Developer', transactions: 2 }], property_numbers: [`JVC-TEST-${n}`], municipality_numbers: [`JVC-TEST-${n}`] });
let source, srv, owner, requests = [], unavailable = false;
before(async () => {
  source = http.createServer(async (req, res) => {
    assert.equal(req.headers.authorization, 'Bearer fixture-source-token');
    const chunks = []; for await (const chunk of req) chunks.push(chunk);
    const { action, params: p } = JSON.parse(Buffer.concat(chunks).toString()); requests.push({ action, p });
    res.setHeader('Content-Type', 'application/json');
    if (unavailable) { res.writeHead(502); res.end('{}'); return; }
    let result;
    if (action === 'search') {
      const size = p.p_filters?.area?.includes('Small cohort') ? 3 : SOURCE_COUNT;
      let ids = p.p_ids || Array.from({ length: size }, (_, i) => id(i + 1));
      ids = ids.filter((v) => !(p.p_excluded || []).includes(v));
      const total = ids.length;
      ids.sort(); if (p.p_order !== 'id') ids.reverse();
      if (p.p_after?.id) ids = ids.filter((v) => p.p_order === 'id' ? v > p.p_after.id : v < p.p_after.id);
      if (p.p_after?.offset) ids = ids.slice(p.p_after.offset);
      const limit = p.p_limit || 50;
      result = { results: ids.slice(0, limit).map((v) => row(number(v))), has_more: ids.length > limit,
        counts: p.p_include_counts === false ? null : { total, transactions: total * 2, total_value_aed: total * 2200000, average_price_sqft_aed: 1100 },
        coverage, as_of: '2026-12-05' };
    } else if (action === 'facets') result = { nationality: ['Test Nation'], area: ['Test Bay', 'Small cohort'], country: ['UAE'], coverage };
    else if (action === 'history') result = { has_more: false, rows: p.p_ids.flatMap((key) => [
      { id: `${key}-buy`, investor_id: key, property_id: `property-${key}`, registration_date: '2020-01-01', client_role: 'BUYER', price_aed: 1000000, size_m2: 100, country: 'UAE', city: 'Dubai', area: 'Test Bay', provenance_id: 'fixture-source' },
      { id: `${key}-sell`, investor_id: key, property_id: `property-${key}`, registration_date: '2021-01-01', client_role: 'SELLER', price_aed: 1200000, size_m2: 100, country: 'UAE', city: 'Dubai', area: 'Test Bay', provenance_id: 'fixture-source' },
    ]) };
    else result = [];
    res.end(JSON.stringify(result));
  }).listen(0, '127.0.0.1');
  await new Promise((resolve) => source.once('listening', resolve));
  process.env.TRADER_SOURCE_URL = `http://127.0.0.1:${source.address().port}`;
  process.env.TRADER_SOURCE_TOKEN = 'fixture-source-token';
  srv = await startTestServer(); owner = client(srv.base); await owner.login('owner'); await owner.mfa();
});
after(async () => { delete process.env.TRADER_SOURCE_URL; delete process.env.TRADER_SOURCE_TOKEN; await srv.close(); await new Promise((resolve) => source.close(resolve)); });

test('Trader searches the source and counts before pagination, independently of the imported sample', async () => {
  const first = await owner.post('/api/owner/cold/traders/search', { limit: 2 });
  assert.equal(first.status, 200); assert.equal(first.data.counts.total, SOURCE_COUNT);
  assert.equal(first.data.results.length, 2); assert.equal(first.data.coverage.source_records, 13_000_000);
  assert.equal(first.data.coverage.kind, 'FULL_SOURCE_INDEX');
  assert.deepEqual(new Set(first.data.results[0].phones), new Set(['+971501234567', '+447700900123', '+9613123456']));
  const next = await owner.post('/api/owner/cold/traders/search', { limit: 2, cursor: first.data.next_cursor });
  assert.equal(next.data.counts.total, SOURCE_COUNT);
  assert.ok(!first.data.results.some((r) => next.data.results.some((n) => n.id === r.id)));
  assert.equal((await owner.get('/api/owner/cold/traders/filters')).data.nationality[0], 'Test Nation');
});

test('source profiles, notes and reports keep stable string IDs and remain private', async () => {
  const key = id(10);
  assert.equal((await owner.patch(`/api/owner/cold/traders/${key}/note`, { broker_name: 'Fictional Broker', comment: 'Follow up' })).status, 200);
  const report = await owner.post(`/api/owner/cold/traders/${key}/report`, { filter: {} });
  assert.equal(report.data.investor.broker_name, 'Fictional Broker');
  assert.equal(report.data.metrics.completed_cycles, 1); assert.equal(report.data.metrics.average_holding_days, 366);
  const sub = client(srv.base); await sub.login('director');
  const preview = await sub.post('/api/cold/traders/search', { limit: 1 });
  assert.equal(preview.data.results[0].name, null); assert.deepEqual(preview.data.results[0].phones, []);
  assert.deepEqual(preview.data.results[0].property_numbers, []);
  assert.equal((await sub.post(`/api/owner/cold/traders/${key}/report`, {})).status, 403);
  const download = await owner.post('/api/owner/cold/traders/export', { mode: 'ONE', investor_id: key });
  assert.equal(download.status, 200);
  const zip = await JSZip.loadAsync(Buffer.from(download.data));
  assert.ok(Object.keys(zip.files).some((p) => /^xl\/charts\/.*\.xml$/.test(p)));
});

test('all-source table export streams complete results with source metadata and every phone', async () => {
  const download = await owner.post('/api/owner/cold/traders/export', { mode: 'ALL', filter: { area: ['Small cohort'] }, language: 'ar' });
  assert.equal(download.status, 200);
  const wb = new ExcelJS.Workbook(); await wb.xlsx.load(Buffer.from(download.data));
  assert.equal(wb.getWorksheet('Traders').rowCount, 10);
  assert.equal(wb.getWorksheet('Phones').rowCount, 16);
  assert.equal(wb.getWorksheet('Identifiers').rowCount, 13);
  assert.match(JSON.stringify(wb.getWorksheet('Search').getSheetValues()), /13000000/);
});

test('individual-report ZIP batches can jump beyond the old 5,000 record ceiling', async () => {
  requests = [];
  const download = await owner.post('/api/owner/cold/traders/export', { mode: 'INDIVIDUAL', max_names: 2, part: 3001 });
  assert.equal(download.status, 200); assert.equal(download.headers.get('x-trader-total-parts'), String(SOURCE_COUNT / 2));
  const zip = await JSZip.loadAsync(Buffer.from(download.data));
  assert.ok(zip.file(`Trader-${id(6001)}.xlsx`)); assert.ok(zip.file(`Trader-${id(6002)}.xlsx`));
  assert.ok(requests.some((r) => r.p.p_after?.offset === 6000));
});

test('split-table batches preserve the per-file limit and reach the final source range', async () => {
  requests = [];
  const download = await owner.post('/api/owner/cold/traders/export', { mode: 'SPLIT', max_names: 2, part: 101 });
  assert.equal(download.status, 200);
  assert.equal(download.headers.get('x-trader-total-parts'), '101');
  const zip = await JSZip.loadAsync(Buffer.from(download.data));
  const names = Object.keys(zip.files).filter((p) => p.endsWith('.xlsx')).sort();
  assert.equal(names.length, 5);
  const ids = [];
  for (const name of names) {
    const wb = new ExcelJS.Workbook(); await wb.xlsx.load(await zip.file(name).async('nodebuffer'));
    const sheet = wb.getWorksheet('Traders');
    assert.equal(sheet.rowCount, 9);
    for (let r = 8; r <= sheet.rowCount; r++) ids.push(sheet.getCell(r, 1).value);
    assert.match(JSON.stringify(wb.getWorksheet('Search').getSheetValues()), /20001–20010/);
  }
  assert.equal(new Set(ids).size, 10);
  assert.ok(requests.some((r) => r.p.p_after?.offset === 20000));
  assert.equal((await owner.post('/api/owner/cold/traders/export', { mode: 'SPLIT', max_names: 2, part: 102 })).status, 400);
});

test('a source outage does not silently substitute the small local import', async () => {
  unavailable = true;
  try {
    const result = await owner.post('/api/owner/cold/traders/search', { filter: { min_transactions: 3 } });
    assert.equal(result.status, 503); assert.equal(result.data.error, 'TRADER_SOURCE_UNAVAILABLE');
    assert.equal(result.data.results, undefined);
  } finally { unavailable = false; }
});
