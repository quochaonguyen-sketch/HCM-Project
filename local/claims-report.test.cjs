const assert = require('node:assert/strict');
const vm = require('node:vm');
const { createRuntime } = require('./apps-script-runtime.cjs');
const { read } = require('./source.cjs');

const r = createRuntime(), ctx = r.context;
const permission = r.data.frontend.sheets.Permission;
const headers = permission.find(row => row.includes('Hub Code') && row.includes('SAOM'));
assert(headers);
const col = name => headers.indexOf(name);
const leadCol = headers.findIndex(name => /^Lead/i.test(name));
const [a, b, c, other] = permission.slice(permission.indexOf(headers) + 1).filter(row => row[col('Hub Code')]);
const [aCode, bCode, cCode, otherCode] = [a, b, c, other].map(row => row[col('Hub Code')]);
const originalProps = ctx.PropertiesService.getScriptProperties;
ctx.PropertiesService.getScriptProperties = () => {
  const store = originalProps();
  return { ...store, getProperty(key) { return key === 'FLM_CLAIMS_SUPABASE_KEY' ? 'sb_secret_fixture' : store.getProperty(key); } };
};
if (col('ROM') < 0) headers.push('ROM');
a[col('ROM')] = 'regional@example.test';
b[col('ROM')] = 'regional@example.test';
a[col('SAOM')] = 'senior@example.test';
b[col('SAOM')] = 'senior@example.test';
c[col('SAOM')] = 'regional@example.test';
a[col('AOM')] = 'area@example.test';
b[col('Sup')] = 'supervisor@example.test';
a[leadCol] = 'lead@example.test';
c[leadCol] = 'lead@example.test';

const last = '2026-10-05', older = '2026-09-06';
const source = (hub_code, order_id, claim_date, values = {}) => ({ hub_code, order_id, claim_date, ...values });
const tables = {
  lost_claims: [
    source(aCode,'X',last,{amount:0,cogs:100}), source(aCode,'X',last,{error_log:'{'}),
    source(bCode,'Y',last,{cogs:700}), source(aCode,'Z',older,{amount:50}),
    source(aCode,'OLD','2026-09-05',{amount:5}), source(otherCode,'OUT',last,{amount:999}),
    source(aCode,'-',last,{amount:1})
  ],
  prelost_claims: [
    source(aCode,'RISK',last,{cogs:0,amount:100}), source(aCode,'RISK',last,{cogs:0}),
    source(bCode,'OTHER',last,{cogs:500}), source(otherCode,'OUT',last,{cogs:999})
  ],
  alert_claims: [
    source(aCode,'RISK',last,{cogs:20}), source(aCode,'RISK',last,{cogs:25}),
    source(aCode,'RISK',last,{cogs:20}), source(aCode,'ALERT',last,{amount:50}),
    source(otherCode,'OUT',last,{cogs:999})
  ]
};
let queries = 0;
ctx.UrlFetchApp.fetch = (url, options) => {
  assert.equal(options.headers.apikey,'sb_secret_fixture');
  assert.equal(options.headers.Authorization,undefined);
  const parsed = new URL(url), p = parsed.searchParams;
  const table = tables[parsed.pathname.split('/').pop()];
  assert(table);
  queries++;
  let rows;
  if (p.get('select') === 'claim_date') {
    rows = table.filter(row => row.claim_date <= p.get('claim_date').slice(4)).slice(0, 1);
  } else {
    const codes = JSON.parse('[' + p.get('hub_code').slice(4, -1) + ']');
    const [from, to] = p.getAll('claim_date').map(value => value.slice(4));
    assert(url.length < 2082);
    rows = table.filter(row => (codes.includes(row.hub_code)||row.order_id==='OUT') && row.claim_date >= from && row.claim_date <= to);
    const offset = Number(p.get('offset'));
    rows = rows.slice(offset, offset + 2);
  }
  return { getResponseCode: () => 200, getContentText: () => JSON.stringify(rows) };
};

ctx.flmTeamQuery_ = (sql, query) => {
  assert.match(sql,/lm_fwd_in/);
  assert.equal(query.params.find(p=>p.name==='closing').parameterValue.value,last);
  return Array.from({length:30}, (_,i) => ({
    station:a[col('Hub')], d:new Date(Date.parse(last)-i*86400000).toISOString().slice(0,10),n:1,volume:100
  }));
};

