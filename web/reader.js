(() => {
  'use strict';
  const $ = id => document.getElementById(id);
  const node = (tag, text, cls) => {
    const el = document.createElement(tag);
    if (text !== undefined) el.textContent = text;
    if (cls) el.className = cls;
    return el;
  };
  const pad = n => String(n).padStart(2, '0');
  const key = d => `${String(d.getFullYear()).padStart(4, '0')}-${pad(d.getMonth()+1)}-${pad(d.getDate())}`;
  const clock = d => `${pad(d.getHours())}:${pad(d.getMinutes())}`;
  const weekday = '日一二三四五六';
  const dateLabel = d => (d.getFullYear() === new Date().getFullYear() ? '' : `${d.getFullYear()}年`) + `${d.getMonth()+1}月${d.getDate()}日`;
  const bridge = window.eupho;
  const main = document.querySelector('main');
  let selected = '', generation = 0, cursor = null;
  let lastDay = '', filter = {}, hidden = 0;
  const seen = new Set(), cursors = new Set();
  let selectedTypes = [];

  $('all').onclick = () => select('');
  $('today').onclick = () => select(key(new Date()));
  $('date').onchange = e => select(e.target.value);
  $('refresh').onclick = () => select(selected);
  function select(date) {
    selected = date;
    const today = date === key(new Date());
    $('all').setAttribute('aria-pressed', !date);
    $('today').setAttribute('aria-pressed', today);
    $('date').parentNode.classList.toggle('active', !!date && !today);
    $('date').value = date;
    $('picked').textContent = date && !today ? dateLabel(new Date(date+'T12:00:00')) : '选日期';
    filter = selectedTypes.length ? {types: selectedTypes} : {};
    if (date) {
      // 以设备自然日划分；次日零点不一定在 24 小时后。
      const start = new Date(date+'T00:00:00');
      const end = new Date(date+'T12:00:00');
      end.setDate(end.getDate()+1);
      end.setHours(0,0,0,0);
      filter.start = start.toISOString();
      filter.end = end.toISOString();
    }
    clear();
    main.scrollTop = 0;
    load();
  }

  // Presentation only: filter choices come exclusively from Core's account catalog.
  const typeDisplay = new Map([
    ['speech', ['语音转写','M3 10v4m4-8v12m5-15v18m5-14v10m4-7v4']],
    ['ambient', ['环境声音','M4 11v2m4-5v8m4-12v16m4-12v8m4-5v2']],
    ['location', ['位置','M20 10c0 6-8 12-8 12S4 16 4 10a8 8 0 1 1 16 0Zm-5 0a3 3 0 1 1-6 0 3 3 0 0 1 6 0Z']],
    ['note', ['随记','M5 19l1-5L17 3l4 4-11 11-5 1Zm10-14 4 4M13 20h8']],
    ['base', ['基础记录','M5 3h10l4 4v14H5zM14 3v5h5M9 12h6m-6 4h5']]
  ]);
  const panel = $('category-panel');
  const typeName = kind => typeDisplay.get(kind)?.[0] ?? kind;
  function updateTypes(kinds) {
    selectedTypes = kinds;
    const active = kinds.length > 0;
    const summary = kinds.map(typeName).join('、');
    $('category-label').textContent = !active ? '类别' : kinds.length <= 2 ? summary : `已选 ${kinds.length} 类`;
    $('categories').title = summary;
    $('categories').classList.toggle('active', active);
    $('clear-types').hidden = !active;
  }
  function updateDraft() {
    const count = $('choices').querySelectorAll(':checked').length;
    $('apply-types').textContent = count ? `应用 (${count})` : '恢复默认';
    $('toggle-types').textContent = count === $('choices').childElementCount ? '清空' : '全选';
  }
  const denied = error => ['permission-denied','unauthorized','invalidated','module-disabled',
    'app-revision-mismatch','method-not-exported'].includes(error?.code);
  async function call(method, args) {
    if (!bridge?.call || !bridge.addEventListener || !bridge.ready) throw {code:'no-bridge'};
    let timer;
    try {
      return await Promise.race([
        bridge.call(method, args),
        new Promise((_,reject) => { timer = setTimeout(reject,12000); })
      ]);
    } finally {
      clearTimeout(timer);
    }
  }

  // Scrolling the feed must not cancel a catalog read, or vice versa.
  let catalogVersion = 0;
  async function loadTypes() {
    const version = ++catalogVersion;
    const current = () => panel.open && version === catalogVersion;
    $('choices').replaceChildren();
    $('toggle-types').hidden = $('apply-types').hidden = $('retry-types').hidden = true;
    $('category-hint').textContent = '正在读取类别…';
    if (!panel.open) panel.showModal();
    const names = [], visited = new Set();
    let position = null;
    try {
      do {
        const page = await call('record_types', position ? {cursor:position} : {});
        if (!current()) return;
        if (!Array.isArray(page?.items) || page.items.length > 100) throw new Error('invalid catalog');
        for (const kind of page.items) {
          if (typeof kind !== 'string' || kind.length > 64 || !/^[a-z][a-z0-9]*(?:_[a-z0-9]+)*$/.test(kind)
              || (names.length && kind <= names[names.length-1])) throw new Error('invalid type');
          names.push(kind);
        }
        position = page.next_cursor;
        if (position !== null) {
          if (typeof position !== 'string' || !position || position.length > 384 || visited.has(position)
              || !page.items.length) throw new Error('invalid catalog cursor');
          visited.add(position);
        }
      } while (position !== null);
    } catch (error) {
      if (!current()) return;
      if (denied(error)) {
        invalidate();
        $('status').textContent = '无法访问记录，请检查登录状态与读取权限';
        return;
      }
      $('category-hint').textContent = '暂时无法读取类别，请重试。';
      $('retry-types').hidden = false;
      return;
    }
    if (!names.length) {
      $('category-hint').textContent = '当前账号还没有记录类别。';
      return;
    }
    const checked = new Set(selectedTypes);
    const choices = document.createDocumentFragment();
    for (const kind of names) {
      const label = node('label');
      const input = node('input');
      input.type = 'checkbox';
      input.value = kind;
      input.checked = checked.has(kind);
      label.append(input, typeName(kind));
      choices.append(label);
    }
    $('choices').append(choices);
    $('category-hint').textContent = '可多选，只显示所选类别的记录。';
    $('toggle-types').hidden = $('apply-types').hidden = false;
    updateDraft();
  }
  $('categories').onclick = $('retry-types').onclick = loadTypes;
  panel.onclose = () => {
    if (!panel.open) {
      catalogVersion++;
      $('choices').replaceChildren();
    }
  };
  $('choices').onchange = updateDraft;
  $('toggle-types').onclick = () => {
    const selectAll = !!$('choices').querySelector('input:not(:checked)');
    for (const input of $('choices').querySelectorAll('input')) input.checked = selectAll;
    updateDraft();
  };
  $('cancel-types').onclick = () => panel.close();
  $('apply-types').onclick = () => {
    const kinds = Array.from($('choices').querySelectorAll(':checked'), input => input.value);
    panel.close();
    updateTypes(kinds);
    select(selected);
  };
  $('clear-types').onclick = () => {
    updateTypes([]);
    select(selected);
  };

  function icon(path) {
    const svg = document.createElementNS('http://www.w3.org/2000/svg','svg');
    svg.setAttribute('viewBox','0 0 24 24');
    svg.setAttribute('aria-hidden','true');
    const p = document.createElementNS(svg.namespaceURI,'path');
    p.setAttribute('d', path);
    svg.append(p);
    return svg;
  }
  const observer = new ResizeObserver(entries => {
    for (const {target: p} of entries) {
      p.nextElementSibling.hidden = p.classList.contains('fold') && p.scrollHeight <= p.clientHeight + 1;
    }
  });
  function article(item, start) {
    const [title, path] = typeDisplay.get(item.type) ?? [item.type,typeDisplay.get('base')[1]];
    const row = node('article', undefined, typeDisplay.has(item.type) ? item.type : '');
    const time = node('time',clock(start),'time');
    time.dateTime = item.started_at;
    if (item.ended_at) {
      const end = new Date(item.ended_at);
      const sameDay = key(start) === key(end);
      if (!sameDay || clock(start) !== clock(end)) {
        const prefix = sameDay ? '' : dateLabel(end)+' ';
        time.append(node('small','– '+prefix+clock(end)));
      }
    }
    const kind = node('strong',title);
    kind.prepend(icon(path));
    const entry = node('div',undefined,'entry');
    const text = node('p',item.content,'fold');
    const toggle = node('button');
    toggle.hidden = true;
    toggle.append(icon('m6 9 6 6 6-6'));
    const setOpen = open => {
      text.classList.toggle('fold',!open);
      toggle.setAttribute('aria-expanded',open);
      toggle.setAttribute('aria-label', open ? '收起' : '展开全文');
    };
    setOpen(false);
    row.onclick = event => {
      if (toggle.hidden || (!toggle.contains(event.target) && !window.getSelection()?.isCollapsed)) return;
      const opening = text.classList.contains('fold');
      setOpen(opening);
      if (!opening && row.getBoundingClientRect().top < row.parentNode.firstElementChild.getBoundingClientRect().bottom) {
        row.scrollIntoView({block:'start'});
      }
    };
    entry.append(text,toggle);
    row.append(time,kind,entry);
    observer.observe(text);
    return row;
  }

  // Only a successful page with a fresh cursor can arm automatic paging.
  // Recheck after each append, even if the list is still too short to scroll.
  let canContinue = false, nextTimer;
  function loadIfNearEnd() {
    if (!canContinue || document.hidden || !main.clientHeight) return;
    if (main.scrollHeight - main.scrollTop - main.clientHeight <= 200) load();
  }
  main.addEventListener('scroll', loadIfNearEnd, {passive:true});
  document.addEventListener('visibilitychange', loadIfNearEnd);
  const layout = new ResizeObserver(loadIfNearEnd);
  layout.observe(main);
  layout.observe($('feed'));

  function clear() {
    canContinue = false;
    clearTimeout(nextTimer);
    generation++;
    observer.disconnect();
    $('feed').replaceChildren();
    seen.clear();
    cursors.clear();
    cursor = null;
    lastDay = '';
    hidden = 0;
  }
  function validPage(page) {
    const nonempty = s => typeof s === 'string' && s.length > 0;
    return Array.isArray(page?.items) && page.items.length <= 100 &&
      (page.skipped === undefined || (Number.isInteger(page.skipped) && page.skipped >= 0)) &&
      (page.at_least === undefined || typeof page.at_least === 'boolean') &&
      (page.next_cursor === null || (nonempty(page.next_cursor) && !cursors.has(page.next_cursor) &&
        (page.items.length > 0 || page.skipped > 0))) &&
      page.items.every(r => nonempty(r?.id) && nonempty(r.content) && nonempty(r.type) &&
        (!selectedTypes.length || selectedTypes.includes(r.type)) &&
        nonempty(r.started_at) && Number.isFinite(Date.parse(r.started_at)) &&
        (r.ended_at === null || (nonempty(r.ended_at) && Number.isFinite(Date.parse(r.ended_at)))));
  }
  async function load() {
    canContinue = false;
    const current = ++generation;
    const status = $('status');
    $('retry').hidden = true;
    status.textContent = cursor ? '正在加载更早的记录…' : '正在读取…';
    $('refresh').disabled = true;
    $('refresh').hidden = false;
    try {
      const page = await call('browse', {...filter, ...(cursor && {cursor})});
      if (current !== generation) return;
      if (!validPage(page)) throw new Error('invalid page');
      const previousCount = seen.size;
      let group = $('feed').lastElementChild;
      const today = key(new Date());
      for (const item of page.items) {
        if (seen.has(item.id)) continue;
        seen.add(item.id);
        const start = new Date(item.started_at);
        if (lastDay !== key(start)) {
          lastDay = key(start);
          const heading = node('h2',dateLabel(start));
          heading.append(node('small','星期'+weekday[start.getDay()]));
          if (lastDay === today) heading.append(node('span','今天'));
          group = node('section');
          group.append(heading);
          $('feed').append(group);
        }
        group.append(article(item,start));
      }
      cursor = page.next_cursor;
      if (cursor) cursors.add(cursor);
      hidden += page.skipped ?? 0;
      // 基础记录每份上传一条。只有它们时说明数据收到了，但还没有处理结果。
      status.textContent = cursor ? (seen.size ? '' : '正在查找更早的记录…')
        : seen.size ? '已读到最早一条'
        : selectedTypes.length ? '没有符合所选类别的记录'
        : hidden ? `${selected ? '这一天上传了' : '已上传'}${page.at_least ? '至少' : ''} ${hidden} 份数据，还没有处理结果`
        : selected ? '这一天没有记录' : '还没有记录';
      if (cursor) {
        // Pace duplicate-only pages when records change between requests.
        nextTimer = setTimeout(() => {
          if (current !== generation) return;
          canContinue = true;
          loadIfNearEnd();
        }, seen.size === previousCount ? 500 : 0);
      }
    } catch (error) {
      if (current !== generation) return;
      if (error?.code === 'no-bridge') {
        $('refresh').hidden = true;
        status.textContent = '请在 Eupho 中打开记录应用';
      } else if (denied(error)) {
        invalidate();
        status.textContent = '无法访问记录，请检查登录状态与读取权限';
      } else {
        status.textContent = '暂时无法读取记录';
        $('refresh').hidden = !cursor;
        $('retry').hidden = false;
      }
    } finally {
      if (current === generation) $('refresh').disabled = false;
    }
  }
  $('retry').onclick = load;
  function invalidate() {
    clear();
    if (panel.open) panel.close();
    $('choices').replaceChildren();
    catalogVersion++;
    updateTypes([]);
    filter = {};
    $('retry').hidden = true;
    $('refresh').disabled = false;
    $('refresh').hidden = false;
    $('status').textContent = '页面已暂停，请刷新记录';
  }
  // A permission change is a signal to discard, never a grant or a retry.
  bridge?.addEventListener?.('permissionchange', invalidate);
  bridge?.addEventListener?.('beforeclose', invalidate);
  window.addEventListener('pagehide', invalidate);
  bridge?.ready?.();
  if (!generation) select('');
})();
