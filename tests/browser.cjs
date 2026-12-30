const assert = require('node:assert/strict');
const { pathToFileURL } = require('node:url');
const path = require('node:path');
const { chromium } = require('playwright-core');
const url = (relative) => pathToFileURL(path.resolve(__dirname, '..', relative)).href;
const preview = url('dist/Eupho-Processing.html');
const entry = url('modules/processing/web/index.html');

async function exercise(page) {
  const errors = [];
  page.on('pageerror', (e) => errors.push(e.message));
  page.on('request', (r) => {
    if (!r.url().startsWith('file:')) errors.push('external request');
  });
  page.setDefaultTimeout(4000);
  const rows = page.locator('.row');
  const text = (selector) => page.locator(selector).textContent();
  const click = (label) => page.getByRole('button', { name: label, exact: true }).click();
  const fits = async () =>
    assert.equal(
      await page.evaluate(() =>
        ['html', 'dialog[open]', '#panel'].every((selector) => {
          const e = document.querySelector(selector);
          return !e || e.scrollWidth <= e.clientWidth + 1;
        }),
      ),
      true,
      'horizontal overflow',
    );
  await page.goto(entry);
  assert.match(await text('#message'), /客户端/);
  assert.equal(await rows.count(), 0);
  await page.goto(preview);
  assert.equal(await rows.count(), 10);
  await click('加载更多');
  assert.equal(await rows.count(), 16);
  assert.equal(await page.locator('#more').isVisible(), false);
  await click('已完成');
  assert.match(await text('#feed'), /未生成记录/);
  await click('异常');
  assert.equal(await rows.count(), 4);
  await page.selectOption('#processor', 'demo.speech.main');
  assert.equal(await rows.count(), 3);
  await page.locator('.partial').click();
  assert.match(await text('#panel'), /01:30 – 02:00/);
  await click('查看原件信息');
  assert.equal(await page.locator('.bar rect').count(), 2);
  assert.ok((await page.locator('.bar').boundingBox()).width > 200);
  await click('同一原件的处理历史');
  assert.equal(await rows.count(), 2);
  assert.equal(await page.inputValue('#sort'), 'created_at');
  await click('返回任务列表');
  assert.equal(await rows.count(), 3);
  assert.equal(await page.inputValue('#sort'), 'updated_at');
  await click('处理器');
  assert.equal(await page.locator('.box').count(), 4);
  await page.getByText('查看任务').last().click();
  assert.equal(await rows.count(), 0);
  assert.match(await text('#message'), /没有符合/);
  await page.selectOption('#processor', '');
  await page.selectOption('#sort', 'created_at');
  assert.equal(await rows.count(), 10);
  assert.match(await rows.first().textContent(), /等待中/);
  for (const width of [1180, 600, 390, 320]) {
    await page.setViewportSize({ width, height: 780 });
    await page.evaluate(
      (size) => {
        document.documentElement.style.setProperty('--eupho-font-size-body', size + 'px');
        document.documentElement.style.colorScheme = 'dark';
        window.eupho.dispatchEvent(new Event('themechange'));
      },
      width === 320 ? 26 : 16,
    );
    await fits();
    await page.locator('.partial').click();
    await click('查看原件信息');
    await fits();
    await page.keyboard.press('Escape');
    await click('处理器');
    await fits();
    await click('关闭');
  }
  await page.setViewportSize({ width: 1000, height: 720 });
  await page.goto(preview);
  await page.evaluate(() => {
    const api = window.eupho,
      base = api.call;
    window.seen = [];
    api.call = async (method, args) => {
      window.seen.push(method);
      if (method === 'source') throw { code: 'permission-denied' };
      if (method === 'tasks' && args.status?.includes('queued'))
        return new Promise((resolve) => {
          window.late = () => resolve(base(method, args));
        });
      return base(method, args);
    };
  });
  await click('等待中');
  await click('异常');
  await page.evaluate(() => window.late());
  assert.equal(await rows.count(), 4);
  await page.locator('.partial').click();
  assert.deepEqual(await page.evaluate(() => window.seen), ['tasks', 'tasks', 'detail']);
  await click('查看原件信息');
  assert.match(await text('#panel'), /未获原件元数据权限/);
  assert.match(await text('#panel'), /处理缺口/);
  await page.evaluate(() => window.eupho.dispatchEvent(new Event('backrequest', { cancelable: true })));
  assert.equal(await page.locator('dialog').isVisible(), false);
  await click('等待中');
  await page.evaluate(() => {
    window.eupho.dispatchEvent(new Event('permissionchange'));
    window.late();
  });
  assert.equal(await rows.count(), 0);
  assert.equal(await text('#panel'), '');
  assert.equal(await page.locator('option').count(), 3);
  assert.match(await text('#message'), /权限已变化/);
  await click('刷新任务');
  assert.equal(await rows.count(), 10);
  await page.locator('.partial').click();
  await page.evaluate(() => window.eupho.dispatchEvent(new Event('beforeclose')));
  assert.equal(await text('#feed'), '');
  assert.equal(await text('#panel'), '');
  assert.deepEqual(errors, []);
  console.log(
    'PASS: offline preview, filters, history, 4 widths, theme, gaps, independent permission, stale calls, clear',
  );
}

