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
  assert.equal(await text('.key .tone-empty'), '未生成记录1');
  assert.equal(await text('.key .tone-succeeded'), '有产出8');
  assert.match(await text('#feed'), /未生成记录/);
  await click('异常');
  assert.equal(await text('.key .tone-rejected'), '已打回1');
  assert.equal(await text('.key .tone-failed'), '失败2');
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
// High-density synthetic batches, served through the actual packaged entry's Bridge API.
async function checkReadingLayout(page) {
  const errors = [];
  page.on('pageerror', (error) => errors.push(error.message));
  page.setDefaultTimeout(4000);
  await page.addInitScript(() => {
    const api = new EventTarget();
    window.eupho = api;
    api.ready = () => {};
    window.calls = [];
    window.setInterval = (fn, ms) => {
      if (ms === 20000) window.tick = fn;
    };
    const processor = 'eupho.audio.asr';
    const reject = (id, fields = {}) => ({
      id,
      processor,
      raw_data_id: 'source-' + id,
      processor_version: '2.0',
      status: 'rejected',
      attempts: 1,
      result_count: null,
      created_at: '2026-02-08T11:00:00.000Z',
      updated_at: '2026-02-08T11:00:00.250Z',
      rejection: { reason: 'format', message: '文件版本过旧，无法处理。' },
      ...fields,
    });
    const gaps = Array.from({ length: 9 }, (_, i) => ({
      start_ms: i * 2000,
      end_ms: i * 2000 + 500,
      reason: i < 7 ? 'invalid_timestamp' : 'unknown_<em>',
    }));
    const partial = {
      id: 'part',
      processor,
      processor_version: '2.0',
      raw_data_id: 'test',
      attempts: 1,
      status: 'partial',
      result_count: 0,
      created_at: '2026-02-08T10:59:00Z',
      updated_at: '2026-02-08T10:59:10Z',
      partial: { succeeded_units: 27, failed_units: 9, gaps_truncated: true, gaps },
    };
    const running = { ...partial, id: 'active', status: 'running', partial: null, result_count: null };
    const first = [running, reject('a'), reject('b')];
    const second = [
      reject('b'),
      reject('c'),
      reject('version', { processor_version: '1.0' }),
      reject('reason', {
        processor_version: '1.0',
        rejection: { ...first[0].rejection, reason: 'other' },
      }),
      reject('different', { processor: 'offline.example.module' }),
      reject('yesterday', {
        processor: 'offline.example.module',
        created_at: '2026-02-07T11:00:00Z',
        updated_at: '2026-02-07T11:00:00Z',
      }),
    ];
    const rows = [...first, ...second, partial];
    api.call = async (method, args) => {
      window.calls.push(method);
      if (method === 'processors')
        return new Promise((resolve) => {
          window.directoryReady = () =>
            resolve({ items: [{ id: processor, name: '测试转写' }], next_cursor: null });
        });
      if (method === 'detail') return rows.find((t) => t.id === args.processing_id);
      if (method !== 'tasks') throw Error('unexpected call');
      if (args.processor) {
        const { gaps, ...summary } = partial.partial;
        return { items: [{ ...partial, partial: summary }], next_cursor: null };
      }
      return args.cursor ? { items: second, next_cursor: null } : { items: first, next_cursor: 'next' };
    };
  });
  await page.goto(entry);
  const text = (sel) => page.textContent(sel);
  const bundle = page.locator('.bundle');
  assert.equal(await text('#total'), '3');
  assert.equal(await text('.key .tone-partial'), '异常2');
  await bundle.locator('summary').click();
  await page.evaluate(() => {
    document.activeElement.blur();
    window.tick();
  });
  assert.deepEqual(await page.evaluate(() => window.calls), ['processors', 'tasks']);
  await page.click('#next');
  assert.equal(await text('#total'), '8');
  assert.equal(await page.locator('.row').count(), 8);
  assert.equal(await bundle.count(), 1);
  assert.equal(await bundle.locator('.row:visible').count(), 2);
  assert.match(await text('.bundle summary'), /另 2 项/);
  assert.equal(await page.isVisible('#complete'), true);
  assert.equal(await page.isVisible('#next'), false);
  assert.equal(await page.locator('.date').count(), 2);
  await page.evaluate(() => window.directoryReady());
  const repeated = page.locator('[data-id=c]');
  assert.match(await repeated.getAttribute('aria-label'), /测试转写.*250 毫秒/);
  assert.deepEqual(await page.evaluate(() => window.calls), ['processors', 'tasks', 'tasks']);
  await repeated.click();
  assert.match(await text('#panel'), /source-c/);
  await page.keyboard.press('Escape');
  await page.selectOption('#processor', 'eupho.audio.asr');
  assert.equal(await text('#filterName'), '测试转写');
  assert.equal(await text('.fraction'), '9 / 36');
  assert.equal(await text('.zero'), '未生成记录');
  assert.equal(await page.locator('.rate i').evaluate((e) => e.style.width), '25%');
  for (const [width, size] of [
    [1280, 16],
    [784, 16],
    [390, 16],
    [320, 16],
    [320, 26],
  ]) {
    await page.setViewportSize({ width, height: 800 });
    await page.evaluate(
      (s) => document.documentElement.style.setProperty('--eupho-font-size-body', s + 'px'),
      size,
    );
    const ok = await page.evaluate(() => {
      const boxes = ['time', '.zero', '.badge', '.units'].map((s) =>
        document.querySelector(s).getBoundingClientRect(),
      );
      return (
        document.documentElement.scrollWidth <= innerWidth &&
        boxes.every(
          (a, i) =>
            a.width > 0 &&
            boxes
              .slice(i + 1)
              .every(
                (b) =>
                  a.right <= b.left + 1 ||
                  b.right <= a.left + 1 ||
                  a.bottom <= b.top + 1 ||
                  b.bottom <= a.top + 1,
              ),
        )
      );
    });
    assert.ok(ok, `overlap or overflow at ${width}px / ${size}px`);
    assert.equal(await page.isVisible('.row .name'), width >= 784);
  }
  await page.click('.row');
  assert.equal(await page.locator('.gaps .line:visible').count(), 3);
  assert.equal(await text('.diagnosis:first-child'), '时间戳无效7 段');
  assert.match(await text('.gaps'), /unknown_<em>.*截断/);
  assert.equal(await page.locator('#panel em').count(), 0);
  await page.click('.gaps summary');
  assert.equal(await page.locator('.gaps .line:visible').count(), 9);
  assert.match(await text('#panel > details'), /invalid_timestamp/);
  assert.equal(await page.evaluate(() => window.calls.includes('source')), false);
  await page.evaluate(() => window.eupho.dispatchEvent(new Event('permissionchange')));
  assert.equal(await text('#total'), '—');
  assert.equal(await text('#distribution'), '');
  assert.equal(await text('#filterName'), '全部处理器');
  assert.equal(await text('#panel'), '');
  assert.equal(await text('#feed'), '');
  assert.deepEqual(errors, []);
  console.log(
    'PASS: loaded totals, page-spanning rejections, late catalogue, responsive ratios, long diagnostics and revocation',
  );
}

(async () => {
  const browser = await chromium.launch({ executablePath: process.env.CHROMIUM });
  try {
    await exercise(await browser.newPage());
    await bridgeTest(await browser.newPage());
    await checkReadingLayout(await browser.newPage({ timezoneId: 'Asia/Shanghai' }));
  } finally {
    await browser.close();
  }
})().catch((e) => {
  console.error(e);
  process.exitCode = 1;
});
