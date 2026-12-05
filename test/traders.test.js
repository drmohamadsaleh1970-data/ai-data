import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import ExcelJS from 'exceljs';
import JSZip from 'jszip';
import { startTestServer, client } from './helpers.js';
import { analyzeTransactions, propertyKey } from '../server/trader-analytics.js';
import { extractMunicipalityNumber } from '../server/property-numbers.js';
import { phoneValues } from '../server/investor-details.js';

let srv, db, owner, idA, idB;
const FILTER = { area: ['Trader Bay (TEST)'], min_transactions: 2 };
before(async () => {
  srv = await startTestServer();
  db = (await import('../server/db.js')).getDb();
  const { setClockOffset } = await import('../server/util.js');
  setClockOffset(new Date('2026-12-05T12:00:00Z').getTime() - Date.now());
  const { importRows } = await import('../server/source-aihome.js');
  const make = (id, name, date, role, price, size, property, extra = {}) => ({
    TransactionID: `TRADER-${id}`, 'Client name': name, 'Client Role': role, Registration_Date: date,
    Country: 'UAE', City: 'Dubai', Area: 'Trader Bay (TEST)', 'Property Type': 'Apartment', Project: 'Trader Towers (TEST)',
    Developer: 'Trader Developer', NATIONALITY: 'Lebanese', Price: price, Size: size, PropertyID: property, ...extra,
  });
  const r = importRows({ mode: 'FILE', rows: [
    make(1, 'Fictional Trader A', '2020-01-01', 'Buyer', 1000000, 100, 'ASSET-A', { Email: 'trader-a@example.invalid', Mobile: '0501234567', Phone2: '+971 50 123 4567', Phone3: '+44 7700 900123', BirthDate: '1970-12-06' }),
    make(2, 'Fictional Trader A', '2021-01-01', 'Seller', 1200000, 100, 'ASSET-A', { Email: 'trader-a@example.invalid', Mobile: '+9613123456' }),
    make(3, 'Fictional Trader A', '2022-01-01', 'Buyer', 2000000, 200, 'ASSET-B', { Email: 'trader-a@example.invalid' }),
    make(4, 'Fictional Trader A', '2024-01-01', 'Seller', 1800000, 200, 'ASSET-B', { Email: 'trader-a@example.invalid' }),
    make(5, 'Fictional Trader A', '2025-01-01', 'Buyer', null, 100, 'ASSET-C', { Email: 'trader-a@example.invalid' }),
    make(6, 'Fictional Trader B', '2020-01-01', 'Buyer', null, 100, 'ASSET-D', { Mobile: '+971501234568' }),
    make(7, 'Fictional Trader B', '2021-01-01', 'Seller', null, 100, 'ASSET-D', { Mobile: '+971501234568' }),
    ...['Test Bank LLC', 'مصرف اختبار', 'Financial Entity (TEST)'].flatMap((name, i) => [
      make(`bank${i}a`, name, '2020-01-01', 'Buyer', 1000000, 100, `BANK-${i}`, { Email: `bank${i}@example.invalid`, EntityType: i === 2 ? 'BANK' : '' }),
      make(`bank${i}b`, name, '2021-01-01', 'Seller', 1200000, 100, `BANK-${i}`, { Email: `bank${i}@example.invalid`, EntityType: i === 2 ? 'BANK' : '' }),
    ]),
    make('single', 'Single buyer (TEST)', '2025-01-01', 'Buyer', 1000000, 100, 'SINGLE', { Email: 'single@example.invalid' }),
  ] });
  assert.equal(r.rejected, 0);
  idA = db.prepare("SELECT id FROM investor_contact WHERE full_name='Fictional Trader A'").get().id;
  idB = db.prepare("SELECT id FROM investor_contact WHERE full_name='Fictional Trader B'").get().id;
  owner = client(srv.base); await owner.login('owner');
});
after(async () => { await srv.close(); });

test('the default includes an investor with one recorded purchase', async () => {
  const result = await owner.post('/api/owner/cold/traders/search', { filter: { area: FILTER.area } });
  assert.equal(result.data.filter.min_transactions, 1);
  assert.equal(result.data.counts.total, 3);
  assert.ok(result.data.results.some((r) => r.name === 'Single buyer (TEST)' && r.transaction_count === 1));
});

