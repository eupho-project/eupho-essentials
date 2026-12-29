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
  let selected = '', month = new Date(), generation = 0, cursor = null;
  let lastDay = '', filter = {}, showBase = false, hidden = 0;
  const seen = new Set(), cursors = new Set();

  function calendar() {
    const today = key(new Date());
    $('month').textContent = `${month.getFullYear()} 年 ${month.getMonth()+1} 月`;
    const d = new Date(month);
    d.setDate(1);
    const cells = Array.from('一二三四五六日', day => node('span', day));
    for (let i = 0; i < (d.getDay()+6)%7; i++) cells.push(node('span'));
    while (d.getMonth() === month.getMonth()) {
      const date = key(d);
      const btn = node('button', d.getDate());
      btn.setAttribute('aria-label', date);
      btn.setAttribute('aria-pressed', date === selected);
      if (date === today) btn.setAttribute('aria-current', 'date');
      btn.onclick = () => select(date);
      cells.push(btn);
      d.setDate(d.getDate()+1);
    }
    $('days').replaceChildren(...cells);
  }
  function move(step) {
    month.setDate(1);
    month.setMonth(month.getMonth()+step);
    calendar();
  }
  $('prev').onclick = () => move(-1);
  $('next').onclick = () => move(1);
  $('all').onclick = () => select('');
  $('today').onclick = () => select(key(new Date()));
  $('date').onchange = e => select(e.target.value);
  $('refresh').onclick = () => select(selected);
  $('base').onclick = () => {
    showBase = !showBase;
    $('base').setAttribute('aria-pressed', showBase);
    $('base').textContent = showBase ? '隐藏基础记录' : '显示基础记录';
    select(selected);
  };

  function select(date) {
    selected = date;
    month = date ? new Date(date+'T12:00:00') : new Date();
    const today = date === key(new Date());
    $('all').setAttribute('aria-pressed', !date);
    $('today').setAttribute('aria-pressed', today);
    $('date').parentNode.classList.toggle('active', !!date && !today);
    $('date').value = date;
    $('heading').textContent = !date ? '全部记录' : today ? '今天' : dateLabel(month);
    calendar();
    filter = {};
    if (date) {
      // 以设备自然日划分；次日零点不一定在 24 小时后。
      const start = new Date(date+'T00:00:00');
      const end = new Date(month);
      end.setDate(end.getDate()+1);
      end.setHours(0,0,0,0);
      filter = {start: start.toISOString(), end: end.toISOString()};
    }
    clear();
    window.scrollTo(0,0);
    load();
  }

  const types = new Map([
    ['speech', ['语音转写','M3 10v4m4-8v12m5-15v18m5-14v10m4-7v4']],
    ['ambient', ['环境声音','M4 11v2m4-5v8m4-12v16m4-12v8m4-5v2']],
    ['location', ['位置','M20 10c0 6-8 12-8 12S4 16 4 10a8 8 0 1 1 16 0Zm-5 0a3 3 0 1 1-6 0 3 3 0 0 1 6 0Z']],
    ['note', ['随记','M5 19l1-5L17 3l4 4-11 11-5 1Zm10-14 4 4M13 20h8']],
    ['base', ['基础记录','M5 3h10l4 4v14H5zM14 3v5h5M9 12h6m-6 4h5']]
  ]);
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
    const [title, path] = types.get(item.type) ?? [item.type,types.get('base')[1]];
    const row = node('article', undefined, types.has(item.type) ? item.type : '');
    const time = node('time',clock(start),'time');
    time.dateTime = item.started_at;
    if (item.ended_at) {
      const end = new Date(item.ended_at);
      const prefix = key(start) === key(end) ? '' : dateLabel(end)+' ';
      time.append(node('small',prefix+clock(end)));
    }
    const glyph = node('div',undefined,'icon');
    glyph.append(icon(path));
    const entry = node('div',undefined,'entry');
    const text = node('p',item.content,'fold');
    const toggle = node('button');
    toggle.hidden = true;
    const setOpen = open => {
      text.classList.toggle('fold',!open);
      toggle.setAttribute('aria-expanded',open);
      toggle.replaceChildren(open ? '收起' : '展开全文',icon('m6 9 6 6 6-6'));
    };
    setOpen(false);
    toggle.onclick = () => {
      const opening = text.classList.contains('fold');
      setOpen(opening);
      if (!opening && row.getBoundingClientRect().top < 0) row.scrollIntoView({block:'start'});
    };
    entry.append(node('strong',title),text,toggle);
    row.append(time,glyph,entry);
    observer.observe(text);
    return row;
  }
  function clear() {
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
    return Array.isArray(page?.items) && page.items.length <= 20 &&
      (page.skipped === undefined || (Number.isInteger(page.skipped) && page.skipped >= 0)) &&
      // 一页全是被隐藏的基础记录时，可以没有条目但仍有游标。
      (page.next_cursor === null || (nonempty(page.next_cursor) && !cursors.has(page.next_cursor) &&
        (page.items.length > 0 || page.skipped > 0))) &&
      page.items.every(r => nonempty(r?.id) && nonempty(r.content) && nonempty(r.type) &&
        nonempty(r.started_at) && Number.isFinite(Date.parse(r.started_at)) &&
        (r.ended_at === null || (nonempty(r.ended_at) && Number.isFinite(Date.parse(r.ended_at)))));
  }
  async function load() {
    const current = ++generation;
    const status = $('status'), more = $('more');
    more.hidden = true;
    status.textContent = '正在读取…';
    $('refresh').disabled = true;
    let timer;
    try {
      if (!bridge?.call || !bridge.addEventListener || !bridge.ready) throw {code:'no-bridge'};
      const page = await Promise.race([
        bridge.call('browse', {...filter, ...(showBase && {base:true}), ...(cursor && {cursor})}),
        new Promise((_,reject) => { timer = setTimeout(reject,12000); })
      ]);
      if (current !== generation) return;
      if (!validPage(page)) throw new Error('invalid page');
      const batch = document.createDocumentFragment();
      for (const item of page.items) {
        if (seen.has(item.id)) continue;
        seen.add(item.id);
        const start = new Date(item.started_at);
        if (lastDay !== key(start)) {
          lastDay = key(start);
          const heading = node('h2',dateLabel(start));
          heading.append(node('small','星期'+weekday[start.getDay()]));
          batch.append(heading);
        }
        batch.append(article(item,start));
      }
      $('feed').append(batch);
      cursor = page.next_cursor;
      if (cursor) cursors.add(cursor);
      hidden += page.skipped ?? 0;
      // 基础记录每份上传一条。只有它们时说明数据收到了，但还没有处理结果。
      status.textContent = cursor ? (seen.size ? '' : '这一段只有基础记录')
        : seen.size ? '已读到最早一条'
        : hidden ? `${selected ? '这一天上传了' : '已上传'} ${hidden} 份数据，还没有处理结果`
        : selected ? '这一天没有记录' : '还没有记录';
      more.hidden = !cursor;
      more.textContent = seen.size ? '加载更早的记录' : '继续查找更早的记录';
    } catch (error) {
      if (current !== generation) return;
      if (error?.code === 'no-bridge') {
        status.textContent = '请在 Eupho 中打开记录应用';
      } else if (['permission-denied','unauthorized','invalidated','module-disabled',
                  'app-revision-mismatch','method-not-exported'].includes(error?.code)) {
        invalidate();
        status.textContent = '无法访问记录，请检查登录状态与读取权限';
      } else {
        status.textContent = '暂时无法读取记录';
        more.textContent = '重试';
        more.hidden = false;
      }
    } finally {
      clearTimeout(timer);
      if (current === generation) $('refresh').disabled = false;
    }
  }
  $('more').onclick = load;
  function invalidate() {
    clear();
    $('more').hidden = true;
    $('refresh').disabled = false;
    $('status').textContent = '页面已暂停，请刷新记录';
  }
  // A permission change is a signal to discard, never a grant or a retry.
  bridge?.addEventListener?.('permissionchange', invalidate);
  bridge?.addEventListener?.('beforeclose', invalidate);
  window.addEventListener('pagehide', invalidate);
  bridge?.ready?.();
  if (!generation) select('');
})();
