import ExcelJS from 'exceljs';
import archiver from 'archiver';
import { EXPORT_COLUMNS, parseTraderFilter, traderExportBatches, investorReport, investorReportBatch } from './traders.js';
import { addWorkbookCharts } from './xlsx-charts.js';
import { HttpError, iso, dubaiDay, audit } from './util.js';

const HEADER_ROW = 7;
const LABELS = {
  country: ['Country', 'الدولة'], city: ['City', 'المدينة'], area: ['Area', 'المنطقة'], project: ['Project', 'المشروع'],
  master_developer: ['Developer', 'المطور'], nationality: ['Nationality', 'الجنسية'], property_type: ['Property type', 'نوع العقار'],
  client_role: ['Role', 'الدور'], age_min: ['Age from', 'العمر من'], age_max: ['Age to', 'العمر إلى'],
  min_transactions: ['Minimum transactions', 'الحد الأدنى للصفقات'], year_from: ['Year from', 'السنة من'], year_to: ['Year to', 'السنة إلى'],
  price_min: ['Minimum price (AED)', 'السعر من (درهم)'], price_max: ['Maximum price (AED)', 'السعر إلى (درهم)'],
  size_min: ['Minimum area (m²)', 'المساحة من (م²)'], size_max: ['Maximum area (m²)', 'المساحة إلى (م²)'],
  has_phone: ['Has phone', 'لديه هاتف'], has_email: ['Has email', 'لديه بريد'],
  property_number: ['Property / municipality number contains', 'رقم العقار أو البلدية يحتوي'],
};
export function reportMetadata({ filter, user, language = 'en', part = 1, parts = 1, maxNames = null }) {
  const ar = language === 'ar';
  const stamp = iso();
  const localTime = new Intl.DateTimeFormat(ar ? 'ar-AE' : 'en-GB', { timeZone: 'Asia/Dubai', dateStyle: 'full', timeStyle: 'long' }).format(new Date(stamp));
  const filters = Object.entries(filter).map(([key, value]) => [LABELS[key]?.[ar ? 1 : 0] || key, Array.isArray(value) ? value.join(', ') : String(value)]);
  return { ar, stamp, localTime, user, filter, filters, part, parts, maxNames,
    searchText: filters.map(([key, value]) => `${key}: ${value}`).join(' | ') };
}

function tableSheet(wb, name, columns, meta, title) {
  const ws = wb.addWorksheet(name, { views: [{ state: 'frozen', xSplit: columns.length > 6 ? 2 : 0, ySplit: HEADER_ROW, rightToLeft: meta.ar }],
    pageSetup: { paperSize: 9, orientation: 'landscape', fitToPage: true, fitToWidth: 1, fitToHeight: 0, printTitlesRow: `1:${HEADER_ROW}` } });
  ws.columns = columns.map(([key, , , width]) => ({ key, width: width || 22 }));
  for (let row = 1; row <= 5; row++) ws.mergeCells(row, 1, row, Math.max(2, columns.length));
  ws.getCell('A1').value = title;
  ws.getCell('A1').font = { name: 'Calibri', size: 20, bold: true, color: { argb: 'FF15263F' } };
  ws.getCell('A2').value = `${meta.ar ? 'تاريخ إنشاء التقرير' : 'Report created'}: ${meta.localTime} · Asia/Dubai`;
  ws.getCell('A3').value = `${meta.ar ? 'البحث المنفذ' : 'Search applied'}: ${meta.searchText}`;
  ws.getCell('A4').value = `${meta.ar ? 'ملف' : 'File'} ${meta.part} / ${meta.parts}${meta.maxNames ? ` · ${meta.ar ? 'الحد الأقصى للأسماء' : 'Maximum investors'}: ${meta.maxNames}` : ''}`;
  ws.getCell('A5').value = meta.ar ? 'البنوك مستبعدة. أرقام الهاتف نصوص بصيغة دولية تبدأ بعلامة +. الفراغ يعني أن البيانات غير متاحة.' : 'Banks excluded. Phone numbers are text in international + format. Blank means data unavailable.';
  for (const row of [2, 3, 4, 5]) { ws.getRow(row).alignment = { wrapText: true, vertical: 'middle' }; ws.getRow(row).height = row === 3 ? 42 : 28; }
  ws.getRow(1).height = 34;
  ws.getRow(HEADER_ROW).values = columns.map(([, en, ar]) => meta.ar ? ar : en);
  ws.getRow(HEADER_ROW).font = { name: 'Calibri', bold: true, color: { argb: 'FFFFFFFF' } };
  ws.getRow(HEADER_ROW).fill = { type: 'pattern', pattern: 'solid', fgColor: { argb: 'FF15263F' } };
  ws.getRow(HEADER_ROW).alignment = { vertical: 'middle', wrapText: true };
  ws.getRow(HEADER_ROW).height = 42;
  ws.headerFooter.oddFooter = '&LAI-DATA &R&P / &N';
  return ws;
}