test('undated activity remains visible and ambiguous identities cannot create holding cycles', () => {
  const buy = { id: 'buy', client_role: 'BUYER', property_id: 'asset', country: 'UAE', city: 'Dubai', price_aed: 1000000, registration_date: null };
  const sell = { ...buy, id: 'sell', client_role: 'SELLER', price_aed: 1200000 };
  const undated = analyzeTransactions([buy, sell], '2026-12-05');
  assert.equal(undated.metrics.undated_transaction_count, 2);
  assert.equal(undated.metrics.completed_cycles, 0);
  assert.deepEqual(undated.annual[0], { year: 'UNDATED', purchases: 1, sales: 1, purchase_value_aed: 1000000, sale_value_aed: 1200000 });
  const uncertain = analyzeTransactions([{ ...buy, registration_date: '2020-01-01' }, { ...sell, registration_date: '2021-01-01' }], '2026-12-05', { allowIdentityLink: false });
  assert.equal(uncertain.metrics.average_holding_days, null);
  assert.equal(uncertain.metrics.average_exit_return_pct, null);
  assert.ok(uncertain.timeline.every((r) => r.match_status === 'REVIEW_REQUIRED'));
});

test('Trader aggregates before pagination and excludes bank names and bank classifications', async () => {
  const { status, data } = await owner.post('/api/owner/cold/traders/search', { filter: FILTER, limit: 1 });
  assert.equal(status, 200);
  assert.equal(data.counts.total, 2);
  assert.equal(data.results[0].id, idA);
  assert.equal(data.results[0].transaction_count, 5);
  assert.equal(data.results[0].purchase_count, 3);
  assert.equal(data.results[0].sale_count, 2);
  assert.equal(data.results[0].total_value_aed, 6000000);
  assert.ok(Math.abs(data.results[0].average_price_sqft_aed - 6000000 / (600 * 10.76391041671)) < 0.0001);
  assert.deepEqual(new Set(data.results[0].phones), new Set(['+971501234567', '+447700900123', '+9613123456']));
  const second = (await owner.post('/api/owner/cold/traders/search', { filter: FILTER, cursor: data.next_cursor })).data;
  assert.equal(second.results[0].id, idB);
  assert.equal(second.results[0].total_value_aed, null);
  assert.equal(second.results[0].average_price_sqft_aed, null);
  assert.equal(second.next_cursor, null);
});

test('age, nationality, project and both-side filters are applied on the server', async () => {
  const result = (await owner.post('/api/owner/cold/traders/search', { filter: { ...FILTER, age_min: 55, age_max: 55, nationality: ['Lebanese'], project: ['Trader Towers (TEST)'], client_role: 'BOTH' } })).data;
  assert.equal(result.counts.total, 1);
  assert.equal(result.results[0].age, 55);
  const filtered = (await owner.post('/api/owner/cold/traders/search', { filter: { ...FILTER, client_role: 'BUYER' } })).data;
  assert.equal(filtered.results[0].sale_count, 0);
  assert.equal(filtered.results[0].transaction_count, 3);
  assert.equal(filtered.results[0].phones.length, 3, 'phones from sale rows remain attached to the investor');
  for (const bad of [{ age_min: -1 }, { age_min: 1.5 }, { age_min: 80, age_max: 20 }, { min_transactions: '2 OR 1=1' }]) {
    assert.equal((await owner.post('/api/owner/cold/traders/search', { filter: bad })).status, 400);
  }
});

test('owner report links only the same property and includes prior history outside the search year', async () => {
  const res = await owner.post(`/api/owner/cold/traders/${idA}/report`, { filter: { ...FILTER, year_from: 2021 } });
  assert.equal(res.status, 200);
  const r = res.data;
  assert.equal(r.metrics.completed_cycles, 2);
  assert.equal(r.metrics.average_holding_days, 548);
  assert.equal(r.metrics.average_exit_return_pct, 5);
  assert.equal(r.metrics.weighted_exit_return_pct, 0);
  assert.equal(r.metrics.gross_price_gain_aed, 0);
  assert.equal(r.timeline.length, 5);
  assert.equal(r.investor.transaction_count, 5, 'individual summary uses full history, including transactions before the selection year');
  assert.equal(r.open_holdings.length, 1);
  assert.equal(r.open_holdings[0].available_for_sale, 'UNCONFIRMED');
});

test('broker name and action persist and subscribers cannot access private notes or exports', async () => {
  const sub = client(srv.base); await sub.login('director');
  const unauthed = client(srv.base);
  assert.equal((await unauthed.post('/api/owner/cold/traders/search', { filter: FILTER })).status, 401);
  assert.equal((await sub.patch(`/api/owner/cold/traders/${idA}/note`, { broker_name: 'x', comment: 'x' })).status, 403);
  assert.equal((await sub.post('/api/owner/cold/traders/export', { filter: FILTER })).status, 403);
  assert.equal((await sub.post(`/api/owner/cold/traders/${idA}/report`, { filter: FILTER })).status, 403);
  assert.equal((await owner.patch(`/api/owner/cold/traders/${idA}/note`, { broker_name: 'Broker (TEST)', comment: '=literal note, not a formula' })).status, 200);
  const row = (await owner.post('/api/owner/cold/traders/search', { filter: FILTER })).data.results[0];
  assert.equal(row.broker_name, 'Broker (TEST)');
  const publicRows = (await sub.post('/api/cold/traders/search', { filter: FILTER })).data.results;
  assert.ok(publicRows.every((r) => r.name === null && !r.phones.length && r.broker_name === null && r.comment === null));
});

