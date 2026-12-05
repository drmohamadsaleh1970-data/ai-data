import JSZip from 'jszip';

const xml = (s) => String(s ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&apos;' }[c]));
const C = 'http://schemas.openxmlformats.org/drawingml/2006/chart';
const A = 'http://schemas.openxmlformats.org/drawingml/2006/main';
const R = 'http://schemas.openxmlformats.org/officeDocument/2006/relationships';
const PKG = 'http://schemas.openxmlformats.org/package/2006/relationships';

function seriesXml(series, categories, index, sheet, startRow, categoryColumn) {
  const end = startRow + categories.length - 1;
  const ref = (column) => `'${sheet.replace(/'/g, "''")}'!$${column}$${startRow}:$${column}$${end}`;
  const cats = categories.map((v, i) => `<c:pt idx="${i}"><c:v>${xml(v)}</c:v></c:pt>`).join('');
  const values = series.values.map((v, i) => v == null || !Number.isFinite(v) ? '' : `<c:pt idx="${i}"><c:v>${v}</c:v></c:pt>`).join('');
  return `<c:ser><c:idx val="${index}"/><c:order val="${index}"/><c:tx><c:v>${xml(series.name)}</c:v></c:tx>
    <c:spPr><a:solidFill><a:srgbClr val="${series.color || (index ? 'B56F38' : '147E83')}"/></a:solidFill><a:ln><a:noFill/></a:ln></c:spPr>
    <c:invertIfNegative val="0"/>
    <c:cat><c:strRef><c:f>${xml(ref(categoryColumn))}</c:f><c:strCache><c:ptCount val="${categories.length}"/>${cats}</c:strCache></c:strRef></c:cat>
    <c:val><c:numRef><c:f>${xml(ref(series.column))}</c:f><c:numCache><c:formatCode>#,##0.00</c:formatCode><c:ptCount val="${series.values.length}"/>${values}</c:numCache></c:numRef></c:val>
  </c:ser>`;
}

function chartXml(chart) {
  return `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
  <c:chartSpace xmlns:c="${C}" xmlns:a="${A}" xmlns:r="${R}"><c:lang val="en-US"/><c:chart>
    <c:title><c:tx><c:rich><a:bodyPr/><a:lstStyle/><a:p><a:r><a:rPr lang="en-US"/><a:t>${xml(chart.title)}</a:t></a:r></a:p></c:rich></c:tx><c:overlay val="0"/></c:title>
    <c:plotArea><c:layout/><c:barChart><c:barDir val="col"/><c:grouping val="clustered"/><c:varyColors val="0"/>
      ${chart.series.map((s, i) => seriesXml(s, chart.categories, i, chart.dataSheet, chart.startRow, chart.categoryColumn || 'A')).join('')}
      <c:gapWidth val="90"/><c:overlap val="0"/><c:axId val="100"/><c:axId val="200"/></c:barChart>
    <c:catAx><c:axId val="100"/><c:scaling><c:orientation val="minMax"/></c:scaling><c:delete val="0"/><c:axPos val="b"/><c:tickLblPos val="nextTo"/><c:crossAx val="200"/><c:crosses val="autoZero"/><c:auto val="1"/><c:lblAlgn val="ctr"/><c:lblOffset val="100"/></c:catAx>
    <c:valAx><c:axId val="200"/><c:scaling><c:orientation val="minMax"/></c:scaling><c:delete val="0"/><c:axPos val="l"/><c:majorGridlines/><c:numFmt formatCode="#,##0.##" sourceLinked="0"/><c:tickLblPos val="nextTo"/><c:crossAx val="100"/><c:crosses val="autoZero"/><c:crossBetween val="between"/></c:valAx>
    </c:plotArea><c:legend><c:legendPos val="b"/><c:overlay val="0"/></c:legend><c:plotVisOnly val="1"/><c:dispBlanksAs val="gap"/></c:chart></c:chartSpace>`;
}

// ExcelJS writes the workbook and its tables. Add standard editable OOXML charts,
// with cached values so they also render before Excel recalculates the references.
export async function addWorkbookCharts(buffer, charts, sheetNumber = 1) {
  if (!charts.length) return buffer;
  const zip = await JSZip.loadAsync(buffer);
  const sheetPath = `xl/worksheets/sheet${sheetNumber}.xml`;
  const sheet = await zip.file(sheetPath).async('string');
  if (sheet.includes('<drawing')) throw new Error('Worksheet already has drawings');
  zip.file(sheetPath, sheet.replace('</worksheet>', '<drawing r:id="rIdTraderDrawing"/></worksheet>'));
  zip.file(`xl/worksheets/_rels/sheet${sheetNumber}.xml.rels`, `<?xml version="1.0" encoding="UTF-8"?><Relationships xmlns="${PKG}"><Relationship Id="rIdTraderDrawing" Type="${R}/drawing" Target="../drawings/traderDrawing.xml"/></Relationships>`);
  const anchors = charts.map((chart, i) => {
    zip.file(`xl/charts/traderChart${i + 1}.xml`, chartXml(chart));
    const start = chart.row ?? 27 + i * 21;
    return `<xdr:twoCellAnchor><xdr:from><xdr:col>0</xdr:col><xdr:colOff>0</xdr:colOff><xdr:row>${start}</xdr:row><xdr:rowOff>0</xdr:rowOff></xdr:from><xdr:to><xdr:col>10</xdr:col><xdr:colOff>0</xdr:colOff><xdr:row>${start + 19}</xdr:row><xdr:rowOff>0</xdr:rowOff></xdr:to>
      <xdr:graphicFrame macro=""><xdr:nvGraphicFramePr><xdr:cNvPr id="${i + 2}" name="Trader chart ${i + 1}"/><xdr:cNvGraphicFramePr/></xdr:nvGraphicFramePr><xdr:xfrm><a:off x="0" y="0"/><a:ext cx="0" cy="0"/></xdr:xfrm><a:graphic><a:graphicData uri="${C}"><c:chart xmlns:c="${C}" xmlns:r="${R}" r:id="rId${i + 1}"/></a:graphicData></a:graphic></xdr:graphicFrame><xdr:clientData/></xdr:twoCellAnchor>`;
  }).join('');
  zip.file('xl/drawings/traderDrawing.xml', `<?xml version="1.0" encoding="UTF-8"?><xdr:wsDr xmlns:xdr="http://schemas.openxmlformats.org/drawingml/2006/spreadsheetDrawing" xmlns:a="${A}">${anchors}</xdr:wsDr>`);
  zip.file('xl/drawings/_rels/traderDrawing.xml.rels', `<?xml version="1.0" encoding="UTF-8"?><Relationships xmlns="${PKG}">${charts.map((_, i) => `<Relationship Id="rId${i + 1}" Type="${R}/chart" Target="../charts/traderChart${i + 1}.xml"/>`).join('')}</Relationships>`);
  const types = await zip.file('[Content_Types].xml').async('string');
  zip.file('[Content_Types].xml', types.replace('</Types>', `<Override PartName="/xl/drawings/traderDrawing.xml" ContentType="application/vnd.openxmlformats-officedocument.drawing+xml"/>${charts.map((_, i) => `<Override PartName="/xl/charts/traderChart${i + 1}.xml" ContentType="application/vnd.openxmlformats-officedocument.drawingml.chart+xml"/>`).join('')}</Types>`));
  return zip.generateAsync({ type: 'nodebuffer', compression: 'DEFLATE' });
}