function addTableRows(ws, rows, columns) {
  for (const r of rows) {
    const row = ws.addRow(r);
    row.alignment = { wrapText: true, vertical: 'top' };
    if ((row.number - HEADER_ROW) % 2 === 0) row.fill = { type: 'pattern', pattern: 'solid', fgColor: { argb: 'FFF0F5FA' } };
    row.eachCell((cell, index) => {
      const key = columns[index - 1]?.[0] || '';
      cell.font = { name: 'Calibri', size: 11 };
      if (/phone|email|property_id|building_id|unit_number|source_txn_id/.test(key)) { cell.numFmt = '@'; if (cell.value != null) cell.value = String(cell.value); }
      else if (/aed|pct/.test(key)) cell.numFmt = '#,##0.00;[Red](#,##0.00)';
      else if (/count|days|transactions|purchases|sales/.test(key) || key === 'age') cell.numFmt = '#,##0';
    });
    const lines = columns.reduce((max, [key, , , width]) => Math.max(max, String(r[key] ?? '').split('\n').reduce((n, line) => n + Math.max(1, Math.ceil(line.length / Math.max(10, (width || 22) - 3))), 0)), 1);
    row.height = Math.min(409, Math.max(30, lines * 16));
  }
  ws.autoFilter = { from: { row: HEADER_ROW, column: 1 }, to: { row: Math.max(HEADER_ROW, ws.rowCount), column: columns.length } };
}

function searchSheet(wb, meta, rows, extra = []) {
  const columns = [['field', 'Field', 'البند', 32], ['value', 'Value', 'القيمة', 110]];
  const ws = tableSheet(wb, 'Search', columns, meta, meta.ar ? 'AI-DATA · تفاصيل البحث' : 'AI-DATA · Search details');
  const values = [
    [meta.ar ? 'الوقت بتوقيت دبي' : 'Dubai creation time', meta.localTime], ['UTC', meta.stamp],
    [meta.ar ? 'أنشأه' : 'Created by', meta.user.email], [meta.ar ? 'عدد المستثمرين في هذا الملف' : 'Investors in this file', rows],
    [meta.ar ? 'ملف' : 'File', `${meta.part} / ${meta.parts}`], ...meta.filters, ...extra,
    [meta.ar ? 'النطاق' : 'Scope', meta.ar ? 'النتائج الكاملة للبحث، وليس الصفحة المعروضة فقط.' : 'All results of the search, not only the visible page.'],
    [meta.ar ? 'متوسط سعر القدم' : 'Average AED/ft²', meta.ar ? 'مجموع أسعار الصفقات ذات السعر والمساحة المعروفين ÷ مجموع مساحاتها بالقدم.' : 'Sum of prices / sum of ft² areas for transactions with known positive price and area.'],
    [meta.ar ? 'الهاتف' : 'Phone', meta.ar ? 'جميع الأرقام المعروفة للمستثمر، دون تكرار، كنص يبدأ بعلامة + وكود الدولة.' : 'All distinct known investor phone numbers; text beginning with + and country calling code.'],
  ];
  addTableRows(ws, values.map(([field, value]) => ({ field, value })), columns);
}

function workbook(meta) {
  const wb = new ExcelJS.Workbook();
  wb.creator = 'AI-DATA'; wb.created = new Date(meta.stamp); wb.modified = new Date(meta.stamp);
  wb.title = 'AI-DATA Trader'; wb.subject = meta.searchText;
  return wb;
}

