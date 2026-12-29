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
          contour:(() => {
            const ctx = document.createElement('canvas').getContext('2d');
            ctx.fillStyle = style('.tides path').stroke;
            ctx.fillRect(0,0,1,1);
            return Array.from(ctx.getImageData(0,0,1,1).data).slice(0,3).join(',');
          })(),
          labels:['ambient','note','location'].map(type => style(`.${type} strong`).color),
          sizes:['h2 small','.time','.time small'].map(s => parseFloat(style(s).fontSize)),
          width:root.scrollWidth
        };
      }, host);
      const relief = contrast(result.contour, result.bg);
      assert.ok(relief > 1 && relief < 1.5, `${system}/${host} background contrast: ${relief}`);
      const ratios = result.labels.map(c => contrast(c, result.bg));
      assert.ok(ratios.every(x => x >= 4.5), `${system}/${host} contrast: ${ratios}`);
      assert.ok(result.sizes.every(x => x >= 20), `26px body: ${result.sizes}`);
      assert.equal(result.width, 320);
      assert.equal(await page.locator('article button[aria-expanded=true]').count(), 1);
      baseline[host] ??= result.labels;
      assert.deepEqual(result.labels, baseline[host]);
    }
  }
  for (const width of [320,390,721,800,1024,1280]) {
    await page.setViewportSize({width,height:768});
    const bounds = await page.evaluate(() => {
      const main = document.querySelector('main');
      return [main.scrollWidth - main.clientWidth, document.body.scrollWidth - innerWidth,
        Math.min(...Array.from(document.querySelectorAll('.entry p'), el => el.clientWidth))];
    });
    assert.deepEqual(bounds.slice(0,2),[0,0],`horizontal overflow: ${width}`);
    assert.ok(bounds[2] >= 180,`narrow body: ${bounds[2]}px @${width}`);
  }
  await page.setViewportSize({width:1024,height:768});
  for (const selector of ['.time','.time small','h2 small','#picked','#category-label']) {
    const size = await page.locator(selector).first().evaluate(el => parseFloat(getComputedStyle(el).fontSize));
    assert.ok(size >= 19, `${selector} did not scale: ${size}`);
  }
  assert.equal(await page.locator('.tides').getAttribute('aria-hidden'),'true');
  assert.equal(await page.locator('.tides').evaluate(el => getComputedStyle(el).pointerEvents),'none');
  await page.emulateMedia({forcedColors:'active'});
  assert.equal(await page.isVisible('.tides'),false);
  await page.emulateMedia({forcedColors:'none'});
  console.log('OK: OS × host theme, label and background contrast, forced colors, large weekday and times');
}

async function checkScrolling(page) {
  // Hold the next page open while more scroll events arrive, then fail it once.
  await page.addInitScript(() => {
    const items = Array.from({length: 10}, (_, i) => ({
      id:String(i), type:'note', content:`记录 ${i}`, started_at:'2026-03-08T14:00:00Z', ended_at:null,
    }));
    window.pages = [];
    window.eupho = Object.assign(new EventTarget(), {
      ready() {},
      call(method,args) {
        window.pages.push(args);
        if (!args.cursor) return {items, next_cursor:'second'};
        return new Promise((resolve,reject) => {
          window.failPage = () => reject(new Error('offline'));
          window.nextPage = () => resolve({items:[{...items[0],id:'last'}], next_cursor:null});
        });
      }
    });
  });
  const pages = () => page.evaluate(() => window.pages);
  const scroll = gap => page.locator('main').evaluate((main, gap) => {
    main.scrollTop = main.scrollHeight - main.clientHeight - gap;
    return main.scrollTop;
  },gap);
  for (const width of [1024,390]) {
    await page.setViewportSize({width,height:330});
    await page.goto(web);
    await page.waitForSelector('article');
    assert.equal(await page.locator('#more').count(),0);
    await scroll(250);
    await page.evaluate(() => new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve))));
    assert.deepEqual(await pages(),[{}]);
    await scroll(150);
    await page.waitForFunction(() => window.pages.length === 2);
    await scroll(20);
    await scroll(0);
    await page.evaluate(() => window.failPage());
    await page.waitForSelector('#retry');
    await scroll(60);
    await scroll(0);
    assert.deepEqual(await pages(),[{}, {cursor:'second'}]);
    assert.equal(await page.locator('article').count(),10);
    await page.click('#retry');
    await page.evaluate(() => window.nextPage());
    await page.getByText('已读到最早一条').waitFor();
    assert.equal(await page.locator('article').count(),11);
    assert.ok(await page.locator('main').evaluate(main => main.scrollTop > 0));
    await scroll(0);
    assert.deepEqual(await pages(),[{}, {cursor:'second'}, {cursor:'second'}]);
  }
  await page.reload();
  await page.waitForSelector('article');
  await page.setViewportSize({width:1280,height:1000});
  await page.waitForFunction(() => window.pages.length === 2);
  await page.click('#today');
  await page.waitForFunction(() => window.pages.length === 4);
  const [, , day, next] = await pages();
  assert.ok(day.start && day.end);
  assert.deepEqual(next,{...day,cursor:'second'});
  await page.close();
  console.log('OK: near-bottom prefetch, no duplicate reads, retry same cursor, resize and date scope');
}

