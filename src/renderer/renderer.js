/* global marked, DOMPurify */
(() => {
  const api = window.codedesk;
  const $ = (id) => document.getElementById(id);

  // ==================================================================
  // Trạng thái
  // ==================================================================
  const state = {
    sessionId: null,
    cwd: null,
    busy: false,
    title: 'Phiên mới',
    liveTexts: [],
    lastText: null,
    tools: new Map(),
    perms: new Map(),
    liveUuids: new Set(),
    edits: new Map(), // file -> [{old,new}] cho thư mục không phải git
    attachments: [],
    files: [],
    filesCwd: null,
    commands: [],
    meta: null,
    init: null,
    auth: null,
    limits: {},
    sessions: [],
  };

  const store = {
    get(k, d) { try { const v = localStorage.getItem('codedesk.' + k); return v === null ? d : JSON.parse(v); } catch { return d; } },
    set(k, v) { try { localStorage.setItem('codedesk.' + k, JSON.stringify(v)); } catch { /* bỏ qua */ } },
  };

  const thread = $('thread');
  const scroller = $('scroller');
  const input = $('input');

  // ==================================================================
  // Tiện ích
  // ==================================================================
  function el(tag, cls, text) {
    const n = document.createElement(tag);
    if (cls) n.className = cls;
    if (text != null) n.textContent = text;
    return n;
  }
  const svg = (d) => {
    const s = document.createElementNS('http://www.w3.org/2000/svg', 'svg');
    s.setAttribute('viewBox', '0 0 16 16');
    s.innerHTML = d;
    return s;
  };
  const ICON = {
    edit: '<path d="M10.5 2.5 13.5 5.5 6 13H3v-3z"/>',
    trash: '<path d="M3 4.5h10M6.5 4.5V3h3v1.5M4.5 4.5l.5 9h6l.5-9"/>',
  };

  const md = (text) => DOMPurify.sanitize(marked.parse(String(text || ''), { gfm: true, breaks: false }));
  const cleanErr = (err) => String(err?.message || err).replace(/^Error invoking remote method '[^']+': (Error: )?/, '');
  const stripAnsi = (s) => String(s || '').replace(/\x1b\[[0-9;]*[A-Za-z]/g, '');
  const basename = (p) => String(p || '').split(/[\\/]/).filter(Boolean).pop() || p;

  function rel(p) {
    if (!p) return '';
    p = String(p);
    if (state.cwd && p.startsWith(state.cwd + '/')) return p.slice(state.cwd.length + 1);
    return p;
  }

  function truncate(s, n = 8000) {
    s = String(s ?? '');
    return s.length > n ? s.slice(0, n) + `\n… (đã cắt ${s.length - n} ký tự)` : s;
  }

  function timeAgo(ms) {
    const s = Math.max(1, Math.round((Date.now() - ms) / 1000));
    if (s < 60) return 'vừa xong';
    if (s < 3600) return `${Math.floor(s / 60)} phút trước`;
    if (s < 86400) return `${Math.floor(s / 3600)} giờ trước`;
    if (s < 86400 * 7) return `${Math.floor(s / 86400)} ngày trước`;
    return new Date(ms).toLocaleDateString('vi-VN');
  }

  function toMs(t) {
    if (t == null) return null;
    if (typeof t === 'number') return t < 1e12 ? t * 1000 : t;
    const d = Date.parse(t);
    return Number.isNaN(d) ? null : d;
  }

  function fmtReset(t) {
    const ms = toMs(t);
    if (!ms) return '';
    const d = new Date(ms);
    const sameDay = d.toDateString() === new Date().toDateString();
    const time = d.toLocaleTimeString('vi-VN', { hour: '2-digit', minute: '2-digit' });
    return sameDay ? `đặt lại lúc ${time}` : `đặt lại ${d.toLocaleDateString('vi-VN', { weekday: 'short', day: 'numeric', month: 'numeric' })} ${time}`;
  }

  const fmtTokens = (n) => (n >= 1000 ? `${(n / 1000).toFixed(n >= 100000 ? 0 : 1)}k` : String(n || 0));
  const levelCls = (p) => (p >= 90 ? 'bad' : p >= 70 ? 'warn' : '');

  // ==================================================================
  // Cuộn
  // ==================================================================
  let stickBottom = true;
  scroller.addEventListener('scroll', () => {
    stickBottom = scroller.scrollHeight - scroller.scrollTop - scroller.clientHeight < 80;
  });
  function autoScroll(force) {
    if (force || stickBottom) requestAnimationFrame(() => { scroller.scrollTop = scroller.scrollHeight; });
  }

  // ==================================================================
  // Thread
  // ==================================================================
  const working = el('div', 'working');
  working.append(el('span', 'spark', '✻'), el('span', null, 'Đang làm…'));

  function append(node) {
    if (working.isConnected) thread.insertBefore(node, working);
    else thread.append(node);
    $('empty').hidden = true;
    autoScroll();
    return node;
  }

  function clearThread() {
    thread.replaceChildren();
    state.liveTexts = [];
    state.tools.clear();
    state.perms.clear();
    state.edits.clear();
    state.liveUuids.clear();
    $('empty').hidden = false;
  }

  function enhanceCode(root) {
    for (const pre of root.querySelectorAll('pre')) {
      if (pre.querySelector('.copy')) continue;
      const b = el('button', 'copy', 'Copy');
      b.onclick = (e) => {
        e.stopPropagation();
        navigator.clipboard.writeText(pre.querySelector('code')?.innerText ?? pre.innerText);
        b.textContent = 'Đã copy';
        setTimeout(() => { b.textContent = 'Copy'; }, 1200);
      };
      pre.append(b);
    }
  }

  function setMd(node, text) {
    node.innerHTML = md(text);
    enhanceCode(node);
  }

  function addUser(text, { images = [], uuid = null } = {}) {
    const wrap = el('div', 'msg user');
    if (images.length) {
      const imgs = el('div', 'imgs');
      for (const src of images) { const i = el('img'); i.src = src; imgs.append(i); }
      wrap.append(imgs);
    }
    if (text) wrap.append(el('div', 'bubble', text));
    const acts = el('div', 'uacts');
    const copy = el('button', null, 'Sao chép');
    copy.onclick = () => navigator.clipboard.writeText(text || '');
    const reuse = el('button', null, 'Sửa lại');
    reuse.onclick = () => { input.value = text || ''; autosize(); input.focus(); };
    acts.append(copy, reuse);
    if (uuid) {
      const rw = el('button', null, '↶ Khôi phục file');
      rw.title = 'Đưa các file về trạng thái trước tin nhắn này';
      rw.dataset.uuid = uuid;
      rw.hidden = !state.liveUuids.has(uuid);
      rw.onclick = () => rewindTo(uuid);
      acts.append(rw);
    }
    wrap.append(acts);
    append(wrap);
    autoScroll(true);
  }

  function addText(text) {
    const n = el('div', 'msg md');
    setMd(n, text);
    return append(n);
  }

  function addThinking(text) {
    if (!text || !text.trim()) return;
    const d = el('details', 'msg thinking');
    d.append(el('summary', null, '✻ Suy nghĩ'));
    const body = el('div', 'md');
    setMd(body, text);
    d.append(body);
    append(d);
  }

  const notice = (text) => append(el('div', 'notice', text));

  const AUTH_ERR = /401|authenticat|OAuth|invalid.*(token|key)|x-api-key/i;
  function errorBox(text) {
    const box = el('div', 'error-box', text);
    if (AUTH_ERR.test(text)) {
      const b = el('button', 'small', 'Đổi token / API key');
      b.onclick = () => showAuth(true);
      box.append(b);
    }
    append(box);
  }

  function sysOutput(text) {
    const n = el('div', 'msg sysout');
    n.append(el('pre', null, stripAnsi(text)));
    append(n);
  }

  // Văn bản đang stream
  let renderPending = false;
  function startLive() {
    const n = el('div', 'msg md');
    append(n);
    state.liveTexts.push({ el: n, raw: '' });
  }
  function appendLive(delta) {
    if (!state.liveTexts.length) startLive();
    state.liveTexts[state.liveTexts.length - 1].raw += delta;
    if (!renderPending) {
      renderPending = true;
      requestAnimationFrame(() => {
        renderPending = false;
        for (const l of state.liveTexts) l.el.innerHTML = md(l.raw);
        autoScroll();
      });
    }
  }

  // ==================================================================
  // Công cụ
  // ==================================================================
  function toolArg(name, i = {}) {
    switch (name) {
      case 'Bash': return i.command;
      case 'Read': case 'Write': case 'Edit': case 'MultiEdit': return rel(i.file_path);
      case 'NotebookEdit': return rel(i.notebook_path);
      case 'Glob': return i.pattern;
      case 'Grep': return `"${i.pattern}"` + (i.path ? ` trong ${rel(i.path)}` : '');
      case 'WebFetch': return i.url;
      case 'WebSearch': return i.query;
      case 'Task': case 'Agent': return i.description;
      case 'Skill': return i.skill || i.command || '';
      case 'TodoWrite': return `${(i.todos || []).length} việc`;
      case 'ExitPlanMode': return 'kế hoạch';
      case 'AskUserQuestion': return (i.questions || []).map((q) => q.header || q.question).join(', ');
      default: return Object.values(i).find((x) => typeof x === 'string') || '';
    }
  }

  function diffView(oldStr, newStr) {
    const pre = el('pre', 'diff');
    if (oldStr) for (const line of String(oldStr).split('\n')) pre.append(el('div', 'del', '- ' + line));
    for (const line of String(newStr ?? '').split('\n')) pre.append(el('div', 'add', '+ ' + line));
    return pre;
  }

  function unifiedDiff(text) {
    const pre = el('pre', 'diff diff-pre');
    const lines = String(text || '').split('\n');
    for (const line of lines) {
      if (/^(diff --git|index |--- |\+\+\+ |new file mode|deleted file mode|similarity|rename )/.test(line)) continue;
      const cls = line.startsWith('@@') ? 'hunk' : line.startsWith('+') ? 'add' : line.startsWith('-') ? 'del' : '';
      pre.append(el('div', cls, line || ' '));
    }
    if (!pre.children.length) pre.append(el('div', null, '(không có thay đổi dạng văn bản)'));
    return pre;
  }

  function toolPreview(name, i = {}) {
    if (name === 'Bash') return el('pre', null, (i.description ? `# ${i.description}\n` : '') + i.command);
    if (name === 'Edit') return diffView(i.old_string, i.new_string);
    if (name === 'MultiEdit') {
      const box = el('div');
      for (const e of i.edits || []) box.append(diffView(e.old_string, e.new_string));
      return box;
    }
    if (name === 'Write') return diffView('', truncate(i.content, 4000));
    if (name === 'ExitPlanMode') { const d = el('div', 'md'); setMd(d, i.plan); return d; }
    return el('pre', null, truncate(JSON.stringify(i, null, 2), 4000));
  }

  function renderTodos(todos) {
    const ul = el('ul', 'todos');
    for (const t of todos || []) {
      const li = el('li', t.status);
      const box = t.status === 'completed' ? '☑' : t.status === 'in_progress' ? '◐' : '☐';
      li.append(el('span', 'box', box), el('span', null, t.status === 'in_progress' && t.activeForm ? t.activeForm : t.content));
      ul.append(li);
    }
    return ul;
  }

  function trackEdit(block) {
    const i = block.input || {};
    const f = i.file_path;
    if (!f || !['Edit', 'MultiEdit', 'Write'].includes(block.name)) return;
    const list = state.edits.get(f) || [];
    if (block.name === 'Edit') list.push({ old: i.old_string, new: i.new_string });
    if (block.name === 'MultiEdit') for (const e of i.edits || []) list.push({ old: e.old_string, new: e.new_string });
    if (block.name === 'Write') list.push({ old: '', new: truncate(i.content, 4000) });
    state.edits.set(f, list);
  }

  function addTool(block) {
    trackEdit(block);
    if (block.name === 'TodoWrite') {
      const wrap = el('div', 'msg');
      wrap.append(renderTodos(block.input?.todos));
      append(wrap);
      state.tools.set(block.id, { todo: true });
      return;
    }
    const d = el('details', 'tool running');
    const s = el('summary');
    const elapsed = el('span', 'elapsed muted');
    s.append(el('span', 'dot'), el('span', 'name', block.name), el('span', 'arg', toolArg(block.name, block.input)), elapsed);
    const body = el('div', 'tool-body');
    body.append(toolPreview(block.name, block.input));
    d.append(s, body);
    append(d);
    state.tools.set(block.id, { el: d, body, elapsed });
  }

  function resultText(content) {
    if (typeof content === 'string') return content;
    if (Array.isArray(content)) return content.map((c) => (c.type === 'text' ? c.text : c.type === 'image' ? '[ảnh]' : '')).join('\n');
    return content == null ? '' : JSON.stringify(content, null, 2);
  }

  function finishTool(r) {
    const t = state.tools.get(r.tool_use_id);
    if (!t || t.todo || !t.el) return;
    t.el.classList.remove('running');
    t.el.classList.add(r.is_error ? 'error' : 'ok');
    if (t.elapsed) t.elapsed.textContent = '';
    const text = stripAnsi(resultText(r.content)).trim();
    if (text) t.body.append(el('pre', r.is_error ? 'err' : null, truncate(text)));
  }

  function settleTools(asOk) {
    for (const t of state.tools.values()) {
      if (t.el?.classList.contains('running')) {
        t.el.classList.remove('running');
        t.el.classList.add(asOk ? 'ok' : 'error');
        if (t.elapsed) t.elapsed.textContent = '';
      }
    }
  }

  // ==================================================================
  // Hiển thị nội dung tin nhắn
  // ==================================================================
  function renderAssistant(content, fromLive) {
    if (typeof content === 'string') { addText(content); return; }
    for (const b of content || []) {
      if (b.type === 'text') {
        state.lastText = b.text;
        if (fromLive && state.liveTexts.length) setMd(state.liveTexts.shift().el, b.text);
        else if (b.text?.trim()) addText(b.text);
      } else if (b.type === 'thinking') {
        addThinking(b.thinking);
      } else if (b.type === 'tool_use') {
        addTool(b);
      }
    }
  }

  const HIDDEN_USER = /^\s*<(command-|local-command|system-reminder|bash-|user-memory|task-notification)|^Caveat: /;
  const imgSrc = (b) => (b.source?.type === 'base64' ? `data:${b.source.media_type};base64,${b.source.data}` : b.source?.url);

  function renderUser(content, history, uuid) {
    if (typeof content === 'string') {
      if (history && !HIDDEN_USER.test(content)) addUser(content, { uuid });
      return;
    }
    const texts = [];
    const images = [];
    for (const b of content || []) {
      if (b.type === 'tool_result') finishTool(b);
      else if (history && b.type === 'text' && !HIDDEN_USER.test(b.text)) texts.push(b.text);
      else if (history && b.type === 'image') images.push(imgSrc(b));
    }
    if (texts.length || images.length) addUser(texts.join('\n'), { images, uuid });
  }

  // ==================================================================
  // Sự kiện từ SDK
  // ==================================================================
  function onEvent(m) {
    switch (m.type) {
      case 'system':
        switch (m.subtype) {
          case 'init': {
            const isNew = !state.sessionId;
            state.sessionId = m.session_id;
            state.init = m;
            mergeCommands((m.slash_commands || []).map((n) => ({ name: n })));
            if (isNew) refreshSessions();
            break;
          }
          case 'compact_boundary': notice('— Đã tóm gọn hội thoại —'); break;
          case 'status': if (m.permissionMode) setMode(m.permissionMode, false); break;
          case 'local_command_output': sysOutput(m.content); break;
          case 'informational': if (m.content) notice(stripAnsi(m.content)); break;
          case 'notification': if (m.text) notice(stripAnsi(m.text)); break;
          case 'api_retry': notice(`Lỗi API, đang thử lại (${m.attempt}/${m.max_retries})…`); break;
          case 'commands_changed': mergeCommands(m.commands || [], true); break;
          default: break;
        }
        break;
      case 'stream_event': {
        const e = m.event;
        if (e?.type === 'content_block_start' && e.content_block?.type === 'text') startLive();
        else if (e?.type === 'content_block_delta' && e.delta?.type === 'text_delta') appendLive(e.delta.text);
        break;
      }
      case 'assistant':
        if (!m.parent_tool_use_id) renderAssistant(m.message?.content, true);
        break;
      case 'user':
        if (!m.parent_tool_use_id && !m.isReplay) renderUser(m.message?.content, false);
        break;
      case 'tool_progress': {
        const t = state.tools.get(m.tool_use_id);
        if (t?.elapsed && m.elapsed_time_seconds >= 2) t.elapsed.textContent = `${Math.round(m.elapsed_time_seconds)}s`;
        break;
      }
      case 'rate_limit_event': onRateLimit(m.rate_limit_info); break;
      case 'result': onResult(m); break;
      default: break;
    }
  }

  function onResult(m) {
    state.liveTexts = [];
    if (m.is_error || m.subtype !== 'success') {
      const msg = String(m.result || (m.errors || []).join('\n') || m.subtype);
      const already = state.lastText && msg.trim() === String(state.lastText).trim();
      if (m.subtype !== 'error_during_execution') {
        if (!already) errorBox(msg);
        else if (AUTH_ERR.test(msg)) errorBox('Token hoặc API key có vẻ không hợp lệ hay đã hết hạn.');
      }
    }
    const parts = [];
    if (m.duration_ms) parts.push(`${(m.duration_ms / 1000).toFixed(1)}s`);
    if (m.num_turns) parts.push(`${m.num_turns} lượt`);
    const u = m.usage;
    const inTok = u ? (u.input_tokens || 0) + (u.cache_read_input_tokens || 0) + (u.cache_creation_input_tokens || 0) : 0;
    if (inTok || u?.output_tokens) parts.push(`${fmtTokens(inTok)} vào · ${fmtTokens(u.output_tokens)} ra`);
    if (typeof m.total_cost_usd === 'number' && state.auth?.type === 'apikey') parts.push(`$${m.total_cost_usd.toFixed(3)}`);
    if (parts.length) append(el('div', 'meta', parts.join(' · ')));
    setBusy(false);
    refreshSessions();
    refreshContext();
    refreshChanges();
    loadFiles(true);
  }

  // ==================================================================
  // Usage & context
  // ==================================================================
  const LIMIT_NAMES = {
    five_hour: 'Giới hạn 5 giờ',
    seven_day: 'Giới hạn 7 ngày',
    seven_day_opus: '7 ngày · Opus',
    seven_day_sonnet: '7 ngày · Sonnet',
    seven_day_oauth_apps: '7 ngày · ứng dụng',
    overage: 'Dùng thêm (extra usage)',
  };

  function onRateLimit(info) {
    if (!info) return;
    const type = info.rateLimitType || 'five_hour';
    let pct = info.utilization;
    if (typeof pct === 'number' && pct <= 1) pct *= 100;
    state.limits[type] = { pct: typeof pct === 'number' ? pct : state.limits[type]?.pct, resets: info.resetsAt, status: info.status };
    renderUsagePill();
    if (info.status === 'rejected') {
      errorBox(`Đã chạm ${(LIMIT_NAMES[type] || 'giới hạn sử dụng').toLowerCase()}. ${fmtReset(info.resetsAt)}`.trim());
    }
  }

  function renderUsagePill() {
    const pill = $('pill-usage');
    const entries = Object.entries(state.limits).filter(([, v]) => typeof v.pct === 'number');
    if (!entries.length) { pill.hidden = true; return; }
    entries.sort((a, b) => b[1].pct - a[1].pct);
    const [type, v] = entries[0];
    const short = type === 'five_hour' ? '5h' : type.startsWith('seven_day') ? '7d' : 'Usage';
    pill.replaceChildren();
    const bar = el('span', 'bar');
    const fill = el('i');
    fill.style.width = `${Math.min(100, v.pct)}%`;
    bar.append(fill);
    pill.append(el('span', null, `${short} ${Math.round(v.pct)}%`), bar);
    pill.className = `pill no-drag ${levelCls(v.pct)}`;
    pill.title = `${LIMIT_NAMES[type] || type}: ${Math.round(v.pct)}% ${fmtReset(v.resets)}`;
    pill.hidden = false;
  }

  async function refreshContext() {
    let c = null;
    try { c = await api.contextUsage(); } catch { /* chưa chạy */ }
    const pill = $('pill-context');
    if (!c || typeof c.percentage !== 'number') { pill.hidden = true; return; }
    state.context = c;
    pill.textContent = `Context ${Math.round(c.percentage)}%`;
    pill.className = `pill no-drag ${levelCls(c.percentage)}`;
    pill.title = `${fmtTokens(c.totalTokens)} / ${fmtTokens(c.maxTokens)} token`;
    pill.hidden = false;
  }

  // ==================================================================
  // Hỏi quyền / câu hỏi / kế hoạch
  // ==================================================================
  function finishCard(card, label) {
    card.classList.add('done');
    if (label) card.append(el('div', 'meta', label));
  }

  function reply(id, card, payload, label) {
    api.replyPermission({ id, ...payload });
    state.perms.delete(id);
    finishCard(card, label);
  }

  function onPermission({ id, toolName, input: toolInput, canAlways, blockedPath, reason }) {
    const card = el('div', 'perm');
    state.perms.set(id, card);
    const actions = el('div', 'actions');
    const btn = (label, cls, fn) => { const b = el('button', cls, label); b.onclick = fn; actions.append(b); return b; };

    if (toolName === 'AskUserQuestion') {
      card.append(el('h4', null, 'Claude có câu hỏi cho bạn'));
      const groups = (toolInput.questions || []).map((q, qi) => {
        const box = el('div', 'q');
        box.append(el('div', 'qh', q.question));
        const opts = el('div', 'opts');
        for (const o of q.options || []) {
          const lab = el('label');
          const inp = el('input');
          inp.type = q.multiSelect ? 'checkbox' : 'radio';
          inp.name = `q${id}-${qi}`;
          inp.value = o.label;
          const txt = el('div');
          txt.append(el('span', null, o.label));
          if (o.description) txt.append(el('small', null, o.description));
          lab.append(inp, txt);
          opts.append(lab);
        }
        const other = el('input');
        other.type = 'text';
        other.placeholder = 'Câu trả lời khác…';
        opts.append(other);
        box.append(opts);
        card.append(box);
        return { q, box, other };
      });
      btn('Bỏ qua', 'ghost', () => reply(id, card, { decision: 'deny', message: 'Người dùng bỏ qua câu hỏi.' }, 'Đã bỏ qua'));
      btn('Gửi trả lời', 'primary', () => {
        const answers = {};
        for (const g of groups) {
          const picked = [...g.box.querySelectorAll('input:checked')].map((x) => x.value);
          if (g.other.value.trim()) picked.push(g.other.value.trim());
          answers[g.q.question] = picked.join(', ');
        }
        reply(id, card, { decision: 'allow', updatedInput: { ...toolInput, answers } }, 'Đã trả lời');
      });
    } else if (toolName === 'ExitPlanMode') {
      card.append(el('h4', null, 'Kế hoạch của Claude'), toolPreview(toolName, toolInput));
      btn('Tiếp tục chỉnh kế hoạch', 'ghost', () =>
        reply(id, card, { decision: 'deny', message: 'Người dùng muốn tiếp tục chỉnh kế hoạch.' }, 'Tiếp tục lập kế hoạch'));
      btn('Duyệt, tự chấp nhận sửa', null, () => {
        reply(id, card, { decision: 'allow' }, 'Đã duyệt kế hoạch');
        setMode('acceptEdits', true);
      });
      btn('Duyệt và bắt đầu', 'primary', () => {
        reply(id, card, { decision: 'allow' }, 'Đã duyệt kế hoạch');
        setMode('default', true);
      });
    } else {
      const h = el('h4');
      h.append('Cho phép Claude dùng ', el('code', null, toolName), '?');
      card.append(h);
      if (reason || blockedPath) card.append(el('div', 'why', [reason, blockedPath && `Đường dẫn: ${blockedPath}`].filter(Boolean).join(' · ')));
      card.append(toolPreview(toolName, toolInput));
      btn('Từ chối', 'ghost', () => reply(id, card, { decision: 'deny' }, 'Đã từ chối'));
      if (canAlways) btn('Luôn cho phép', null, () => reply(id, card, { decision: 'always' }, 'Luôn cho phép'));
      btn('Cho phép', 'primary', () => reply(id, card, { decision: 'allow' }, 'Đã cho phép'));
    }
    card.append(actions);
    append(card);
    autoScroll(true);
  }

  function onPermissionCancel(id) {
    const card = state.perms.get(id);
    if (card) { state.perms.delete(id); finishCard(card, 'Đã huỷ'); }
  }

  // ==================================================================
  // Trạng thái chung
  // ==================================================================
  function setBusy(b) {
    state.busy = b;
    $('btn-send').hidden = b;
    $('btn-stop').hidden = !b;
    if (b) append(working);
    else { working.remove(); settleTools(false); }
  }

  function setTitle(t) {
    state.title = t || 'Phiên mới';
    $('title').textContent = state.title;
    api.setTitle(state.title === 'Phiên mới' ? 'CodeDesk' : `${state.title} — CodeDesk`);
  }

  function updateFolder() {
    $('folder-label').textContent = state.cwd ? basename(state.cwd) : 'Không chọn thư mục';
    $('btn-folder').title = state.cwd || 'Chọn thư mục làm việc (⌘O)';
    for (const n of document.querySelectorAll('.session-item')) n.classList.toggle('active', n.dataset.id === state.sessionId);
    refreshChanges();
  }

  function setMode(mode, push) {
    $('mode').value = mode;
    store.set('mode', mode);
    if (push) api.setMode(mode);
  }

  // ==================================================================
  // Gửi tin nhắn
  // ==================================================================
  const LOCAL_CMDS = {
    clear: () => newSession(true),
    new: () => newSession(true),
    usage: () => openSettings('usage'),
    cost: () => openSettings('usage'),
    context: () => openSettings('usage'),
    mcp: () => openSettings('mcp'),
    plugin: () => openSettings('plugins'),
    plugins: () => openSettings('plugins'),
    login: () => showAuth(true),
    settings: () => openSettings('account'),
  };

  async function send() {
    const text = input.value.trim();
    if ((!text && !state.attachments.length) || state.busy) return;
    const cmd = text.match(/^\/(\S+)\s*$/);
    if (cmd && LOCAL_CMDS[cmd[1]] && !state.attachments.length) {
      input.value = '';
      autosize();
      hidePopup();
      LOCAL_CMDS[cmd[1]]();
      return;
    }
    if (!state.auth) { showAuth(); return; }
    if (!state.cwd) { state.cwd = await api.scratchFolder(); updateFolder(); }
    if (!state.sessionId && state.title === 'Phiên mới') setTitle((text || 'Ảnh đính kèm').split('\n')[0].slice(0, 80));
    const images = state.attachments.map((a) => ({ mediaType: a.mediaType, data: a.data }));
    const uuid = crypto.randomUUID();
    state.liveUuids.add(uuid);
    addUser(text, { images: state.attachments.map((a) => a.url), uuid });
    state.attachments = [];
    renderAttachments();
    state.lastText = null;
    input.value = '';
    autosize();
    hidePopup();
    setBusy(true);
    try {
      await api.send({
        text, images, uuid, cwd: state.cwd,
        model: $('model').value, effort: $('effort').value, mode: $('mode').value, resume: state.sessionId,
      });
    } catch (err) {
      errorBox(cleanErr(err));
      setBusy(false);
    }
  }

  async function stop() { if (state.busy) await api.interrupt(); }

  async function newSession(keepFolder = false) {
    if (state.busy) await api.interrupt();
    await api.reset();
    setBusy(false);
    clearThread();
    state.sessionId = null;
    if (!keepFolder) state.cwd = null;
    $('pill-context').hidden = true;
    setTitle('Phiên mới');
    updateFolder();
    input.focus();
  }

  async function pickFolder() {
    const dir = await api.pickFolder();
    if (!dir) return;
    if (state.sessionId || thread.children.length) await newSession(true);
    state.cwd = dir;
    updateFolder();
    loadFiles(true);
    input.focus();
  }

  async function rewindTo(uuid) {
    try {
      const dry = await api.rewind({ uuid, dryRun: true });
      if (!dry?.canRewind) { errorBox('Không khôi phục được: ' + (dry?.error || 'không có điểm lưu cho tin nhắn này.')); return; }
      const files = (dry.filesChanged || []).map(rel);
      if (!(await api.confirmRewind({ files }))) return;
      const r = await api.rewind({ uuid, dryRun: false });
      if (r?.canRewind === false) errorBox('Không khôi phục được: ' + (r.error || ''));
      else notice(`Đã khôi phục ${files.length} file về trước tin nhắn này (+${r?.insertions ?? 0} −${r?.deletions ?? 0}).`);
      refreshChanges();
    } catch (err) {
      errorBox(cleanErr(err));
    }
  }

  // ==================================================================
  // Gợi ý lệnh "/" và file "@"
  // ==================================================================
  const FALLBACK_CMDS = [
    { name: 'clear', description: 'Bắt đầu phiên mới' },
    { name: 'compact', description: 'Tóm gọn hội thoại để giải phóng context' },
    { name: 'usage', description: 'Xem giới hạn sử dụng và context' },
    { name: 'mcp', description: 'Quản lý MCP server' },
    { name: 'plugins', description: 'Quản lý plugin và skill' },
    { name: 'init', description: 'Tạo CLAUDE.md cho project' },
    { name: 'review', description: 'Review thay đổi' },
    { name: 'login', description: 'Đổi token / API key' },
  ];

  function mergeCommands(list, replace) {
    const map = new Map(replace ? [] : state.commands.map((c) => [c.name, c]));
    for (const c of list) {
      if (!c?.name || c.name.startsWith('_') || /^\(removed\)/i.test(c.description || '')) continue;
      const prev = map.get(c.name);
      map.set(c.name, { ...prev, ...c, description: c.description || prev?.description || '' });
    }
    for (const c of FALLBACK_CMDS) if (!map.has(c.name)) map.set(c.name, c);
    state.commands = [...map.values()].sort((a, b) => a.name.localeCompare(b.name));
  }
  mergeCommands([]);

  async function loadFiles(force) {
    if (!state.cwd) { state.files = []; state.filesCwd = null; return; }
    if (!force && state.filesCwd === state.cwd) return;
    state.filesCwd = state.cwd;
    try { state.files = await api.listFiles(state.cwd); } catch { state.files = []; }
  }

  const ac = { kind: null, items: [], sel: 0, start: 0 };

  function hidePopup() { $('popup').hidden = true; ac.kind = null; }

  async function updatePopup() {
    const pos = input.selectionStart;
    const before = input.value.slice(0, pos);
    let m;
    if ((m = before.match(/^\/([^\s]*)$/))) {
      const q = m[1].toLowerCase();
      ac.kind = 'slash';
      ac.start = 0;
      ac.items = state.commands
        .filter((c) => c.name.toLowerCase().includes(q))
        .sort((a, b) => (a.name.toLowerCase().startsWith(q) ? 0 : 1) - (b.name.toLowerCase().startsWith(q) ? 0 : 1))
        .slice(0, 60);
    } else if ((m = before.match(/(^|\s)@([^\s@]*)$/))) {
      if (!state.cwd) { hidePopup(); return; }
      await loadFiles(false);
      const q = m[2].toLowerCase();
      ac.kind = 'file';
      ac.start = pos - m[2].length - 1;
      const scored = [];
      for (const f of state.files) {
        const lf = f.toLowerCase();
        const b = basename(lf);
        const s = !q ? 3 : b.startsWith(q) ? 0 : b.includes(q) ? 1 : lf.includes(q) ? 2 : -1;
        if (s >= 0) scored.push([s, f]);
        if (scored.length > 4000) break;
      }
      scored.sort((a, b) => a[0] - b[0] || a[1].length - b[1].length);
      ac.items = scored.slice(0, 50).map(([, f]) => ({ path: f }));
    } else {
      hidePopup();
      return;
    }
    ac.sel = Math.min(ac.sel, Math.max(0, ac.items.length - 1));
    renderPopup();
  }

  function renderPopup() {
    const p = $('popup');
    p.replaceChildren();
    if (!ac.items.length) {
      p.append(el('div', 'empty-it', ac.kind === 'file' ? 'Không tìm thấy file' : 'Không có lệnh phù hợp'));
    }
    ac.items.forEach((it, i) => {
      const row = el('div', 'it' + (i === ac.sel ? ' sel' : ''));
      if (ac.kind === 'slash') {
        row.append(el('b', null, '/' + it.name + (it.argumentHint ? ' ' + it.argumentHint : '')), el('span', 'd', it.description || ''));
      } else {
        row.append(el('span', 'p', it.path));
      }
      row.onmousedown = (e) => { e.preventDefault(); ac.sel = i; acceptPopup(); };
      p.append(row);
    });
    p.hidden = false;
    p.querySelector('.sel')?.scrollIntoView({ block: 'nearest' });
  }

  function acceptPopup() {
    const it = ac.items[ac.sel];
    if (!it) { hidePopup(); return; }
    const pos = input.selectionStart;
    if (ac.kind === 'slash') {
      input.value = `/${it.name} ` + input.value.slice(pos);
      input.selectionStart = input.selectionEnd = it.name.length + 2;
    } else {
      const ins = `@${it.path} `;
      input.value = input.value.slice(0, ac.start) + ins + input.value.slice(pos);
      input.selectionStart = input.selectionEnd = ac.start + ins.length;
    }
    hidePopup();
    autosize();
    input.focus();
  }

  // ==================================================================
  // Đính kèm
  // ==================================================================
  const IMG_TYPES = ['image/png', 'image/jpeg', 'image/gif', 'image/webp'];

  function renderAttachments() {
    const box = $('attachments');
    box.replaceChildren(...state.attachments.map((a, i) => {
      const n = el('div', 'att');
      const img = el('img');
      img.src = a.url;
      const x = el('button', 'x', '×');
      x.onclick = () => { state.attachments.splice(i, 1); renderAttachments(); };
      n.append(img, x);
      return n;
    }));
    box.hidden = !state.attachments.length;
  }

  function insertText(t) {
    const pos = input.selectionStart;
    const pre = input.value.slice(0, pos);
    const sep = pre && !/\s$/.test(pre) ? ' ' : '';
    input.value = pre + sep + t + input.value.slice(pos);
    input.selectionStart = input.selectionEnd = pos + sep.length + t.length;
    autosize();
  }

  async function addFiles(fileList) {
    for (const f of fileList) {
      if (IMG_TYPES.includes(f.type)) {
        if (f.size > 5 * 1024 * 1024) { errorBox(`Ảnh ${f.name} lớn hơn 5 MB.`); continue; }
        const dataUrl = await new Promise((res, rej) => {
          const r = new FileReader();
          r.onload = () => res(r.result);
          r.onerror = rej;
          r.readAsDataURL(f);
        });
        state.attachments.push({ mediaType: f.type, data: String(dataUrl).split(',')[1], url: dataUrl });
      } else {
        const p = api.pathForFile(f);
        if (p) insertText('@' + (state.cwd && p.startsWith(state.cwd + '/') ? p.slice(state.cwd.length + 1) : p) + ' ');
      }
    }
    renderAttachments();
    input.focus();
  }

  input.addEventListener('paste', (e) => {
    const files = [...(e.clipboardData?.files || [])];
    if (files.length) { e.preventDefault(); addFiles(files); }
  });
  let dragDepth = 0;
  document.addEventListener('dragenter', (e) => { if (e.dataTransfer?.types?.includes('Files')) { dragDepth++; $('drop-hint').hidden = false; } });
  document.addEventListener('dragleave', () => { dragDepth = Math.max(0, dragDepth - 1); if (!dragDepth) $('drop-hint').hidden = true; });
  document.addEventListener('dragover', (e) => e.preventDefault());
  document.addEventListener('drop', (e) => {
    e.preventDefault();
    dragDepth = 0;
    $('drop-hint').hidden = true;
    if (e.dataTransfer?.files?.length) addFiles([...e.dataTransfer.files]);
  });
  $('btn-attach').onclick = () => $('file-input').click();
  $('file-input').onchange = () => { addFiles([...$('file-input').files]); $('file-input').value = ''; };

  // ==================================================================
  // Danh sách phiên
  // ==================================================================
  async function refreshSessions() {
    try { state.sessions = await api.listSessions(); } catch { state.sessions = []; }
    renderSessions();
  }

  function renderSessions() {
    const nav = $('session-list');
    const q = $('search').value.trim().toLowerCase();
    const list = state.sessions.filter((s) => !q || s.title.toLowerCase().includes(q) || s.cwd.toLowerCase().includes(q));
    if (!list.length) { nav.replaceChildren(el('div', 'none', q ? 'Không tìm thấy phiên.' : 'Chưa có phiên nào.')); return; }
    const startToday = new Date(); startToday.setHours(0, 0, 0, 0);
    const t0 = startToday.getTime();
    const groups = [['Hôm nay', (u) => u >= t0], ['Hôm qua', (u) => u >= t0 - 864e5], ['7 ngày qua', (u) => u >= t0 - 7 * 864e5], ['Cũ hơn', () => true]];
    const out = [];
    const used = new Set();
    for (const [label, test] of groups) {
      const items = list.filter((s) => !used.has(s.id) && test(s.updated));
      if (!items.length) continue;
      out.push(el('div', 'group-label', label));
      for (const s of items) { used.add(s.id); out.push(sessionItem(s)); }
    }
    nav.replaceChildren(...out);
  }

  function sessionItem(s) {
    const b = el('div', 'session-item');
    b.dataset.id = s.id;
    b.title = `${s.title}\n${s.cwd}`;
    const br = s.branch && s.branch !== 'HEAD' ? ' · ' + s.branch : '';
    b.append(el('span', 't', s.title), el('span', 's', `${basename(s.cwd)}${br} · ${timeAgo(s.updated)}`));
    const acts = el('span', 'acts');
    const ren = el('span'); ren.title = 'Đổi tên'; ren.append(svg(ICON.edit));
    const del = el('span'); del.title = 'Xoá phiên'; del.append(svg(ICON.trash));
    ren.onclick = (e) => { e.stopPropagation(); renameInline(b.querySelector('.t'), s); };
    del.onclick = async (e) => {
      e.stopPropagation();
      try {
        if (await api.deleteSession({ id: s.id, cwd: s.cwd, title: s.title })) {
          if (s.id === state.sessionId) await newSession();
          refreshSessions();
        }
      } catch (err) { errorBox(cleanErr(err)); }
    };
    acts.append(ren, del);
    b.append(acts);
    b.classList.toggle('active', s.id === state.sessionId);
    b.onclick = () => openSession(s);
    return b;
  }

  function renameInline(target, s) {
    const inp = el('input');
    inp.type = 'text';
    inp.value = s.title;
    target.replaceChildren(inp);
    inp.focus();
    inp.select();
    let done = false;
    const finish = async (save) => {
      if (done) return;
      done = true;
      const t = inp.value.trim();
      if (save && t && t !== s.title) {
        try {
          await api.renameSession({ id: s.id, cwd: s.cwd, title: t });
          if (s.id === state.sessionId) setTitle(t);
        } catch (err) { errorBox(cleanErr(err)); }
      }
      refreshSessions();
    };
    inp.onclick = (e) => e.stopPropagation();
    inp.onkeydown = (e) => { if (e.key === 'Enter') finish(true); if (e.key === 'Escape') finish(false); e.stopPropagation(); };
    inp.onblur = () => finish(true);
  }

  $('title').ondblclick = () => {
    const s = state.sessions.find((x) => x.id === state.sessionId);
    if (s) renameInline($('title'), s);
  };
  $('search').oninput = renderSessions;

  async function openSession(s) {
    if (s.id === state.sessionId) return;
    await newSession();
    state.sessionId = s.id;
    state.cwd = s.cwd || null;
    setTitle(s.title);
    updateFolder();
    loadFiles(true);
    try {
      const msgs = await api.sessionMessages(s.id, s.cwd);
      for (const m of msgs) {
        if (m.type === 'user') renderUser(m.message?.content, true, null);
        else if (m.type === 'assistant') renderAssistant(m.message?.content, false);
      }
      settleTools(true);
    } catch (err) {
      errorBox('Không đọc được lịch sử phiên: ' + cleanErr(err));
    }
    autoScroll(true);
    input.focus();
  }

  // ==================================================================
  // Khung thay đổi
  // ==================================================================
  async function refreshChanges() {
    const body = $('changes-body');
    const badge = $('changes-badge');
    const branch = $('branch');
    if (!state.cwd) {
      body.replaceChildren(el('div', 'none', 'Chưa chọn thư mục.'));
      badge.hidden = true;
      branch.hidden = true;
      $('changes-sum').textContent = '';
      return;
    }
    let info = { isRepo: false };
    try { info = await api.gitInfo(state.cwd); } catch { /* không phải git */ }
    branch.hidden = !info.isRepo || !info.branch;
    branch.textContent = info.branch ? `⎇ ${info.branch}` : '';

    if (info.isRepo) {
      const files = info.files || [];
      badge.hidden = !files.length;
      badge.textContent = String(files.length);
      const add = files.reduce((n, f) => n + (f.add || 0), 0);
      const del = files.reduce((n, f) => n + (f.del || 0), 0);
      $('changes-sum').textContent = files.length ? `${files.length} file · +${add} −${del}` : '';
      if (!files.length) { body.replaceChildren(el('div', 'none', 'Không có thay đổi chưa commit.')); return; }
      body.replaceChildren(...files.map((f) => {
        const d = el('details', 'cfile');
        const s = el('summary');
        const st = f.untracked ? 'U' : f.status.replace(/\s/g, '').slice(0, 1) || 'M';
        const n = el('span', 'n');
        if (f.add || f.del) { n.append(el('span', 'a', `+${f.add || 0} `), el('span', 'd', `−${f.del || 0}`)); }
        s.append(el('span', `st ${st}`, st), el('span', 'fp', f.path), n);
        d.append(s);
        let loaded = false;
        d.ontoggle = async () => {
          if (!d.open || loaded) return;
          loaded = true;
          const holder = el('div', 'loading', 'Đang tải diff…');
          d.append(holder);
          try { holder.replaceWith(unifiedDiff(await api.gitDiff({ cwd: state.cwd, file: f.path, untracked: f.untracked }))); }
          catch (err) { holder.textContent = cleanErr(err); }
        };
        s.ondblclick = () => api.openFile({ cwd: state.cwd, file: f.path });
        return d;
      }));
    } else {
      const files = [...state.edits.keys()];
      badge.hidden = !files.length;
      badge.textContent = String(files.length);
      $('changes-sum').textContent = files.length ? `${files.length} file sửa trong phiên` : '';
      if (!files.length) {
        body.replaceChildren(el('div', 'none', 'Thư mục không phải git repo. Các file Claude sửa trong phiên này sẽ hiện ở đây.'));
        return;
      }
      body.replaceChildren(...files.map((f) => {
        const d = el('details', 'cfile');
        const s = el('summary');
        s.append(el('span', 'st', 'M'), el('span', 'fp', rel(f)));
        d.append(s);
        for (const e of state.edits.get(f)) d.append(diffView(e.old, e.new));
        s.ondblclick = () => api.openFile({ cwd: state.cwd, file: f });
        return d;
      }));
    }
  }

  function toggleChanges(force) {
    const open = force ?? $('changes').hidden;
    $('changes').hidden = !open;
    store.set('changesOpen', open);
    if (open) refreshChanges();
  }
  $('btn-changes').onclick = () => toggleChanges();
  $('btn-changes-close').onclick = () => toggleChanges(false);
  $('btn-changes-refresh').onclick = refreshChanges;

  // ==================================================================
  // Đăng nhập
  // ==================================================================
  const AUTH_HELP = {
    token: 'Dùng hạn mức của gói Pro/Max. Trên một máy đã đăng nhập Claude Code, chạy <code>claude setup-token</code> rồi dán token (dạng <code>sk-ant-oat…</code>) vào đây.',
    apikey: 'Tính phí theo lượng dùng API, tách riêng gói đăng ký. Tạo key tại <b>console.anthropic.com → API Keys</b> (dạng <code>sk-ant-api…</code>).',
  };
  let authType = 'token';

  function setAuthType(t) {
    authType = t;
    for (const b of $('auth-seg').children) b.classList.toggle('on', b.dataset.type === t);
    $('auth-help').innerHTML = AUTH_HELP[t];
    $('auth-input').placeholder = t === 'token' ? 'sk-ant-oat01-…' : 'sk-ant-api03-…';
  }
  for (const b of $('auth-seg').children) b.onclick = () => setAuthType(b.dataset.type);

  function showAuth(cancellable = false, type) {
    setAuthType(type || state.auth?.type || 'token');
    $('auth-input').value = '';
    $('auth-error').textContent = '';
    $('auth-cancel').hidden = !cancellable;
    $('auth').hidden = false;
    $('auth-input').focus();
  }

  $('auth-form').addEventListener('submit', async (e) => {
    e.preventDefault();
    try {
      await api.saveAuth({ type: authType, value: $('auth-input').value });
      $('auth-input').value = '';
      $('auth').hidden = true;
      await newSession(true);
      await loadAuth();
      loadMeta();
    } catch (err) {
      $('auth-error').textContent = cleanErr(err);
    }
  });
  $('auth-cancel').onclick = () => { $('auth').hidden = true; };

  async function loadAuth() {
    state.auth = await api.getAuth();
    renderAccount();
    return state.auth;
  }

  function renderAccount() {
    const a = state.meta?.account || {};
    const name = a.email || (state.auth?.type === 'apikey' ? 'API key' : state.auth ? 'Token đăng ký' : 'Chưa đăng nhập');
    const sub = state.auth
      ? [a.subscriptionType && `Gói ${a.subscriptionType}`, a.organization, state.auth.type === 'apikey' ? 'API' : null].filter(Boolean).join(' · ') || state.auth.masked
      : 'Bấm để kết nối';
    $('account-name').textContent = name;
    $('account-sub').textContent = state.metaError ? 'Lỗi xác thực — bấm để xem' : sub;
    $('avatar').textContent = a.email ? a.email[0].toUpperCase() : '✻';
  }

  // ==================================================================
  // Model, effort, lệnh (từ Claude Code)
  // ==================================================================
  async function loadMeta() {
    if (!state.auth) return;
    try {
      state.meta = await api.loadMeta();
      state.metaError = null;
      store.set('meta', { models: state.meta.models, commands: state.meta.commands });
    } catch (err) {
      state.metaError = cleanErr(err);
      state.meta = store.get('meta', null);
    }
    applyMeta();
    renderAccount();
  }

  function applyMeta() {
    const meta = state.meta;
    if (meta?.models?.length) {
      const sel = $('model');
      const cur = store.get('model', '');
      sel.replaceChildren(...meta.models.map((m) => {
        const o = el('option', null, m.displayName || m.value);
        o.value = m.value === 'default' ? '' : m.value;
        o.title = m.description || '';
        return o;
      }));
      if (![...sel.options].some((o) => o.value === '')) sel.prepend(Object.assign(el('option', null, 'Model mặc định'), { value: '' }));
      sel.value = [...sel.options].some((o) => o.value === cur) ? cur : '';
    }
    if (meta?.commands?.length) mergeCommands(meta.commands);
    applyEffortOptions();
  }

  function applyEffortOptions() {
    const model = $('model').value;
    const info = state.meta?.models?.find((m) => (m.value === 'default' ? '' : m.value) === model);
    const levels = info?.supportedEffortLevels;
    const sel = $('effort');
    const supported = info ? info.supportsEffort !== false : true;
    sel.disabled = !supported;
    for (const o of sel.options) o.hidden = !!(o.value && levels && !levels.includes(o.value));
    if (sel.selectedOptions[0]?.hidden) sel.value = '';
    sel.title = supported ? 'Effort (mức suy nghĩ)' : 'Model này không hỗ trợ effort';
  }

  // ==================================================================
  // Cài đặt
  // ==================================================================
  const TAB_TITLES = { account: 'Tài khoản', usage: 'Usage & context', mcp: 'MCP server', plugins: 'Plugin & skill', cli: 'Lệnh Claude' };
  let currentTab = 'account';

  function openSettings(tab = 'account') {
    $('settings').hidden = false;
    showTab(tab);
  }
  function closeSettings() { $('settings').hidden = true; }
  $('settings-close').onclick = closeSettings;
  $('settings').addEventListener('mousedown', (e) => { if (e.target === $('settings')) closeSettings(); });
  for (const b of $('settings-nav').children) b.onclick = () => showTab(b.dataset.tab);
  $('btn-account').onclick = () => openSettings(state.auth ? 'account' : 'account');

  function showTab(tab) {
    currentTab = tab;
    for (const b of $('settings-nav').children) b.classList.toggle('on', b.dataset.tab === tab);
    $('settings-title').textContent = TAB_TITLES[tab];
    const body = $('settings-body');
    body.replaceChildren(el('div', 'loading', 'Đang tải…'));
    const render = { account: tabAccount, usage: tabUsage, mcp: tabMcp, plugins: tabPlugins, cli: tabCli }[tab];
    Promise.resolve(render(body)).catch((err) => {
      if (currentTab === tab) body.replaceChildren(el('div', 'error-box', cleanErr(err)));
    });
  }

  const section = (title, ...children) => {
    const s = el('div', 'section');
    s.append(el('h3', null, title), ...children);
    return s;
  };
  const kv = (rows) => {
    const g = el('div', 'kv');
    for (const [k, v] of rows) if (v) g.append(el('div', 'k', k), el('div', null, v));
    return g;
  };
  const button = (label, cls, fn) => { const b = el('button', cls, label); b.onclick = fn; return b; };
  const rowOf = (...children) => { const r = el('div', 'row'); r.style.justifyContent = 'flex-start'; r.append(...children); return r; };

  async function runAndShow(args, out) {
    out.hidden = false;
    out.textContent = `$ claude ${Array.isArray(args) ? args.join(' ') : args}\n…`;
    try {
      const r = await api.runCli(args);
      out.textContent = `$ claude ${Array.isArray(args) ? args.join(' ') : args}\n${stripAnsi((r.stdout || '') + (r.stderr ? '\n' + r.stderr : '')).trim() || '(không có output)'}\n\n[mã thoát ${r.code}]`;
      return r;
    } catch (err) {
      out.textContent = cleanErr(err);
      return { code: -1 };
    }
  }

  // --- Tài khoản
  async function tabAccount(body) {
    await loadAuth();
    const a = state.meta?.account || {};
    const kids = [];
    if (!state.auth) {
      kids.push(section('Kết nối', el('p', 'muted', 'Chưa có token hoặc API key.'),
        rowOf(button('Dùng token đăng ký', 'primary', () => { closeSettings(); showAuth(true, 'token'); }),
          button('Dùng API key', null, () => { closeSettings(); showAuth(true, 'apikey'); }))));
    } else {
      kids.push(section('Xác thực', kv([
        ['Kiểu', state.auth.type === 'apikey' ? 'API key (ANTHROPIC_API_KEY)' : 'Token đăng ký (CLAUDE_CODE_OAUTH_TOKEN)'],
        ['Giá trị', state.auth.masked],
        ['Email', a.email],
        ['Tổ chức', a.organization],
        ['Gói', a.subscriptionType],
        ['Nguồn token', a.tokenSource || a.apiKeySource],
      ]), state.metaError ? el('div', 'error-box', state.metaError) : el('div'),
      rowOf(
        button('Đổi token', null, () => { closeSettings(); showAuth(true, 'token'); }),
        button('Dùng API key', null, () => { closeSettings(); showAuth(true, 'apikey'); }),
        button('Kiểm tra lại', null, async () => { await loadMeta(); showTab('account'); }),
        button('Xoá khỏi máy', 'danger', async () => {
          if (await api.clearAuth()) { state.auth = null; state.meta = null; renderAccount(); closeSettings(); await newSession(); showAuth(); }
        }),
      )));
    }
    kids.push(section('Phiên bản', kv([
      ['Claude Code', state.init?.claude_code_version || '—'],
      ['Model hiện tại', state.init?.model || '—'],
      ['Output style', state.init?.output_style || '—'],
    ])));
    body.replaceChildren(...kids);
  }

  // --- Usage
  function meter(label, pct, sub) {
    const m = el('div', 'meter');
    const h = el('div', 'mh');
    h.append(el('span', null, label), el('b', null, pct == null ? '—' : `${Math.round(pct)}%`));
    const track = el('div', 'track');
    const fill = el('i', levelCls(pct || 0));
    fill.style.width = `${Math.min(100, pct || 0)}%`;
    track.append(fill);
    m.append(h, track);
    if (sub) m.append(el('div', 'sub', sub));
    return m;
  }

  async function tabUsage(body) {
    const kids = [];
    let u = null;
    let err = null;
    try { u = await api.usage(); } catch (e) { err = cleanErr(e); }
    if (currentTab !== 'usage') return;
    const lim = el('div');
    if (u?.rate_limits_available && u.rate_limits) {
      const rl = u.rate_limits;
      for (const key of ['five_hour', 'seven_day', 'seven_day_opus', 'seven_day_sonnet', 'seven_day_oauth_apps']) {
        const w = rl[key];
        if (w && w.utilization != null) {
          lim.append(meter(LIMIT_NAMES[key], w.utilization, fmtReset(w.resets_at)));
          state.limits[key] = { pct: w.utilization, resets: w.resets_at };
        }
      }
      for (const w of rl.model_scoped || []) if (w.utilization != null) lim.append(meter(`7 ngày · ${w.display_name}`, w.utilization, fmtReset(w.resets_at)));
      if (rl.extra_usage?.is_enabled) {
        const x = rl.extra_usage;
        lim.append(meter('Dùng thêm (extra usage)', x.utilization, x.monthly_limit != null ? `${x.used_credits ?? 0} / ${x.monthly_limit} credit tháng này` : ''));
      }
      renderUsagePill();
    } else if (u) {
      lim.append(el('p', 'muted', state.auth?.type === 'apikey'
        ? 'Đang dùng API key: không có giới hạn theo gói. Chi phí tính theo token trên console.anthropic.com.'
        : 'Không lấy được giới hạn sử dụng của gói.'));
    } else {
      lim.append(el('div', 'error-box', err || 'Không lấy được usage.'));
    }
    kids.push(section(`Giới hạn sử dụng${u?.subscription_type ? ' · gói ' + u.subscription_type : ''}`, lim,
      rowOf(button('Làm mới', null, () => showTab('usage')))));

    if (u?.session) {
      const s = u.session;
      kids.push(section('Phiên hiện tại', kv([
        ['Thời gian API', s.total_api_duration_ms ? `${(s.total_api_duration_ms / 1000).toFixed(1)}s` : '0s'],
        ['Dòng code', `+${s.total_lines_added || 0} −${s.total_lines_removed || 0}`],
        ['Chi phí ước tính', state.auth?.type === 'apikey' ? `$${(s.total_cost_usd || 0).toFixed(4)}` : `≈ $${(s.total_cost_usd || 0).toFixed(4)} (quy đổi, không tính tiền với gói đăng ký)`],
      ])));
    }

    await refreshContext();
    const c = state.context;
    if (c && !$('pill-context').hidden) {
      const box = el('div');
      box.append(meter('Context', c.percentage, `${fmtTokens(c.totalTokens)} / ${fmtTokens(c.maxTokens)} token`));
      const list = el('div', 'list');
      for (const cat of (c.categories || []).filter((x) => x.tokens > 0 && x.kind !== 'free')) {
        const li = el('div', 'li');
        const dot = el('span', 'sdot');
        dot.style.background = cat.color || 'var(--muted)';
        const g = el('div', 'grow');
        g.append(el('b', null, cat.name));
        li.append(dot, g, el('span', 'muted', fmtTokens(cat.tokens)));
        list.append(li);
      }
      box.append(list, rowOf(button('Tóm gọn hội thoại (/compact)', null, () => { closeSettings(); input.value = '/compact'; send(); })));
      kids.push(section('Context của phiên', box));
    } else {
      kids.push(section('Context của phiên', el('p', 'muted', 'Bắt đầu hoặc mở một phiên để xem context.')));
    }
    body.replaceChildren(...kids);
  }

  // --- MCP
  async function tabMcp(body) {
    const st = await api.mcpStatus();
    if (currentTab !== 'mcp') return;
    const kids = [];
    if (st.live) {
      const list = el('div', 'list');
      if (!st.servers?.length) list.append(el('div', 'li muted', 'Không có MCP server nào.'));
      for (const s of st.servers || []) {
        const li = el('div', 'li');
        const g = el('div', 'grow');
        g.append(el('b', null, s.name), el('small', null, s.error || [s.status, s.serverInfo && `${s.serverInfo.name} ${s.serverInfo.version}`].filter(Boolean).join(' · ')));
        li.append(el('span', `sdot ${s.status}`), g);
        if (s.status !== 'disabled') li.append(button('Kết nối lại', 'small', async () => { await api.mcpReconnect(s.name); showTab('mcp'); }));
        li.append(button(s.status === 'disabled' ? 'Bật' : 'Tắt', 'small', async () => { await api.mcpToggle({ name: s.name, enabled: s.status === 'disabled' }); showTab('mcp'); }));
        list.append(li);
      }
      kids.push(section('Trong phiên đang chạy', list));
    } else {
      kids.push(section('MCP server đã cấu hình', el('pre', 'cli-out', stripAnsi(st.text) || 'Không có MCP server nào.'),
        el('p', 'hint', 'Mở hoặc bắt đầu một phiên để bật/tắt và kết nối lại từng server.')));
    }

    const out = el('pre', 'cli-out');
    out.hidden = true;
    const name = el('input'); name.type = 'text'; name.placeholder = 'Tên (vd: github)';
    const target = el('input'); target.type = 'text'; target.placeholder = 'Lệnh hoặc URL (vd: npx -y @modelcontextprotocol/server-github  hoặc  https://…/mcp)';
    const form = el('div', 'inline-form');
    name.style.maxWidth = '180px';
    form.append(name, target, button('Thêm', 'primary', async () => {
      const n = name.value.trim();
      const t = target.value.trim();
      if (!n || !t) return;
      const args = /^https?:\/\//.test(t)
        ? ['mcp', 'add', '--scope', 'user', '--transport', 'http', n, t]
        : ['mcp', 'add', '--scope', 'user', n, '--', ...t.split(/\s+/)];
      const r = await runAndShow(args, out);
      if (r.code === 0) { name.value = ''; target.value = ''; await api.reloadPlugins(); }
    }));
    const rm = el('input'); rm.type = 'text'; rm.placeholder = 'Tên server cần gỡ';
    const rmForm = el('div', 'inline-form');
    rmForm.append(rm, button('Gỡ', 'danger', async () => {
      const n = rm.value.trim();
      if (n && window.confirm(`Gỡ MCP server "${n}" khỏi cấu hình user?`)) await runAndShow(['mcp', 'remove', '--scope', 'user', n], out);
    }));
    kids.push(section('Thêm / gỡ server (phạm vi user)', form, rmForm,
      el('p', 'hint', 'Server mới có hiệu lực từ phiên tiếp theo. Cấu hình nâng cao: dùng tab "Lệnh Claude" với claude mcp add-json …'), out));
    body.replaceChildren(...kids);
  }

  // --- Plugin & skill
  async function tabPlugins(body) {
    const data = await api.listPlugins();
    if (currentTab !== 'plugins') return;
    const out = el('pre', 'cli-out');
    out.hidden = true;
    const after = async (r) => { if (r.code === 0) { await api.reloadPlugins(); showTab('plugins'); } };

    const inst = el('div', 'list');
    if (!data.installed.length) inst.append(el('div', 'li muted', 'Chưa cài plugin nào.'));
    for (const p of data.installed) {
      const li = el('div', 'li');
      const g = el('div', 'grow');
      g.append(el('b', null, p.id), el('small', null, [p.version && `v${p.version}`, p.scope, p.enabled ? 'đang bật' : 'đang tắt'].filter(Boolean).join(' · ')));
      li.append(el('span', `sdot ${p.enabled ? 'connected' : ''}`), g,
        button(p.enabled ? 'Tắt' : 'Bật', 'small', async () => after(await runAndShow(['plugin', p.enabled ? 'disable' : 'enable', p.id], out))),
        button('Gỡ', 'small danger', async () => { if (window.confirm(`Gỡ plugin ${p.id}?`)) after(await runAndShow(['plugin', 'uninstall', p.id], out)); }));
      inst.append(li);
    }

    const installedIds = new Set(data.installed.map((p) => p.id));
    const avail = data.available.filter((p) => !installedIds.has(p.pluginId));
    const search = el('input'); search.type = 'text'; search.placeholder = `Tìm trong ${avail.length} plugin có sẵn…`;
    const availList = el('div', 'list');
    const renderAvail = () => {
      const q = search.value.trim().toLowerCase();
      const rows = avail.filter((p) => !q || `${p.name} ${p.description}`.toLowerCase().includes(q)).slice(0, 80);
      availList.replaceChildren(...(rows.length ? rows.map((p) => {
        const li = el('div', 'li');
        const g = el('div', 'grow');
        g.append(el('b', null, p.name), el('small', null, `${p.description || ''} · ${p.marketplaceName}`));
        li.append(g, button('Cài', 'small primary', async () => after(await runAndShow(['plugin', 'install', p.pluginId], out))));
        return li;
      }) : [el('div', 'li muted', data.marketplaces.length ? 'Không có plugin phù hợp.' : 'Chưa có marketplace. Thêm một marketplace ở dưới.')]));
    };
    search.oninput = renderAvail;
    renderAvail();

    const mk = el('div', 'list');
    for (const m of data.marketplaces) {
      const li = el('div', 'li');
      const g = el('div', 'grow');
      g.append(el('b', null, m.name), el('small', null, m.repo || m.url || m.path || m.source || ''));
      li.append(g,
        button('Cập nhật', 'small', async () => after(await runAndShow(['plugin', 'marketplace', 'update', m.name], out))),
        button('Gỡ', 'small danger', async () => { if (window.confirm(`Gỡ marketplace ${m.name}?`)) after(await runAndShow(['plugin', 'marketplace', 'remove', m.name], out)); }));
      mk.append(li);
    }
    const src = el('input'); src.type = 'text'; src.placeholder = 'owner/repo, URL git hoặc đường dẫn (vd: anthropics/claude-code)';
    const mkForm = el('div', 'inline-form');
    mkForm.append(src, button('Thêm marketplace', 'primary', async () => {
      if (src.value.trim()) after(await runAndShow(['plugin', 'marketplace', 'add', src.value.trim()], out));
    }));

    const skills = state.init?.skills || [];
    const plugins = (state.init?.plugins || []).map((p) => p.name || p);
    const tags = (arr) => { const t = el('div', 'tags'); for (const x of arr) t.append(el('span', 'tag', String(x))); return t; };

    body.replaceChildren(
      data.error ? el('div', 'error-box', data.error) : el('div'),
      section('Đã cài', inst),
      section('Có sẵn để cài', search, el('div', null), availList),
      section('Marketplace', mk.children.length ? mk : el('p', 'muted', 'Chưa có marketplace nào.'), mkForm),
      section('Đang nạp trong phiên', state.init
        ? (() => { const d = el('div'); d.append(el('p', 'hint', `Skill (${skills.length}):`), tags(skills), el('p', 'hint', `Plugin (${plugins.length}):`), tags(plugins)); return d; })()
        : el('p', 'muted', 'Bắt đầu một phiên để xem skill và plugin đang được nạp.')),
      section('Skill riêng', el('p', 'hint', 'Đặt skill vào ~/.claude/skills/<tên>/SKILL.md (dùng cho mọi project) hoặc .claude/skills/<tên>/SKILL.md trong project. Claude Code tự nạp ở phiên tiếp theo.')),
      out,
    );
  }

  // --- Lệnh Claude
  function tabCli(body) {
    const inp = el('input');
    inp.type = 'text';
    inp.placeholder = 'vd: plugin list   ·   mcp list   ·   --version';
    const out = el('pre', 'cli-out');
    out.hidden = true;
    const go = () => { if (inp.value.trim()) runAndShow(inp.value.trim(), out); };
    inp.onkeydown = (e) => { if (e.key === 'Enter') go(); };
    const form = el('div', 'inline-form');
    form.append(el('span', 'muted', 'claude'), inp, button('Chạy', 'primary', go));
    const ex = el('p', 'hint');
    ex.append('Ví dụ: ');
    for (const c of ['--version', 'plugin list', 'mcp list', 'plugin marketplace list', 'mcp add-json ten \'{"type":"http","url":"https://…"}\'']) {
      const code = el('code', null, c);
      code.onclick = () => { inp.value = c; inp.focus(); };
      ex.append(code, ' ');
    }
    body.replaceChildren(section('Chạy lệnh với Claude Code đi kèm app',
      el('p', 'hint', 'Lệnh chạy không tương tác, dùng cùng token/API key của app. Lệnh cần nhập liệu (như /login) không dùng được ở đây.'),
      form, ex, out));
    inp.focus();
  }

  // ==================================================================
  // Composer & phím tắt
  // ==================================================================
  function autosize() {
    input.style.height = 'auto';
    input.style.height = Math.min(input.scrollHeight, 280) + 'px';
  }
  input.addEventListener('input', () => { autosize(); updatePopup(); });
  input.addEventListener('click', updatePopup);
  input.addEventListener('blur', () => setTimeout(hidePopup, 120));
  input.addEventListener('keydown', (e) => {
    const composing = e.isComposing || e.keyCode === 229;
    if (!$('popup').hidden && ac.kind && !composing) {
      if (e.key === 'ArrowDown') { e.preventDefault(); ac.sel = (ac.sel + 1) % Math.max(1, ac.items.length); renderPopup(); return; }
      if (e.key === 'ArrowUp') { e.preventDefault(); ac.sel = (ac.sel - 1 + ac.items.length) % Math.max(1, ac.items.length); renderPopup(); return; }
      if ((e.key === 'Enter' || e.key === 'Tab') && ac.items.length) { e.preventDefault(); acceptPopup(); return; }
      if (e.key === 'Escape') { e.preventDefault(); hidePopup(); return; }
    }
    if (e.key === 'Enter' && !e.shiftKey && !composing) { e.preventDefault(); send(); return; }
    if (e.key === 'Tab' && e.shiftKey) {
      e.preventDefault();
      const modes = ['default', 'acceptEdits', 'plan', 'bypassPermissions'];
      setMode(modes[(modes.indexOf($('mode').value) + 1) % modes.length], true);
    }
  });
  document.addEventListener('keydown', (e) => {
    if (e.key !== 'Escape') return;
    if (!$('settings').hidden) { closeSettings(); return; }
    if (state.busy && $('popup').hidden) { e.preventDefault(); stop(); }
  });

  $('mode').value = store.get('mode', 'default');
  $('model').value = store.get('model', '');
  $('effort').value = store.get('effort', '');
  $('mode').onchange = () => setMode($('mode').value, true);
  $('model').onchange = () => { store.set('model', $('model').value); api.setModel($('model').value); applyEffortOptions(); };
  $('effort').onchange = () => { store.set('effort', $('effort').value); api.setEffort($('effort').value); };

  $('btn-send').onclick = send;
  $('btn-stop').onclick = stop;
  $('btn-new').onclick = () => newSession();
  $('btn-folder').onclick = pickFolder;
  $('pill-usage').onclick = () => openSettings('usage');
  $('pill-context').onclick = () => openSettings('usage');

  const toggleSidebar = () => store.set('sidebarHidden', $('app').classList.toggle('no-sidebar'));
  $('btn-sidebar').onclick = toggleSidebar;
  if (store.get('sidebarHidden', false)) $('app').classList.add('no-sidebar');
  if (store.get('changesOpen', false)) $('changes').hidden = false;

  thread.addEventListener('click', (e) => {
    const a = e.target.closest('a[href]');
    if (a) { e.preventDefault(); window.open(a.href); }
  });

  // ==================================================================
  // Kết nối với main
  // ==================================================================
  api.onEvent(onEvent);
  api.onPermission(onPermission);
  api.onPermissionCancel(onPermissionCancel);
  api.onError((msg) => { errorBox(msg); setBusy(false); });
  api.onClosed(() => { if (state.busy) setBusy(false); });
  api.onMenu((cmd) => {
    switch (cmd) {
      case 'new-session': newSession(); break;
      case 'open-folder': pickFolder(); break;
      case 'toggle-sidebar': toggleSidebar(); break;
      case 'toggle-changes': toggleChanges(); break;
      case 'search':
        if ($('app').classList.contains('no-sidebar')) toggleSidebar();
        $('search').focus();
        $('search').select();
        break;
      case 'settings': openSettings('account'); break;
      default: break;
    }
  });

  // ==================================================================
  // Khởi động
  // ==================================================================
  (async () => {
    const h = new Date().getHours();
    $('greeting').textContent = h < 11 ? 'Chào buổi sáng! Hôm nay làm gì?' : h < 18 ? 'Chào buổi chiều! Mình làm gì tiếp?' : 'Chào buổi tối! Còn việc gì không?';
    setTitle('Phiên mới');
    state.meta = store.get('meta', null);
    applyMeta();
    updateFolder();
    refreshSessions();
    if (!(await loadAuth())) showAuth();
    else { input.focus(); loadMeta(); }
  })();
})();
