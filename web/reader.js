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
  // Core pages and both minute indexes run newest first. Prepend in that order
  // so DOM, keyboard traversal and screen readers all run oldest first.
  // A repeated local minute after a DST change has a different epoch key.
  const minutes = [];
  const dial = $('dial');
  let displayed, activePart, activeLength, frame, dragging;
  function prependRecord(item, start, today) {
    if (day?.date !== key(start)) {
      const section = node('section');
      const title = `${start.getFullYear()}年${start.getMonth()+1}月${start.getDate()}日 星期${weekday[start.getDay()]}`;
      const heading = node('h2',title);
      section.append(heading);
      $('feed').prepend(section);
      day = {date:key(start),start,section,minutes:[],count:0,today:key(start) === today};
    }
    const minute = Math.floor(start.getTime()/60000);
    if (minutes.at(-1)?.key !== minute) {
      const block = node('div',undefined,'passage');
      const lines = node('div',undefined,'lines');
      const heading = node('h3',clock(start));
      const tally = node('small');
      heading.append(tally);
      block.append(heading,lines);
      day.section.firstElementChild.after(block);
      const part = {day,block,lines,tally,count:0,key:minute,label:clock(start),index:day.minutes.length};
      day.minutes.push(part);
      minutes.push(part);
    }
    day.count++;
    const part = minutes.at(-1);
    part.count++;
    part.tally.textContent = `${part.count} 条`;
    const last = day.last;
    // Exact simultaneous neighbours only; each original remains accessible.
    if (last?.type === item.type && last.started_at === item.started_at && last.ended_at === item.ended_at) {
      if (!day.bundle) {
        day.bundle = bundle(last);
        const old = part.previous;
        day.bundle.root.open = old.classList.contains('open');
        lineObserver.unobserve(old.querySelector('p'));
        old.remove();
        const run = part.lines.firstElementChild;
        if (!run.childElementCount) run.remove();
        else run.firstElementChild.classList.remove('reply');
        if (!part.lines.firstElementChild?.matches('.bundles')) part.lines.prepend(node('div',undefined,'bundles'));
        part.lines.firstElementChild.prepend(day.bundle.root);
        part.previous = null;
      }
      day.bundle.prepend(item);
    } else {
      day.bundle = null;
      const row = article(item,start);
      const gap = last ? Date.parse(last.started_at) - Date.parse(item.ended_at || item.started_at) : Infinity;
      if (last?.type === item.type && part.previous && gap <= 4500 && part.previous.parentNode.childElementCount < 4) {
        part.previous.classList.add('reply');
      } else {
        const run = node('div',undefined,'run');
        run.classList.add(tone(typeSeed(item.type)));
        part.lines.prepend(run);
      }
      part.lines.firstElementChild.prepend(row);
      part.previous = row;
    }
    day.last = item;
  }

  function resetIndex() {
    cancelAnimationFrame(frame);
    frame = displayed = activePart = dragging = bookmark = null;
    minutes.length = 0;
    $('calendar').hidden = $('seek').hidden = true;
    $('number').removeAttribute('datetime');
    for (const id of ['number','month','weekday','position','earliest','midpoint','latest','total']) $(id).textContent = '';
    dial.removeAttribute('aria-valuetext');
    dial.max = dial.value = 0;
    $('marks').removeAttribute('d');
    $('needle').removeAttribute('d');
    $('grip').removeAttribute('transform');
    paint();
  }
  const xAt = (n,i) => n === 1 ? 300 : 585 - 570*i/(n-1);
  function showMinute(part) {
    const group = part.day;
    const {start,minutes: parts,count} = group;
    const n = parts.length;
    if (displayed !== group) {
      displayed = group;
      $('calendar').hidden = false;
      $('number').dateTime = group.date;
      $('number').textContent = pad(start.getDate());
      $('month').textContent = `${start.getFullYear()} 年 ${start.getMonth()+1} 月`;
      $('weekday').textContent = `${group.today ? '今天 · ' : ''}星期${weekday[start.getDay()]}`;
      paint();
    }
    if (group.drawn !== count || activePart?.day !== group) {
      group.drawn = count;
      $('seek').hidden = n === 1;
      $('earliest').textContent = parts[n-1].label;
      $('latest').textContent = parts[0].label;
      $('total').textContent = `已载入 ${count} 条`;
      dial.max = n-1;
      dial.disabled = n === 1;
      // Use an actual stop, not the midpoint of elapsed time across gaps.
      const mid = Math.floor((n-1)/2);
      $('midpoint').textContent = n >= 7 ? parts[mid].label : '';
      $('midpoint').style.left = `${xAt(n,mid)/6}%`;
      // Keep all stops on the dial. For dense days draw the peak in each
      // bucket, scaled to this day so busy minutes don't all hit a ceiling.
      const bars = Array(Math.min(n,61)).fill(0);
      parts.forEach(({count},i) => {
        const bin = Math.round(i*(bars.length-1)/Math.max(1,n-1));
        bars[bin] = Math.max(bars[bin],count);
      });
      const peak = Math.max(...bars);
      const ticks = [];
      const divisions = n <= 10 ? 5 : n <= 25 ? 2 : 1;
      bars.forEach((value,i) => {
        const height = 5 + 31*Math.sqrt(value/peak);
        ticks.push(`M${xAt(bars.length,i)} ${24-height/2}v${height}`);
        if (i === 0) return;
        for (let j=1; j<divisions; j++) ticks.push(`M${xAt(n,i-j/divisions)} 21v6`);
      });
      $('marks').setAttribute('d',ticks.join(''));
    }
    if (activePart === part && activeLength === n) return;
    activePart?.block.firstElementChild.removeAttribute('aria-current');
    activePart = part;
    part.block.firstElementChild.setAttribute('aria-current','time');
    activeLength = n;
    dial.value = n-1-part.index;
    dial.setAttribute('aria-valuetext',part.label);
    $('position').textContent = part.label;
    const x = xAt(n,part.index);
    $('needle').setAttribute('d',`M${x} 1v46`);
    $('grip').setAttribute('transform',`translate(${x})`);
  }
  const atEnd = () => main.scrollHeight - main.scrollTop - main.clientHeight <= 2;
  let sought, hasUpdates = false;
  function showRail() {
    const away = minutes.length > 0 && !atEnd();
    main.classList.toggle('in-history',away);
    const notice = hasUpdates ? '有新记录' : !away && minutes.length ? '已到最新' : '';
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
  function toLatest() {
    sought = null;
    if (minutes.length) showMinute(minutes[0]);
    alignTail();
    main.scrollTop = main.scrollHeight;
    showRail();
  }
  $('return').onclick = () => {
    main.focus({preventScroll:true});
    if (hasUpdates) select(selected);
    else toLatest();
  };
  function syncIndex() {
    if (dragging || !minutes.length) return;
    showRail();
    const top = main.getBoundingClientRect().top;
    // Near the end there may be too little content below a requested minute
    // to put it at the very top. Keep that dial stop until the reader moves.
    if (sought && atEnd() && sought.block.getBoundingClientRect().top >= top-1) {
      showMinute(sought);
      return;
    }
    sought = null;
    if (atEnd()) return showMinute(minutes[0]);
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
      if (!minutes.length || dragging) return;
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
      bookmark = {width:box.width,tail:atEnd(),row,offset:row?.getBoundingClientRect().top - box.top};
    });
  }
  main.addEventListener('scroll',scheduleSync,{passive:true});
  dial.onpointerdown = event => {
    dial.setPointerCapture(event.pointerId);
    dragging = true;
  };
  dial.onpointercancel = dial.onlostpointercapture = () => {
    dragging = false;
    scheduleSync();
    loadIfNearTop();
  };
  dial.oninput = () => {
    if (!displayed) return;
    sought = displayed.minutes[Number(dial.max)-Number(dial.value)];
    main.scrollTop += sought.block.getBoundingClientRect().top - main.getBoundingClientRect().top;
    showMinute(sought);
    showRail();
  };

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

  function bundle(first) {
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
    function prepend(item) {
      const row = node('article',undefined,'member');
      row.dataset.kind = item.type;
      const detail = node('div',undefined,'detail');
      detail.append(node('strong',item.type),interval(item,start));
      row.append(node('p',item.content),detail);
      list.prepend(row);
      if (labels.size < 3) labels.add(item.content);
      names.textContent = labels.size <= 2 ? [...labels].reverse().join('、') : first.type;
      count.textContent = `${list.childElementCount} 条`;
      summary.setAttribute('aria-label',`${first.type} ${names.textContent}，${count.textContent}`);
    }
    prepend(first);
    return {root,prepend};
  }

  // Snapshot at mutation time, not request time: the user can keep reading
  // while the page is in flight. Fall back to the stable tail if the anchor
  // itself becomes part of a cross-page disclosure.
  function preservePosition(change) {
    if (!minutes.length || atEnd()) {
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
    const text = node('p',item.content);
    entry.append(text,detail);
    lineObserver.observe(text);
    const toggle = node('button');
    toggle.append(symbol(item.type));
    toggle.title = `${kind} · ${time.firstChild.data}`;
    toggle.setAttribute('aria-expanded','false');
    toggle.setAttribute('aria-label',`展开全文与详情，${kind} ${fullTime(start)}`);
    row.onclick = event => {
      if (!toggle.contains(event.target) && !window.getSelection()?.isCollapsed) return;
      const tail = atEnd() && row === minutes[0]?.lines.lastElementChild?.lastElementChild;
      const open = row.classList.toggle('open');
      detail.hidden = !open;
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
      const k = small ? Math.min(h/358,w/800) : Math.min(w/500,h/555);
      const width = w/k;
      const horizon = h*(small ? .44 : .57);
      ctx.setTransform(small ? -k*ratio : k*ratio,0,0,k*ratio,small ? shore.width : 0,horizon*ratio);
      const paper = getComputedStyle(document.documentElement).backgroundColor;
      const palette = {paper,mist:css.outlineColor,pine:css.color,sun:css.borderTopColor};
      drawLake(ctx,width,palette,Number((displayed?.date || '2000-01-01').replaceAll('-','')));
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
  // Only an accepted page with a fresh cursor arms upward pagination.
  let canContinue = false, nextTimer, checking = false, loading = false, watch;
  function loadIfNearTop() {
    if (canContinue && !dragging && !document.hidden && main.clientHeight && main.scrollTop <= 200) load();
  }
  main.addEventListener('scroll',loadIfNearTop,{passive:true});
  document.addEventListener('visibilitychange',loadIfNearTop);
  const layout = new ResizeObserver(() => { loadIfNearTop(); scheduleSync(); });
  layout.observe(main);
  layout.observe($('feed'));

  // No push channel. Compare a fresh first page with this scope, never
  // splice it into a partially paged history or advance the reading cursor.
  async function checkLatest() {
    if (document.hidden || panel.open || loading || checking || hasUpdates) return;
    const scope = filter;
    checking = true;
    try {
      const head = await call('browse',{...scope});
      if (scope !== filter || !validPage(head,true)) return;
      if (head.items.some(item => !seen.has(item.id))) {
        hasUpdates = true;
        clearInterval(watch);
        showRail();
      }
    } catch (error) {
      if (scope === filter && denied(error)) {
        invalidate();
        $('status').textContent = '无法访问记录，请检查登录状态与读取权限';
      }
      // A transient probe failure leaves the current view and retry intact.
    } finally {
      if (scope === filter) checking = false;
    }
  }
  function clear() {
    canContinue = loading = checking = hasUpdates = false;
    clearTimeout(nextTimer);
    clearInterval(watch);
    watch = sought = null;
    generation++;
    lineObserver.disconnect();
    resetIndex();
    showRail();
    $('feed').replaceChildren();
    $('feed').style.marginBottom = '';
    seen.clear();
    cursors.clear();
    cursor = null;
    day = null;
    hidden = 0;
  }
  function validPage(page,probe = false) {
    const nonempty = s => typeof s === 'string' && s.length > 0;
    return Array.isArray(page?.items) && page.items.length <= 100 &&
      (page.skipped === undefined || (Number.isInteger(page.skipped) && page.skipped >= 0)) &&
      (page.at_least === undefined || typeof page.at_least === 'boolean') &&
      (page.next_cursor === null || (nonempty(page.next_cursor) && (probe || !cursors.has(page.next_cursor)) &&
        (page.items.length > 0 || page.skipped > 0))) &&
      page.items.every(r => nonempty(r?.id) && nonempty(r.content) && nonempty(r.type) &&
        (!selectedTypes.length || selectedTypes.includes(r.type)) &&
        nonempty(r.started_at) && Number.isFinite(Date.parse(r.started_at)) &&
        (r.ended_at === null || (nonempty(r.ended_at) && Number.isFinite(Date.parse(r.ended_at)))));
  }
  async function load() {
    canContinue = false;
    loading = true;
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
      const today = key(new Date());
      preservePosition(() => {
        for (const item of page.items) {
          if (seen.has(item.id)) continue;
          seen.add(item.id);
          prependRecord(item,new Date(item.started_at),today);
        }
        cursor = page.next_cursor;
        if (cursor) cursors.add(cursor);
        hidden += page.skipped ?? 0;
        status.textContent = cursor ? (seen.size ? '向上查看更早的记录' : '正在查找更早的记录…')
          : seen.size ? '已读到最早一条'
          : selectedTypes.length ? '没有符合所选类别的记录'
          : hidden ? `${selected ? '这一天上传了' : '已上传'}${page.at_least ? '至少' : ''} ${hidden} 份数据，还没有处理结果`
          : selected ? '这一天没有记录' : '还没有记录';
        if (!previousCount && seen.size) showMinute(minutes[0]);
      });
      syncIndex();
      if (!watch) watch = setInterval(checkLatest,60000);
      if (cursor) {
        // Pace duplicate-only pages when records change between requests.
        nextTimer = setTimeout(() => {
          if (current !== generation) return;
          canContinue = true;
          loadIfNearTop();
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
      if (current === generation) {
        loading = false;
        $('refresh').disabled = false;
      }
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