async function checkFilters(page) {
  await page.addInitScript(() => {
    const row = (i,type) => ({id:String(i),type,content:`第 ${i} 条`,
      started_at:'2026-03-08T14:00:00Z',ended_at:null});
    window.queries = [];
    window.catalogQueries = [];
    window.catalog = args => args.cursor
      ? {items:['note','speech'],next_cursor:null}
      : {items:['location','new_type'],next_cursor:'catalog-next'};
    window.eupho = Object.assign(new EventTarget(), {
      ready() {},
      call(method,args) {
        if (method === 'record_types') {
          window.catalogQueries.push(args);
          return window.catalog(args);
        }
        window.queries.push(args);
        if (!args.types) return {items:[row(0,'new_type')],next_cursor:null};
        if (args.types.includes('note')) return new Promise(resolve => {
          window.finishOld = () => resolve({items:[row(99,'note')],next_cursor:null});
        });
        if (args.cursor) return {items:[row(101,'location')],next_cursor:null};
        const items = Array.from({length:100},(_,i) => row(i+1,i%2 ? 'speech' : 'location'));
        return {items,next_cursor:'next'};
      }
    });
  });
  await page.setViewportSize({width:390,height:700});
  await page.goto(web);
  await page.fill('#date','2026-03-08');
  await page.getByText('第 0 条').waitFor();
  await page.click('#categories');
  await page.getByLabel('new_type').waitFor();
  assert.deepEqual(await page.evaluate(() => window.catalogQueries),[{}, {cursor:'catalog-next'}]);
  assert.deepEqual(await page.locator('#choices input').evaluateAll(nodes => nodes.map(n => n.value)),
                   ['location','new_type','note','speech']);
  await page.getByLabel('语音转写').check();
  await page.getByLabel('位置',{exact:true}).check();
  await page.click('#apply-types');
  await page.getByText('第 100 条').waitFor();
  assert.equal(await page.locator('article').count(),100);
  assert.equal(await page.locator('#base').count(),0);
  await page.locator('main').evaluate(el => { el.scrollTop = el.scrollHeight; });
  await page.getByText('第 101 条').waitFor();
  assert.equal(await page.locator('article').count(),101);
  assert.equal(await page.locator('h3').count(),1);
  assert.match(await page.innerText('.caption'),/101 条/);
  assert.equal(await page.locator('.score svg path.compact').count(),2);
  assert.equal(await page.locator('.track path').count(),101);
  assert.equal(await page.locator('.time b').first().innerText(),':00');
  assert.match(await page.locator('.time').first().getAttribute('aria-label'),/22:00:00/);
  const [,day,first,next] = await page.evaluate(() => window.queries);
  assert.ok(day.start && day.end);
  assert.deepEqual(first,{...day,types:['location','speech']});
  assert.deepEqual(next,{...first,cursor:'next'});
  await page.click('#categories');
  await page.getByRole('button',{name:'全选'}).click();
  assert.equal(await page.getByLabel('new_type').isChecked(),true);
  await page.getByRole('button',{name:'清空'}).click();
  assert.equal(await page.locator('#choices :checked').count(),0);
  await page.getByLabel('随记').check();
  await page.click('#apply-types');
  assert.deepEqual(await page.evaluate(() => window.queries.at(-1)),{...day,types:['note']});
  await page.click('#clear-types');
  await page.getByText('第 0 条').waitFor();
  await page.evaluate(() => window.finishOld());
  assert.deepEqual(await page.evaluate(() => window.queries.at(-1)),day);
  assert.equal(await page.locator('article.note').count(),0);
  // An empty catalog must not be populated from local labels, the current feed or old choices.
  await page.evaluate(() => { window.catalog = () => ({items:[],next_cursor:null}); });
  await page.click('#categories');
  await page.getByText('当前账号还没有记录类别。').waitFor();
  assert.equal(await page.locator('#choices input').count(),0);
  assert.equal(await page.isVisible('#toggle-types'),false);
  await page.click('#cancel-types');
  // A broken second page must not expose a partial selection. Retry starts from page one.
  await page.evaluate(() => {
    window.catalog = args => args.cursor ? Promise.reject(new Error('offline'))
      : {items:['partial'],next_cursor:'more'};
  });
  await page.click('#categories');
  await page.waitForSelector('#retry-types');
  assert.equal(await page.locator('#choices input').count(),0);
  assert.equal(await page.isVisible('#apply-types'),false);
  await page.evaluate(() => {
    window.catalog = args => args.cursor ? {items:['weather'],next_cursor:null}
      : {items:Array.from({length:100},(_,i)=>`k${String(i).padStart(3,'0')}`),next_cursor:'more'};
  });
  await page.click('#retry-types');
  await page.getByLabel('weather').waitFor();
  await page.click('#toggle-types');
  assert.equal(await page.locator('#choices :checked').count(),101);
  assert.equal(await page.isEnabled('#apply-types'),true);
  await page.click('#cancel-types');
  // A closed panel's pending lookup cannot overwrite a freshly opened catalog.
  await page.evaluate(() => { window.catalog = () => new Promise(resolve => { window.lateCatalog = resolve; }); });
  await page.click('#categories');
  await page.keyboard.press('Escape');
  await page.evaluate(() => { window.catalog = () => ({items:['fresh'],next_cursor:null}); });
  await page.click('#categories');
  await page.getByLabel('fresh').waitFor();
  await page.evaluate(() => window.lateCatalog({items:['stale'],next_cursor:null}));
  assert.deepEqual(await page.locator('#choices input').evaluateAll(nodes => nodes.map(n => n.value)),['fresh']);
  await page.click('#cancel-types');
  await page.evaluate(() => { window.catalog = () => new Promise(resolve => { window.afterRevoke = resolve; }); });
  await page.click('#categories');
  await page.evaluate(() => {
    window.eupho.dispatchEvent(new Event('permissionchange'));
    window.afterRevoke({items:['private_type'],next_cursor:null});
  });
  assert.equal(await page.isVisible('dialog'),false);
  assert.equal(await page.locator('#choices input, article').count(),0);
  await page.evaluate(() => { window.catalog = () => Promise.reject({code:'permission-denied'}); });
  await page.click('#categories');
  await page.getByText('无法访问记录，请检查登录状态与读取权限').waitFor();
  assert.equal(await page.isVisible('dialog'),false);
  await page.close();
  console.log('OK: Core-only catalog, 100+1 pages, empty, retry, close and revoke during load');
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
  await checkScrolling(await open());
  await checkFilters(await open());
  const page = await open();
  for (const [width, height] of [[1280,870],[390,844],[320,640]]) {
    await page.setViewportSize({width,height});
    await page.goto(preview);
    const count = () => page.locator('article').count();
    await page.waitForSelector('article');
    if (width > 720) await page.getByText('已读到最早一条').waitFor();
    const expand = page.getByRole('button',{name:'展开全文'}).first();
    await expand.waitFor();
    assert.equal(await page.locator('aside, h1, header, .brand, .scene').count(), 0);
    assert.equal(await page.locator('h2 .score').count(), 4);
    assert.ok(await page.locator('h2').first().getAttribute('aria-label'));
    assert.equal(await page.locator('.time b').first().innerText(),':00');
    const layout = await page.evaluate(() => {
      const rect = sel => document.querySelector(sel).getBoundingClientRect();
      return {
        type:rect('article strong'), time:rect('article time b'), text:rect('article p'),
        duration:rect('article small'), stamp:rect('h3'),
        row:rect('.location'), long:rect('.note p').height,
        line:parseFloat(getComputedStyle(document.querySelector('.note p')).lineHeight),
      };
    });
    assert.ok(Math.abs(layout.long - layout.line * 2) < 2);
    if (width > 720) {
      assert.ok(layout.stamp.right <= layout.time.left);
      assert.ok(layout.time.right <= layout.duration.left && layout.duration.right <= layout.type.left);
      assert.ok(layout.type.right <= layout.text.left);
      assert.ok(layout.row.height <= 50, `row too tall: ${layout.row.height}`);
    } else {
      assert.ok(layout.time.right <= layout.type.left && layout.text.top >= layout.type.bottom);
    }
    if (process.env.CAPTURE && width !== 320) {
      await page.screenshot({path:`dist/reader-${width}.png`});
    }
    await page.locator('.note p').first().click();
    assert.ok(await page.locator('.note p').first().evaluate(el => el.clientHeight) > layout.long);
    await page.getByRole('button',{name:'收起'}).click();
    await page.locator('main').evaluate(main => { main.scrollTop = main.scrollHeight; });
    await page.getByText('已读到最早一条').waitFor();
    assert.equal(await count(), 12);
    assert.equal(await page.locator('h2').count(), 4);
    assert.equal(await page.locator('section').count(), 4);
    const pinned = await page.evaluate(() => {
      const main = document.querySelector('main');
      main.scrollTop = 60;
      return main.scrollTop > 0 && document.querySelector('h2').getBoundingClientRect().top === main.getBoundingClientRect().top;
    });
    assert.ok(pinned);
    await page.click('#today');
    assert.equal(await page.locator('main').evaluate(el => el.scrollTop), 0);
    assert.equal(await count(), 5);
    assert.equal(await page.locator('#base').count(),0);
    await page.click('#categories');
    const toggle = page.locator('#toggle-types');
    assert.equal(await toggle.innerText(),'全选');
    await toggle.click();
    assert.equal(await toggle.innerText(),'清空');
    assert.equal(await page.locator('#choices :checked').count(),5);
    assert.ok(await page.locator('dialog,button,input,label,section,h2,article').evaluateAll(els =>
      els.every(el => getComputedStyle(el).borderRadius === '0px')));
    assert.ok(await page.locator('#choices label').evaluateAll(labels => labels.every(label => {
      const style = getComputedStyle(label);
      return style.backgroundColor === 'rgba(0, 0, 0, 0)' && style.borderRadius === '0px';
    })));
    await page.getByLabel('位置',{exact:true}).uncheck();
    assert.equal(await toggle.innerText(),'全选');
    await page.getByLabel('位置',{exact:true}).check();
    assert.equal(await toggle.innerText(),'清空');
    await page.click('#apply-types');
    assert.equal(await count(), 6);
    await page.click('#categories');
    await toggle.click();
    assert.equal(await toggle.innerText(),'全选');
    await page.getByRole('button',{name:'恢复默认'}).click();
    assert.equal(await count(), 5);
    await page.fill('#date','2000-01-01');
    assert.equal(await page.innerText('#picked'), '2000年1月1日');
    assert.equal(await page.innerText('#status'), '这一天没有记录');
    await page.click('#all');
    await page.click('#refresh');
    assert.equal(await count(),12);
    await page.click('#categories');
    await page.getByLabel('语音转写').check();
    await page.getByLabel('位置',{exact:true}).check();
    await page.click('#apply-types');
    assert.equal(await count(),7);
    assert.equal(await page.locator('article:not(.speech):not(.location)').count(),0);
    await page.click('#today');
    assert.equal(await count(),3);
    await page.click('#categories');
    assert.equal(await toggle.innerText(),'全选');
    await toggle.click();
    await page.keyboard.press('Escape');
    assert.equal(await count(),3);
    await page.click('#categories');
    await toggle.click();
    await toggle.click();
    await page.getByLabel('基础记录',{exact:true}).check();
    await page.click('#apply-types');
    assert.equal(await count(),1);
    assert.equal(await page.locator('article.base').count(),1);
    await page.fill('#date','2000-01-01');
    assert.equal(await page.innerText('#status'),'没有符合所选类别的记录');
    await page.click('#clear-types');
    assert.equal(await page.innerText('#picked'),'2000年1月1日');
    assert.equal(await page.innerText('#category-label'),'类别');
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
    assert q['time_match'] == 'starts_in' and q['limit'] == 100 and q['exclude_type'] == ['base']
    row = dict(id='1',type='new_type',started_at='2026-03-08T14:00:00Z',ended_at=None,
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
        if (method === 'record_types') return {items:['base'],next_cursor:null};
        if (method !== 'browse' || arguments.length !== 2 || window.readyCount !== 1) {
          throw new Error('Unexpected Bridge call');
        }
        return window.browse(args);
      }
    });
  });
  await p.goto(web);
  await p.getByText('下一条').waitFor();
  assert.equal(await p.innerText('.entry p'), '<img src=x>真实文本');
  assert.equal(await p.locator('article img').count(), 0);
  await p.fill('#date','2026-03-08');
  await p.getByText('下一条').waitFor();
  assert.equal(await p.locator('article').count(),2);
  assert.equal(await p.locator('h2').count(),1);
  assert.match(await p.innerText('article time small'),/3月9日 00:20/);
  const day = {start:'2026-03-08T05:00:00.000Z', end:'2026-03-09T04:00:00.000Z'};
  assert.deepEqual(calls,[{},{cursor:'page-two'},day,{...day,cursor:'page-two'}]);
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
  await p.waitForSelector('#retry');
  await p.evaluate(() => {
    window.browse = args => args.cursor ? Promise.reject({code:'permission-denied'}) : window.readPage(args);
  });
  await p.click('#retry');
  await p.getByText('无法访问记录，请检查登录状态与读取权限').waitFor();
  assert.equal(await p.locator('article').count(),0);
  assert.match(await p.innerText('#status'), /读取权限/);
  await p.evaluate(() => {
    window.browse = args => args.cursor ? new Promise(resolve => { window.latePage = resolve; }) : window.readPage(args);
  });
  await p.click('#refresh');
  await p.waitForFunction(() => !!window.latePage);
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
    window.eupho.dispatchEvent(new Event('permissionchange'));
  });
  assert.equal(await p.locator('article').count(),0);
  assert.equal(await p.isVisible('#retry'),false);
  await p.evaluate(() => {
    window.latePage({items:[{id:'x',content:'stale',type:'note',started_at:new Date().toISOString(),ended_at:null}],next_cursor:null});
    window.browse = window.readPage;
  });
  assert.equal(await p.locator('article').count(),0);
  assert.match(await p.innerText('#status'), /请刷新/);
  assert.equal(calls.length,before);
  await p.click('#refresh');
  await p.getByText('下一条').waitFor();
  // Base records stay hidden unless asked for; a day of uploads alone says so.
  const asked = [];
  await p.exposeFunction('asked', args => { asked.push(args); });
  const record = (id, type, content) => ({id,type,content,started_at:'2026-03-08T14:00:00Z',ended_at:null});
  await p.evaluate(base => {
    window.browse = async args => {
      await window.asked(args);
      return args.types?.includes('base') ? {items:[base],next_cursor:null,skipped:0} : {items:[],next_cursor:null,skipped:3};
    };
  }, record('b','base','收到了一份位置数据'));
  await p.fill('#date','2026-03-08');
  await p.getByText('这一天上传了 3 份数据，还没有处理结果').waitFor();
  assert.equal(await p.locator('article').count(),0);
  assert.equal(await p.isVisible('#retry'),false);
  await p.click('#categories');
  await p.getByLabel('基础记录',{exact:true}).check();
  await p.click('#apply-types');
  await p.getByText('收到了一份位置数据').waitFor();
  assert.deepEqual(asked.at(-1),{...day,types:['base']});
  await p.click('#clear-types');
  await p.getByText('这一天上传了 3 份数据，还没有处理结果').waitFor();
  assert.deepEqual(asked.at(-1),day);
  // A stretch of base records only: nothing to show yet, but the search can go on.
  await p.evaluate(note => {
    window.browse = async args => args.cursor
      ? {items:[note],next_cursor:null,skipped:1} : {items:[],next_cursor:'deeper',skipped:50};
  }, record('n','note','找到了'));
  await p.click('#refresh');
  await p.getByText('找到了').waitFor();
  assert.equal(await p.innerText('#status'),'已读到最早一条');
  // An empty page with a cursor and nothing hidden is still malformed.
  await p.evaluate(() => { window.browse = () => ({items:[],next_cursor:'loop',skipped:0}); });
  await p.click('#refresh');
  await p.getByRole('button',{name:'重试'}).waitFor();
  await p.evaluate(() => { window.browse = window.readPage; });
  await p.click('#all');
  await p.waitForSelector('article');
  console.log('OK: base records hidden by default, upload count, category selection, search past base-only pages');
  await p.evaluate(() => window.eupho.dispatchEvent(new Event('beforeclose')));
  assert.equal(await p.locator('article').count(),0);
  assert.deepEqual(errors,[]);
  console.log('OK: stale reply, malformed page, retry, permission denial, revocation during paging, beforeclose, theme, no network');
}
(async () => {
  const browser = await chromium.launch({executablePath:process.env.CHROMIUM});
  try { await run(browser); } finally { await browser.close(); }
})().catch(e => { console.error(e); process.exitCode = 1; });
