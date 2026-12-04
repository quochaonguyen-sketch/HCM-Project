const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const { seed } = require('./sample-data.cjs');

const [source, hourlySource] = process.argv.slice(2);
const target = path.join(__dirname, 'workbooks.private.json');
assert(source && path.resolve(source).toLowerCase() !== target.toLowerCase(),
  'Usage: node local/mock-workbooks.cjs <imported workbooks JSON> [imported hourly JSON]');

const books = JSON.parse(fs.readFileSync(source, 'utf8'));
const summary = {};
const adjusted = (value, factor) => {
  const precision = Number.isInteger(value) ? 1 : 10 ** Math.min(12, (String(value).split('.')[1] || '').length);
  return Math.round(value * factor * precision) / precision;
};
const alias = value => Math.round(seed(value) * 4294967295).toString(36).padStart(7, '0');
const idField = /^(staff id|mã ctv|driver_id|request_id|session id|id$)/i;
const textField = /^(họ tên|họ và tên|driver_name|name|display_name|subject|message|admin_reply|note|rejection_reason)$/i;

for (const [bookId, book] of Object.entries(books)) {
  summary[bookId] = {};
  for (const [name, rows] of Object.entries(book.sheets)) {
    const sourceBytes = Buffer.byteLength(JSON.stringify(rows));
    const header = (name.startsWith('FC ') ? rows[1] : rows[0]) || [];
    const headerCount = name.startsWith('FC ') ? 2 : 1;
    const location = header.findIndex(h => /^(hub|hub name|station name|station_name|nơi làm việc|địa điểm)$/i.test(h));
    const mock = rows.map((row, index) => {
      if (index < headerCount) return row;
      const factor = 0.94 + seed(row[location] || name) * 0.12;
      return row.map((value, column) => {
        if (value === '' || value == null) return value;
        const field = String(header[column] || '').trim();
        if (name === '_People Resource Cache' && column >= 4) return '0'.repeat(String(value).length);
        if (idField.test(field)) {
          if (String(value).startsWith('#')) return value;
          return typeof value === 'number' ? Number.parseInt(alias(value), 36) : alias(value);
        }
        if (textField.test(field)) return 'Mock ' + alias(value);
        if (typeof value === 'string') {
          return value.replace(/[a-z0-9._%+-]+@[a-z0-9.-]+\.[a-z]{2,}/gi, email => 'mock.' + alias(email.toLowerCase()) + '@example.test');
        }
        if (typeof value === 'number' && /^(%|#)|volume|forecast|inbound|outbound|backlog|qty|people|count|days|prod|point|delivered|picked/i.test(field)
          && !/^%.*difference|pct|valid_days|expected_days|^dtc_days|^%.*rate/i.test(field)) return adjusted(value, factor);
        return value;
      });
    });
    assert(mock.every((row, index) => row.length === rows[index].length));
    if (name === 'Map Hub' && String(mock[1]?.[1]) === '2') {
      // Cached Excel values omit the formula-generated headings.
      mock[1] = ['No.', 'Hub Code', 'Hub Name', 'Type', 'Address', 'Ward (new)', 'SQM', 'Lat', 'Long', 'Dist. (old)', 'Zone'];
    }
    book.sheets[name] = mock;
    summary[bookId][name] = {
      rows: rows.length, columns: rows.reduce((max, row) => Math.max(max, row.length), 0),
      sourceBytes, mockBytes: Buffer.byteLength(JSON.stringify(mock))
    };
  }
}

if (hourlySource) {
  const [header, ...rows] = JSON.parse(fs.readFileSync(hourlySource, 'utf8'));
  assert(header.includes('lm_hub_received_in_system_order_qty_1h'));
  const hubs = books.backend.sheets['LM Order Volume D0'].slice(1);
  const hubByStation = new Map();
  books.backend.sheets['Throughput Hourly D0'] = [header, ...rows.map(row => {
    if (!hubByStation.has(row[1])) hubByStation.set(row[1], hubs[hubByStation.size % hubs.length]);
    const hub = /^Synthetic \d+ Hub$/.test(row[1]) ? hubByStation.get(row[1]) : row;
    return [...hub.slice(0, 2), ...row.slice(2, 5), ...row.slice(5).map(value =>
      value === '' ? value : adjusted(Number(value), 0.94 + seed(hub[1]) * 0.12))];
  })];
}

const fm = fs.readFileSync(path.join(__dirname, '..', 'FMBacklogTracker.html'), 'utf8');
const snapshot = JSON.parse(fm.match(/window\.FM_BACKLOG_DATA\s*=\s*(\{[^\n]+\});/)[1]);
const ageFields = ['d2', 'd3', 'd4', 'dgt4', 'total'];
const labels = ['2', '3', '4', '>4', 'Total'];
const scaled = value => typeof value === 'number' ? adjusted(value, 1.04) : value;
function putAges(row, start, ages) {
  ageFields.forEach((field, index) => { row[start + index] = scaled(ages[field]); });
}
function putChannels(row, start, record) {
  ['mp', 'rv', 'nss'].forEach((channel, index) => putAges(row, start + index * 6, record[channel]));
  row[start + 17] = scaled(record.totalCombine);
  return row;
}
function deckRow(record) {
  const row = putChannels(Array(37).fill(''), 2, record);
  [row[21], row[22], row[25], row[26], row[29], row[30]] = [
    record.d0MorningNow.morning, record.d0MorningNow.now, record.d0VsDMinus1.d0,
    record.d0VsDMinus1.dMinus1, record.w0VsWMinus1.w0, record.w0VsWMinus1.wMinus1
  ].map(scaled);
  return row;
}
const deckHeader = Array(37).fill('');
const visualHeader = Array(73).fill('');
for (const start of [2, 8, 14]) deckHeader.splice(start, 5, ...labels);
for (const start of [3, 9, 15, 46, 52, 61, 67]) visualHeader.splice(start, 5, ...labels);
[deckHeader[1], deckHeader[21], deckHeader[22], deckHeader[25], deckHeader[26], deckHeader[29], deckHeader[30]] =
  ['Zone', 'Morning', 'Now', 'D0', 'D-1', 'W0', 'W-1'];
[visualHeader[1], visualHeader[2], visualHeader[45], visualHeader[60]] = ['Zone', 'Hub Name', 'Hub Name', 'Hub Name'];
const priorityHeader = Array(37).fill('');
[priorityHeader[0], priorityHeader[1], priorityHeader[33], priorityHeader[34]] = ['Zone', 'Hub Name', 'Rank', 'Backlog'];
const times = Array(37).fill('');
[times[21], times[22], times[26], times[30]] =
  ['morning', 'now', 'dMinus1', 'wMinus1'].map(key => snapshot.trackerMeta.timestamps[key]);
const deck = [[null, snapshot.trackerMeta.title, ...times.slice(2)], [], deckHeader,
  ...snapshot.zoneRows.map(record => { const row = deckRow(record); row[1] = record.zone; return row; }),
  priorityHeader, ...snapshot.topHubRows.map(record => {
    const row = deckRow(record);
    [row[0], row[1], row[33], row[34], row[35], row[36]] =
      [record.zone, record.hubName, record.rank, scaled(record.backlogGte4), record.sharePct, record.cumulativePct];
    return row;
  })];
const visual = [[null, null, snapshot.validationMeta.rule, snapshot.validationMeta.note], visualHeader,
  ...snapshot.hubDetails.map(record => {
    const row = putChannels(Array(73).fill(''), 3, record);
    [row[1], row[2], row[45], row[58]] = [record.zone, record.hubName, record.hubName, scaled(record.preorderCombine)];
    putAges(row, 46, record.nonPreorder);
    putAges(row, 52, record.preorder);
    return row;
  })];
const ids = fs.readFileSync(path.join(__dirname, '..', 'FMBacklogApi.gs'), 'utf8')
  .match(/spreadsheetId:'([^']+)',visualId:(\d+),deckId:(\d+)/);