export async function tableWorkbook(rows, meta) {
  const wb = workbook(meta);
  const ws = tableSheet(wb, 'Traders', EXPORT_COLUMNS, meta, meta.ar ? 'AI-DATA · كشف المستثمرين Trader' : 'AI-DATA · Trader investor report');
  addTableRows(ws, rows.map((r) => ({ ...r, phones: r.phones.join('\n'), emails: r.emails.join('\n'),
    property_numbers: (r.property_numbers || []).join('\n'), municipality_numbers: (r.municipality_numbers || []).join('\n'),
    top_purchase_areas: r.top_purchase_areas.map((x) => `${x.name}, ${x.city} (${x.transactions})`).join('\n'),
    developers: r.developers.map((x) => `${x.name} (${x.transactions})`).join('\n') })), EXPORT_COLUMNS);
  const phoneColumns = [['id', 'Investor ID', 'رقم المستثمر', 16], ['name', 'Investor name', 'اسم المستثمر', 35], ['phone', 'Phone', 'الهاتف', 28]];
  const phoneSheet = tableSheet(wb, 'Phones', phoneColumns, meta, meta.ar ? 'AI-DATA · جميع أرقام الهاتف' : 'AI-DATA · All phone numbers');
  addTableRows(phoneSheet, rows.flatMap((r) => r.phones.map((phone) => ({ id: r.id, name: r.name, phone }))), phoneColumns);
  searchSheet(wb, meta, rows.length);
  return wb.xlsx.writeBuffer();
}

const STATUS = {
  SOLD_MATCHED: ['Sold — matched purchase and sale', 'مباع — شراء وبيع مرتبطان'],
  NO_LATER_SALE_RECORDED: ['No later sale recorded; ownership and availability unconfirmed', 'لا يظهر بيع لاحق؛ الحيازة والتوفر غير مؤكدين'],
  NO_PRIOR_PURCHASE: ['Sale without a linked earlier purchase', 'بيع دون شراء سابق مرتبط'],
  UNLINKED_PROPERTY: ['Property identifier unavailable', 'معرّف العقار غير متاح'],
  REVIEW_REQUIRED: ['Ambiguous sequence — review required', 'تسلسل غير حاسم يحتاج مراجعة'],
  AREA_OR_SHARE_MISMATCH: ['Area / ownership share differs', 'اختلاف المساحة أو حصة الملكية'],
};
export const statusLabel = (key, ar = false) => STATUS[key]?.[ar ? 1 : 0] || key;

