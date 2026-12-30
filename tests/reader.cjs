// Run after building the single-file preview. Chromium only, no test server.
const {chromium} = require('playwright-core');
const assert = require('node:assert/strict');
const {pathToFileURL} = require('node:url');
const {resolve} = require('node:path');
const {execFileSync} = require('node:child_process');
const url = file => pathToFileURL(resolve(__dirname, '..', file)).href;
const preview = url('dist/Eupho-Records.html');
const web = url('modules/records/web/index.html');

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
        const ctx = document.createElement('canvas').getContext('2d');
        const rgb = value => {
          ctx.fillStyle = value;
          ctx.fillRect(0,0,1,1);
          return Array.from(ctx.getImageData(0,0,1,1).data).slice(0,3).join(',');
        };
        return {
          bg:rgb(getComputedStyle(root).backgroundColor),
          labels:['[data-kind=ambient] p','[data-kind=note] p','[data-kind=location] p','[data-kind=speech] p','#weekday','h3','.detail'].map(s => rgb(style(s).color)),
          sizes:['#weekday','.time','.time small'].map(s => parseFloat(style(s).fontSize)),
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
  for (const width of [320,390,721,800,1024,1280]) {
    await page.setViewportSize({width,height:768});
    const bounds = await page.evaluate(() => {
      const main = document.querySelector('main');
      return [main.scrollWidth - main.clientWidth, document.body.scrollWidth - innerWidth,
        Math.min(...Array.from(document.querySelectorAll('.entry p'), el => el.clientWidth)),
        Array.from(document.querySelectorAll('.entry p')).every(p => p.scrollWidth <= p.clientWidth + 1)];
    });
    assert.deepEqual(bounds.slice(0,2),[0,0],`horizontal overflow: ${width}`);
    assert.ok(Number.isFinite(bounds[2]) && bounds[2] >= 180,`narrow body: ${bounds[2]}px @${width}`);
    assert.ok(bounds[3],`clipped text @${width}`);
  }
  await page.setViewportSize({width:1024,height:768});
  for (const selector of ['.time','.time small','#weekday','#picked','#category-label']) {
    const size = await page.locator(selector).first().evaluate(el => parseFloat(getComputedStyle(el).fontSize));
    assert.ok(size >= 19, `${selector} did not scale: ${size}`);
  }
  assert.equal(await page.locator('#shore').getAttribute('aria-hidden'),'true');
  assert.equal(await page.locator('#shore').evaluate(el => getComputedStyle(el).pointerEvents),'none');
  await page.emulateMedia({forcedColors:'active'});
  assert.equal(await page.isVisible('#shore'),false);
  await page.emulateMedia({forcedColors:'none'});
  console.log('OK: OS × host theme, reading contrast, forced colors, large weekday and times');
}