test('formatted XLSX contains the full search, Dubai timestamp, every phone as text, and separate buy/sell columns', async () => {
  assert.equal((await owner.post('/api/owner/cold/traders/export', { filter: FILTER })).data.error, 'MFA_REQUIRED');
  await owner.mfa();
  const res = await owner.post('/api/owner/cold/traders/export', { filter: FILTER, mode: 'ALL', language: 'ar' });
  assert.equal(res.status, 200);
  const wb = new ExcelJS.Workbook(); await wb.xlsx.load(Buffer.from(res.data));
  const ws = wb.getWorksheet('Traders');
  assert.match(ws.getCell('A1').text, /AI-DATA/);
  assert.match(ws.getCell('A2').text, /Asia\/Dubai/);
  assert.match(ws.getCell('A3').text, /Trader Bay/);
  assert.equal(ws.getCell('D7').text, 'عدد الشراء');
  assert.equal(ws.getCell('E7').text, 'عدد البيع');
  assert.equal(ws.rowCount, 9);
  assert.equal(ws.getCell('I8').type, ExcelJS.ValueType.String);
  assert.ok(ws.getCell('I8').text.split('\n').every((v) => /^\+\d+$/.test(v)));
  assert.equal(ws.getCell('Q8').value, '=literal note, not a formula');
  assert.equal(ws.getCell('Q8').type, ExcelJS.ValueType.String);
  assert.equal(wb.getWorksheet('Phones').rowCount, 11);
  assert.equal(ws.views[0].ySplit, 7);
});

test('split export respects the maximum investor count in each independent workbook', async () => {
  const res = await owner.post('/api/owner/cold/traders/export', { filter: FILTER, mode: 'SPLIT', max_names: 1 });
  assert.equal(res.status, 200);
  const zip = await JSZip.loadAsync(Buffer.from(res.data));
  const files = Object.keys(zip.files).filter((f) => f.endsWith('.xlsx'));
  assert.equal(files.length, 2);
  const names = [];
  for (const file of files) {
    const wb = new ExcelJS.Workbook(); await wb.xlsx.load(await zip.file(file).async('nodebuffer'));
    const ws = wb.getWorksheet('Traders');
    assert.equal(ws.rowCount, 8);
    assert.match(ws.getCell('A4').text, /Maximum investors: 1/);
    names.push(ws.getCell('B8').text);
  }
  assert.equal(new Set(names).size, 2);
});

test('individual report includes native charts, full timeline and holding calculations', async () => {
  const res = await owner.post('/api/owner/cold/traders/export', { filter: FILTER, mode: 'ONE', investor_id: idA });
  assert.equal(res.status, 200);
  const zip = await JSZip.loadAsync(Buffer.from(res.data));
  const charts = Object.keys(zip.files).filter((f) => /^xl\/charts\/traderChart\d+\.xml$/.test(f));
  assert.equal(charts.length, 3);
  assert.match(await zip.file(charts[0]).async('string'), /Activity.*\$B\$8/);
  const wb = new ExcelJS.Workbook(); await wb.xlsx.load(Buffer.from(res.data));
  assert.equal(wb.getWorksheet('Timeline').rowCount, 12);
  assert.equal(wb.getWorksheet('Completed Cycles').rowCount, 9);
  assert.equal(wb.getWorksheet('Unclosed Purchases').rowCount, 8);
});

test('missing property IDs, reused building numbers and ambiguous purchases never produce invented profits', () => {
  const base = { country: 'UAE', city: 'Dubai', area: 'Area', project: 'Project', provenance_id: 1, price_aed: 1000000, size_m2: 100 };
  const buy = { ...base, id: 1, client_role: 'BUYER', registration_date: '2020-01-01' };
  const sell = { ...base, id: 2, client_role: 'SELLER', registration_date: '2021-01-01', price_aed: 1200000 };
  assert.equal(analyzeTransactions([buy, sell], '2026-12-05').metrics.average_holding_days, null);
  assert.notEqual(propertyKey({ ...buy, building_id: '1', building_name: 'Tower A', unit_number: '101' }), propertyKey({ ...sell, building_id: '1', building_name: 'Tower B', unit_number: '101' }));
  assert.equal(analyzeTransactions([{ ...buy, property_id: 'P' }, { ...buy, id: 3, property_id: 'P', registration_date: '2020-06-01' }, { ...sell, property_id: 'P' }], '2026-12-05').metrics.completed_cycles, 0);
  assert.equal(analyzeTransactions([{ ...buy, property_id: 'P', ownership_share: 1 }, { ...sell, property_id: 'P', ownership_share: 0.5 }], '2026-12-05').metrics.completed_cycles, 0);
});