export async function investorWorkbook(report, meta) {
  const wb = workbook(meta), r = report.investor, m = report.metrics;
  const cols = [['field', 'Metric', 'المؤشر', 38], ['value', 'Value', 'القيمة', 64]];
  const summary = tableSheet(wb, 'Investor', cols, meta, `AI-DATA · Trader #${r.id} · ${r.name}`);
  const style = { SHORT: ['Short holding period (≤180 days)', 'احتفاظ قصير (حتى 180 يومًا)'], MEDIUM: ['Medium holding period (181–730 days)', 'احتفاظ متوسط (181–730 يومًا)'], LONG: ['Long holding period (>730 days)', 'احتفاظ طويل (أكثر من 730 يومًا)'], INSUFFICIENT_LINKED_DATA: ['Insufficient linked data', 'الصفقات المرتبطة غير كافية للحساب'] };
  const pairs = [
    ['Investor name', 'اسم المستثمر', r.name], ['Nationality', 'الجنسية', r.nationality], ['All phone numbers', 'جميع أرقام الهاتف', r.phones.join('\n')],
    ['Email', 'البريد الإلكتروني', r.emails.join('\n')], ['Age', 'العمر', r.age], ['Broker name', 'اسم الوسيط', r.broker_name], ['Comment / action', 'التعليق أو الإجراء', r.comment],
    ['Age reference date', 'تاريخ احتساب أو تسجيل العمر', r.age_as_of],
    ['Total known transaction value (AED)', 'إجمالي قيم الصفقات المعروفة (درهم)', r.total_value_aed],
    ['Average AED/ft² (full history)', 'متوسط سعر القدم المربع (كامل السجل)', r.average_price_sqft_aed],
    ['Top purchase areas', 'أهم مناطق الشراء', r.top_purchase_areas.map((a) => `${a.name} (${a.transactions})`).join('\n')],
    ['Developers', 'المطورون', r.developers.map((d) => `${d.name} (${d.transactions})`).join('\n')],
    ['Purchases (full history)', 'عدد الشراء (كامل السجل)', report.timeline.filter((t) => t.client_role === 'BUYER').length],
    ['Sales (full history)', 'عدد البيع (كامل السجل)', report.timeline.filter((t) => t.client_role === 'SELLER').length],
    ['Completed matched cycles', 'دورات شراء وبيع مرتبطة', m.completed_cycles],
    ['Property patience index (days)', 'مؤشر النفس العقاري (أيام)', m.average_holding_days],
    ['Average exit price change (%)', 'متوسط نسبة التخارج السعرية (%)', m.average_exit_return_pct],
    ['Purchase-value-weighted exit change (%)', 'نسبة التخارج المرجحة بقيمة الشراء (%)', m.weighted_exit_return_pct],
    ['Total gross price gain / loss (AED)', 'مجموع الربح أو الخسارة السعرية (درهم)', m.gross_price_gain_aed],
    ['Observed holding style', 'وصف مدة الاحتفاظ المسجلة', style[m.holding_style][meta.ar ? 1 : 0]],
    ['Matched transactions / recorded transactions', 'الصفقات المرتبطة / الصفقات المسجلة', `${m.matched_transaction_count} / ${m.total_transaction_count}`],
    ['Purchases without later recorded sale', 'مشتريات دون بيع لاحق في السجل', m.purchases_without_later_sale],
    ['Availability for sale', 'التوفر للبيع', meta.ar ? 'غير مؤكد من سجل الصفقات وحده' : 'Not established by transaction history alone'],
    ['Calculation basis', 'أساس الحساب', meta.ar ? 'الفروق سعرية إجمالية قبل الرسوم والتمويل والإيجارات. المؤشر وصفي حسب السجل المتاح.' : 'Gross recorded price changes before fees, finance and rent. Descriptive of available history.'],
  ];
  addTableRows(summary, pairs.map(([en, ar, value]) => ({ field: meta.ar ? ar : en, value })), cols);
  for (let i = 3; i <= 10; i++) summary.getColumn(i).width = 12;
  const cycleColumns = [
    ['cycle', 'Cycle', 'الدورة', 12], ['area', 'Area', 'المنطقة', 24], ['project', 'Project', 'المشروع', 28],
    ['property_id', 'Property ID', 'معرّف العقار', 24], ['building_id', 'Building', 'المبنى', 20], ['unit_number', 'Unit', 'الوحدة', 18],
    ['purchase_date', 'Purchase date', 'تاريخ الشراء', 18], ['sale_date', 'Sale date', 'تاريخ البيع', 18],
    ['purchase_price_aed', 'Purchase (AED)', 'قيمة الشراء (درهم)', 22], ['sale_price_aed', 'Sale (AED)', 'قيمة البيع (درهم)', 22],
    ['holding_days', 'Holding days', 'أيام الاحتفاظ', 18], ['gross_price_gain_aed', 'Gross price gain / loss', 'الربح أو الخسارة السعرية', 26],
    ['exit_return_pct', 'Exit price change (%)', 'نسبة التخارج السعرية (%)', 26], ['share_basis', 'Ownership-share basis', 'أساس حصة الملكية', 28],
    ['building_name', 'Building name', 'اسم المبنى', 28], ['property_number', 'Property number', 'رقم العقار', 26], ['municipality_number', 'Municipality number', 'رقم البلدية', 26],
  ];
  const cycles = tableSheet(wb, 'Completed Cycles', cycleColumns, meta, meta.ar ? 'دورات الشراء والبيع للعقار نفسه' : 'Matched purchase-to-sale cycles');
  addTableRows(cycles, report.cycles.map((c, i) => ({ ...c, cycle: i + 1 })), cycleColumns);
  const timelineColumns = [
    ['registration_date', 'Date', 'التاريخ', 18], ['client_role', 'Buy / sell', 'شراء / بيع', 18],
    ['source_txn_id', 'Transaction ID', 'رقم الصفقة', 28], ['area', 'Area', 'المنطقة', 25], ['project', 'Project', 'المشروع', 28],
    ['property_number', 'Property number', 'رقم العقار', 26], ['municipality_number', 'Municipality number', 'رقم البلدية', 26],
    ['master_developer', 'Developer', 'المطور', 25], ['property_id', 'Property ID', 'معرّف العقار', 24], ['building_id', 'Building number', 'رقم المبنى', 20], ['building_name', 'Building name', 'اسم المبنى', 28], ['unit_number', 'Unit', 'الوحدة', 18],
    ['size_m2', 'Area (m²)', 'المساحة (م²)', 18], ['price_aed', 'Value (AED)', 'القيمة (درهم)', 22], ['ownership_share', 'Recorded ownership share', 'حصة الملكية المسجلة', 26],
    ['match_status', 'Recorded status', 'الحالة في السجل', 58],
  ];
  const timeline = tableSheet(wb, 'Timeline', timelineColumns, meta, meta.ar ? 'التايم لاين · كامل سجل المستثمر' : 'Timeline · full recorded investor history');
  addTableRows(timeline, report.timeline.map((t) => ({ ...t, match_status: statusLabel(t.match_status, meta.ar) })), timelineColumns);
  const holdingCols = [...timelineColumns.slice(0, -1), ['days_since_purchase', 'Days since purchase', 'الأيام منذ الشراء', 22], ['availability', 'Availability', 'التوفر', 54]];
  const holdings = tableSheet(wb, 'Unclosed Purchases', holdingCols, meta, meta.ar ? 'مشتريات لا يظهر لها بيع لاحق · التوفر غير مؤكد' : 'Purchases without a later recorded sale · availability unconfirmed');
  addTableRows(holdings, report.open_holdings.map((t) => ({ ...t, availability: meta.ar ? 'الحيازة والتوفر للبيع غير مؤكدين' : 'Ownership and availability for sale are unconfirmed' })), holdingCols);
  const activityCols = [['year', 'Year', 'السنة', 14], ['purchases', 'Purchases', 'عدد الشراء', 18], ['sales', 'Sales', 'عدد البيع', 18],
    ['purchase_value_aed', 'Known purchase values (AED)', 'قيم الشراء المعروفة (درهم)', 28], ['sale_value_aed', 'Known sale values (AED)', 'قيم البيع المعروفة (درهم)', 28]];
  const activity = tableSheet(wb, 'Activity', activityCols, meta, meta.ar ? 'نشاط الشراء والبيع سنويًا' : 'Annual purchase and sale activity');
  addTableRows(activity, report.annual, activityCols);
  searchSheet(wb, meta, 1, [
    ['Individual report scope', 'Full recorded history of the investor selected by the search.'],
    ['Patience index', 'Arithmetic mean of sale date minus purchase date, in days, across unambiguous matches for the same investor and property.'],
    ['Average exit change (%)', 'Arithmetic mean of 100 × (sale price − purchase price) / purchase price for matched cycles with both prices known.'],
    ['Weighted exit change (%)', '100 × sum of gross price changes / sum of purchase prices over the same priced cycles.'],
    ['Matching rules', 'Exact property ID, or country + city + area + project + building name + unit. Ambiguous ordering, repeated buys and incompatible areas/shares are excluded.'],
    ['Holding style', 'SHORT ≤180 days; MEDIUM 181–730; LONG >730. A descriptive label, not a prediction.'],
    ['Fees / rent / finance', 'Not included. Recorded price changes are not net investment profit. Missing values are blank.'],
  ]);
  const charts = [];
  if (report.annual.length) {
    charts.push({ title: meta.ar ? 'عدد عمليات الشراء والبيع حسب السنة' : 'Purchases and sales by year', dataSheet: 'Activity', startRow: 8,
      categories: report.annual.map((a) => a.year), series: [
        { name: meta.ar ? 'شراء' : 'Purchases', column: 'B', values: report.annual.map((a) => a.purchases) },
        { name: meta.ar ? 'بيع' : 'Sales', column: 'C', values: report.annual.map((a) => a.sales) },
      ] });
    charts.push({ title: meta.ar ? 'قيم الشراء والبيع المعروفة بالدرهم' : 'Known purchase and sale values (AED)', dataSheet: 'Activity', startRow: 8,
      categories: report.annual.map((a) => a.year), series: [
        { name: meta.ar ? 'شراء' : 'Purchases', column: 'D', values: report.annual.map((a) => a.purchase_value_aed) },
        { name: meta.ar ? 'بيع' : 'Sales', column: 'E', values: report.annual.map((a) => a.sale_value_aed) },
      ] });
  }
  if (report.cycles.length) charts.push({ title: meta.ar ? 'نسبة التخارج السعرية لكل دورة (%)' : 'Exit price change per completed cycle (%)', dataSheet: 'Completed Cycles', startRow: 8,
    categories: report.cycles.map((_, i) => String(i + 1)), series: [{ name: meta.ar ? 'نسبة التغيّر' : 'Price change (%)', column: 'M', values: report.cycles.map((c) => c.exit_return_pct) }] });
  return addWorkbookCharts(await wb.xlsx.writeBuffer(), charts.map((chart, i) => ({ ...chart, row: summary.rowCount + 2 + i * 21 })));
}