async function bridgeTest(page) {
  await page.addInitScript(() => {
    const api = new EventTarget();
    window.eupho = api;
    let ready = false;
    api.ready = () => {
      ready = true;
    };
    window.log = [];
    const row = {
      id: 'task',
      raw_data_id: 'raw',
      processor: 'offline.example.module',
      processor_version: '1.0.0',
      status: 'running',
      attempts: 1,
      created_at: '2026-01-01T23:59:59Z',
      updated_at: '2026-01-02T00:00:00Z',
    };
    window.setInterval = (fn, ms) => {
      if (ms === 20000) window.tick = fn;
    };
    api.call = async (method, args) => {
      window.log.push([ready, method, args]);
      if (method === 'processors') return { items: [], next_cursor: null };
      if (method === 'detail')
        return new Promise((resolve) => {
          window.deliver = () => resolve(row);
        });
      if (method !== 'tasks') throw Error('unexpected method');
      if (window.deny) throw { code: 'permission-denied' };
      if (!args.cursor) return { items: [row], next_cursor: 'opaque' };
      if (!window.failed) {
        window.failed = true;
        throw { code: 'interrupted' };
      }
      return {
        items: [
          row,
          { ...row, id: 'next', status: 'rejected', rejection: { message: '<b>合成文本</b>' } },
        ],
        next_cursor: null,
      };
    };
  });
  await page.goto(entry);
  const calls = () => page.evaluate(() => window.log);
  assert.ok((await calls()).every(([ready]) => ready));
  assert.equal((await calls()).length, 2);
  await page.evaluate(() => window.tick());
  assert.equal((await calls()).length, 3);
  await page.click('#more');
  assert.match(await page.textContent('#message'), /失败/);
  await page.click('#more');
  assert.deepEqual((await calls()).at(-1), (await calls()).at(-2));
  assert.equal(await page.locator('.row').count(), 2);
  assert.match(await page.textContent('#feed'), /<b>合成文本<\/b>/);
  assert.equal(await page.locator('#feed b').count(), 0);
  await page.evaluate(() => window.tick());
  assert.equal((await calls()).length, 5);
  await page.locator('.row').first().click();
  await page.evaluate(() => {
    window.eupho.dispatchEvent(new Event('permissionchange'));
    window.deliver();
  });
  assert.equal(await page.textContent('#panel'), '');
  await page.evaluate(() => {
    window.deny = true;
  });
  await page.click('#refresh');
  assert.match(await page.textContent('#message'), /授权/);
  assert.equal(await page.textContent('#feed'), '');
  console.log(
    'PASS: real entry, bridge readiness, safe polling, opaque cursor recovery, deduplication, text rendering and revocation',
  );
}
(async () => {
  const browser = await chromium.launch({ executablePath: process.env.CHROMIUM });
  try {
    await exercise(await browser.newPage());
    await bridgeTest(await browser.newPage());
  } finally {
    await browser.close();
  }
})().catch((e) => {
  console.error(e);
  process.exitCode = 1;
});