async function checkScrolling(page) {
  // Hold the next page open while more scroll events arrive, then fail it once.
  await page.addInitScript(() => {
    const items = Array.from({length: 10}, (_, i) => ({
      id:String(i), type:'note', content:`记录 ${i}`, started_at:`2026-03-08T14:0${9-i}:00Z`, ended_at:null,
    }));
    window.pages = [];
    window.eupho = Object.assign(new EventTarget(), {
      ready() {},
      call(method,args) {
        if (method === 'histogram') throw new Error('unavailable');
        window.pages.push(args);
        if (!args.cursor) return {items, next_cursor:'second'};
        return new Promise((resolve,reject) => {
          window.failPage = () => reject(new Error('offline'));
          window.nextPage = () => resolve({items:[{...items.at(-1),id:'last',started_at:'2026-03-08T13:59:00Z'}], next_cursor:null});
        });
      }
    });
  });
  const pages = () => page.evaluate(() => window.pages);
  const scroll = gap => page.locator('main').evaluate((main, gap) => {
    main.scrollTop = gap;
    return main.scrollTop;
  },gap);
  for (const width of [1024,390]) {
    await page.setViewportSize({width,height:330});
    await page.goto(web);
    await page.waitForSelector('article');
    assert.equal(await page.locator('#more').count(),0);
    assert.ok(await page.locator('main').evaluate(m => m.scrollHeight-m.clientHeight-m.scrollTop < 2));
    assert.deepEqual(await page.locator('article p').allTextContents(),Array.from({length:10},(_,i) => `记录 ${9-i}`));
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
  console.log('OK: oldest-first DOM, initial end, near-top prefetch, no duplicate reads, retry same cursor, resize and date scope');
}

async function checkReadingPosition(page) {
  await page.setViewportSize({width:390,height:730});
  await page.addInitScript(() => {
    const interval = window.setInterval.bind(window);
    window.setInterval = (cb,ms,...args) => {
      if (ms === 60000) window.probe = cb;
      return interval(cb,ms,...args);
    };
    const row = i => ({id:String(i),type:'custom',content:`编号 ${i}\n第二行\n第三行`,
      started_at:new Date(Date.parse('2026-04-12T16:01:30Z') - 3000*i).toISOString(),ended_at:null});
    const batch = (i,n) => Array.from({length:n},(_,j)=>row(i+j));
    window.requests = [];
    window.eupho = Object.assign(new EventTarget(), {
      ready() {},
      call(method,args) {
        if (method === 'histogram') throw new Error('unavailable');
        window.requests.push(args);
        if (args.cursor) return new Promise(resolve => {
          window.deliver = () => resolve({items:batch(24,45),next_cursor:null});
        });
        if (window.hold) return new Promise(resolve => { window.lateProbe = resolve; });
        if (window.deny) throw {code:'permission-denied'};
        return {items:batch(window.updated ? -1 : 0,25),next_cursor:'older'};
      }
    });
  });
  const settle = () => page.evaluate(() => new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve))));
  const atEnd = () => page.locator('main').evaluate(m => m.scrollHeight-m.clientHeight-m.scrollTop <= 2);
  const scroll = top => page.locator('main').evaluate((m,y) => { m.scrollTop = y; },top);
  await page.goto(web);
  await page.waitForSelector('article');
  await settle();
  assert.ok(await atEnd());
  assert.equal(await page.innerText('#position'),'00:01');
  await scroll(100);
  await page.waitForFunction(() => !!window.deliver);
  // Move again before the response arrives. The anchor must not be from request time.
  await scroll(285);
  const anchor = page.locator('article').nth(8);
  await anchor.locator('button').click();
  await settle();
  const y = await page.locator('article.open').evaluate(el => el.getBoundingClientRect().top);
  await page.evaluate(() => window.deliver());
  await page.getByText('已读到最早一条').waitFor();
  await settle();
  const after = await page.locator('article.open').evaluate(el => el.getBoundingClientRect().top);
  assert.ok(Math.abs(after-y)<1.5,`history insertion moved an open row: ${y} → ${after}`);
  assert.equal(await page.locator('article').count(),69);
  assert.equal(await page.locator('section').count(),2);
  assert.equal(await page.locator('h3').count(),4);
  assert.deepEqual(await page.locator('article p').evaluateAll(rows=>rows.map(r=>Number(r.textContent.split('\n')[0].slice(3)))),
    Array.from({length:69},(_,i)=>68-i));
  assert.equal(await page.locator('.run > .reply:first-child').count(),0);
  await scroll(0);
  await settle();
  assert.equal(await page.locator('#number').getAttribute('datetime'),'2026-04-12');
  await page.click('#return');
  await settle();
  assert.ok(await atEnd());
  assert.equal(await page.locator('#number').getAttribute('datetime'),'2026-04-13');
  assert.equal(await page.locator('article.open').count(),1);
  assert.equal(await page.evaluate(() => window.requests.length),2);
  await page.locator('#dial').press('Home');
  await settle();
  assert.equal(await page.innerText('#position'),'00:00');
  assert.ok(await page.evaluate(() => Math.abs(document.querySelector('section:last-child .passage').getBoundingClientRect().top -
    document.querySelector('main').getBoundingClientRect().top) < 1));
  const here = await page.locator('main').evaluate(m => m.scrollTop);
  await page.evaluate(async () => { window.updated = true; await window.probe(); });
  await page.getByText('有新记录').waitFor();
  assert.equal(await page.locator('main').evaluate(m => m.scrollTop),here);
  assert.equal(await page.locator('article').count(),69);
  await page.getByRole('button',{name:'查看最新'}).click();
  await settle();
  assert.ok(await atEnd());
  assert.match(await page.locator('article p').last().innerText(),/编号 -1/);
  await page.evaluate(() => { window.hold = true; window.probe(); });
  await page.evaluate(() => { window.hold = false; });
  await page.click('#today');
  await page.evaluate(() => window.lateProbe({items:[{id:'late',content:'old',type:'custom',started_at:new Date().toISOString(),ended_at:null}],next_cursor:null}));
  assert.equal(await page.isVisible('#return'),false);
  await page.evaluate(async () => { window.deny = true; await window.probe(); });
  assert.equal(await page.locator('article').count(),0);
  assert.equal(await page.innerText('#notice'),'');
  assert.match(await page.innerText('#status'),/读取权限/);
  await page.close();
  console.log('OK: ascending midnight seam, open-row anchor, timeline, return, non-interrupting updates, stale and denied probes');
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
        if (method === 'histogram') {
          const counts = Array(1440).fill(0);
          counts[1320] = args.types ? 101 : 1;
          return {counts,total:counts[1320]};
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
  await page.getByLabel('new_type',{exact:true}).waitFor();
  assert.deepEqual(await page.evaluate(() => window.catalogQueries),[{}, {cursor:'catalog-next'}]);
  assert.deepEqual(await page.locator('#choices input').evaluateAll(nodes => nodes.map(n => n.value)),
                   ['location','new_type','note','speech']);
  await page.getByLabel('speech',{exact:true}).check();
  await page.getByLabel('location',{exact:true}).check();
  await page.click('#apply-types');
  await page.getByText('第 100 条').waitFor();
  assert.equal(await page.locator('article').count(),100);
  assert.equal(await page.locator('#base').count(),0);
  await page.locator('main').evaluate(el => { el.scrollTop = 0; });
  await page.getByText('第 101 条').waitFor();
  assert.equal(await page.locator('article').count(),101);
  assert.equal(await page.locator('h3').count(),1);
  assert.match(await page.locator('#total').textContent(),/101 条/);
  assert.equal(await page.isVisible('#seek'),true);
  await page.locator('article button').first().click();
  assert.match(await page.innerText('.time'),/22:00:00/);
  const [,day,first,next] = await page.evaluate(() => window.queries);
  assert.ok(day.start && day.end);
  assert.deepEqual(first,{...day,types:['location','speech']});
  assert.deepEqual(next,{...first,cursor:'next'});
  await page.click('#categories');
  await page.getByRole('button',{name:'全选'}).click();
  assert.equal(await page.getByLabel('new_type',{exact:true}).isChecked(),true);
  await page.getByRole('button',{name:'清空'}).click();
  assert.equal(await page.locator('#choices :checked').count(),0);
  await page.getByLabel('note',{exact:true}).check();
  await page.click('#apply-types');
  assert.deepEqual(await page.evaluate(() => window.queries.at(-1)),{...day,types:['note']});
  await page.click('#clear-types');
  await page.getByText('第 0 条').waitFor();
  await page.evaluate(() => window.finishOld());
  assert.deepEqual(await page.evaluate(() => window.queries.at(-1)),day);
  assert.equal(await page.locator('article[data-kind=note]').count(),0);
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

async function checkOpenTypes(page) {
  await page.setViewportSize({width:320,height:640});
  const name = 'outside_' + 'z'.repeat(56);
  await page.addInitScript(type => {
    const row = (id,sec,kind = type) => ({id,type:kind,content:`原文 ${id}`,
      started_at:`2026-04-12T08:15:${sec}Z`,ended_at:null});
    window.eupho = Object.assign(new EventTarget(), {
      ready() {},
      call(method,args) {
        if (method === 'record_types') return {items:[type,'water_v7'],next_cursor:null};
        if (args.types) return {items:[row('a',58)],next_cursor:null};
        return args.cursor ? {items:[row('b',58),row('c',58,'water_v7'),row('d',55,'water_v7'),row('e',42,'water_v7')],next_cursor:null}
          : {items:[row('a',58)],next_cursor:'next'};
      }
    });
  }, name);
  await page.goto(web);
  await page.getByText('已读到最早一条').waitFor();
  assert.equal(await page.locator('article').count(),5);
  assert.equal(await page.locator('details').count(),1);
  assert.equal(await page.locator('.reply').count(),1);
  // A run indicates proximity, not priority. Compare it to a standalone record too.
  for (const width of [1280,390,320]) {
    await page.setViewportSize({width,height:640});
    const styles = await page.locator('.run article').evaluateAll(rows => rows.map(row =>
      ['p','.second'].map(selector => {
        const {fontWeight,fontSize,color} = getComputedStyle(row.querySelector(selector));
        return {fontWeight,fontSize,color};
      })));
    assert.equal(styles.length,3);
    assert.deepEqual(styles[1],styles[0],`first row emphasis at ${width}px`);
    assert.deepEqual(styles[2],styles[0],`following row emphasis at ${width}px`);
  }
  assert.equal(await page.locator('summary small').innerText(),'2 条');
  const mark = await page.locator('summary svg').first().evaluate(el => el.outerHTML);
  await page.locator('summary').press('Enter');
  assert.deepEqual(await page.locator('.member p').allInnerTexts(),['原文 b','原文 a']);
  assert.deepEqual(await page.locator('.member strong').allInnerTexts(),[name,name]);
  assert.ok(await page.locator('main').evaluate(el => el.scrollWidth === el.clientWidth));
  await page.click('#categories');
  assert.equal(await page.locator('#choices svg').first().evaluate(el => el.outerHTML), mark);
  await page.getByLabel(name,{exact:true}).check();
  await page.click('#apply-types');
  assert.equal(await page.innerText('#category-label'),name);
  assert.equal(await page.locator('article svg').evaluate(el => el.outerHTML), mark);
  await page.locator('article button').press('Space');
  assert.equal(await page.innerText('article strong'),name);
  await page.emulateMedia({reducedMotion:'reduce'});
  assert.equal(await page.locator('.detail').evaluate(el => getComputedStyle(el).animationName),'none');
  await page.evaluate(() => window.eupho.dispatchEvent(new Event('permissionchange')));
  assert.equal(await page.locator('#feed').textContent(),'');
  assert.equal(await page.locator('#number').getAttribute('datetime'),null);
  assert.equal(await page.locator('#dial').getAttribute('aria-valuetext'),null);
  assert.equal(await page.locator('#marks').getAttribute('d'),null);
  assert.equal(await page.isVisible('#calendar'),false);
  await page.close();
  console.log('OK: open-ended types, simultaneous records across pages, keyboard details, reduced motion and index reset');
}

async function checkReflow(page) {
  const settle = () => page.evaluate(() => new Promise(done =>
    requestAnimationFrame(() => requestAnimationFrame(() => requestAnimationFrame(() => done())))));
  await page.addInitScript(() => {
    const items = Array.from({length:80}, (_,i) => ({
      id:String(i), type:'window_test', started_at:new Date(Date.UTC(2026,0,1,4,-i)).toISOString(), ended_at:null,
      content:i === 0 ? '段落\n'.repeat(5)+'结尾' : i === 1 ? '一\n二\n三\n四\n五' : '雨'.repeat(215)
    }));
    window.eupho = Object.assign(new EventTarget(), {ready() {},call(method) {
      if (method !== 'histogram') return {items,next_cursor:null};
      const counts = Array(1440).fill(0);
      counts.fill(1,641,721);
      return {counts,total:80};
    }});
  });
  const resize = async width => {
    await page.setViewportSize({width,height:788});
    await settle();
  };
  // At 14px, 700px fits the desktop header but is below the reading width cap.
  await resize(700);
  await page.goto(web);
  await page.evaluate(() => document.documentElement.style.setProperty('--eupho-font-size-body','14px'));
  await settle();
  const body = page.locator('article .entry p');
  const clipped = i => body.nth(i).evaluate(el => el.classList.contains('clipped'));
  assert.equal(await clipped(-1),true);
  assert.equal(await clipped(-2),false);
  assert.equal(await clipped(0),true);
  assert.equal(await page.innerText('#midpoint'),'12');
  assert.equal((await page.getAttribute('#marks','d')).split('M').length-1,7);
  assert.equal(await page.getAttribute('#dial','max'),'1439');
  await page.locator('article button').last().press('Enter');
  await settle();
  assert.equal(await clipped(-1),false);
  await page.locator('article button').last().press('Enter');
  await settle();
  assert.equal(await clipped(-1),true);
  const main = page.locator('main');
  const tail = () => main.evaluate(m => m.scrollHeight-m.scrollTop-m.clientHeight <= 2);
  await main.evaluate(m => { m.scrollTop = m.scrollHeight; });
  await settle();
  const width = async () => (await body.first().boundingBox()).width;
  const before = await width();
  await resize(1326);
  const capped = await width();
  assert.ok(capped > before + 40);
  assert.ok(await tail());
  await resize(1024);
  assert.equal(await width(),capped);
  assert.ok(await tail());
  assert.equal(await clipped(0),false);
  const activeTime = () => page.locator('h3[aria-current=time]').evaluate(el => el.firstChild.data);
  assert.equal(await activeTime(),'12:00');
  const anchor = page.locator('article').nth(43);
  await anchor.evaluate(el => el.scrollIntoView({block:'start'}));
  await settle();
  const y = async () => (await anchor.boundingBox()).y;
  const original = await y();
  for (const w of [700,1326,700]) {
    await resize(w);
    assert.ok(Math.abs(await y()-original)<2, `row moved after resize to ${w}`);
    assert.equal(await activeTime(),'11:24');
    assert.equal(await page.innerText('#position'),await activeTime());
  }
  await resize(390);
  assert.equal(await page.isVisible('#midpoint'),false);
  assert.equal(await clipped(0),true);
  assert.ok(await page.isVisible('#refresh'));
  await page.close();
  console.log('OK: five-line disclosure, dense minute scale, desktop sidebar reflow and tail anchoring');
}

// Pause the real animation at its first frame so assertions don't race the clock.
async function trackSlides(page) {
  await page.locator('main').evaluate(main => {
    const animate = main.animate.bind(main);
    window.slides = [];
    main.animate = (...args) => {
      const animation = animate(...args);
      animation.pause();
      window.slides.push(animation);
      return animation;
    };
  });
  return () => page.evaluate(() => window.slides.map(animation => {
    const [start] = animation.effect.getKeyframes();
    return Math.sign(new DOMMatrix(start.transform).m42);
  }));
}

async function checkJumpMotion(page) {
  await page.setViewportSize({width:390,height:760});
  await page.goto(preview);
  await page.waitForFunction(() => document.getElementById('position').textContent === '14:32');
  const slides = await trackSlides(page);
  const main = page.locator('main');
  const dial = page.locator('#dial');
  const top = () => main.evaluate(m => m.scrollTop);
  const end = await top();
  const header = await page.locator('.almanac').boundingBox();
  await dial.press('Home');
  assert.deepEqual(await slides(),[-1]);
  const early = await top();
  assert.ok(early < end);
  assert.deepEqual(await page.locator('.almanac').boundingBox(),header);
  assert.equal(await main.evaluate(m => m.parentElement.getBoundingClientRect().top > m.getBoundingClientRect().top),true);
  await dial.press('ArrowRight');
  assert.deepEqual(await slides(),[-1,1]);
  assert.equal(await main.evaluate(m => m.getAnimations().length),1);
  await main.dispatchEvent('wheel',{deltaY:10});
  assert.equal(await main.evaluate(m => m.getAnimations().length),0);
  await dial.press('Home');
  await page.click('#return');
  assert.deepEqual(await slides(),[-1,1,-1,1]);
  assert.equal(await top(),end);
  await main.evaluate(m => m.getAnimations()[0].finish());
  assert.equal(await top(),end);
  await dial.press('Home');
  await page.emulateMedia({reducedMotion:'reduce'});
  await page.waitForFunction(() => !document.querySelector('main').getAnimations().length);
  await page.click('#return');
  assert.equal(await top(),end);
  await dial.press('Home');
  assert.equal(await top(),early);
  assert.deepEqual(await slides(),[-1,1,-1,1,-1]);
  await page.close();
  console.log('OK: local jumps, latest, direction, interruption, stable scroll offset and reduced motion');
}

async function checkDayNavigation(page) {
  await page.setViewportSize({width:1188,height:788});
  await page.addInitScript(() => {
    const midnight = new Date().setHours(0,0,0,0);
    const iso = i => new Date(midnight+i*60000).toISOString();
    const rows = Array.from({length:960},(_,i) => ({
      id:String(i),type:'unknown',content:`行 ${i}`,started_at:iso(360+i),ended_at:null
    }));
    window.calls = [];
    window.eupho = Object.assign(new EventTarget(), {ready(){},call(method,args) {
      window.calls.push({method,...args});
      if (method === 'histogram') {
        const counts = Array(1440).fill(0);
        counts.fill(1,360,1320);
        if (window.delayStats) return new Promise(resolve => {
          window.finishStats = () => resolve({counts,total:960});
        });
        if (window.failStats) return {counts:[1],total:1};
        return {counts,total:960};
      }
      if (method !== 'browse') throw new Error('unexpected method');
      const forward = args.side === 'after';
      const list = !args.pivot ? rows.slice().reverse() : forward
        ? rows.filter(r => r.started_at >= args.pivot) : rows.filter(r => r.started_at < args.pivot).reverse();
      const start = Number(args.cursor || 0), end = start+24;
      const result = {items:list.slice(start,end),next_cursor:end<list.length ? String(end) : null};
      if (forward && args.cursor && window.failNext) {
        window.failNext = false;
        throw new Error('offline');
      }
      if (forward && window.holdJump) return new Promise(resolve => {
        window.finishJump = () => resolve(result);
      });
      if (forward && window.denyJump) throw {code:'permission-denied'};
      return result;
    }});
  });
  const settle = () => page.evaluate(() => new Promise(done => requestAnimationFrame(() => requestAnimationFrame(done))));
  const calls = () => page.evaluate(() => window.calls);
  const point = async hour => {
    const box = await page.locator('#scale').boundingBox();
    return [box.x+box.width*(.025+.95*hour/24),box.y+box.height/2];
  };
  const scroll = end => page.locator('main').evaluate((m,end) => {m.scrollTop=end ? m.scrollHeight : 0;},end);
  const position = () => page.locator('#position').textContent();
  await page.goto(web);
  await settle();
  assert.equal(await position(),'21:59');
  const slides = await trackSlides(page);
  assert.equal(await page.innerText('#total'),'当日 960 条');
  const marks = await page.getAttribute('#marks','d');
  assert.equal(marks.split('M').length-1,64);
  assert.equal(await page.locator('article').count(),24);
  assert.equal((await calls()).length,2);
  await page.mouse.move(...await point(20));
  await page.mouse.down();
  await page.mouse.move(...await point(8.5),{steps:10});
  assert.match(await position(),/^08:3[0-1]$/);
  assert.equal((await calls()).length,2);
  assert.equal(await page.locator('article p').last().innerText(),'行 959');
  await page.mouse.up();
  await settle();
  assert.deepEqual(await slides(),[-1]);
  const [,stats,before,after] = await calls();
  assert.equal(stats.method,'histogram');
  assert.equal((await calls()).length,4);
  assert.deepEqual(before,{method:'browse',side:'before',pivot:after.pivot});
  assert.equal(after.side,'after');
  const index = (Date.parse(after.pivot)-Date.parse(stats.start))/60000-360;
  assert.ok(Math.abs(index-150)<=1);
  const rowNumbers = () => page.locator('article p').evaluateAll(list=>list.map(p=>Number(p.textContent.slice(2))));
  assert.deepEqual(await rowNumbers(), Array.from({length:48},(_,i)=>index-24+i));
  const offset = () => page.evaluate(() => document.querySelector('h3[aria-current]').parentNode.getBoundingClientRect().top - document.querySelector('main').getBoundingClientRect().top);
  assert.ok(Math.abs(await offset()) < 2);
  assert.equal(await page.isVisible('#return'),true);
  await scroll(false);
  await page.waitForFunction(() => document.querySelectorAll('article').length===72);
  await settle();
  assert.deepEqual((await calls()).at(-1),{...before,cursor:'24'});
  await page.evaluate(() => {window.failNext = true;});
  await scroll(true);
  await page.waitForSelector('#retry-newer');
  const anchor = page.locator('article').nth(70);
  const y = (await anchor.boundingBox()).y;
  await page.click('#retry-newer');
  await settle();
  assert.ok(Math.abs((await anchor.boundingBox()).y-y) < 2);
  assert.deepEqual((await calls()).slice(-2),[1,2].map(()=>({...after,cursor:'24'})));
  assert.deepEqual(await rowNumbers(),Array.from({length:96},(_,i)=>index-48+i));
  assert.equal(await page.getAttribute('#marks','d'),marks);
  await page.click('#return');
  await settle();
  assert.equal(await position(),'21:59');
  assert.equal(await page.locator('article p').last().innerText(),'行 959');
  assert.deepEqual(await slides(),[-1,1]);
  await page.locator('#dial').press('Home');
  await settle();
  assert.equal(await position(),'06:00');
  assert.ok(await page.evaluate(() => document.activeElement.id==='dial'));
  await page.click('#today');
  await page.evaluate(() => {window.holdJump = true;});
  await page.mouse.click(...await point(9));
  await page.waitForFunction(() => !!window.finishJump);
  await page.evaluate(() => {window.holdJump = false;});
  await page.mouse.click(...await point(12));
  await page.evaluate(() => window.finishJump());
  await settle();
  assert.match(await position(),/^(11:59|12:0[01])$/);
  assert.deepEqual(await slides(),[-1,1,-1,-1]);
  assert.equal((await calls()).at(-1).start,stats.start);
  assert.equal((await calls()).at(-1).end,stats.end);
  await page.evaluate(() => {window.failStats = true;});
  await page.click('#refresh');
  await page.getByText('分布暂不可用').waitFor();
  assert.equal(await page.getAttribute('#marks','d'),null);
  await page.mouse.click(...await point(10));
  await settle();
  assert.match(await position(),/^(09:59|10:0[01])$/);
  await page.evaluate(() => {window.delayStats = true;});
  await page.click('#refresh');
  await page.waitForFunction(() => !!window.finishStats);
  assert.equal(await position(),'21:59');
  await page.evaluate(() => {window.denyJump = true;});
  await page.mouse.click(...await point(8));
  await page.getByText('无法访问记录，请检查登录状态与读取权限').waitFor();
  await page.evaluate(() => window.finishStats());
  assert.equal(await page.locator('article').count(),0);
  assert.equal(await page.isVisible('#seek'),false);
  assert.equal(await page.getAttribute('#marks','d'),null);
  await page.close();
  console.log('OK: complete distribution, drag without reads, disjoint arms, retry anchor, return, stale and revoked jumps');
}

async function checkTouchNavigation(page) {
  await page.setViewportSize({width:390,height:844});
  await page.addInitScript(() => {
    const rows = Array.from({length:12},(_,i) => ({id:String(i),type:'new_type',content:`记录 ${i}`,
      started_at:`2026-11-01T${i < 2 ? '05' : '06'}:30:00Z`,ended_at:null}));
    const tail = {id:'last',type:'new_type',content:'睡前',started_at:'2026-11-02T03:10:00Z',ended_at:null};
    window.calls = [];
    window.eupho = Object.assign(new EventTarget(),{ready(){},call(method,args) {
      window.calls.push({method,...args});
      if (!args.start) return {items:[tail],next_cursor:'hold'};
      if (method === 'histogram') {
        const counts = Array((Date.parse(args.end)-Date.parse(args.start))/60000).fill(0);
        if (counts.length === 1500) {
          counts[90]=2; counts[150]=10; counts[1450]=1;
          return {counts,total:13};
        }
        return {counts,total:0};
      }
      if (!args.side) return new Promise(resolve => {
        window.deliver = () => resolve({items:[tail],next_cursor:'hold'});
      });
      if (args.side==='before') return {items:rows.slice(0,2).reverse(),next_cursor:null};
      return args.cursor ? {items:[...rows.slice(6),tail],next_cursor:null} : {items:rows.slice(2,6),next_cursor:'next'};
    }});
  });
  await page.goto(web);
  await page.fill('#date','2026-11-01');
  await page.waitForFunction(() => document.getElementById('total').textContent === '当日 13 条');
  assert.equal(await page.locator('article').count(),0);
  assert.equal(await page.getAttribute('#dial','max'),'1499');
  await page.evaluate(() => window.deliver());
  await page.waitForSelector('article');
  const client = await page.context().newCDPSession(page);
  const box = await page.locator('#scale').boundingBox();
  const drag = (type,i) => client.send('Input.dispatchTouchEvent',{type,touchPoints:i == null ? [] : [
    {x:box.x+box.width*(.025+.95*i/1500),y:box.y+box.height/2}
  ]});
  await drag('touchStart',1300);
  await drag('touchMove',750);
  await drag('touchMove',148);
  await page.waitForFunction(() => +document.getElementById('dial').value < 155);
  assert.ok(await page.isVisible('#position'));
  assert.equal(await page.evaluate(() => window.calls.some(a=>a.side)),false);
  await drag('touchEnd');
  await page.waitForFunction(() => document.querySelectorAll('.member').length===12);
  const calls = await page.evaluate(() => window.calls.filter(a=>a.side));
  assert.equal(calls.length,3);
  assert.ok(calls.every(a => a.pivot === '2026-11-01T06:30:00.000Z'));
  assert.deepEqual(await page.locator('summary small').allTextContents(),['2 条','10 条']);
  assert.deepEqual(await page.locator('.member p').allTextContents(),Array.from({length:12},(_,i)=>`记录 ${i}`));
  await page.locator('#dial').press('ArrowLeft');
  assert.equal(await page.locator('#dial').inputValue(),'90');
  await page.fill('#date','2026-03-08');
  await page.waitForFunction(() => document.getElementById('dial').max==='1379');
  assert.equal(await page.getAttribute('#marks','d'),'');
  await page.close();
  console.log('OK: distribution before text, touch drag, 25/23-hour days, repeated minute and forward bundle across pages');
}

async function checkMath(page) {
  await page.goto(preview);
  const example = page.locator('[data-kind=ai_message]').first();
  await example.waitFor();
  assert.match(await example.innerText(),/圆的面积是 \[公式\]/);
  assert.equal(await page.locator('.katex').count(),0);
  await example.locator('button[aria-expanded]').click();
  assert.equal(await example.locator('.formula math').count(),8);
  assert.equal(await example.locator('.display math').count(),2);
  await example.getByText('查看原文').click();
  assert.ok((await example.locator('.original').textContent()).includes('\\int_0^r'));
  assert.equal(await page.locator('.katex').count(),0);

  const body = [String.raw`行内 $x_1^2$ 与 \(\sqrt{a*b}\)，价格 $5 和 $12，转义 \$x\$。`,
    '代码 `$x$`', '```tex\n$$y$$\n```',
    String.raw`\[\frac{1}{2}\]`,
    String.raw`$$
\begin{aligned}
f(x)&=x^2\\
-g(x)&=2x
\end{aligned}
$$`,
    `$$${'x+'.repeat(60)}1$$`,
    String.raw`错误 $\notACommand{x}$ 和 $\href{https://example.invalid/}{链接}$，仍有 $y^3$。`,
  ].join('\n\n');
  await page.addInitScript(body => {
    const prefix = '助手（1/1）：';
    const row = {id:'1',type:'ai_message',started_at:'2026-01-01T04:00:00Z',ended_at:null,
      content:prefix+body,message:{role:'assistant',prefix}};
    window.eupho = Object.assign(new EventTarget(), {ready(){},call(method) {
      if (method === 'browse') return {items:[row],next_cursor:null};
      throw new Error('No histogram in this fixture');
    }});
  },body);
  await page.setViewportSize({width:320,height:640});
  await page.goto(web);
  await page.locator('article button[aria-expanded]').click();
  const md = page.locator('.markdown');
  await md.waitFor();
  await page.evaluate(() => document.fonts.ready);
  assert.ok(await page.evaluate(() => [...document.fonts].some(f => f.family.includes('KaTeX') && f.status === 'loaded')));
  assert.equal(await md.locator('math').count(),6);
  assert.equal(await md.locator('.display').count(),3);
  assert.equal(await md.locator('mfrac').count(),1);
  assert.equal(await md.locator('msqrt').count(),1);
  assert.equal(await md.locator('mtable').count(),1);
  assert.equal(await md.locator('a,img').count(),0);
  assert.deepEqual(await md.locator('code').allTextContents(),['$x$','$$y$$\n']);
  const text = await md.innerText();
  for (const literal of ['$5 和 $12','转义 $x$',String.raw`$\notACommand{x}$`,String.raw`$\href{https://example.invalid/}{链接}$`]) {
    assert.ok(text.includes(literal),literal);
  }
  assert.ok(await md.locator('.display').last().evaluate(el => el.scrollWidth > el.clientWidth));
  assert.ok(await page.locator('main').evaluate(el => el.scrollWidth <= el.clientWidth));
  await md.locator('.formula').first().click();
  await page.getByText('查看原文').click();
  assert.equal(await page.locator('.original').textContent(),'助手（1/1）：'+body);
  await page.close();
  console.log('OK: offline TeX, inline and display math, aligned equations, code, prices, unsupported commands, original text');
}

async function checkMessages(page) {
  await page.setViewportSize({width:320,height:640});
  await page.goto(preview);
  const messages = page.locator('article[data-kind=ai_message]');
  const assistant = messages.last(), user = messages.nth(1);
  await assistant.waitFor();
  assert.equal(await page.locator('.markdown').count(),0);
  assert.match(await assistant.innerText(),/助手：河岸散步路线/);
  assert.doesNotMatch(await assistant.innerText(),/##|\*\*/);
  await assistant.locator('button[aria-expanded]').click();
  assert.equal(await assistant.locator('[role=heading]').innerText(),'河岸散步路线');
  assert.equal(await assistant.locator('tbody tr').count(),2);
  assert.equal(await assistant.locator('ol li').count(),2);
  assert.equal(await assistant.locator('code').innerText(),'1/500 s');
  assert.match(await assistant.locator('blockquote').innerText(),/日落/);
  await assistant.getByText('查看原文').click();
  assert.match(await assistant.locator('.original').textContent(),/^助手（1\/1）：## 河岸散步路线/);
  await assistant.getByText('查看 Markdown').click();
  assert.equal(await assistant.locator('.markdown').count(),1);
  await user.locator('button[aria-expanded]').click();
  assert.match(await user.locator('.original').innerText(),/\*\*倒影\*\*/);
  await user.getByText('查看 Markdown').click();
  assert.equal(await user.locator('.markdown strong').count(),2);
  await assistant.locator('button[aria-expanded]').click();
  assert.equal(await assistant.locator('.message').count(),0);

  // Exercise grouped messages in the actual ZIP entry, not just the inline demo.
  await page.addInitScript(() => {
    const prefix = '助手（1/1）：';
    const raw = '## 标题\n\n~~删除~~ *强调*\n\n[参考](https://example.invalid/) ![示图](https://example.invalid/image)\n\n' +
      '<img src="https://example.invalid/file">\n\n```txt\n' + 'x'.repeat(200) + '\n```\n\n|列|值|\n|-|-|\n|长文本|' + 'z'.repeat(200) + '|';
    const row = {type:'ai_message',started_at:'2026-01-01T02:00:00Z',ended_at:null,
      message:{role:'assistant',prefix}};
    const items = [{...row,id:'3',content:prefix + raw}, {...row,id:'2',content:prefix + '**另一条**'},
      {...row,id:'1',started_at:'2026-01-01T01:00:00Z',message:undefined,content:'助手（1/2）：## 未完'}];
    window.eupho = Object.assign(new EventTarget(), {ready(){},call(method) {
      if (method === 'browse') return {items,next_cursor:null};
      throw new Error('No histogram in this fixture');
    }});
  });
  await page.goto(web);
  const summary = page.locator('summary');
  await summary.waitFor();
  assert.equal(await page.locator('.markdown').count(),0);
  const fragment = messages.first();
  await fragment.locator('button[aria-expanded]').click();
  assert.match(await fragment.innerText(),/## 未完/);
  assert.equal(await fragment.locator('.message').count(),0);
  await summary.click();
  await assistant.locator('.markdown').waitFor();
  assert.equal(await page.locator('.member .markdown').count(),2);
  assert.equal(await page.locator('article :is(a,img,iframe,script)').count(),0);
  assert.match(await assistant.innerText(),/参考.*\[图片：示图\]/);
  assert.match(await assistant.innerText(),/<img src=/);
  assert.equal(await assistant.locator('s').innerText(),'删除');
  assert.equal(await assistant.locator('em').innerText(),'强调');
  assert.equal(await assistant.locator('pre code').textContent(),'x'.repeat(200)+'\n');
  assert.ok(await assistant.locator('pre,table').evaluateAll(els => els.length === 2 &&
    els.every(el => el.scrollWidth > el.clientWidth && getComputedStyle(el).overflowX === 'auto')));
  assert.ok(await page.locator('main').evaluate(el => el.scrollWidth <= el.clientWidth));
  await assistant.getByText('查看原文').click();
  assert.equal(await page.locator('.member .markdown').count(),1);
  await summary.click();
  await page.waitForFunction(() => !document.querySelector('.message'));
  await summary.click();
  await assistant.locator('.original').waitFor();
  await page.evaluate(() => window.eupho.dispatchEvent(new Event('permissionchange')));
  assert.equal(await page.locator('#feed').textContent(),'');
  await page.close();
  console.log('OK: ACF summaries, roles, Markdown, original text, inert media, narrow tables, bundles and revocation');
}

async function run(browser) {
  const errors = [];
  async function open(timezoneId = 'Asia/Shanghai',hasTouch = false) {
    const p = await browser.newPage({timezoneId,hasTouch});
    p.setDefaultTimeout(3000);
    p.on('pageerror', e => errors.push(e.message));
    p.on('request', r => {if (/^https?:/.test(r.url())) errors.push(r.url());});
    return p;
  }
  await checkMath(await open());
  await checkMessages(await open());
  await checkJumpMotion(await open());
  await checkDayNavigation(await open());
  await checkTouchNavigation(await open('America/New_York',true));
  await checkScrolling(await open());
  await checkReadingPosition(await open());
  await checkFilters(await open());
  await checkOpenTypes(await open());
  await checkReflow(await open());
  const page = await open();
  for (const [width, height] of [[1280,870],[390,844],[320,640]]) {
    await page.setViewportSize({width,height});
    await page.goto(preview);
    const count = () => page.locator('article').count();
    await page.waitForSelector('article');
    if (width > 720) await page.getByText('已读到最早一条').waitFor();
    const expand = page.getByRole('button',{name:'展开全文'}).first();
    await expand.waitFor();
    assert.equal(await page.locator('section').count(),4);
    assert.equal(await page.innerText('#weekday').then(text => text.startsWith('今天')),true);
    assert.equal(await page.locator('#dial').getAttribute('max'),'1439');
    await page.locator('main').evaluate(main => { main.scrollTop = 0; });
    const layout = await page.evaluate(() => {
      const rect = sel => document.querySelector(sel).getBoundingClientRect();
      return {
        type:rect('article button'), text:rect('article p'), stamp:rect('h3'), second:rect('.second'),
        landscape:rect('#shore'), calendar:rect('#calendar'), dial:rect('#seek'), feed:rect('main'),
        row:rect('[data-kind=location]'), long:rect('section:last-child [data-kind=note] p').height,
        line:parseFloat(getComputedStyle(document.querySelector('section:last-child [data-kind=note] p')).lineHeight),
      };
    });
    assert.ok(layout.long > layout.line * 2 && layout.long <= layout.line * 5 + 1);
    assert.ok(layout.type.right <= layout.text.left);
    assert.ok(layout.row.height <= 50, `row too tall: ${layout.row.height}`);
    assert.ok(layout.landscape.bottom <= layout.feed.top);
    if (width > 720) {
      assert.ok(layout.calendar.right < layout.landscape.left && layout.landscape.right < layout.dial.left);
      assert.ok(layout.landscape.width > 0 && layout.landscape.height > 0 && layout.landscape.height < height * .16);
      assert.ok(Math.abs(layout.feed.left + layout.feed.right - width) < 1);
      assert.ok(layout.text.width > 700 && layout.text.width < 800);
      assert.ok(layout.stamp.left <= layout.second.left && layout.second.right <= layout.type.left);
      assert.ok(Math.abs(layout.second.top - layout.type.top) < 1);
      assert.equal(await page.innerText('.second'),':00');
      assert.ok(layout.stamp.bottom <= layout.type.top);
    } else {
      assert.ok(layout.calendar.bottom <= layout.dial.top);
      assert.ok(layout.stamp.bottom <= layout.type.top);
      if (width >= 352) {
        assert.ok(layout.second.width > 0 && layout.second.right <= layout.type.left);
        assert.ok(layout.text.width > width * .75);
      } else {
        assert.equal(layout.second.width,0);
        assert.ok(layout.text.width > width * .8);
      }
    }
    if (process.env.CAPTURE && width !== 320) {
      await page.screenshot({path:`dist/reader-${width}.png`});
    }
    await page.locator('[data-kind=note] p').last().click();
    const full = await page.locator('[data-kind=note] p').last().evaluate(el => el.getBoundingClientRect().height);
    assert.ok(Math.abs(layout.long - Math.min(full, layout.line * 5)) < 2);
    assert.ok(await page.isVisible('article.open .detail'));
    await page.getByRole('button',{name:'收起'}).click();
    await page.locator('main').evaluate(main => { main.scrollTop = main.scrollHeight; });
    await page.getByText('已读到最早一条').waitFor();
    assert.equal(await count(), 15);
    assert.equal(await page.locator('h2').count(), 4);
    assert.equal(await page.locator('section').count(), 4);
    await page.waitForFunction(() => document.querySelector('#position').textContent === '14:32');
    const pinned = await page.locator('#calendar').boundingBox();
    await page.locator('#dial').press('ArrowLeft');
    await page.waitForFunction(() => document.querySelector('#position').textContent === '13:46');
    assert.deepEqual(await page.locator('#calendar').boundingBox(), pinned);
    assert.ok(await page.evaluate(() => {
      const part = document.querySelectorAll('section:last-child .passage')[6].getBoundingClientRect();
      const box = document.querySelector('main').getBoundingClientRect();
      return part.top >= box.top-1 && part.top < box.bottom;
    }));
    await page.click('#today');
    assert.ok(await page.locator('main').evaluate(el => el.scrollHeight-el.clientHeight-el.scrollTop <= 2));
    assert.equal(await count(), 8);
    assert.equal(await page.locator('#base').count(),0);
    await page.click('#categories');
    const toggle = page.locator('#toggle-types');
    assert.equal(await toggle.innerText(),'全选');
    await toggle.click();
    assert.equal(await toggle.innerText(),'清空');
    assert.equal(await page.locator('#choices :checked').count(),6);
    assert.ok(await page.locator('dialog,button,input,label,section,h2,article').evaluateAll(els =>
      els.every(el => getComputedStyle(el).borderRadius === '0px')));
    assert.ok(await page.locator('#choices label').evaluateAll(labels => labels.every(label => {
      const style = getComputedStyle(label);
      return style.backgroundColor === 'rgba(0, 0, 0, 0)' && style.borderRadius === '0px';
    })));
    await page.getByLabel('location',{exact:true}).uncheck();
    assert.equal(await toggle.innerText(),'全选');
    await page.getByLabel('location',{exact:true}).check();
    assert.equal(await toggle.innerText(),'清空');
    await page.click('#apply-types');
    assert.equal(await count(), 9);
    await page.click('#categories');
    await toggle.click();
    assert.equal(await toggle.innerText(),'全选');
    await page.getByRole('button',{name:'恢复默认'}).click();
    assert.equal(await count(), 8);
    await page.fill('#date','2000-01-01');
    assert.equal(await page.innerText('#picked'), '2000年1月1日');
    assert.equal(await page.innerText('#status'), '这一天没有记录');
    await page.click('#all');
    await page.click('#refresh');
    assert.equal(await count(),15);
    await page.click('#categories');
    await page.getByLabel('speech',{exact:true}).check();
    await page.getByLabel('location',{exact:true}).check();
    await page.click('#apply-types');
    assert.equal(await count(),7);
    assert.equal(await page.locator('article:not([data-kind=speech]):not([data-kind=location])').count(),0);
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
    await page.getByLabel('base',{exact:true}).check();
    await page.click('#apply-types');
    assert.equal(await count(),1);
    assert.equal(await page.locator('article[data-kind=base]').count(),1);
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
from modules.records.records import browse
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
  assert.equal(await p.locator('.entry p').last().innerText(), '<img src=x>真实文本');
  assert.equal(await p.locator('article img').count(), 0);
  await p.fill('#date','2026-03-08');
  await p.getByText('下一条').waitFor();
  assert.equal(await p.locator('article').count(),2);
  assert.equal(await p.locator('h2').count(),1);
  await p.locator('article button').first().click();
  assert.match(await p.innerText('article.open time'),/3月9日 00:20/);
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
  await p.getByLabel('base',{exact:true}).check();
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