export function parseExportOptions(body = {}) {
  const mode = body.mode || 'ALL';
  if (!['ALL', 'SPLIT', 'INDIVIDUAL', 'ONE'].includes(mode)) throw new HttpError(400, 'INVALID_EXPORT_MODE');
  const maxNames = body.max_names == null ? 500 : Number(body.max_names);
  if (!Number.isSafeInteger(maxNames) || maxNames < 1 || maxNames > 10000) throw new HttpError(400, 'INVALID_EXPORT_SIZE', 'Choose 1–10,000 investors per file');
  const investorId = body.investor_id == null ? null : Number(body.investor_id);
  if (mode === 'ONE' && (!Number.isSafeInteger(investorId) || investorId < 1)) throw new HttpError(400, 'INVALID_INVESTOR');
  return { mode, maxNames, investorId, language: body.language === 'ar' ? 'ar' : 'en', filter: parseTraderFilter(body.filter) };
}

export async function exportTraderFiles({ options, user, response }) {
  const { mode, maxNames, investorId, language, filter } = options;
  if (mode === 'ONE') {
    const report = investorReport({ investorId, filter });
    const buffer = await investorWorkbook(report, reportMetadata({ filter, user, language }));
    response.attachment(`ai-data-trader-${investorId}-${dubaiDay()}.xlsx`).set('Cache-Control', 'private, no-store').send(Buffer.from(buffer));
    audit({ actor: user.id, action: 'OWNER_TRADER_PROFILE_EXPORT', target: `investor:${investorId}` });
    return;
  }
  // Capture the complete matched table before writing files. This also freezes each
  // investor's table values while Excel files are serialized asynchronously.
  const rows = [...traderExportBatches(filter)].flat();
  if (!rows.length) throw new HttpError(400, 'NO_MATCHING_TRADERS');
  if (mode === 'ALL') {
    const buffer = await tableWorkbook(rows, reportMetadata({ filter, user, language }));
    response.attachment(`ai-data-traders-${dubaiDay()}.xlsx`).set('Cache-Control', 'private, no-store').send(Buffer.from(buffer));
  } else {
    const perFile = mode === 'INDIVIDUAL' ? 1 : maxNames;
    const parts = Math.ceil(rows.length / perFile);
    response.attachment(`ai-data-traders-${mode.toLowerCase()}-${dubaiDay()}.zip`).set('Cache-Control', 'private, no-store');
    const archive = archiver('zip', { zlib: { level: 6 } });
    archive.on('error', (error) => response.destroy(error));
    response.on('close', () => { if (!response.writableEnded) archive.abort(); });
    archive.pipe(response);
    let reports = new Map();
    for (let i = 0; i < parts; i++) {
      if (response.destroyed) { archive.abort(); return; }
      const part = rows.slice(i * perFile, (i + 1) * perFile);
      const meta = reportMetadata({ filter, user, language, part: i + 1, parts, maxNames: perFile });
      if (mode === 'INDIVIDUAL' && i % 100 === 0) {
        reports = new Map(investorReportBatch({ investorIds: rows.slice(i, i + 100).map((r) => r.id), filter }).map((report) => [report.investor.id, report]));
      }
      const buffer = mode === 'INDIVIDUAL' ? await investorWorkbook(reports.get(part[0].id), meta) : await tableWorkbook(part, meta);
      archive.append(Buffer.from(buffer), { name: mode === 'INDIVIDUAL' ? `Trader-${part[0].id}.xlsx` : `Traders-${String(i + 1).padStart(3, '0')}.xlsx` });
    }
    await archive.finalize();
  }
  audit({ actor: user.id, action: 'OWNER_TRADER_EXPORT', meta: { mode, rows: rows.length, max_names: maxNames, filter } });
}
