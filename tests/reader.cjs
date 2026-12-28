// Run after building the single-file preview. Chromium only, no test server.
const {chromium} = require('playwright-core');
const assert = require('node:assert/strict');
const {pathToFileURL} = require('node:url');
const {resolve} = require('node:path');
const {execFileSync} = require('node:child_process');
const url = file => pathToFileURL(resolve(__dirname, '..', file)).href;
const preview = url('dist/Eupho-Records.html');
const web = url('web/index.html');

// Compare rendered colors, not token strings: OS preference and host can disagree.
function contrast(fg, bg) {
  const luminance = rgb => rgb.match(/\d+/g).reduce((sum, value, i) => {
    const v = Number(value) / 255;
    return sum + [0.2126, 0.7152, 0.0722][i] * (v <= .04045 ? v / 12.92 : ((v + .055) / 1.055) ** 2.4);
  }, 0);
  const [a, b] = [luminance(fg), luminance(bg)].sort((x, y) => x - y);
  return (b + .05) / (a + .05);
}

async function checkThemes(page) {
  await page.setViewportSize({width:320,height:640});
  await page.goto(preview);
  const offlineColor = () => page.evaluate(() => getComputedStyle(document.documentElement).backgroundColor);
  await page.emulateMedia({colorScheme:'light'});
  const light = await offlineColor();
  await page.emulateMedia({colorScheme:'dark'});
  assert.notEqual(await offlineColor(), light);
  await page.getByRole('button',{name:'展开全文'}).first().click();
  const baseline = {};
  for (const system of ['dark', 'light']) {
    await page.emulateMedia({colorScheme:system});
    for (const host of ['light', 'dark']) {
      const result = await page.evaluate(scheme => {
        const root = document.documentElement;
        const dark = scheme === 'dark';
        root.style.colorScheme = scheme;
        root.style.setProperty('--eupho-color-background', dark ? '#19211f' : '#f6f7f4');
        root.style.setProperty('--eupho-color-text', dark ? '#e8efe9' : '#1f2c35');
        root.style.setProperty('--eupho-font-size-body', '26px');
        window.eupho.dispatchEvent(new Event('themechange'));
        const style = selector => getComputedStyle(document.querySelector(selector));
        return {
          bg:getComputedStyle(root).backgroundColor,
          labels:['ambient','note','location'].map(type => style(`.${type} strong`).color),
          sizes:['h2 small','.time','.time small'].map(s => parseFloat(style(s).fontSize)),
          width:root.scrollWidth
        };
      }, host);
      const ratios = result.labels.map(c => contrast(c, result.bg));
      assert.ok(ratios.every(x => x >= 4.5), `${system}/${host} contrast: ${ratios}`);
      assert.ok(result.sizes.every(x => x >= 20), `26px body: ${result.sizes}`);
      assert.equal(result.width, 320);
      assert.equal(await page.locator('article button[aria-expanded=true]').count(), 1);
      baseline[host] ??= result.labels;
      assert.deepEqual(result.labels, baseline[host]);
    }
  }
  await page.setViewportSize({width:1024,height:768});
  for (const selector of ['.time','.time small','h2 small','#days span','#days button']) {
    const size = await page.locator(selector).first().evaluate(el => parseFloat(getComputedStyle(el).fontSize));
    assert.ok(size >= 19, `${selector} did not scale: ${size}`);
  }
  console.log('OK: OS × host theme, label contrast, large weekday and times on phone and desktop');
}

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
  await checkThemes(page);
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
    window.readyCount = 0;
    window.browse = window.readPage;
    window.eupho = Object.assign(new EventTarget(), {
      ready() { window.readyCount++; },
      call(method, args) {
        if (method !== 'browse' || arguments.length !== 2 || window.readyCount !== 1) {
          throw new Error('Unexpected Bridge call');
        }
        return window.browse(args);
      }
    });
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
    window.browse = () => new Promise(resolve => { window.late = resolve; });
    document.getElementById('all').click();
    window.browse = () => ({items:[],next_cursor:null});
    document.getElementById('today').click();
    window.late({items:[{id:'x',content:'old',type:'note',started_at:new Date().toISOString(),ended_at:null}],next_cursor:null});
  });
  assert.equal(await p.innerText('#status'), '这一天没有记录');
  assert.equal(await p.locator('article').count(),0);
  await p.evaluate(() => { window.browse = () => ({}); });
  await p.click('#all');
  assert.equal(await p.innerText('#more'),'重试');
  await p.evaluate(() => { window.browse = window.readPage; });
  await p.click('#more');
  await p.waitForSelector('article');
  await p.evaluate(() => { window.browse = () => Promise.reject({code:'permission-denied'}); });
  await p.click('#more');
  assert.equal(await p.locator('article').count(),0);
  assert.match(await p.innerText('#status'), /读取权限/);
  await p.evaluate(() => { window.browse = window.readPage; });
  await p.click('#refresh');
  await p.waitForSelector('article');
  // Host theme may differ from the browser color scheme. Do not reload.
  await p.setViewportSize({width:320,height:640});
  await p.evaluate(() => {
    const root = document.documentElement.style;
    root.setProperty('--eupho-color-background', '#010203');
    root.setProperty('--eupho-color-text', '#eeeeee');
    root.setProperty('--eupho-font-size-body', '24px');
    window.eupho.dispatchEvent(new Event('themechange'));
  });
  assert.deepEqual(await p.evaluate(() => [
    window.readyCount, getComputedStyle(document.documentElement).backgroundColor,
    getComputedStyle(document.querySelector('article p')).fontSize, document.documentElement.scrollWidth
  ]), [1, 'rgb(1, 2, 3)', '24px', 320]);
  const before = calls.length;
  await p.evaluate(() => {
    window.browse = () => new Promise(resolve => { window.late = resolve; });
    document.getElementById('more').click();
    window.eupho.dispatchEvent(new Event('permissionchange'));
  });
  assert.equal(await p.locator('article').count(),0);
  assert.equal(await p.isVisible('#more'),false);
  await p.evaluate(() => {
    window.late({items:[{id:'x',content:'stale',type:'note',started_at:new Date().toISOString(),ended_at:null}],next_cursor:null});
    window.browse = window.readPage;
  });
  assert.equal(await p.locator('article').count(),0);
  assert.match(await p.innerText('#status'), /请刷新/);
  assert.equal(calls.length,before);
  await p.click('#refresh');
  await p.waitForSelector('article');
  await p.evaluate(() => window.eupho.dispatchEvent(new Event('beforeclose')));
  assert.equal(await p.locator('article').count(),0);
  assert.deepEqual(errors,[]);
  console.log('OK: stale reply, malformed page, retry, permission denial, revocation during paging, beforeclose, theme, no network');
}
(async () => {
  const browser = await chromium.launch({executablePath:process.env.CHROMIUM});
  try { await run(browser); } finally { await browser.close(); }
})().catch(e => { console.error(e); process.exitCode = 1; });