test('international phone normalization preserves all numbers, deduplicates formats, and does not guess unknown local codes', () => {
  assert.deepEqual(phoneValues(['0501234567', '+971 50 1234567', '00971501234567'], 'AE'), ['+971501234567']);
  assert.deepEqual(phoneValues('٠٥٠١٢٣٤٥٦٧', 'AE'), ['+971501234567']);
  assert.deepEqual(phoneValues('0501234567', 'SA'), ['+966501234567']);
  assert.deepEqual(phoneValues('03123456'), []);
  assert.deepEqual(phoneValues('0'), []);
});

test('full JVT, JVC and RC- land numbers survive import, search and report export fields', async () => {
  assert.equal(extractMunicipalityNumber({ plot_no: 'JVC-12-0045-A/2' }, 'Land'), 'JVC-12-0045-A/2');
  assert.equal(extractMunicipalityNumber({ notes: 'Plot RC-123-A/2 is recorded.' }, 'Land'), 'RC-123-A/2');
  assert.equal(extractMunicipalityNumber({ area: 'JVC' }, 'Land'), null);
  assert.equal(extractMunicipalityNumber({ notes: 'JVT09-001' }, 'Apartment'), null);
  const { importRows } = await import('../server/source-aihome.js');
  importRows({ mode: 'FILE', rows: [1, 2].map((i) => ({ TransactionID: `PLOT-${i}`, 'Client name': 'Plot Investor (TEST)', 'Client Role': i === 1 ? 'Buyer' : 'Seller',
    Registration_Date: `${2020 + i}-01-01`, Country: 'UAE', City: 'Dubai', Area: 'Plot Bay (TEST)', 'Property Type': 'Land', Mobile: '+971501234579', Size: 1000, Price: 5000000,
    Notes: 'Full plot number JVT09-001-A/2' })) });
  const r = (await owner.post('/api/owner/cold/traders/search', { filter: { area: ['Plot Bay (TEST)'] } })).data.results[0];
  assert.deepEqual(r.property_numbers, ['JVT09-001-A/2']);
  assert.deepEqual(r.municipality_numbers, ['JVT09-001-A/2']);
  const cold = (await owner.post('/api/owner/cold/search', { filter: { area: ['Plot Bay (TEST)'] } })).data.results[0];
  assert.equal(cold.municipality_number, 'JVT09-001-A/2');
  const byNumber = (await owner.post('/api/owner/cold/traders/search', { filter: { property_number: 'jvt09-001' } })).data;
  assert.equal(byNumber.counts.total, 1);
  assert.equal(byNumber.results[0].id, r.id);
  const wildcard = (await owner.post('/api/owner/cold/search', { filter: { property_number: '%' } })).data;
  assert.equal(wildcard.results.length, 0, 'number search treats SQL wildcards literally');
});

test('individual ZIP contains one complete dossier per investor, including investors with missing prices', async () => {
  const response = await owner.post('/api/owner/cold/traders/export', { filter: FILTER, mode: 'INDIVIDUAL', language: 'ar' });
  assert.equal(response.status, 200);
  const zip = await JSZip.loadAsync(Buffer.from(response.data));
  const files = Object.keys(zip.files).filter((name) => name.endsWith('.xlsx'));
  assert.equal(files.length, 2);
  for (const name of files) {
    const wb = new ExcelJS.Workbook(); await wb.xlsx.load(await zip.file(name).async('nodebuffer'));
    assert.deepEqual(wb.worksheets.map((s) => s.name), ['Investor', 'Completed Cycles', 'Timeline', 'Unclosed Purchases', 'Activity', 'Search']);
  }
});

test('demographic and ownership metadata preserves older Excel birth dates and one-percent interests', async () => {
  const { normalizeRow, mapHeaders } = await import('../server/source-aihome.js');
  const raw = { party_name: 'Fictional fraction owner', party_role: 'Buyer', reg_date: '2020-01-01', birth_date: 18264, OwnershipPercentage: 1 };
  const r = normalizeRow(raw, mapHeaders(Object.keys(raw)).mapping).record;
  assert.equal(r.ownership_share, 0.01);
  assert.equal(r.date_of_birth, '1950-01-01');
});
