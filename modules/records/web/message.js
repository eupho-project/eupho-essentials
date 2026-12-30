// Reading policy for complete ACF messages, not a claim about their source MIME type.
const prepareMessage = (() => {
  'use strict';
  // Parse TeX before Markdown consumes escapes or emphasis. Backtick spans and
  // fenced code are consumed by their own rules, never scanned as rendered text.
  const delimiters = new Map([['$', '$'], ['$$', '$$'], ['\\(', '\\)'], ['\\[', '\\]']]);
  function inlineMath(state,silent) {
    const {src,pos,posMax} = state;
    if (src[pos] !== '$' && src[pos] !== '\\') return false;
    const pair = src.slice(pos,pos+2);
    const open = delimiters.has(pair) ? pair : src[pos];
    const close = delimiters.get(open);
    if (!close) return false;
    const start = pos + open.length;
    const single = open === '$';
    if (single && (src[pos-1] === '$' || /\s/.test(src[start]))) return false;
    for (let i = start; i < posMax && i-start <= 4096; i++) {
      if (src[i] === '`' || (single && src[i] === '\n')) break;
      if (src.startsWith(close,i) && i+close.length <= posMax) {
        // Do not pair currency prices such as "$5 and $10" or "$5、$10".
        if (single && (/\s/.test(src[i-1]) || /[\d$]/.test(src[i+1]))) return false;
        if (!src.slice(start,i).trim()) return false;
        const end = i + close.length;
        if (!silent) {
          const token = state.push('math','',0);
          token.markup = open;
          token.content = src.slice(pos,end);
        }
        state.pos = end;
        return true;
      }
      if (src[i] === '\\') i++;
    }
    // Preserve an unmatched TeX opener instead of stripping its backslash.
    if (open[0] !== '\\') return false;
    if (!silent) state.pending += open;
    state.pos = start;
    return true;
  }

  // A delimiter on its own line can enclose Markdown-looking lines (e.g. -x).
  function blockMath(state,start,end,silent) {
    if (state.sCount[start]-state.blkIndent >= 4) return false;
    const line = i => state.src.slice(state.bMarks[i]+state.tShift[i],state.eMarks[i]).trimEnd();
    const open = line(start);
    if (open !== '$$' && open !== '\\[') return false;
    for (let i = start+1; i < end && state.eMarks[i]-state.bMarks[start] <= 4096; i++) {
      if (!state.isEmpty(i) && state.sCount[i] < state.blkIndent) break;
      if (line(i) !== delimiters.get(open)) continue;
      if (silent) return true;
      const token = state.push('math','',0);
      token.markup = open;
      token.content = state.getLines(start,i+1,state.blkIndent,false).trim();
      token.map = [start,i+1];
      state.line = i+1;
      return true;
    }
    return false;
  }

  let parser;
  function parse(source) {
    if (!parser) {
      parser = window.markdownit({html:false, linkify:false, maxNesting:16});
      parser.inline.ruler.before('escape','math',inlineMath);
      parser.block.ruler.before('blockquote','math',blockMath,{alt:['paragraph']});
    }
    return parser.parse(source, {});
  }

  function formula(token) {
    const displayMode = token.markup === '$$' || token.markup === '\\[';
    const el = document.createElement('span');
    el.className = displayMode ? 'formula display' : 'formula';
    const n = token.markup.length;
    const source = token.content.slice(n,-n).trim();
    if (!source) return token.content;
    try {
      window.katex.render(source,el,{
        displayMode, throwOnError:true, strict:'error', maxExpand:200, maxSize:10,
        // Reject the entire formula for commands involving URLs or HTML.
        trust:() => { throw new Error('Unsupported TeX command'); },
      });
      return el;
    } catch { return token.content; }
  }

  // Only text and fixed presentation elements reach the DOM. Never render HTML,
  // copy token attributes, load images or make a record's links navigable.
  const tags = new Set(['p','blockquote','ul','ol','li','em','strong','s',
    'table','thead','tbody','tr','th','td']);
  function render(source) {
    const root = document.createElement('div');
    root.className = 'markdown';
    let parent = root, remaining = 8000, formulas = 64;
    function append(tokens) {
      for (const t of tokens) {
        if (--remaining < 0) throw new RangeError('Message too complex');
        if (t.hidden || t.type === 'link_open' || t.type === 'link_close') continue;
        if (t.type === 'inline') append(t.children);
        else if (t.type === 'text') parent.append(t.content);
        else if (t.type === 'math') parent.append(formulas-- > 0 ? formula(t) : t.content);
        else if (t.type === 'image') parent.append(t.content ? `[图片：${t.content}]` : '[图片]');
        else if (t.type === 'softbreak' || t.type === 'hardbreak') parent.append(document.createElement('br'));
        else if (t.type === 'hr') parent.append(document.createElement('hr'));
        else if (t.type === 'code_inline' || t.type === 'code_block' || t.type === 'fence') {
          const code = document.createElement('code');
          code.textContent = t.content;
          if (t.type === 'code_inline') parent.append(code);
          else {
            const pre = document.createElement('pre');
            pre.append(code);
            parent.append(pre);
          }
        } else if (t.nesting === 1 && (tags.has(t.tag) || t.type === 'heading_open')) {
          // Keep headings separate from the reader's day and sticky minute headings.
          const heading = t.type === 'heading_open';
          const el = document.createElement(heading ? 'div' : t.tag);
          if (heading) {
            el.setAttribute('role','heading');
            el.setAttribute('aria-level',t.tag.slice(1));
          }
          if (t.tag === 'ol' && t.attrGet('start') !== null) el.start = Number(t.attrGet('start'));
          parent.append(el);
          parent = el;
        } else if (t.nesting === -1) parent = parent.parentNode;
        else throw new Error('Unsupported message token');
      }
    }
    append(parse(source));
    if (parent !== root || !root.hasChildNodes()) throw new Error('Incomplete message');
    return root;
  }

  // A bounded plain-text excerpt; do not build a page of Markdown DOM on load.
  function excerpt(body) {
    const pieces = [];
    for (const token of parse(body.slice(0,1024))) {
      if (token.type === 'inline') {
        pieces.push(token.children.map(t => {
          if (t.type === 'image') return '[图片]';
          if (t.type === 'math') return '[公式]';
          if (t.type === 'softbreak' || t.type === 'hardbreak') return '\n';
          return t.content;
        }).join(''));
      } else if (token.type === 'math') pieces.push('[公式]');
      else if (token.type === 'fence' || token.type === 'code_block') pieces.push(token.content);
    }
    return (pieces.join('\n').trim() || body.slice(0,1024)) + (body.length > 1024 ? '…' : '');
  }

  return item => {
    const meta = item.message;
    if (item.type !== 'ai_message' || !['assistant','user'].includes(meta?.role) ||
        !meta.prefix || !item.content.startsWith(meta.prefix) || !window.markdownit) return null;
    const body = item.content.slice(meta.prefix.length);
    let formatted = meta.role === 'assistant';
    let summary = item.content;
    if (formatted) {
      try { summary = `助手：${excerpt(body)}`; }
      catch { return null; }
    }
    function open() {
      const panel = document.createElement('div');
      panel.className = 'message';
      const bar = document.createElement('div');
      bar.className = 'message-bar';
      const label = document.createElement('span');
      const toggle = document.createElement('button');
      bar.append(label,toggle);
      function update() {
        let content;
        if (formatted) {
          try { content = render(body); }
          catch { formatted = false; toggle.hidden = true; }
        }
        if (!formatted) {
          content = document.createElement('p');
          content.className = 'original';
          content.textContent = item.content;
        }
        label.textContent = formatted ? (meta.role === 'assistant' ? '助手' : '用户') : '原文';
        toggle.textContent = formatted ? '查看原文' : '查看 Markdown';
        panel.replaceChildren(bar,content);
      }
      toggle.onclick = event => {
        event.stopPropagation();
        formatted = !formatted;
        update();
        toggle.focus({preventScroll:true});
      };
      update();
      return panel;
    }
    return {summary,open};
  };
})();
