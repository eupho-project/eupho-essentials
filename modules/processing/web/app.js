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
    running: ['处理中', 'M12 3a9 9 0 1 1-9 9 M4.2 7.5l.2-.4M7.3 4.3l.3-.2'],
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
  function linkButton(text, action) {
    const b = button(text, action);
    b.append(icon('M4 12h15m-6-6 6 6-6 6'));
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
        return `${t.result_count === 0 ? '未生成记录' : `生成 ${t.result_count} 条记录`} · ${t.partial.failed_units} 个单元失败`;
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
    dialog.classList.toggle('directory', !currentDetail);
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
  function syncChoices() {
    $('filterName').textContent = processor.selectedOptions[0]?.text || '全部处理器';
    $('orderName').textContent = sort.selectedOptions[0].text;
  }

  // Count loaded batches, not visible rows or an inferred server total.
  function overview() {
    $('total').textContent = stopped ? '—' : String(tasks.size);
    $('scopeLabel').textContent =
      category === '全部' ? '已加载任务' : category === '异常' ? '异常任务' : category;
    $('next').hidden = !cursor;
    $('complete').hidden = !tasks.size || !more.hidden;
    const categories =
      category === '异常'
        ? [
            ['部分成功', 'partial', ['partial']],
            ['失败', 'failed', ['failed']],
            ['已打回', 'rejected', ['rejected']],
          ]
        : category === '已完成'
          ? [
              ['有产出', 'succeeded', ['succeeded']],
              ['未生成记录', 'empty', ['empty']],
            ]
          : [
              ['等待', 'queued', groups.等待中],
              ['处理中', 'running', groups.处理中],
              ['成功', 'succeeded', groups.已完成],
              ['异常', 'partial', groups.异常],
              ['取消', 'cancelled', groups.已取消],
            ];
    const key = el('div', 'key');
    const scale = el('div', 'scale');
    scale.ariaHidden = 'true';
    const counts = new Map();
    for (const t of tasks.values()) {
      const s = category === '已完成' && t.result_count === 0 ? 'empty' : t.status;
      counts.set(s, (counts.get(s) || 0) + 1);
    }
    for (const [title, tone, statuses] of categories) {
      const count = statuses.reduce((n, s) => n + (counts.get(s) || 0), 0);
      if (!count) continue;
      const track = el('span', 'tone-' + tone);
      track.style.flexGrow = count;
      scale.append(track);
      key.append(el('span', 'tone-' + tone, title, el('b', '', String(count))));
    }
    $('distribution').replaceChildren(...(tasks.size ? [scale, key] : []));
  }
  function emblem(id) {
    let code = 0;
    for (const c of id) code = (code * 31 + c.codePointAt(0)) >>> 0;
    const n = 4 + (((code ^ (code >>> 10)) >>> 0) % 8);
    const petals = {
      4: 'M12 11Q4 8 9 2Q16 0 15 6Q15 9 12 11Z',
      5: 'M12 10C2 6 12 -4 15 3Q17 7 12 10',
      6: 'M12 10Q6 6 12 0Q18 6 12 10Z',
      7: 'M12 10L9 4L12 0L15 4Z',
    };
    const flower = icon(petals[n] || 'M12 9Q8 4 12 1Q16 4 12 9Z');
    flower.classList.add('flower', 'petals-' + n);
    const petal = flower.firstChild;
    petal.remove();
    for (let i = 0; i < n; i++) {
      const blade = petal.cloneNode();
      blade.setAttribute('transform', `rotate(${(360 * i) / n + (n === 4 ? 45 : 0)} 12 12)`);
      flower.append(blade);
    }
    return flower;
  }

  function syncFilters() {
    syncChoices();
    overview();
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
    syncChoices();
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
        labelRow(row, tasks.get(row.dataset.id));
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
      const [status, tone] = !p.granted_inputs.length
        ? ['未授权', '']
        : p.input_confirmation_required
          ? ['部分授权', 'access-part']
          : ['已授权', 'access-yes'];
      const names = (rules) => [...new Set(rules.map((r) => label(r.type)))].join('、') || '—';
      panel.append(
        el(
          'section',
          'box',
          el('div', 'line', el('h3', '', emblem(p.id), p.name), el('span', 'badge ' + tone, status)),
          el('p', 'hint', `${p.id} · v${p.version}`),
          info([
            ['输入类型', names(p.inputs)],
            ['输出类型', names(p.outputs)],
          ]),
          linkButton('查看任务', () => {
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
  // Status transition interval, including queue time, not processor runtime.
  function turnaround(t) {
    const milliseconds = Date.parse(t.updated_at) - Date.parse(t.created_at);
    if (!(milliseconds >= 0)) return '—';
    if (!milliseconds) return '不足 1 毫秒';
    if (milliseconds < 1000) return `${milliseconds} 毫秒`;
    if (milliseconds < 60000) return `${(milliseconds / 1000).toFixed(1)} 秒`;
    return `${Math.floor(milliseconds / 60000)} 分 ${Math.floor(milliseconds / 1000) % 60} 秒`;
  }
  function meter(cls, n, total) {
    const fill = el('i');
    fill.style.width = `${(100 * n) / total}%`;
    const track = el('span', cls, fill);
    track.setAttribute('aria-hidden', 'true');
    return track;
  }
  function taskResult(t) {
    if (!['succeeded', 'partial'].includes(t.status)) return el('span', 'sub', summary(t));
    const output = t.result_count
      ? el('span', 'yield', '生成 ', el('b', '', String(t.result_count)), ' 条记录')
      : el('span', 'zero', icon('M5 3h9l5 5v13H5zM14 3v6h5M9 15h6'), '未生成记录');
    const result = el('span', 'sub produced', output);
    if (t.status === 'partial') {
      const failed = t.partial.failed_units,
        total = failed + t.partial.succeeded_units;
      const fraction = el('span', 'fraction', el('b', '', String(failed)), ` / ${total}`);
      const unit = el(
        'span',
        'units',
        el('span', 'units-label', '失败单元'),
        meter('rate', failed, total),
        fraction,
      );
      unit.title = `共 ${total} 个单元，失败 ${failed} 个`;
      result.append(unit);
    }
    return result;
  }
  function labelRow(row, t) {
    // A late directory response must also update compact rows and accessible names.
    const title = row.querySelector('strong');
    if (title) title.textContent = name(t);
    if (!title || row.classList.contains('summary-row')) {
      let description = `${clock(t[sort.value])} ${name(t)} ${states[t.status][0]} · ${summary(t)}`;
      if (t.status === 'partial')
        description += `，共 ${t.partial.succeeded_units + t.partial.failed_units} 个单元`;
      if (!title) description += `，从创建到打回 ${turnaround(t)}`;
      row.setAttribute('aria-label', description);
    }
  }
  function sameRejection(prev, t) {
    return (
      t.status === 'rejected' &&
      prev?.status === 'rejected' &&
      prev.processor === t.processor &&
      prev.processor_version === t.processor_version &&
      prev.rejection.reason === t.rejection.reason &&
      prev.rejection.message === t.rejection.message
    );
  }
  function appendRepeat(group, row, when) {
    let pack = group.lastElementChild;
    const minute = clock(when).slice(0, 5);
    if (!pack.matches('.bundle')) {
      const heading = el(
        'div',
        'columns',
        el('span', '', sort.value === 'updated_at' ? '打回时间' : '创建时间'),
        el('span', '', '从创建到打回'),
      );
      pack = el('details', 'bundle', el('summary', ''), heading);
      pack.dataset.latest = minute;
      group.append(pack);
    }
    pack.append(row);
    const latest = pack.dataset.latest;
    const count = pack.childElementCount - 2; // Exclude the disclosure and column titles.
    pack.firstChild.replaceChildren(
      `同一原因 · 另 ${count} 项`,
      el('small', '', latest === minute ? minute : `${minute} – ${latest}`),
    );
  }
  function appendRow(t) {
    const feed = $('feed');
    const when = t[sort.value];
    const day = date(when);
    let group = feed.lastElementChild;
    if (group?.dataset.day !== day) {
      group = el('div', 'group');
      group.dataset.day = day;
      feed.append(dayTitle(day), group);
    }
    // Check only the immediate predecessor within this day, including across pages.
    const last = group.lastElementChild;
    const prior = last?.matches('.bundle') ? last.lastElementChild : last;
    const repeat = sameRejection(tasks.get(prior?.dataset.id), t);
    const stampText = clock(when);
    const time = el('time', '', stampText.slice(0, 5), el('small', '', stampText.slice(5)));
    time.dateTime = when;
    time.title = (sort.value === 'updated_at' ? '更新于 ' : '创建于 ') + stamp(when);
    const arrow = icon('m9 6 6 6-6 6');
    arrow.classList.add('chevron');
    const row = el('button', 'row', time);
    row.dataset.id = t.id;
    row.dataset.state = t.status;
    row.setAttribute('aria-haspopup', 'dialog');
    row.onclick = () => showDetail(t.id);
    if (repeat) {
      row.append(el('span', 'duration', turnaround(t)), arrow);
      appendRepeat(group, row, when);
    } else {
      if (processor.value && !['rejected', 'cancelled'].includes(t.status))
        row.classList.add('summary-row');
      row.append(
        emblem(t.processor),
        el('span', 'name', el('strong'), el('small', '', `v${t.processor_version}`)),
        badge(t),
        taskResult(t),
        arrow,
      );
      group.append(row);
    }
    labelRow(row, t);
  }
  async function load(append = false, quiet = false) {
    const token = ++query;
    const filter = { sort_by: sort.value };
    if (groups[category].length) filter.status = groups[category];
    if (processor.value) filter.processor = processor.value;
    if (raw) filter.raw_data_id = raw;
    if (append) filter.cursor = cursor;
    loading = true;
    more.disabled = $('next').disabled = true;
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
          $('feed').contains(document.activeElement) ||
          $('feed').querySelector('.bundle[open]'))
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
        loading = more.disabled = $('next').disabled = false;
        overview();
        $('refresh').ariaBusy = 'false';
      }
    }
  }
  function restart() {
    if (stopped) {
      syncChoices();
      return;
    }
    window.scrollTo(0, 0);
    tasks.clear();
    cursors.clear();
    cursor = null;
    $('feed').replaceChildren();
    more.hidden = true;
    syncFilters();
    load();
  }
  function refresh() {
    ++epoch;
    stopped = false;
    getCatalogue();
    restart();
  }

  // Only the speech processor's stable diagnostic codes have these meanings.
  const speechDiagnostics = new Map(
    Object.entries({
      structure_repetition: '结构重复',
      invalid_timestamp: '时间戳无效',
      token_repetition: '词元重复',
      text_repetition: '文本重复',
      token_limit: '词元超限',
      invalid_output: '输出无效',
    }),
  );
  function gapTitle(t, code) {
    return (t.processor === 'eupho.audio.asr' && speechDiagnostics.get(code)) || reason(code);
  }
  function gaps(t) {
    const partial = t.partial;
    const box = el(
      'section',
      'box gaps',
      el('h3', '', '处理缺口'),
      el(
        'p',
        'hint',
        `成功 ${partial.succeeded_units} 个单元，失败 ${partial.failed_units} 个。时间从原件起算。`,
      ),
    );
    const counts = new Map();
    for (const gap of partial.gaps) counts.set(gap.reason, (counts.get(gap.reason) || 0) + 1);
    let rest;
    const shown = 3;
    if (partial.gaps.length > 5) {
      const summary = el('div', 'breakdown');
      for (const [code, n] of [...counts].sort((a, b) => b[1] - a[1])) {
        const line = el(
          'div',
          'diagnosis',
          el('span', '', gapTitle(t, code)),
          meter('track', n, partial.gaps.length),
          el('span', '', el('b', '', String(n)), ' 段'),
        );
        summary.append(line);
      }
      box.append(summary);
      rest = el('details', '', el('summary', '', `其余 ${partial.gaps.length - shown} 段缺口`));
    }
    for (const [i, gap] of partial.gaps.entries()) {
      (rest && i >= shown ? rest : box).append(
        el(
          'div',
          'line',
          el('span', '', `${elapsed(gap.start_ms)} – ${elapsed(gap.end_ms)}`),
          el('span', 'hint', gapTitle(t, gap.reason)),
        ),
      );
    }
    if (rest) box.append(rest);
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
    box
      .querySelector('.hint')
      .after(bar, el('div', 'ends', el('span', '', '00:00'), el('span', '', elapsed(duration))));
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
        el('div', 'line', el('h3', 'name', emblem(t.processor), name(t)), badge(t)),
        el('p', 'summary', summary(t)),
      );
      const gapBox = t.status === 'partial' ? gaps(t) : null;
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
      meta.append(linkButton('查看原件信息', () => source(t, meta, gapBox, token)));
      const ids = [
        ['处理器', t.processor],
        ['批次 ID', t.id],
        ['原件 ID', t.raw_data_id],
      ];
      if (gapBox)
        for (const code of new Set(t.partial.gaps.map((g) => g.reason)))
          ids.push([gapTitle(t, code), code]);
      if (t.failure || t.rejection) ids.push(['原因代码', t.failure || t.rejection.reason]);
      panel.append(
        meta,
        linkButton('同一原件的处理历史', () => {
          close();
          if (!raw) previous = { category, processor: processor.value, sort: sort.value };
          raw = t.raw_data_id;
          processor.value = '';
          category = '全部';
          sort.value = 'created_at';
          restart();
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
  $('next').onclick = () => more.click();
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
      $('feed').contains(document.activeElement) ||
      $('feed').querySelector('.bundle[open]')
    )
      return;
    if ([...tasks.values()].some(active)) load(false, true);
  }, 20000);

  // A stable landscape, independent of task metadata. Redraw only on theme/size changes.
  const shore = $('shore');
  let painting;
  function paint() {
    cancelAnimationFrame(painting);
    painting = requestAnimationFrame(() => {
      const { clientWidth: w, clientHeight: h } = shore;
      const ctx = shore.getContext('2d');
      if (!ctx || !w || !h) return;
      const ratio = Math.min(2, window.devicePixelRatio, 1600 / Math.max(w, h));
      shore.width = w * ratio;
      shore.height = h * ratio;
      const css = getComputedStyle(shore);
      const k = Math.min(h / 310, w / 800);
      const width = w / k;
      const horizon = h * 0.6;
      ctx.setTransform(k * ratio, 0, 0, k * ratio, 0, horizon * ratio);
      const paper = getComputedStyle(document.documentElement).backgroundColor;
      const palette = { paper, mist: css.outlineColor, pine: css.color, sun: css.borderTopColor };
      drawLake(ctx, width, palette, 20261230);
    });
  }
  function drawLake(ctx, width, { paper, mist, pine, sun }, seed) {
    const random = () => (seed = (1664525 * seed + 1013904223) >>> 0) / 4294967296;
    function stroke(path, ink, opacity, weight) {
      ctx.globalAlpha = opacity;
      ctx.strokeStyle = ink;
      ctx.lineWidth = weight;
      ctx.stroke(new Path2D(path));
    }
    const light = 248 + random() * 48;
    const glow = ctx.createRadialGradient(light, -107, 20, light, -107, 194);
    glow.addColorStop(0, sun);
    glow.addColorStop(1, paper);
    ctx.globalAlpha = 0.13;
    ctx.fillStyle = glow;
    ctx.fillRect(0, -310, width, 310);
    ctx.beginPath();
    ctx.arc(light, -107, 24, 0, 2 * Math.PI);
    ctx.fillStyle = sun;
    ctx.globalAlpha = 0.68;
    ctx.fill();
    // Broken ridgelines, with mist in the folds and a belt of brush at the shore.
    for (let layer = 0; layer < 5; layer++) {
      const ridge = new Path2D();
      ridge.moveTo(0, 0);
      const phase = random() * 6;
      const end = [width, width, 398, 286, 170][layer];
      const height = [112, 80, 94, 72, 46][layer];
      let noise = 0;
      for (let x = 0; x <= end; x += 0.7) {
        noise = 0.94 * noise + (random() - 0.5) * 2;
        const wave = 9 * Math.sin(x / 35 + phase) + 4 * Math.sin(x / 13 + phase) + noise;
        const slope = layer < 2 ? 0.8 + 0.23 * Math.cos(x / 73 + phase) : Math.pow(1 - x / end, 0.85);
        const y = Math.min(-1, (-height + wave) * slope);
        ridge.lineTo(x, y);
        if (layer >= 2 && random() < 0.36) {
          const tall = (2 + random() * random() * 17) * slope;
          ridge.lineTo(x - 1.2, y - tall * 0.3);
          ridge.lineTo(x, y - tall);
          ridge.lineTo(x + 1.1, y - tall * 0.26);
        }
      }
      ridge.lineTo(end, 0);
      ridge.closePath();
      const wash = ctx.createLinearGradient(0, -height, 0, 0);
      wash.addColorStop(0, layer < 2 ? mist : pine);
      wash.addColorStop(1, layer < 4 ? paper : pine);
      ctx.globalAlpha = [0.28, 0.42, 0.32, 0.45, 0.38][layer];
      ctx.fillStyle = wash;
      ctx.fill(ridge);
      ctx.save();
      ctx.scale(1, -0.56);
      ctx.globalAlpha = 0.08;
      ctx.fillStyle = mist;
      ctx.fill(ridge);
      ctx.restore();
    }
    for (let i = 0; i < 480; i++) {
      const y = random() ** 2 * 134;
      ctx.fillStyle = i % 3 ? mist : paper;
      ctx.globalAlpha = random() * 0.38 * (1 - y / 134);
      ctx.fillRect(random() * width, y, random() * 38 + 2, random() + 0.3);
    }
    for (let i = 0; i < 90; i++) {
      const y = random() * 109;
      ctx.fillStyle = sun;
      ctx.globalAlpha = 0.12 + random() * 0.3;
      ctx.fillRect(light + (random() - 0.5) * (18 + y * 0.54), y, random() * 15 + 1, random() * 1.2);
    }
    // A riverside mill. Broken strokes soften its reflection in the water.
    ctx.save();
    ctx.translate(width * 0.67, 5);
    const mill = () => {
      const ink = (path, a, w) => stroke(path, pine, a, w);
      ctx.fillStyle = pine;
      ctx.globalAlpha = 0.4;
      ctx.fill(new Path2D('M-24 0 Q-5 -2 24 -4L75 -5Q108 -12 141 -8L219 0L190 4H-24Z'));
      ctx.fill(new Path2D('M33 -38 Q54 -40 66 -60Q83 -38 106 -38L92 -34H42Z'));
      ctx.fillStyle = paper;
      ctx.globalAlpha = 0.84;
      ctx.fillRect(46, -33, 42, 27);
      ink('M46 -34V-5H89V-34 M49 -28h36M42 -34H95 M62 -6V-24h12V-6', 0.73, 2.5);
      ink('M-15 4l15 -31L18 4M-25 5H42M33 2H127M-7 10H17M48 7h26', 0.64, 2);
      ctx.save();
      ctx.translate(0, -23);
      ink('M0 -28a28 28 0 1 1-.1 0 M0 -24a24 24 0 1 1-.1 0', 0.88, 2.3);
      for (let i = 0; i < 14; i++) {
        ctx.rotate(Math.PI / 7);
        ink('M0 0L0 -30M-2 -30L6 -30', 0.73, 1.8);
      }
      ctx.restore();
      for (const [x, y] of [
        [116, 49],
        [133, 36],
        [157, 57],
        [179, 40],
        [192, 31],
      ]) {
        ink(`M${x} -6v-${y}`, 0.48, 1.8);
        for (let i = 0; i < 18; i++) {
          const r = (3 + i * 0.55) * random();
          ink(`M${x - r} ${-y + (i * y) / 23}l${r} -6l${r} 6`, 0.5, 2.7);
        }
      }
    };
    mill();
    for (let i = 0; i < 66; i++) {
      const y = random() * 52;
      ctx.fillStyle = pine;
      ctx.globalAlpha = 0.3 * random() * (1 - y / 52);
      ctx.fillRect(random() * 184 - 24, 6 + y, 5 + random() * 18, 1.5);
    }
    ctx.restore();
    for (const [x, y, s] of [
      [144, -146, 1],
      [122, -131, 0.65],
      [159, -126, 0.52],
    ]) {
      ctx.save();
      ctx.translate(x, y);
      ctx.scale(s, s);
      stroke('M-9 -3Q-2 -3 0 1Q2 -5 8 -6', pine, 0.72, 1.45);
      ctx.restore();
    }
  }
  if (window.ResizeObserver) new ResizeObserver(paint).observe(shore);
  else paint();
  bridge.addEventListener('themechange', paint);
  matchMedia('(prefers-color-scheme: dark)').addEventListener('change', paint);

  bridge.ready();
  refresh();
})();
