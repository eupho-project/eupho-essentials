(() => {
  'use strict';
  const bridge = window.eupho;
  const $ = (id) => document.getElementById(id);
  const dialog = document.querySelector('dialog');
  const panel = $('panel');
  const sort = $('sort');
  const processor = $('processor');
  const message = $('message');
  const more = $('more');
  const groups = {
    全部: [],
    等待中: ['queued'],
    处理中: ['running'],
    异常: ['partial', 'failed', 'rejected'],
    已完成: ['succeeded'],
    已取消: ['cancelled'],
  };
  const states = {
    queued: ['等待中', 'M12 6v6l4 2'],
    running: ['处理中', 'M12 3a9 9 0 1 1-9 9'],
    succeeded: ['成功', 'M7 12l3 3 7-7'],
    partial: ['部分成功', 'M12 7v6m0 3v.2'],
    failed: ['失败', 'M9 9l6 6m0-6-6 6'],
    rejected: ['已打回', 'M7 12h10'],
    cancelled: ['已取消', 'M6 6l12 12'],
  };
  const reasons = new Map(
    Object.entries({
      'window-timeout': '处理超时',
      'source-unavailable': '无法读取原件',
      'processor-failed': '处理器执行失败',
      'invalid-result': '结果格式无效',
      interrupted: '处理被中断',
      'input-too-large': '输入过大',
    }),
  );
  const types = new Map(
    Object.entries({
      audio: '音频',
      location: '位置',
      imu: '运动传感器',
      text_note: '文本',
      speech: '语音转写',
      sound_event: '环境声音',
      track: '轨迹',
      character_count: '字符统计',
    }),
  );
  const label = (code) => types.get(code) || code;
  const reason = (code) => reasons.get(code) || code || '原因未知';
  const active = (t) => ['queued', 'running'].includes(t.status);
  const denied = (e) =>
    ['permission-denied', 'module-disabled', 'app-revision-mismatch', 'unauthorized'].includes(e?.code);
  const validId = (id) => typeof id === 'string' && id.length > 0;
  const date = (value) =>
    new Date(value).toLocaleDateString('zh-CN', { year: 'numeric', month: 'long', day: 'numeric' });
  const clock = (value) => new Date(value).toTimeString().slice(0, 8);
  const stamp = (value) => date(value) + ' ' + clock(value);
  const pad = (n) => String(n).padStart(2, '0');
  function elapsed(ms) {
    const s = Math.floor(ms / 1000);
    const fraction =
      ms % 1000
        ? '.' +
          String(ms % 1000)
            .padStart(3, '0')
            .replace(/0+$/, '')
        : '';
    return `${pad(Math.floor(s / 60))}:${pad(s % 60)}${fraction}`;
  }
  function el(tag, cls, ...children) {
    const node = document.createElement(tag);
    if (cls) node.className = cls;
    node.append(...children);
    return node;
  }
  function icon(path) {
    const ns = 'http://www.w3.org/2000/svg';
    const svg = document.createElementNS(ns, 'svg');
    svg.setAttribute('aria-hidden', 'true');
    svg.setAttribute('viewBox', '0 0 24 24');
    const line = document.createElementNS(ns, 'path');
    line.setAttribute('d', path);
    svg.append(line);
    return svg;
  }
  function button(text, action) {
    const b = el('button', '', text);
    b.onclick = action;
    return b;
  }
  function info(rows) {
    const dl = el('dl');
    for (const [key, value] of rows) dl.append(el('dt', '', key), el('dd', '', String(value ?? '—')));
    return dl;
  }
  function badge(task) {
    const [title, shape] = states[task.status];
    return el(
      'span',
      'badge ' + task.status,
      icon((task.status === 'running' ? '' : 'M21 12a9 9 0 1 1-18 0 9 9 0 1 1 18 0 ') + shape),
      title,
    );
  }
  function summary(t) {
    switch (t.status) {
      case 'succeeded':
        return t.result_count === 0 ? '未生成记录' : `生成 ${t.result_count} 条记录`;
      case 'partial':
        return `生成 ${t.result_count} 条记录 · ${t.partial.failed_units} 个单元失败`;
      case 'failed':
        return reason(t.failure);
      case 'rejected':
        return t.rejection.message || reason(t.rejection.reason);
      case 'queued':
        return '等待处理器领取';
      case 'running':
        return `第 ${t.attempts} 次执行`;
      case 'cancelled':
        return '本次处理已取消';
    }
  }
  function checkTask(t) {
    if (
      !validId(t?.id) ||
      !validId(t.raw_data_id) ||
      !validId(t.processor) ||
      !Object.hasOwn(states, t.status) ||
      !Number.isFinite(Date.parse(t.updated_at)) ||
      !Number.isFinite(Date.parse(t.created_at)) ||
      (t.status === 'partial' && !t.partial) ||
      (t.status === 'rejected' && !t.rejection)
    )
      throw Error('bad task');
    return t;
  }
  function checkPage(page, used) {
    if (
      !Array.isArray(page?.items) ||
      !page.items.every((i) => validId(i?.id)) ||
      (page.next_cursor !== null && (!validId(page.next_cursor) || used.has(page.next_cursor)))
    )
      throw Error('bad page');
  }

  // Invalidate all outstanding calls on permission, page or account changes.
  let epoch = 0,
    query = 0,
    view = 0;
  let category = '全部',
    raw = null,
    cursor = null,
    loading = false,
    stopped = true;
  let previous = null;
  let currentDetail = null,
    directoryError = false,
    directoryBusy = false;
  let canPoll = false;
  const catalogue = new Map(),
    known = new Set(),
    tasks = new Map(),
    cursors = new Set();
  const name = (t) => catalogue.get(t.processor)?.name || t.processor;
  function close() {
    ++view;
    currentDetail = null;
    dialog.close();
    panel.replaceChildren();
    $('heading').textContent = '';
  }
  function open(title) {
    ++view;
    $('heading').textContent = title;
    panel.replaceChildren(el('p', 'hint', '正在读取…'));
    if (!dialog.open) dialog.showModal();
    dialog.scrollTop = 0;
    return view;
  }
  function invalidate(text) {
    ++epoch;
    ++query;
    stopped = true;
    close();
    catalogue.clear();
    known.clear();
    tasks.clear();
    cursors.clear();
    previous = cursor = raw = null;
    category = '全部';
    processor.replaceChildren(new Option('全部处理器', ''));
    $('feed').replaceChildren();
    $('scope').hidden = more.hidden = true;
    loading = directoryBusy = directoryError = false;
    $('refresh').ariaBusy = 'false';
    message.textContent = text;
    syncFilters();
  }
  function lost() {
    invalidate('无法读取任务，请检查应用授权后手动刷新。');
  }
  function syncFilters() {
    for (const b of $('filters').children)
      b.setAttribute('aria-pressed', String(b.textContent === category));
    $('scope').hidden = !raw;
  }
  function options() {
    const selected = processor.value;
    const ids = new Set([...catalogue.keys(), ...known]);
    // A disappearing directory entry must not silently widen a filtered query.
    if (selected) ids.add(selected);
    if (previous?.processor) ids.add(previous.processor);
    processor.replaceChildren(new Option('全部处理器', ''));
    for (const id of ids) processor.add(new Option(catalogue.get(id)?.name || id, id));
    processor.value = selected;
  }
  async function getCatalogue() {
    const session = epoch;
    const seen = new Set(),
      result = new Map();
    directoryBusy = true;
    directoryError = false;
    try {
      let next;
      do {
        const page = await bridge.call('processors', next ? { cursor: next } : {});
        if (session !== epoch) return;
        checkPage(page, seen);
        for (const p of page.items) result.set(p.id, p);
        next = page.next_cursor;
        seen.add(next);
      } while (next);
      catalogue.clear();
      for (const [id, p] of result) catalogue.set(id, p);
      options();
      for (const row of $('feed').querySelectorAll('.row')) {
        row.querySelector('strong').textContent = name(tasks.get(row.dataset.id));
      }
    } catch (e) {
      if (session !== epoch) return;
      if (denied(e)) return lost();
      directoryError = true;
    } finally {
      if (session === epoch) {
        directoryBusy = false;
        if (dialog.open && !currentDetail) showDirectory();
      }
    }
  }
  function showDirectory() {
    open('在线处理器');
    if (directoryBusy) return;
    if (directoryError) {
      panel.replaceChildren(el('p', 'hint', '暂时无法读取处理器。'), button('重新加载', getCatalogue));
      return;
    }
    panel.replaceChildren(
      el(
        'p',
        'hint',
        catalogue.size ? '仅显示当前在线的处理器。历史任务不受在线状态影响。' : '当前没有在线处理器。',
      ),
    );
    for (const p of catalogue.values()) {
      const status = !p.granted_inputs.length
        ? '未授权'
        : p.input_confirmation_required
          ? '部分授权'
          : '已授权';
      const names = (rules) => [...new Set(rules.map((r) => label(r.type)))].join('、') || '—';
      panel.append(
        el(
          'section',
          'box',
          el('div', 'line', el('h3', '', p.name), el('span', 'badge', status)),
          el('p', 'hint', `${p.id} · v${p.version}`),
          info([
            ['输入类型', names(p.inputs)],
            ['输出类型', names(p.outputs)],
          ]),
          button('查看任务', () => {
            close();
            previous = null;
            raw = null;
            processor.value = p.id;
            category = '全部';
            restart();
          }),
        ),
      );
    }
  }
  function dayTitle(day) {
    const now = new Date();
    const today = date(now);
    now.setDate(now.getDate() - 1);
    const prefix = day === today ? '今天' : day === date(now) ? '昨天' : '';
    return el('h2', 'date', prefix || day, el('small', '', prefix ? day : ''));
  }
  function appendRow(t) {
    const feed = $('feed');
    const when = t[sort.value];
    const day = date(when);
    if (feed.lastElementChild?.dataset.day !== day) {
      const group = el('div', 'group');
      group.dataset.day = day;
      feed.append(dayTitle(day), group);
    }
    const time = el('time', '', clock(when));
    time.dateTime = when;
    time.title = (sort.value === 'updated_at' ? '更新于 ' : '创建于 ') + stamp(when);
    const arrow = icon('m9 6 6 6-6 6');
    arrow.classList.add('chevron');
    const row = el(
      'button',
      'row',
      time,
      el('span', 'name', el('strong', '', name(t)), el('small', '', `v${t.processor_version}`)),
      el('span', 'sub', summary(t)),
      badge(t),
      arrow,
    );
    row.dataset.id = t.id;
    row.setAttribute('aria-haspopup', 'dialog');
    row.onclick = () => showDetail(t.id);
    feed.lastElementChild.append(row);
  }
  async function load(append = false, quiet = false) {
    const token = ++query;
    const filter = { sort_by: sort.value };
    if (groups[category].length) filter.status = groups[category];
    if (processor.value) filter.processor = processor.value;
    if (raw) filter.raw_data_id = raw;
    if (append) filter.cursor = cursor;
    loading = true;
    more.disabled = true;
    if (!quiet) {
      message.textContent = '正在读取任务…';
      $('refresh').ariaBusy = 'true';
    }
    try {
      const page = await bridge.call('tasks', filter);
      if (token !== query) return;
      checkPage(page, append ? cursors : new Set());
      page.items.forEach(checkTask);
      if (
        quiet &&
        (dialog.open ||
          document.hidden ||
          window.scrollY > 24 ||
          $('feed').contains(document.activeElement))
      )
        return;
      if (!append) {
        tasks.clear();
        cursors.clear();
        $('feed').replaceChildren();
      }
      for (const t of page.items) {
        if (tasks.has(t.id)) continue;
        known.add(t.processor);
        tasks.set(t.id, t);
        appendRow(t);
      }
      options();
      canPoll = !append;
      cursor = page.next_cursor;
      if (cursor) cursors.add(cursor);
      message.textContent = tasks.size ? (cursor ? '' : '已加载到末尾') : '没有符合条件的任务';
      more.textContent = '加载更多';
      more.hidden = !cursor;
    } catch (e) {
      if (token !== query) return;
      if (denied(e)) return lost();
      canPoll = false;
      message.textContent =
        e?.code === 'invalid-cursor' ? '列表已变化，请刷新。' : '读取失败，请检查连接后重试。';
      more.textContent = '重新加载';
      more.hidden = false;
      if (e?.code === 'invalid-cursor') cursor = null;
    } finally {
      if (token === query) {
        loading = more.disabled = false;
        $('refresh').ariaBusy = 'false';
      }
    }
  }
  function restart() {
    if (stopped) return;
    syncFilters();
    tasks.clear();
    cursors.clear();
    cursor = null;
    $('feed').replaceChildren();
    more.hidden = true;
    load();
  }
  function refresh() {
    ++epoch;
    stopped = false;
    getCatalogue();
    restart();
  }

  function gaps(partial) {
    const box = el(
      'section',
      'box',
      el('h3', '', '处理缺口'),
      el(
        'p',
        'hint',
        `成功 ${partial.succeeded_units} 个单元，失败 ${partial.failed_units} 个单元。时间相对原件起点。`,
      ),
    );
    for (const gap of partial.gaps) {
      box.append(
        el(
          'div',
          'line',
          el('span', '', `${elapsed(gap.start_ms)} – ${elapsed(gap.end_ms)}`),
          el('span', 'hint', reason(gap.reason)),
        ),
      );
    }
    if (partial.gaps_truncated) box.append(el('p', 'hint', '区间列表已截断，仅展示部分缺口。'));
    if (!partial.gaps.length) box.append(el('p', 'hint', '处理器未提供可定位的区间。'));
    return box;
  }
  function drawGaps(box, ranges, duration) {
    if (
      !ranges.length ||
      !Number.isFinite(duration) ||
      duration <= 0 ||
      ranges.some((g) => g.end_ms > duration)
    )
      return;
    const ns = 'http://www.w3.org/2000/svg';
    const bar = document.createElementNS(ns, 'svg');
    bar.classList.add('bar');
    bar.setAttribute('aria-hidden', 'true');
    for (const g of ranges) {
      const rect = document.createElementNS(ns, 'rect');
      rect.setAttribute('x', `${(100 * g.start_ms) / duration}%`);
      rect.setAttribute('width', `${(100 * (g.end_ms - g.start_ms)) / duration}%`);
      rect.setAttribute('height', '100%');
      bar.append(rect);
    }
    box.children[1].after(bar);
  }
  async function source(t, box, gapBox, token) {
    box.replaceChildren(el('p', 'hint', '正在读取原件信息…'));
    try {
      const data = await bridge.call('source', { raw_data_id: t.raw_data_id });
      if (token !== view) return;
      if (data.id !== t.raw_data_id) throw Error('wrong source');
      const duration = data.ended_at ? Date.parse(data.ended_at) - Date.parse(data.started_at) : null;
      const bytes = data.file_size_bytes;
      const size =
        bytes >= 1048576
          ? (bytes / 1048576).toFixed(2) + ' MiB'
          : bytes >= 1024
            ? (bytes / 1024).toFixed(1) + ' KiB'
            : bytes + ' B';
      const rows = [
        ['文件名', data.file_name],
        ['类型', label(data.type)],
        ['采集时间', stamp(data.started_at)],
      ];
      if (duration !== null) rows.push(['结束时间', stamp(data.ended_at)], ['时长', elapsed(duration)]);
      rows.push(['文件大小', size]);
      box.replaceChildren(el('h3', '', '原件信息'), info(rows));
      if (gapBox) drawGaps(gapBox, t.partial.gaps, duration);
    } catch (e) {
      if (token !== view) return;
      if (denied(e) && e.code !== 'permission-denied') return lost();
      box.replaceChildren(
        el('p', 'hint', denied(e) ? '未获原件元数据权限，仍可查看任务。' : '暂时无法查看原件信息。'),
      );
    }
  }
  async function showDetail(id) {
    currentDetail = id;
    const token = open('任务详情');
    try {
      const t = checkTask(await bridge.call('detail', { processing_id: id }));
      if (token !== view) return;
      if (t.id !== id) throw Error('wrong batch');
      panel.replaceChildren(
        el('div', 'line', el('h3', 'name', name(t)), badge(t)),
        el('p', '', summary(t)),
      );
      const gapBox = t.status === 'partial' ? gaps(t.partial) : null;
      if (gapBox) panel.append(gapBox);
      const rows = [
        ['处理器版本', t.processor_version],
        ['创建时间', stamp(t.created_at)],
        ['最近更新', stamp(t.updated_at)],
        ['领取次数', t.attempts],
      ];
      panel.append(info(rows));
      if (active(t)) panel.append(button('刷新状态', () => showDetail(id)));
      const meta = el('section', 'box');
      meta.append(button('查看原件信息', () => source(t, meta, gapBox, token)));
      const ids = [
        ['处理器', t.processor],
        ['批次 ID', t.id],
        ['原件 ID', t.raw_data_id],
      ];
      if (t.failure || t.rejection) ids.push(['原因代码', t.failure || t.rejection.reason]);
      panel.append(
        meta,
        button('同一原件的处理历史', () => {
          close();
          if (!raw) previous = { category, processor: processor.value, sort: sort.value };
          raw = t.raw_data_id;
          processor.value = '';
          category = '全部';
          sort.value = 'created_at';
          restart();
          window.scrollTo(0, 0);
        }),
        el('details', '', el('summary', '', '技术信息'), info(ids)),
      );
    } catch (e) {
      if (token !== view) return;
      if (denied(e)) return lost();
      panel.replaceChildren(
        el('p', 'hint', e?.code === 'not-found' ? '未找到该任务。' : '暂时无法读取详情。'),
        button('重新加载', () => showDetail(id)),
      );
    }
  }
  if (!bridge?.call || !bridge.ready || !bridge.addEventListener) {
    message.textContent = '请在 Eupho 客户端中打开处理任务。';
    document.querySelectorAll('button,select').forEach((b) => (b.disabled = true));
    return;
  }
  for (const key of Object.keys(groups)) {
    $('filters').append(
      button(key, () => {
        if (!stopped) {
          category = key;
          restart();
        }
      }),
    );
  }
  $('refresh').onclick = refresh;
  $('directory').onclick = () => {
    if (!stopped) showDirectory();
    else message.textContent = '请先刷新任务。';
  };
  $('close').onclick = close;
  dialog.oncancel = (e) => {
    e.preventDefault();
    close();
  };
  dialog.onclick = (e) => {
    if (e.target !== dialog) return;
    const r = dialog.getBoundingClientRect();
    if (e.clientX < r.left || e.clientX > r.right || e.clientY < r.top || e.clientY > r.bottom) close();
  };
  $('clearScope').onclick = () => {
    raw = null;
    category = previous?.category ?? '全部';
    processor.value = previous?.processor ?? '';
    sort.value = previous?.sort ?? 'updated_at';
    previous = null;
    restart();
  };
  processor.onchange = sort.onchange = restart;
  more.onclick = () => load(Boolean(cursor));
  bridge.addEventListener('permissionchange', () => invalidate('权限已变化，请手动刷新。'));
  bridge.addEventListener('backrequest', (e) => {
    if (dialog.open) {
      e.preventDefault();
      close();
    } else if (raw) {
      e.preventDefault();
      $('clearScope').click();
    }
  });
  const clear = () => invalidate('请刷新任务。');
  bridge.addEventListener('beforeclose', clear);
  window.addEventListener('pagehide', clear);
  // Do not move rows while reading older pages, a dialog or a focused task.
  setInterval(() => {
    if (
      stopped ||
      loading ||
      document.hidden ||
      dialog.open ||
      window.scrollY > 24 ||
      !canPoll ||
      $('feed').contains(document.activeElement)
    )
      return;
    if ([...tasks.values()].some(active)) load(false, true);
  }, 20000);
  bridge.ready();
  refresh();
})();