const session = email => { ctx.Session.getActiveUser = () => ({ getEmail: () => email }); };
const report = (scopeType, scopeValue, selectedHubCodes, tab = 'lost') => r.call('flmTeamGetClaimsReport', [
  {scopeType,scopeValue,selectedHubCodes,tab,anchorDate:'2026-10-06'}
]);
const ids = source => Array.from(source.rows,row=>row.orderId).sort();

const city = report('CITY','HCM_CITY',[aCode,bCode]);
assert.deepEqual(ids(city.sources.lost),['X','Y','Z']);
assert.equal(city.sources.lost.rows.find(row=>row.orderId==='X').money,0);
assert.equal(city.sources.lost.rows.find(row=>row.orderId==='Y').money,null);
assert.equal(city.sources.lost.duplicates,1);
assert.equal(city.sources.lost.missingIds,1);
assert.equal(city.volume.mtd[aCode],500);
assert.equal(city.volume.l30d[aCode],3000);
assert.equal(city.volume.mtd[bCode],null);

const beforeCached = queries;
report('CITY','HCM_CITY',[aCode,bCode]);
assert.equal(queries,beforeCached);
for(const [rank,email,scopeType,scopeValue,codes,expected] of [
  ['ROM','regional@example.test','ROM','regional@example.test',[aCode,bCode],['X','Y','Z']],
  ['SAOM','senior@example.test','SAOM','senior@example.test',[aCode],['X','Z']],
  ['AOM','area@example.test','AOM','area@example.test',[aCode],['X','Z']],
  ['SUP','supervisor@example.test','SUP','supervisor@example.test',[bCode],['Y']],
  ['HUB','lead@example.test','HUB_GROUP','MY_HUBS',[aCode,cCode],['X','Z']]
]){
  session(email);
  const boot = r.call('getWorkspaceBootstrapFast',[false]);
  assert.equal(boot.drill.rank,rank);
  assert.deepEqual(ids(report(scopeType,scopeValue,codes).sources.lost),expected);
  assert.throws(()=>report(scopeType,scopeValue,[otherCode]),/HUB_ACCESS_DENIED/);
  assert.throws(()=>report('CITY','HCM_CITY',[aCode]),/SCOPE_DENIED/);
}
session('regional@example.test');
assert.throws(()=>report('ROM','regional@example.test',[cCode]),/HUB_ACCESS_DENIED/);
assert.deepEqual(ids(report('SAOM','senior@example.test',[aCode]).sources.lost),['X','Z']);
session('admin@example.test');
const risk = report('CITY','HCM_CITY',[aCode,bCode],'risk');
assert.deepEqual(ids(risk.sources.prelost),['OTHER','RISK']);
assert.deepEqual(ids(risk.sources.alert),['ALERT','RISK']);
assert.equal(risk.sources.alert.conflicts,1);
assert.equal(risk.sources.alert.rows.find(row=>row.orderId==='RISK').money,null);

const js = read('Javascript.html');
const logic = js.slice(js.indexOf('function flmClaimsText_('),js.indexOf('function flmClaimsHeader_('));
const frontend = {volumeShift_:(day,shift)=>new Date(Date.parse(day)+shift*86400000).toISOString().slice(0,10)};
vm.runInNewContext(logic,frontend);
const filters = {tab:'lost',period:'mtd',riskFilter:'all',page:1,pageSize:20};
const nodes = [{value:aCode,zone:'Center 1'},{value:bCode,zone:''}];
const cityModel = frontend.flmClaimsModel_(city, filters, nodes, 'ADMIN');
assert.equal(cityModel.view,'zone');
assert.equal(cityModel.total.n,2);
assert.equal(cityModel.total.money,0);
assert.equal(cityModel.total.missing,1);
assert.equal(cityModel.rate,null);
assert.equal(cityModel.groups.find(group=>group.key==='Center 1').rate,1/500);
assert.equal(cityModel.groups.find(group=>group.key==='Chưa gán Zone').money,null);
const prelost = frontend.flmClaimsModel_(risk,{...filters,tab:'risk',riskFilter:'prelost',hub:aCode},nodes,'HUB');
assert.equal(prelost.view,'orders');
assert.equal(prelost.total.n,1);
assert.equal(prelost.total.money,0);
assert.equal(prelost.scope.alert,2);
assert.equal(prelost.visibleHubCount,1);
const l30d = frontend.flmClaimsModel_(city,{...filters,period:'l30d',hub:aCode},nodes,'SUP');
assert.equal(l30d.total.n,2);
assert.equal(l30d.rate,2/3000);
console.log('PASS: Claims scopes, scoped source pagination and cache, deduplication, MTD/L30D, risk filters, missing values and Loss Rate coverage.');