fs.writeFileSync(path.join(__dirname, 'fm-source.private.json'), JSON.stringify({
  spreadsheetId: ids[1], name: 'FM Pending Pickup mock', importedAt: new Date().toISOString(), mock: true,
  sheetIds: { '2_Visual': Number(ids[2]), '3_Deck_HCM': Number(ids[3]) },
  sheets: { '2_Visual': visual, '3_Deck_HCM': deck }
}));

// shortcut: Supabase counts stand in for the missing Claims workbook export until a Sheets export is available.
const hubs = books.frontend.sheets.Permission.slice(1).filter(row => row[0] && row[1]);
const shiftDay = (day, delta) => new Date(Date.parse(day) + delta * 86400000).toISOString().slice(0, 10);
const claims = [
  ['LOST', 1748, '2026-11-14'],
  ['[Urgent]', 1048, '2026-11-08'],
  ['[Alert]', 4623, '2026-11-09']
];
books.claims = { name: 'Claims Sheets mock', sheets: Object.fromEntries(claims.map(([name, count, date]) => [
  name, [['report_date', 'station_name', 'shipment_id', 'aging', 'cogs', 'stage', 'feedback', 'reason'],
    ...Array.from({ length: count }, (_, i) => {
      const value = seed(name + i);
      const claimDate = name === 'LOST' ? shiftDay(date, i < 2 ? -29 : -Math.floor(value * 14)) : date;
      const hub = hubs[Math.floor(seed(i + name) * hubs.length)][1];
      return [claimDate, hub, 'LOCAL-' + String(i + 1).padStart(10, '0'), 2 + i % 14,
        Math.round(7500 + value ** 3 * 1200000), i % 9 === 0 ? 'Resolved' : 'Missing',
        i % 9 === 0 ? 'Đã xác nhận' : '', 'Mock · Quá hạn tại HUB'];
    })]
])) };

books.backend.mockProfile = {
  reference: summary,
  hourlyReferenceRows: hourlySource ? books.backend.sheets['Throughput Hourly D0'].length - 1 : 0,
  fmReference: { hubs: snapshot.hubDetails.length, priorityHubs: snapshot.topHubRows.length, zones: snapshot.zoneRows.length },
  claimsMockReference: Object.fromEntries(claims.map(([name, rows, latestDate]) => [name, { rows, latestDate }])),
  policy: 'Workbook export structure, HUBs and dates with simulated metrics and identities.'
};
fs.writeFileSync(target, JSON.stringify(books));
console.log('Mock workbooks written to ' + target);
