// Run after building the single-file preview. Chromium only, no test server.
const {chromium} = require('playwright-core');
const assert = require('node:assert/strict');
const {pathToFileURL} = require('node:url');
const {resolve} = require('node:path');
const {execFileSync} = require('node:child_process');
const url = file => pathToFileURL(resolve(__dirname, '..', file)).href;
const preview = url('dist/Eupho-Records.html');
const web = url('web/index.html');

async function run(browser) {
  const errors = [];
  async function open(timezoneId = 'Asia/Shanghai') {
    const p = await browser.newPage({timezoneId});
    p.setDefaultTimeout(3000);
    p.on('pageerror', e => errors.push(e.message));
    p.on('request', r => {if (/^https?:/.test(r.url())) errors.push(r.url());});
    return p;
  }
  const page = await open();
  for (const [width, height] of [[1280,870],[390,844],[320,640]]) {
    await page.setViewportSize({width,height});
    await page.goto(preview);
    const count = () => page.locator('article').count();
    assert.equal(await count(), 6);
    assert.equal(await page.locator('h2').count(), 2);
    const expand = page.getByRole('button',{name:'展开全文'}).first();
    await expand.waitFor();
    if (process.env.CAPTURE && width !== 320) {
      await page.screenshot({path:`dist/reader-${width}.png`});
    }
    await expand.click();
    await page.getByRole('button',{name:'收起'}).click();
    await page.click('#more');
    assert.equal(await count(), 12);
    assert.equal(await page.locator('h2').count(), 4);
    await page.click('#today');
    assert.equal(await count(), 5);
    if (width > 800) {
      await page.click('#prev');
      await page.locator('#days button').first().click();
    } else {
      await page.fill('#date','2000-01-01');
    }
    assert.equal(await page.innerText('#status'), '这一天没有记录');
    await page.click('#all');
    await page.click('#refresh');
    assert.equal(await count(), 6);
    assert.equal(await page.evaluate(() => document.documentElement.scrollWidth), width);
  }
  await page.goto(web);
  assert.match(await page.innerText('#status'), /请在 Eupho/);
  assert.equal(await page.locator('article').count(), 0);
  console.log('OK: offline preview, layout, unfolding, dates, paging, refresh, missing bridge');

  const p = await open('America/New_York');
  await p.setViewportSize({width:390,height:844});
  // Drive the actual business adapter with a scoped fake Core transport.
  const calls = [];
  await p.exposeFunction('readPage', args => {
    calls.push(args);
    return JSON.parse(execFileSync('python3', ['-B', '-c', `
import asyncio, json, sys
from records import browse
async def read(**kwargs):
    assert kwargs['method'] == 'read_records'
    q = kwargs['arguments']['filter']
    assert q['time_match'] == 'starts_in'
    row = dict(id='1',type='new.type',started_at='2026-03-08T14:00:00Z',ended_at=None,
               content='<img src=x>真实文本',data={'not': 'shown'})
    if 'cursor' in q:
        assert q['cursor'] == 'page-two'
        return dict(items=[row,dict(row,id='2',content='下一条',ended_at='2026-03-09T04:20:00Z')],next_cursor=None)
    return dict(items=[row],next_cursor='page-two')
print(json.dumps(asyncio.run(browse(json.load(sys.stdin),parent_id=42,user_context='mock',call_core=read))))
    `], {input:JSON.stringify(args),cwd:resolve(__dirname,'..'),encoding:'utf8'}));
  });
  await p.addInitScript(() => {
    window.euphoRecords = {
      browse(args) { return window.readPage(args); },
      onInvalidate(handler) { window.resetApp = handler; }
    };
  });
  await p.goto(web);
  await p.waitForSelector('article');
  assert.equal(await p.innerText('.entry p'), '<img src=x>真实文本');
  assert.equal(await p.locator('article img').count(), 0);
  await p.fill('#date','2026-03-08');
  await p.waitForSelector('article');
  await p.click('#more');
  await p.getByText('下一条').waitFor();
  assert.equal(await p.locator('article').count(),2);
  assert.equal(await p.locator('h2').count(),1);
  assert.match(await p.innerText('article time small'),/3月9日 00:20/);
  const day = {start:'2026-03-08T05:00:00.000Z', end:'2026-03-09T04:00:00.000Z'};
  assert.deepEqual(calls,[{},day,{...day,cursor:'page-two'}]);
  console.log('OK: WebView → business method → simulated Core, DST, unknown type, plain text, duplicate ID');

  await p.evaluate(() => {
    window.euphoRecords.browse = () => new Promise(resolve => { window.late = resolve; });
    document.getElementById('all').click();
    window.euphoRecords.browse = () => ({items:[],next_cursor:null});
    document.getElementById('today').click();
    window.late({items:[{id:'x',content:'old',type:'note',started_at:new Date().toISOString(),ended_at:null}],next_cursor:null});
  });
  assert.equal(await p.innerText('#status'), '这一天没有记录');
  assert.equal(await p.locator('article').count(),0);
  await p.evaluate(() => { window.euphoRecords.browse = () => ({}); });
  await p.click('#all');
  assert.equal(await p.innerText('#more'),'重试');
  await p.evaluate(() => { window.euphoRecords.browse = window.readPage; });
  await p.click('#more');
  await p.waitForSelector('article');
  await p.evaluate(() => { window.euphoRecords.browse = () => Promise.reject({code:'permission-denied'}); });
  await p.click('#more');
  assert.equal(await p.locator('article').count(),0);
  assert.match(await p.innerText('#status'), /读取权限/);
  await p.evaluate(() => { window.euphoRecords.browse = window.readPage; });
  await p.click('#refresh');
  await p.waitForSelector('article');
  await p.evaluate(() => window.resetApp());
  assert.equal(await p.locator('article').count(),0);
  assert.deepEqual(errors,[]);
  console.log('OK: stale reply, malformed page, retry, permission denial, invalidation, no network');
}
(async () => {
  const browser = await chromium.launch({executablePath:process.env.CHROMIUM});
  try { await run(browser); } finally { await browser.close(); }
})().catch(e => { console.error(e); process.exitCode = 1; });
