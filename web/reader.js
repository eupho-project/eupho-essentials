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
  // Two static fans of contour lines, independent of record contents and scrolling.
  const contours = f => Array.from({length: 44}, (_, i) => f(i / 43)).join('');
  $('ebb').setAttribute('d', contours(t =>
    `M${-230+520*t} 1040C${-280+490*t} ${690+80*t} ${325-220*t} ${760-360*t} ${-48+72*t} ${535-230*t}S-290 0 -240 -60`));
  $('flow').setAttribute('d', contours(t =>
    `M${960+640*t} -70C${1510+270*t} ${150-220*t} ${1070+180*t} ${330+200*t} ${1350+250*t} ${470+240*t}S1580 890 1500 1040`));
  const bridge = window.eupho;
  const main = document.querySelector('main');
  let selected = '', generation = 0, cursor = null;
  let day, filter = {}, hidden = 0;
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
    ['speech', ['语音转写','M3 9v6m4-10v14m5-17v20m5-15v10m4-8v6']],
    ['ambient', ['环境声音','M12 2v20M2 12h20M5 5l14 14M19 5 5 19']],
    ['location', ['位置','M12 2 22 12 12 22 2 12Z M9 12h6m-3-3v6']],
    ['note', ['随记','M8 3 3 21M16 3l-5 18M4 9h17M2 15h17']],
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
      const label = node('label',undefined,styleFor(kind));
      const input = node('input');
      input.type = 'checkbox';
      input.value = kind;
      input.checked = checked.has(kind);
      label.append(input, symbol(kind), node('span',typeName(kind)));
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
  const styleFor = kind => typeDisplay.has(kind) ? kind : 'other';
  const symbol = kind => icon(typeDisplay.get(kind)?.[1] ?? 'M3 12h18m-9-9v18');
  const fullTime = d => `${clock(d)}:${pad(d.getSeconds())}`;
  function startDay(start, today) {
    const section = node('section');
    const heading = node('h2');
    const date = node('span',undefined,'date');
    date.append(node('b',pad(start.getMonth()+1)),node('i'),node('b',pad(start.getDate())));
    const meta = node('span',undefined,'meta');
    meta.append(node('span',start.getFullYear()),node('small','星期'+weekday[start.getDay()]));
    if (today) meta.append(node('em','今天'));
    heading.setAttribute('aria-label',`${start.getFullYear()}年${start.getMonth()+1}月${start.getDate()}日 星期${weekday[start.getDay()]}${today ? ' 今天' : ''}`);
    const score = node('span',undefined,'score');
    const timespan = node('span',undefined,'span');
    const count = node('span',undefined,'count');
    const chart = document.createElementNS('http://www.w3.org/2000/svg','svg');
    chart.setAttribute('viewBox','0 0 360 36');
    chart.setAttribute('preserveAspectRatio','none');
    chart.setAttribute('aria-hidden','true');
    chart.classList.add('summary');
    const caption = node('span',undefined,'caption');
    caption.append(node('span','时长谱','score-name'),timespan,count);
    score.append(chart,caption);
    heading.append(date,meta,score);
    section.append(heading);
    $('feed').append(section);
    return {section, timespan, count, chart, date:key(start), first:clock(start), marks:[], minute:null};
  }

  function drawScore(group) {
    const {first,last,marks,chart} = group;
    const total = marks.length;
    chart.replaceChildren();
    chart.classList.toggle('sparse',total < 16);
    for (const [mode,limit] of [['wide',48],['compact',28]]) {
      const n = Math.min(limit,total);
      const paths = new Map();
      for (let i=0; i<n; i++) {
        const {kind,height} = marks[n === 1 ? 0 : Math.round(i*(total-1)/(n-1))];
        const x = (i+.5)*360/n;
        paths.set(kind, (paths.get(kind) || '')+`M${x} 35v-${height}`);
      }
      for (const [kind,commands] of paths) {
        const path = document.createElementNS(chart.namespaceURI,'path');
        path.setAttribute('class',`${mode} ${kind}`);
        path.setAttribute('d',commands);
        chart.append(path);
      }
    }
    chart.parentElement.title = '按时间倒序显示已载入记录。颜色表示类别，高度表示相对时长，宽屏最多取样 48 条，窄屏 28 条。';
    group.timespan.textContent = first === last ? first : `${first} → ${last}`;
    group.count.textContent = `已载入 ${total} 条`;
  }

  // One compact, descending minute scale: every tick is an event, not an audio sample.
  function minuteIndex(stamp) {
    const strip = node('span',undefined,'track');
    strip.setAttribute('aria-hidden','true');
    const svg = document.createElementNS('http://www.w3.org/2000/svg','svg');
    svg.setAttribute('viewBox','0 0 600 40');
    svg.setAttribute('preserveAspectRatio','none');
    const ruler = node('span',undefined,'ruler');
    for (const label of ['60','30','00 秒']) ruler.append(node('i',label));
    strip.append(svg,ruler);
    stamp.append(strip);
    return svg;
  }

  function markEvent(chart,start,kind,seconds) {
    const x = Math.max(8,Math.min(592,600-start.getSeconds()*10-start.getMilliseconds()/100));
    const tick = document.createElementNS(chart.namespaceURI,'path');
    const height = Math.min(36,14+Math.log2(seconds+1)*10);
    tick.setAttribute('d',`M${x} 39v-${height}`);
    tick.setAttribute('class',kind);
    chart.append(tick);
  }

  function addRecord(item, start, today) {
    if (day?.date !== key(start)) day = startDay(start,key(start) === today);
    const minute = Math.floor(start.getTime()/60000);
    if (day.minute !== minute) {
      day.minute = minute;
      day.lastType = null;
      const block = node('div',undefined,'minute');
      const stamp = node('h3');
      day.tally = node('small');
      stamp.append(node('span',clock(start)),day.tally);
      day.index = minuteIndex(stamp);
      day.lines = node('div',undefined,'lines');
      block.append(stamp,day.lines);
      day.section.append(block);
    }
    const end = item.ended_at ? new Date(item.ended_at) : null;
    const seconds = end ? Math.max(0,(end-start)/1000) : 0;
    day.marks.push({kind:styleFor(item.type), height:Math.min(34,Math.round(5+Math.log2(1+seconds)*10))});
    day.last = clock(start);
    markEvent(day.index,start,styleFor(item.type),seconds);
    const row = article(item,start,end,seconds);
    if (day.lastType === item.type && typeDisplay.has(item.type)) {
      row.classList.add('continuation');
      day.lines.lastElementChild.classList.add('continues');
    }
    day.lastType = item.type;
    day.lines.append(row);
    day.tally.textContent = `${day.lines.childElementCount} 条`;
  }

  const observer = new ResizeObserver(entries => {
    for (const {target: p} of entries) {
      p.nextElementSibling.hidden = p.classList.contains('fold') && p.scrollHeight <= p.clientHeight + 1;
    }
  });
  function article(item,start,end,seconds) {
    const row = node('article',undefined,styleFor(item.type));
    if (item.content.length > 20 || item.content.includes('\n') || seconds >= 60) row.classList.add('long');
    const time = node('time',undefined,'time');
    time.dateTime = item.started_at;
    const crossDay = end && key(start) !== key(end);
    const interval = fullTime(start) + (end ? ` – ${crossDay ? dateLabel(end)+' ' : ''}${fullTime(end)}` : '');
    time.title = interval;
    time.setAttribute('aria-label',interval);
    time.append(node('b',':'+pad(start.getSeconds())));
    if (end) {
      const duration = seconds < 60 ? `${seconds < .1 ? '<0.1' : seconds.toFixed(1)} s` : `至 ${clock(end)}`;
      const elapsed = node('small',crossDay ? `${dateLabel(end)} ${clock(end)}` : duration);
      time.append(elapsed);
    }
    const kind = node('strong');
    kind.title = typeName(item.type);
    kind.append(symbol(item.type),node('span',typeName(item.type)));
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
      if (!opening && row.getBoundingClientRect().top < main.getBoundingClientRect().top + row.closest('section').firstElementChild.offsetHeight) {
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
    day = null;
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
      const changed = new Set();
      const today = key(new Date());
      for (const item of page.items) {
        if (seen.has(item.id)) continue;
        seen.add(item.id);
        addRecord(item,new Date(item.started_at),today);
        changed.add(day);
      }
      for (const group of changed) drawScore(group);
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
