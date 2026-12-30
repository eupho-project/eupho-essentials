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
  let selected = '', generation = 0, filter = {}, hidden = 0;
  const seen = new Set();
  let selectedTypes = [];

  // Local midnights, not 24 elapsed hours: a repeated minute has two slots.
  function bounds(date) {
    const start = new Date(date+'T00:00:00');
    const end = new Date(date+'T12:00:00');
    end.setDate(end.getDate()+1);
    end.setHours(0,0,0,0);
    return {start:start.toISOString(),end:end.toISOString()};
  }
  $('all').onclick = () => select('');
  $('today').onclick = () => select(key(new Date()));
  $('date').onchange = e => select(e.target.value);
  $('refresh').onclick = () => select(selected);
  function select(date,returning = false) {
    selected = date;
    const today = date === key(new Date());
    $('all').setAttribute('aria-pressed', !date);
    $('today').setAttribute('aria-pressed', today);
    $('date').parentNode.classList.toggle('active', !!date && !today);
    $('date').value = date;
    $('picked').textContent = date && !today ? dateLabel(new Date(date+'T12:00:00')) : '选日期';
    filter = selectedTypes.length ? {types: selectedTypes} : {};
    if (date) Object.assign(filter,bounds(date));
    clear();
    main.scrollTop = 0;
    load(older,returning);
    distribution(date || key(new Date()));
  }

  const panel = $('category-panel');
  function updateTypes(kinds) {
    selectedTypes = kinds;
    const active = kinds.length > 0;
    const summary = kinds.join('、');
    $('category-label').textContent = !active ? '类别' : kinds.length === 1 ? summary : `已选 ${kinds.length} 类`;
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
      label.append(input, symbol(kind), node('span',kind));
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
  // The catalog is open. A flower is just a stable visual cue, never a type ID.
  // Neither catalog order nor which page arrived first affects the drawing.
  function typeSeed(kind) {
    let hash = 0;
    for (const ch of kind) hash = (Math.imul(hash,31)+ch.charCodeAt(0)) >>> 0;
    return hash;
  }
  const tone = hash => `tone-${(hash >>> 20)%6}`;
  function symbol(kind) {
    const hash = typeSeed(kind);
    const petals = 4 + (hash >>> 4)%5;
    const breadth = 16 / petals;
    const length = 8 + (hash >>> 8)%3;
    const outlines = [
      `M12 10l-${breadth} -4L12 2l${breadth} 4Z`,
      `M12 10Q${12-breadth*2} 3 12 2Q${12+breadth*2} 3 12 10Z`,
      `M12 9Q${12-breadth} 9 ${12-breadth} 6a${breadth} ${breadth} 0 1 1 ${breadth*2} 0Q${12+breadth} 9 12 9Z`,
      `M12 10Q${11-breadth} 7 12 ${12-length}Q${13+breadth} 7 12 10Z`
    ];
    const mark = icon(outlines[(hash >>> 16)%4]);
    mark.classList.add('flower',tone(hash));
    if (hash & 2) mark.setAttribute('transform','rotate(45)');
    for (let i=1; i<petals; i++) {
      const petal = mark.firstChild.cloneNode();
      petal.setAttribute('transform',`rotate(${i*360/petals} 12 12)`);
      mark.append(petal);
    }
    return mark;
  }
  const fullTime = d => `${clock(d)}:${pad(d.getSeconds())}`;
  // The minute index is newest first, but DOM and keyboard order are oldest
  // first. The two sides meet at a whole minute, never inside a run/bundle.
  const minutes = [];
  const dial = $('dial'), seek = $('seek');
  let displayed, activePart, frame, dragging, timeline;
  function insertRecord(item, forward) {
    const start = new Date(item.started_at);
    const minute = Math.floor(+start/60000);
    let part = forward ? minutes[0] : minutes.at(-1);
    let day = part?.day;
    if (day?.date !== key(start)) {
      const section = node('section');
      const title = `${start.getFullYear()}年${start.getMonth()+1}月${start.getDate()}日 星期${weekday[start.getDay()]}`;
      section.append(node('h2',title));
      if (forward) $('feed').append(section);
      else $('feed').prepend(section);
      day = {date:key(start),section};
    }
    if (part?.key !== minute) {
      const block = node('div',undefined,'passage');
      const lines = node('div',undefined,'lines');
      const heading = node('h3',clock(start));
      const tally = node('small');
      heading.append(tally);
      block.append(heading,lines);
      part = {day,block,lines,tally,count:0,key:minute};
      if (forward) {
        day.section.append(block);
        minutes.unshift(part);
      } else {
        day.section.firstElementChild.after(block);
        minutes.push(part);
      }
    }
    part.tally.textContent = `${++part.count} 条`;
    const {last,lines,previous} = part;
    const insert = forward ? 'append' : 'prepend';
    const edge = forward ? 'lastElementChild' : 'firstElementChild';
    if (last?.type === item.type && last.started_at === item.started_at && last.ended_at === item.ended_at) {
      if (!part.bundle) {
        part.bundle = bundle(last,forward);
        part.bundle.root.open = previous.classList.contains('open');
        lineObserver.unobserve(previous.querySelector('p'));
        previous.remove();
        const run = lines[edge];
        if (!run.childElementCount) run.remove();
        else run.firstElementChild.classList.remove('reply');
        if (!lines[edge]?.matches('.bundles')) lines[insert](node('div',undefined,'bundles'));
        lines[edge][insert](part.bundle.root);
        part.previous = null;
      }
      part.bundle.add(item);
    } else {
      part.bundle = null;
      const row = article(item,start);
      const [earlier,later] = forward ? [last,item] : [item,last];
      if (previous && last.type === item.type && previous.parentNode.childElementCount < 4 &&
          Date.parse(later.started_at) - Date.parse(earlier.ended_at || earlier.started_at) <= 4500) {
        (forward ? row : previous).classList.add('reply');
      } else {
        lines[insert](node('div',undefined,`run ${tone(typeSeed(item.type))}`));
      }
      lines[edge][insert](row);
      part.previous = row;
    }
    part.last = item;
  }

  function resetIndex(keepScale) {
    cancelAnimationFrame(frame);
    frame = activePart = dragging = bookmark = null;
    minutes.length = 0;
    if (keepScale) return;
    displayed = null;
    $('calendar').hidden = seek.hidden = true;
    seek.classList.remove('scrubbing','unavailable');
    $('number').removeAttribute('datetime');
    for (const id of ['number','month','weekday','position','total']) $(id).textContent = '';
    dial.removeAttribute('aria-valuetext');
    dial.disabled = true;
    dial.max = dial.value = 0;
    $('hours').removeAttribute('d');
    $('marks').removeAttribute('d');
    $('needle').removeAttribute('d');
    $('grip').removeAttribute('transform');
    paint();
  }
  // A histogram is independent of the reading window and both its cursors.
  // Only the current scope/date can paint; missing counts never mean zero.
  async function distribution(date) {
    const range = bounds(date);
    const start = Date.parse(range.start);
    const size = Math.ceil((Date.parse(range.end)-start)/60000);
    const data = timeline = {date,start,size};
    if (displayed === date) drawScale();
    try {
      const result = await call('histogram',{...filter,...range});
      if (timeline !== data) return;
      const counts = result?.counts;
      if (!Array.isArray(counts) || counts.length !== size ||
          !counts.every(n => Number.isSafeInteger(n) && n >= 0) ||
          counts.reduce((a,b)=>a+b,0) !== result.total) throw new Error('invalid histogram');
      data.counts = counts;
      data.total = result.total;
    } catch (error) {
      if (timeline !== data) return;
      if (denied(error)) return denyAccess();
      data.failed = true;
    }
    if (displayed === date) drawScale();
    else if (!displayed && (selected || data.total)) showDay(date);
  }
  const xAt = offset => 15 + 570*offset/timeline.size;
  function drawScale() {
    const {start,size,counts,total,failed} = timeline;
    dial.max = size-1;
    seek.classList.toggle('unavailable',!!failed);
    for (const id of ['morning','midpoint','evening']) {
      const instant = +new Date(`${timeline.date}T${$(id).textContent}:00:00`);
      $(id).style.left = `${xAt((instant-start)/60000)/6}%`;
    }
    const hours = ['M15 24H585'];
    for (let i=0; i<=size; i+=60) {
      const h = new Date(start+i*60000).getHours()%6 ? 3 : 7;
      hours.push(`M${xAt(i)} ${24-h}v${2*h}`);
    }
    $('hours').setAttribute('d',hours.join(''));
    $('total').textContent = counts ? `当日 ${total} 条` : failed ? '分布暂不可用' : '读取分布…';
    $('marks').removeAttribute('d');
    if (!counts) return;
    // Combine neighbouring minutes for legibility; keep empty intervals blank.
    const step = 15;
    const bars = [];
    for (let i=0; i<size; i+=step) bars.push(counts.slice(i,i+step).reduce((a,b)=>a+b,0));
    const peak = Math.max(...bars);
    const ticks = [];
    bars.forEach((value,i) => {
      if (!value) return;
      const height = 5 + 31*Math.sqrt(value/peak);
      ticks.push(`M${xAt((i+.5)*step)} ${24-height/2}v${height}`);
    });
    $('marks').setAttribute('d',ticks.join(''));
  }
  function indicate(offset) {
    const label = clock(new Date(timeline.start+offset*60000));
    dial.value = offset;
    dial.setAttribute('aria-valuetext',label);
    $('position').textContent = label;
    const x = xAt(offset);
    $('needle').setAttribute('d',`M${x} 1v46`);
    $('grip').setAttribute('transform',`translate(${x})`);
  }
  function showDay(date) {
    displayed = date;
    const start = new Date(date+'T12:00:00');
    $('calendar').hidden = seek.hidden = false;
    $('number').dateTime = date;
    $('number').textContent = pad(start.getDate());
    $('month').textContent = `${start.getFullYear()} 年 ${start.getMonth()+1} 月`;
    $('weekday').textContent = `${date === key(new Date()) ? '今天 · ' : ''}星期${weekday[start.getDay()]}`;
    if (timeline?.date !== date) distribution(date);
    else drawScale();
    paint();
  }
  function showMinute(part) {
    if (displayed !== part.day.date) showDay(part.day.date);
    const changed = activePart !== part;
    if (changed) {
      dial.disabled = false;
      activePart?.block.firstElementChild.removeAttribute('aria-current');
      activePart = part;
      part.block.firstElementChild.setAttribute('aria-current','time');
    }
    const offset = part.key - timeline.start/60000;
    if (!dragging && !jump && (changed || Number(dial.value) !== offset)) indicate(offset);
  }
  const atEnd = () => main.scrollHeight - main.scrollTop - main.clientHeight <= 2;
  let sought, hasUpdates = false;
  function showRail() {
    const away = minutes.length > 0 && (!atEnd() || !!newer.cursor || (!!sought && sought !== minutes[0]));
    main.classList.toggle('in-history',away);
    const notice = jump ? '正在定位…' : jumpFailed ? '定位失败' : hasUpdates ? '有新记录' : !away && minutes.length ? '已到最新' : '';
    if ($('notice').textContent === notice && $('return').hidden === (!away && !hasUpdates)) return;
    $('return').hidden = !away && !hasUpdates;
    $('return').lastElementChild.textContent = hasUpdates ? '查看最新' : '回到最新';
    $('notice').classList.toggle('update',hasUpdates);
    $('notice').textContent = notice;
  }
  // At the latest position, start the screen on a whole row below its sticky
  // minute. Never add more than one row of breathing room or hide a tall entry.
  function alignTail() {
    const feed = $('feed');
    const edge = feed.getBoundingClientRect().bottom - main.clientHeight;
    let space = 0;
    if (feed.clientHeight > main.clientHeight) {
      for (const part of minutes) {
        const box = part.block.getBoundingClientRect();
        if (box.top >= edge) continue;
        const first = edge + part.block.firstElementChild.offsetHeight;
        space = box.bottom - edge;
        for (const row of part.lines.querySelectorAll('article:not(.member),summary')) {
          const rect = row.getBoundingClientRect();
          if (rect.bottom <= first) continue;
          space = rect.top >= first-1 ? 0 : Math.min(rect.bottom-first,box.bottom-edge);
          if (space && rect.bottom >= part.lines.getBoundingClientRect().bottom-1) space = box.bottom-edge;
          break;
        }
        break;
      }
    }
    feed.style.marginBottom = space > 0 && space < Math.min(76,main.clientHeight/5) ? `${space}px` : '';
  }
  // Move the scrollport, not scrollTop: paging and the minute index see only
  // the destination. Its parent clips the motion clear of the dial and footer.
  const reducedMotion = matchMedia('(prefers-reduced-motion: reduce)');
  let slide, slideTop;
  function stopSlide() {
    if (!slide) return;
    slide.cancel();
    slide = null;
    scheduleSync();
  }
  function slideIn(distance) {
    stopSlide();
    if (reducedMotion.matches || document.hidden || !main.animate || Math.abs(distance) < 2) return;
    const travel = Math.min(Math.abs(distance),main.clientHeight * .22,144);
    const y = Math.sign(distance) * travel;
    slideTop = main.scrollTop;
    slide = main.animate([
      {transform:`translateY(${y}px)`,opacity:.32},
      {transform:'translateY(0)',opacity:1}
    ],{duration:170 + travel,easing:'cubic-bezier(.18,.76,.24,1)'});
    slide.onfinish = event => {
      if (event.target === slide) slide = null;
      scheduleSync();
    };
  }
  reducedMotion.addEventListener('change',stopSlide);
  for (const event of ['wheel','touchmove','keydown']) {
    main.parentElement.addEventListener(event,stopSlide,{passive:true});
  }
  function slideTo(move) {
    const top = main.scrollTop;
    move();
    slideIn(main.scrollTop - top);
  }
  function toLatest() {
    sought = null;
    if (minutes.length) showMinute(minutes[0]);
    alignTail();
    main.scrollTop = main.scrollHeight;
    showRail();
  }
  $('return').onclick = () => {
    main.focus({preventScroll:true});
    jump = jumpFailed = null;
    if (hasUpdates || newer.cursor) select(selected,true);
    else slideTo(toLatest);
  };
  function syncIndex() {
    if (dragging || jump || !minutes.length) return;
    const top = main.getBoundingClientRect().top;
    // Near the end there may be too little content below a requested minute
    // to put it at the very top. Keep that dial stop until the reader moves.
    if (sought && atEnd() && sought.block.getBoundingClientRect().top >= top-1) {
      showMinute(sought);
      showRail();
      return;
    }
    sought = null;
    showRail();
    if (atEnd() && !newer.cursor) return showMinute(minutes[0]);
    // Switch when the next heading occupies most of the sticky slot. Scroll
    // padding can otherwise leave a sliver of the previous minute selected.
    const handoff = top + minutes[0].block.firstElementChild.offsetHeight / 2;
    let lo = 0, hi = minutes.length-1;
    while (lo < hi) {
      const mid = (lo+hi)>>1;
      if (minutes[mid].block.getBoundingClientRect().top > handoff) lo = mid+1;
      else hi = mid;
    }
    showMinute(minutes[lo]);
  }
  // The host sidebar changes line breaks in every preceding paragraph. Keep
  // the first visible record in place, or follow the tail if already there.
  let bookmark;
  function scheduleSync() {
    if (frame) return;
    frame = requestAnimationFrame(() => {
      frame = null;
      if (!minutes.length || dragging || jump) return;
      const box = main.getBoundingClientRect();
      if (!box.width || !box.height) return;
      if (bookmark && bookmark.width !== box.width) {
        if (bookmark.tail) {
          alignTail();
          main.scrollTop = main.scrollHeight;
        } else if (bookmark.row?.isConnected) {
          main.scrollTop += bookmark.row.getBoundingClientRect().top - box.top - bookmark.offset;
        }
      }
      syncIndex();
      const y = box.top + activePart.block.firstElementChild.offsetHeight + 6;
      const row = document.elementFromPoint(box.left + box.width/2,y)?.closest('article,summary,.passage');
      bookmark = {width:box.width,tail:atEnd() && !newer.cursor,row,offset:row?.getBoundingClientRect().top - box.top};
    });
  }
  main.addEventListener('scroll',() => {
    if (slide && main.scrollTop !== slideTop) stopSlide();
    jumpFailed = false;
    scheduleSync();
  },{passive:true});
  // Map pointer coordinates to the drawing itself (not the browser's native
  // range thumb margins). Scrubbing never loads pages until release.
  function previewTime(event) {
    const box = $('scale').getBoundingClientRect();
    const fraction = ((event.clientX-box.left)/box.width-.025)/.95;
    indicate(Math.max(0,Math.min(timeline.size-1,Math.round(fraction*timeline.size))));
  }
  seek.onpointerdown = event => {
    if (dial.disabled || !event.isPrimary || event.button !== 0) return;
    event.preventDefault();
    stopSlide();
    seek.classList.add('scrubbing');
    seek.setPointerCapture(event.pointerId);
    dragging = event.pointerId;
    jump = jumpFailed = null;
    previewTime(event);
  };
  seek.onpointermove = event => {
    if (dragging === event.pointerId) previewTime(event);
  };
  seek.onpointerup = event => {
    if (dragging !== event.pointerId) return;
    previewTime(event);
    dragging = null;
    seek.classList.remove('scrubbing');
    seekTime(Number(dial.value));
  };
  seek.onpointercancel = seek.onlostpointercapture = event => {
    if (dragging !== event.pointerId) return;
    dragging = null;
    seek.classList.remove('scrubbing');
    scheduleSync();
    loadIfNearEdge();
  };
  dial.oninput = () => {
    if (!dragging && !dial.disabled) seekTime(Number(dial.value));
  };
  dial.onkeydown = event => {
    const step = {ArrowLeft:-1,ArrowDown:-1,ArrowRight:1,ArrowUp:1}[event.key];
    if (!step || !timeline?.counts) return;
    event.preventDefault();
    for (let i=Number(dial.value)+step; i>=0 && i<timeline.size; i+=step) {
      if (timeline.counts[i]) return seekTime(i);
    }
  };
  function locate(part) {
    sought = part;
    main.scrollTop += part.block.getBoundingClientRect().top - main.getBoundingClientRect().top;
    showMinute(part);
    showRail();
    scheduleSync();
    loadIfNearEdge();
  }
  function seekTime(offset) {
    stopSlide();
    jump = jumpFailed = null;
    // Keep the pointer free over blank stretches. Snap only on release.
    const {counts,start,size} = timeline;
    if (counts && timeline.total) {
      for (let d=0; d<size; d++) {
        if (counts[offset+d]) { offset += d; break; }
        if (counts[offset-d]) { offset -= d; break; }
      }
    }
    const minute = start/60000 + offset;
    const part = minutes.find(m => m.key === minute);
    if (part && !(part === minutes.at(-1) && older.cursor)) return slideTo(() => locate(part));
    indicate(offset);
    jumpTo(minute);
  }

  function secondsLabel(start) {
    const label = node('span',`:${pad(start.getSeconds())}`,'second');
    label.setAttribute('aria-hidden','true');
    return label;
  }

  function interval(item,start) {
    const end = item.ended_at ? new Date(item.ended_at) : null;
    const crossDay = end && key(start) !== key(end);
    const time = node('time',fullTime(start),'time');
    time.dateTime = item.started_at;
    if (end) {
      const seconds = Math.max(0,(end-start)/1000);
      const duration = seconds < 60 ? `${seconds < .1 ? '<0.1' : seconds.toFixed(1)} 秒`
        : `${Math.floor(seconds/60)} 分 ${Math.floor(seconds%60)} 秒`;
      time.append(` – ${crossDay ? dateLabel(end)+' ' : ''}${fullTime(end)}`,node('small',duration));
    }
    return time;
  }

  function bundle(first,forward) {
    const root = node('details');
    const summary = node('summary');
    const names = node('span',undefined,'names');
    const count = node('small');
    const list = node('div');
    summary.append(symbol(first.type),names,count,icon('M6 9l6 6 6-6'));
    root.append(summary,list);
    const labels = new Set();
    const start = new Date(first.started_at);
    const second = secondsLabel(start);
    summary.append(second);
    function add(item) {
      const row = node('article',undefined,'member');
      row.dataset.kind = item.type;
      const detail = node('div',undefined,'detail');
      detail.append(node('strong',item.type),interval(item,start));
      const message = prepareMessage(item);
      row.append(detail);
      if (message) {
        // A bundle can gain members across pages while it is already open.
        const display = () => {
          if (root.open && !row.firstElementChild.matches('.message')) row.prepend(message.open());
          if (!root.open) row.replaceChildren(detail);
        };
        root.addEventListener('toggle',display);
        display();
      } else row.prepend(node('p',item.content));
      if (forward) list.append(row);
      else list.prepend(row);
      if (labels.size < 3) labels.add(message?.summary ?? item.content);
      names.textContent = labels.size <= 2 ? (forward ? [...labels] : [...labels].reverse()).join('、') : first.type;
      count.textContent = `${list.childElementCount} 条`;
      summary.setAttribute('aria-label',`${first.type} ${names.textContent}，${count.textContent}`);
    }
    add(first);
    return {root,add};
  }

  // Snapshot at mutation time, not request time: the user can keep reading
  // while the page is in flight. Fall back to the stable tail if the anchor
  // itself becomes part of a cross-page disclosure.
  function preservePosition(change) {
    if (!minutes.length || (atEnd() && !newer.cursor)) {
      change();
      alignTail();
      main.scrollTop = main.scrollHeight;
      return;
    }
    const box = main.getBoundingClientRect();
    const row = document.elementFromPoint(box.left+box.width/2, box.top+box.height/3)?.closest('article,summary');
    const top = row?.getBoundingClientRect().top;
    const bottom = $('feed').getBoundingClientRect().bottom;
    change();
    main.scrollTop += row?.isConnected ? row.getBoundingClientRect().top-top
      : $('feed').getBoundingClientRect().bottom-bottom;
  }
  const lineObserver = new ResizeObserver(entries => {
    const changes = [];
    for (const {target,contentRect} of entries) {
      const multiline = contentRect.height > parseFloat(getComputedStyle(target).lineHeight)+1;
      const clipped = multiline && target.scrollHeight > target.clientHeight + 1;
      if (multiline !== target.classList.contains('flowing') || clipped !== target.classList.contains('clipped')) {
        changes.push([target,multiline,clipped]);
      }
    }
    if (changes.length) preservePosition(() => {
      for (const [target,multiline,clipped] of changes) {
        target.classList.toggle('flowing',multiline);
        target.classList.toggle('clipped',clipped);
      }
    });
  });
  function article(item,start) {
    const row = node('article');
    row.dataset.kind = item.type;
    const time = interval(item,start);
    const kind = item.type;
    const entry = node('div',undefined,'entry');
    const detail = node('div',undefined,'detail');
    detail.append(node('strong',kind),time);
    detail.hidden = true;
    const message = prepareMessage(item);
    const text = node('p',message?.summary ?? item.content);
    entry.append(text,detail);
    lineObserver.observe(text);
    const toggle = node('button');
    toggle.append(symbol(item.type));
    toggle.title = `${kind} · ${time.firstChild.data}`;
    toggle.setAttribute('aria-expanded','false');
    toggle.setAttribute('aria-label',`展开全文与详情，${kind} ${fullTime(start)}`);
    row.onclick = event => {
      if (event.target.closest('pre,table,.formula') || (!toggle.contains(event.target) && !window.getSelection()?.isCollapsed)) return;
      const tail = !newer.cursor && atEnd() && row === minutes[0]?.lines.lastElementChild?.lastElementChild;
      const open = row.classList.toggle('open');
      detail.hidden = !open;
      if (message) {
        text.hidden = open;
        if (open) {
          lineObserver.unobserve(text);
          detail.before(message.open());
        } else {
          entry.querySelector('.message').remove();
          lineObserver.observe(text);
        }
      }
      toggle.setAttribute('aria-expanded',open);
      toggle.setAttribute('aria-label',`${open ? '收起' : '展开全文与详情'}，${kind} ${fullTime(start)}`);
      const top = main.getBoundingClientRect().top + (parseFloat(getComputedStyle(main).scrollPaddingTop) || 0);
      if (tail && row.offsetHeight < main.clientHeight - (top-main.getBoundingClientRect().top)) toLatest();
      else if (row.getBoundingClientRect().top < top) row.scrollIntoView({block:'start'});
    };
    const second = secondsLabel(start);
    row.append(toggle,entry,second);
    return row;
  }

  // A day-specific ink landscape. Draw only on date, size or theme changes;
  // the drawing uses the calendar date, never record content or audio.
  const shore = $('shore');
  let painting;
  function paint() {
    cancelAnimationFrame(painting);
    painting = requestAnimationFrame(() => {
      const {clientWidth:w,clientHeight:h} = shore;
      const ctx = shore.getContext('2d');
      if (!ctx || !w || !h) return;
      const ratio = Math.min(2,window.devicePixelRatio,1600/Math.max(w,h));
      shore.width = w*ratio;
      shore.height = h*ratio;
      const css = getComputedStyle(shore);
      const small = !!css.getPropertyValue('--compact');
      const k = Math.min(h/358,w/800);
      const width = w/k;
      const horizon = h*(small ? .44 : .57);
      ctx.setTransform(small ? -k*ratio : k*ratio,0,0,k*ratio,small ? shore.width : 0,horizon*ratio);
      const paper = getComputedStyle(document.documentElement).backgroundColor;
      const palette = {paper,mist:css.outlineColor,pine:css.color,sun:css.borderTopColor};
      drawLake(ctx,width,palette,Number((displayed || '2000-01-01').replaceAll('-','')));
    });
  }
  function drawLake(ctx,width,{paper,mist,pine,sun},seed) {
    const random = () => ((seed = (1664525*seed+1013904223) >>> 0) / 4294967296);
    function stroke(path,ink,opacity,weight) {
      ctx.globalAlpha = opacity;
      ctx.strokeStyle = ink;
      ctx.lineWidth = weight;
      ctx.stroke(new Path2D(path));
    }
    const light = 248 + random()*48;
    const glow = ctx.createRadialGradient(light,-107,20,light,-107,194);
    glow.addColorStop(0,sun);
    glow.addColorStop(1,paper);
    ctx.globalAlpha = .13;
    ctx.fillStyle = glow;
    ctx.fillRect(0,-310,width,310);
    ctx.beginPath();
    ctx.arc(light,-107,24,0,2*Math.PI);
    ctx.fillStyle = sun;
    ctx.globalAlpha = .68;
    ctx.fill();
    // Broken ridgelines, with mist in the folds and a belt of brush at the shore.
    for (let layer=0; layer<5; layer++) {
      const ridge = new Path2D();
      ridge.moveTo(0,0);
      const phase = random()*6;
      const end = [width,width,398,286,170][layer];
      const height = [112,80,94,72,46][layer];
      let noise = 0;
      for (let x=0; x<=end; x+=.7) {
        noise = .94*noise + (random()-.5)*2;
        const wave = 9*Math.sin(x/35+phase) + 4*Math.sin(x/13+phase) + noise;
        const slope = layer < 2 ? .8+.23*Math.cos(x/73+phase) : Math.pow(1-x/end,.85);
        const y = Math.min(-1,(-height + wave)*slope);
        ridge.lineTo(x,y);
        if (layer >= 2 && random() < .36) {
          const tall = (2+random()*random()*17)*slope;
          ridge.lineTo(x-1.2,y-tall*.3);
          ridge.lineTo(x,y-tall);
          ridge.lineTo(x+1.1,y-tall*.26);
        }
      }
      ridge.lineTo(end,0);
      ridge.closePath();
      const wash = ctx.createLinearGradient(0,-height,0,0);
      wash.addColorStop(0,layer < 2 ? mist : pine);
      wash.addColorStop(1,layer < 4 ? paper : pine);
      ctx.globalAlpha = [.28,.42,.32,.45,.38][layer];
      ctx.fillStyle = wash;
      ctx.fill(ridge);
      ctx.save();
      ctx.scale(1,-.56);
      ctx.globalAlpha = .08;
      ctx.fillStyle = mist;
      ctx.fill(ridge);
      ctx.restore();
    }
    for (let i=0;i<480;i++) {
      const y = random()**2*134;
      ctx.fillStyle = i%3 ? mist : paper;
      ctx.globalAlpha = random()*.38*(1-y/134);
      ctx.fillRect(random()*width,y,random()*38+2,random()+.3);
    }
    for (let i=0;i<90;i++) {
      const y = random()*109;
      ctx.fillStyle = sun;
      ctx.globalAlpha = .12+random()*.3;
      ctx.fillRect(light + (random()-.5)*(18+y*.54),y,random()*15+1,random()*1.2);
    }
    // A skiff, its oar, a reflected wake and three swifts.
    ctx.save();
    ctx.translate(185+random()*31,38);
    ctx.globalAlpha = .77;
    ctx.fillStyle = pine;
    ctx.fill(new Path2D('M-25 -5 Q-5 0 22 -4 L15 1 H-17 Z M-4 -2 L-2 -12 L2 -12 L5 -2 Z M-6 -12 L0 -16 L6 -12 Z'));
    stroke('M-3 -7L14 6 M-28 2h57',pine,.63,1);
    stroke('M-16 5h25m-14 3h20m-24 3H4',pine,.24,1.4);
    ctx.restore();
    for (const [x,y,s] of [[144,-146,1],[122,-131,.65],[159,-126,.52]]) {
      ctx.save();
      ctx.translate(x,y);
      ctx.scale(s,s);
      stroke('M-9 -3Q-2 -3 0 1Q2 -5 8 -6',pine,.72,1.45);
      ctx.restore();
    }
  }
  new ResizeObserver(paint).observe(shore);
  bridge?.addEventListener?.('themechange',paint);
  matchMedia('(prefers-color-scheme: dark)').addEventListener('change',paint);
  // Each arm owns its query, retry and cursor chain. A jump replaces both
  // atomically; a late continuation from an old window cannot reach the DOM.
  function arm(query) {
    return {query,cursor:null,cursors:new Set(),ready:false,loading:false};
  }
  let older, newer, jump, jumpFailed, watch, checking = false;
  const latestIds = new Set();
  function loadIfNearEdge() {
    if (dragging || jump || document.hidden || !main.clientHeight) return;
    if (older?.ready && main.scrollTop <= 200) load(older);
    if (newer?.ready && main.scrollHeight-main.clientHeight-main.scrollTop <= 200) load(newer);
  }
  main.addEventListener('scroll',loadIfNearEdge,{passive:true});
  document.addEventListener('visibilitychange',loadIfNearEdge);
  const layout = new ResizeObserver(() => { loadIfNearEdge(); scheduleSync(); });
  layout.observe(main);
  layout.observe($('feed'));

  // No push channel. Compare a fresh first page with this scope, never
  // splice it into a partially paged history or advance the reading cursor.
  async function checkLatest() {
    if (document.hidden || panel.open || jump || older.loading || newer.loading || checking || hasUpdates) return;
    const scope = filter;
    checking = true;
    try {
      const head = await call('browse',{...scope});
      if (scope !== filter || !validPage(head)) return;
      if (head.items.some(item => !latestIds.has(item.id) && !seen.has(item.id))) {
        hasUpdates = true;
        clearInterval(watch);
        showRail();
      }
    } catch (error) {
      if (scope === filter && denied(error)) denyAccess();
      // A transient probe failure leaves the current view and retry intact.
    } finally {
      if (scope === filter) checking = false;
    }
  }
  function resetWindow(before,after) {
    stopSlide();
    clearTimeout(older?.timer);
    clearTimeout(newer?.timer);
    older = before ?? arm(filter);
    newer = after ?? arm(null);
    sought = jump = jumpFailed = null;
    lineObserver.disconnect();
    resetIndex(!!before);
    $('retry').hidden = $('future').hidden = $('retry-newer').hidden = true;
    $('feed').replaceChildren();
    $('feed').style.marginBottom = '';
    seen.clear();
    hidden = 0;
  }
  function clear() {
    checking = hasUpdates = false;
    clearInterval(watch);
    watch = timeline = null;
    latestIds.clear();
    generation++;
    resetWindow();
    showRail();
  }
  function denyAccess() {
    invalidate();
    $('status').textContent = '无法访问记录，请检查登录状态与读取权限';
  }
  function validPage(page,side) {
    const nonempty = s => typeof s === 'string' && s.length > 0;
    return Array.isArray(page?.items) && page.items.length <= 100 &&
      (page.skipped === undefined || (Number.isInteger(page.skipped) && page.skipped >= 0)) &&
      (page.at_least === undefined || typeof page.at_least === 'boolean') &&
      (page.next_cursor === null || (nonempty(page.next_cursor) && !side?.cursors.has(page.next_cursor) &&
        (page.items.length > 0 || page.skipped > 0))) &&
      page.items.every(r => nonempty(r?.id) && nonempty(r.content) && nonempty(r.type) &&
        (!selectedTypes.length || selectedTypes.includes(r.type)) &&
        nonempty(r.started_at) && Number.isFinite(Date.parse(r.started_at)) &&
        (r.ended_at === null || (nonempty(r.ended_at) && Number.isFinite(Date.parse(r.ended_at)))));
  }
  async function readPage(side) {
    // A sibling can fail first in Promise.all. A denial on either arm still
    // clears this scope, even if another arm has already reported a timeout.
    const scope = filter;
    let page;
    try {
      page = await call('browse',{...side.query,...(side.cursor && {cursor:side.cursor})});
    } catch (error) {
      if (scope === filter && denied(error)) denyAccess();
      throw error;
    }
    if (!validPage(page,side)) throw new Error('invalid page');
    return page;
  }
  function accept(side,page) {
    const previous = seen.size;
    for (const item of page.items) {
      if (seen.has(item.id)) continue;
      seen.add(item.id);
      insertRecord(item,side === newer);
    }
    side.cursor = page.next_cursor;
    if (side.cursor) {
      side.cursors.add(side.cursor);
      side.timer = setTimeout(() => {
        side.ready = true;
        loadIfNearEdge();
      },seen.size === previous ? 500 : 0);
    }
    if (side === newer) {
      $('future').hidden = !side.cursor;
      $('later').textContent = side.cursor ? '向下查看更多记录' : '';
      return;
    }
    hidden += page.skipped ?? 0;
    $('status').textContent = side.cursor ? (seen.size ? '向上查看更早的记录' : '正在查找更早的记录…')
      : seen.size ? '已读到最早一条'
      : selectedTypes.length ? '没有符合所选类别的记录'
      : hidden ? `${selected ? '这一天上传了' : '已上传'}${page.at_least ? '至少' : ''} ${hidden} 份数据，还没有处理结果`
      : selected ? '这一天没有记录' : '还没有记录';
  }
  async function jumpTo(minute) {
    const pivot = new Date(minute*60000).toISOString();
    const before = arm({...filter,pivot,side:'before'});
    const after = arm({...filter,pivot,side:'after'});
    jump = before;
    showRail();
    try {
      const [left,right] = await Promise.all([readPage(before),readPage(after)]);
      if (jump !== before) return;
      if (!left.items.length && !right.items.length) return select(selected);
      const from = activePart?.key ?? minute;
      resetWindow(before,after);
      accept(newer,right);
      accept(older,left);
      $('refresh').disabled = false;
      // If statistics were unavailable or changed, use the nearer neighbour.
      const closest = minutes.reduce((a,b) => Math.abs(a.key-minute) <= Math.abs(b.key-minute) ? a : b);
      if (!newer.cursor) alignTail();
      locate(closest);
      slideIn(Math.sign(closest.key - from) * main.clientHeight);
    } catch {
      if (jump !== before) return;
      jump = null;
      jumpFailed = true;
      syncIndex();
      loadIfNearEdge();
    }
  }
  async function load(side,returning = false) {
    if (side.loading) return;
    side.ready = false;
    side.loading = true;
    const forward = side === newer;
    const status = $(forward ? 'later' : 'status');
    const retry = $(forward ? 'retry-newer' : 'retry');
    retry.hidden = true;
    status.textContent = forward ? '正在加载后续记录…' : side.cursor ? '正在加载更早的记录…' : '正在读取…';
    $('refresh').disabled = true;
    $('refresh').hidden = false;
    const current = () => side === older || side === newer;
    try {
      const page = await readPage(side);
      if (!current()) return;
      if (!side.cursor) for (const item of page.items) latestIds.add(item.id);
      if (forward) {
        // Appending at a temporary bottom must not follow the new page.
        const target = atEnd() && sought;
        accept(side,page);
        if (target) locate(target);
      } else {
        preservePosition(() => {
          accept(side,page);
          if (!activePart && minutes.length) showMinute(minutes[0]);
        });
      }
      syncIndex();
      if (returning && minutes.length) slideIn(main.clientHeight);
      if (!watch) watch = setInterval(checkLatest,60000);
    } catch (error) {
      if (!current()) return;
      if (error?.code === 'no-bridge') {
        $('refresh').hidden = true;
        status.textContent = '请在 Eupho 中打开记录应用';
      } else {
        status.textContent = '暂时无法读取记录';
        $('refresh').hidden = !side.cursor;
        retry.hidden = false;
      }
    } finally {
      side.loading = false;
      if (current()) $('refresh').disabled = older.loading || newer.loading;
    }
  }
  $('retry').onclick = () => load(older);
  $('retry-newer').onclick = () => load(newer);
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
