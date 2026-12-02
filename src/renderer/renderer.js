/* global marked, DOMPurify */
(() => {
  const api = window.codedesk;
  const $ = (id) => document.getElementById(id);

  // ---------- Trạng thái ----------
  const state = {
    sessionId: null,
    cwd: null,
    busy: false,
    title: 'Phiên mới',
    liveTexts: [],
    tools: new Map(),
    perms: new Map(),
  };

  const store = {
    get(k, d) { try { const v = localStorage.getItem('codedesk.' + k); return v === null ? d : JSON.parse(v); } catch { return d; } },
    set(k, v) { try { localStorage.setItem('codedesk.' + k, JSON.stringify(v)); } catch { /* bỏ qua */ } },
  };

  const thread = $('thread');
  const scroller = $('scroller');
  const input = $('input');

  // ---------- Tiện ích ----------
  function el(tag, cls, text) {
    const n = document.createElement(tag);
    if (cls) n.className = cls;
    if (text != null) n.textContent = text;
    return n;
  }

  function md(text) {
    return DOMPurify.sanitize(marked.parse(String(text || ''), { gfm: true, breaks: false }));
  }

  function cleanErr(err) {
    return String(err?.message || err).replace(/^Error invoking remote method '[^']+': (Error: )?/, '');
  }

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

  const basename = (p) => String(p || '').split(/[\\/]/).filter(Boolean).pop() || p;

  // ---------- Cuộn ----------
  let stickBottom = true;
  scroller.addEventListener('scroll', () => {
    stickBottom = scroller.scrollHeight - scroller.scrollTop - scroller.clientHeight < 80;
  });
  function autoScroll(force) {
    if (force || stickBottom) requestAnimationFrame(() => { scroller.scrollTop = scroller.scrollHeight; });
  }

  // ---------- Thread ----------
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
    $('empty').hidden = false;
  }

  function addUser(text) {
    const wrap = el('div', 'msg user');
    wrap.append(el('div', 'bubble', text));
    append(wrap);
    autoScroll(true);
  }

  function addText(text) {
    const n = el('div', 'msg md');
    n.innerHTML = md(text);
    return append(n);
  }

  function addThinking(text) {
    if (!text || !text.trim()) return;
    const d = el('details', 'msg thinking');
    d.append(el('summary', null, '✻ Suy nghĩ'));
    const body = el('div', 'md');
    body.innerHTML = md(text);
    d.append(body);
    append(d);
  }

  function notice(text) { append(el('div', 'notice', text)); }

  const AUTH_ERR = /401|authenticat|OAuth|token/i;

  function errorBox(text) {
    const box = el('div', 'error-box', text);
    if (AUTH_ERR.test(text)) {
      const b = el('button', 'small', 'Đổi token');
      b.style.marginLeft = '10px';
      b.onclick = () => showToken(true);
      box.append(b);
    }
    append(box);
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
    const live = state.liveTexts[state.liveTexts.length - 1];
    live.raw += delta;
    if (!renderPending) {
      renderPending = true;
      requestAnimationFrame(() => {
        renderPending = false;
        for (const l of state.liveTexts) l.el.innerHTML = md(l.raw);
        autoScroll();
      });
    }
  }

  // ---------- Công cụ ----------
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
      case 'TodoWrite': return `${(i.todos || []).length} việc`;
      case 'ExitPlanMode': return 'kế hoạch';
      case 'AskUserQuestion': return (i.questions || []).map((q) => q.header || q.question).join(', ');
      default: {
        const v = Object.values(i).find((x) => typeof x === 'string');
        return v || '';
      }
    }
  }

  function diffView(oldStr, newStr) {
    const pre = el('pre', 'diff');
    for (const line of String(oldStr ?? '').split('\n')) pre.append(el('div', 'del', '- ' + line));
    for (const line of String(newStr ?? '').split('\n')) pre.append(el('div', 'add', '+ ' + line));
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
    if (name === 'Write') return el('pre', null, truncate(i.content, 4000));
    if (name === 'ExitPlanMode') {
      const d = el('div', 'md');
      d.innerHTML = md(i.plan);
      return d;
    }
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

  function addTool(block) {
    if (block.name === 'TodoWrite') {
      const wrap = el('div', 'msg');
      wrap.append(renderTodos(block.input?.todos));
      append(wrap);
      state.tools.set(block.id, { todo: true });
      return;
    }
    const d = el('details', 'tool running');
    const s = el('summary');
    s.append(el('span', 'dot'), el('span', 'name', block.name), el('span', 'arg', toolArg(block.name, block.input)));
    const body = el('div', 'tool-body');
    body.append(toolPreview(block.name, block.input));
    d.append(s, body);
    append(d);
    state.tools.set(block.id, { el: d, body });
  }

  function resultText(content) {
    if (typeof content === 'string') return content;
    if (Array.isArray(content)) {
      return content.map((c) => (c.type === 'text' ? c.text : c.type === 'image' ? '[ảnh]' : '')).join('\n');
    }
    return content == null ? '' : JSON.stringify(content, null, 2);
  }

  function finishTool(r) {
    const t = state.tools.get(r.tool_use_id);
    if (!t || t.todo) return;
    t.el.classList.remove('running');
    t.el.classList.add(r.is_error ? 'error' : 'ok');
    const text = resultText(r.content).trim();
    if (text) t.body.append(el('pre', r.is_error ? 'err' : null, truncate(text)));
  }

  function markToolsStopped() {
    for (const t of state.tools.values()) {
      if (t.el?.classList.contains('running')) {
        t.el.classList.remove('running');
        t.el.classList.add('error');
      }
    }
  }

  // ---------- Nội dung tin nhắn ----------
  function renderAssistant(content, fromLive) {
    if (typeof content === 'string') { addText(content); return; }
    for (const b of content || []) {
      if (b.type === 'text') {
        state.lastText = b.text;
        if (fromLive && state.liveTexts.length) {
          const live = state.liveTexts.shift();
          live.el.innerHTML = md(b.text);
        } else if (b.text?.trim()) {
          addText(b.text);
        }
      } else if (b.type === 'thinking') {
        addThinking(b.thinking);
      } else if (b.type === 'tool_use') {
        addTool(b);
      }
    }
  }

  const HIDDEN_USER = /^\s*<(command-|local-command|system-reminder|bash-|user-memory)|^Caveat: /;

  function renderUser(content, history) {
    if (typeof content === 'string') {
      if (history && !HIDDEN_USER.test(content)) addUser(content);
      return;
    }
    for (const b of content || []) {
      if (b.type === 'tool_result') finishTool(b);
      else if (history && b.type === 'text' && !HIDDEN_USER.test(b.text)) addUser(b.text);
    }
  }

  // ---------- Sự kiện từ SDK ----------
  function onEvent(m) {
    switch (m.type) {
      case 'system':
        if (m.subtype === 'init') {
          const isNew = !state.sessionId;
          state.sessionId = m.session_id;
          if (isNew) refreshSessions();
        } else if (m.subtype === 'compact_boundary') {
          notice('— Đã tóm gọn hội thoại —');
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
      case 'result': {
        state.liveTexts = [];
        if (m.is_error || m.subtype !== 'success') {
          const msg = String(m.result || (m.errors || []).join('\n') || m.subtype);
          const already = state.lastText && msg.trim() === String(state.lastText).trim();
          if (m.subtype !== 'error_during_execution') {
            if (!already) errorBox(msg);
            else if (AUTH_ERR.test(msg)) errorBox('Token có vẻ không hợp lệ hoặc đã hết hạn.');
          }
        }
        const parts = [];
        if (m.duration_ms) parts.push(`${(m.duration_ms / 1000).toFixed(1)}s`);
        if (m.num_turns) parts.push(`${m.num_turns} lượt`);
        if (typeof m.total_cost_usd === 'number') parts.push(`≈ $${m.total_cost_usd.toFixed(3)}`);
        if (parts.length) append(el('div', 'meta', parts.join(' · ')));
        setBusy(false);
        refreshSessions();
        break;
      }
      default:
        break;
    }
  }

  // ---------- Hỏi quyền / câu hỏi ----------
  function finishCard(card, label) {
    card.classList.add('done');
    if (label) card.append(el('div', 'meta', label));
  }

  function reply(id, card, payload, label) {
    api.replyPermission({ id, ...payload });
    state.perms.delete(id);
    finishCard(card, label);
  }

  function onPermission({ id, toolName, input: toolInput, canAlways }) {
    const card = el('div', 'perm');
    state.perms.set(id, card);
    const actions = el('div', 'actions');
    const btn = (label, cls, fn) => {
      const b = el('button', cls, label);
      b.onclick = fn;
      actions.append(b);
      return b;
    };

    if (toolName === 'AskUserQuestion') {
      card.append(el('h4', null, 'Claude có câu hỏi cho bạn'));
      const groups = (toolInput.questions || []).map((q, qi) => {
        const box = el('div', 'q');
        box.append(el('div', 'qh', q.question));
        const opts = el('div', 'opts');
        const type = q.multiSelect ? 'checkbox' : 'radio';
        for (const o of q.options || []) {
          const lab = el('label');
          const inp = el('input');
          inp.type = type;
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
      card.append(el('h4', null, 'Kế hoạch của Claude'));
      card.append(toolPreview(toolName, toolInput));
      btn('Tiếp tục chỉnh kế hoạch', 'ghost', () =>
        reply(id, card, { decision: 'deny', message: 'Người dùng muốn tiếp tục chỉnh kế hoạch.' }, 'Tiếp tục lập kế hoạch'));
      btn('Duyệt và bắt đầu', 'primary', () => {
        reply(id, card, { decision: 'allow' }, 'Đã duyệt kế hoạch');
        setMode('default');
      });
    } else {
      const h = el('h4');
      h.append('Cho phép Claude dùng ', el('code', null, toolName), '?');
      card.append(h, toolPreview(toolName, toolInput));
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
    if (card) {
      state.perms.delete(id);
      finishCard(card, 'Đã huỷ');
    }
  }

  // ---------- Trạng thái bận ----------
  function setBusy(b) {
    state.busy = b;
    $('btn-send').hidden = b;
    $('btn-stop').hidden = !b;
    if (b) append(working);
    else working.remove();
    if (!b) markToolsStopped();
  }

  function setTitle(t) {
    state.title = t || 'Phiên mới';
    $('title').textContent = state.title;
    api.setTitle(state.title === 'Phiên mới' ? 'CodeDesk' : `${state.title} — CodeDesk`);
  }

  function updateFolder() {
    $('folder-label').textContent = state.cwd ? basename(state.cwd) : 'Không chọn thư mục';
    $('btn-folder').title = state.cwd || 'Chọn thư mục làm việc (⌘O)';
    for (const n of document.querySelectorAll('.session-item')) {
      n.classList.toggle('active', n.dataset.id === state.sessionId);
    }
  }

  // ---------- Gửi ----------
  async function send() {
    const text = input.value.trim();
    if (!text || state.busy) return;
    if (!(await api.hasToken())) { showToken(); return; }
    if (!state.cwd) {
      state.cwd = await api.scratchFolder();
      updateFolder();
    }
    if (!state.sessionId && state.title === 'Phiên mới') setTitle(text.split('\n')[0].slice(0, 80));
    addUser(text);
    state.lastText = null;
    input.value = '';
    autosize();
    setBusy(true);
    try {
      await api.send({ text, cwd: state.cwd, model: $('model').value, mode: $('mode').value, resume: state.sessionId });
    } catch (err) {
      errorBox(cleanErr(err));
      setBusy(false);
    }
  }

  async function stop() {
    if (state.busy) await api.interrupt();
  }

  async function newSession(keepFolder = false) {
    if (state.busy) await api.interrupt();
    await api.reset();
    setBusy(false);
    clearThread();
    state.sessionId = null;
    if (!keepFolder) state.cwd = null;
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
    input.focus();
  }

  // ---------- Danh sách phiên ----------
  async function refreshSessions() {
    let list = [];
    try { list = await api.listSessions(); } catch { /* chưa có phiên */ }
    const nav = $('session-list');
    if (!list.length) {
      nav.replaceChildren(el('div', 'none', 'Chưa có phiên nào.'));
      return;
    }
    nav.replaceChildren(...list.map((s) => {
      const b = el('button', 'session-item');
      b.dataset.id = s.id;
      b.title = `${s.title}\n${s.cwd}`;
      b.append(el('span', 't', s.title), el('span', 's', `${basename(s.cwd)} · ${timeAgo(s.updated)}`));
      b.classList.toggle('active', s.id === state.sessionId);
      b.onclick = () => openSession(s);
      return b;
    }));
  }

  async function openSession(s) {
    if (s.id === state.sessionId) return;
    await newSession();
    state.sessionId = s.id;
    state.cwd = s.cwd || null;
    setTitle(s.title);
    updateFolder();
    try {
      const msgs = await api.sessionMessages(s.id, s.cwd);
      for (const m of msgs) {
        if (m.type === 'user') renderUser(m.message?.content, true);
        else if (m.type === 'assistant') renderAssistant(m.message?.content, false);
      }
      markToolsStopped();
      for (const t of state.tools.values()) {
        if (t.el?.classList.contains('error') && !t.body.querySelector('pre.err')) t.el.classList.replace('error', 'ok');
      }
    } catch (err) {
      errorBox('Không đọc được lịch sử phiên: ' + cleanErr(err));
    }
    autoScroll(true);
    input.focus();
  }

  // ---------- Token ----------
  function showToken(cancellable = false) {
    $('token-input').value = '';
    $('token-error').textContent = '';
    $('token-cancel').hidden = !cancellable;
    $('token').hidden = false;
    $('token-input').focus();
  }

  $('token-form').addEventListener('submit', async (e) => {
    e.preventDefault();
    try {
      await api.saveToken($('token-input').value);
      $('token-input').value = '';
      $('token').hidden = true;
      await api.reset();
      input.focus();
    } catch (err) {
      $('token-error').textContent = cleanErr(err);
    }
  });
  $('token-cancel').onclick = () => { $('token').hidden = true; };

  // ---------- Composer ----------
  function autosize() {
    input.style.height = 'auto';
    input.style.height = Math.min(input.scrollHeight, 260) + 'px';
  }
  input.addEventListener('input', autosize);
  input.addEventListener('keydown', (e) => {
    if (e.key === 'Enter' && !e.shiftKey && !e.isComposing && e.keyCode !== 229) {
      e.preventDefault();
      send();
    }
  });
  document.addEventListener('keydown', (e) => {
    if (e.key === 'Escape' && state.busy) { e.preventDefault(); stop(); }
  });

  function setMode(mode) {
    $('mode').value = mode;
    store.set('mode', mode);
  }

  $('mode').value = store.get('mode', 'default');
  $('model').value = store.get('model', '');
  $('mode').onchange = () => { store.set('mode', $('mode').value); api.setMode($('mode').value); };
  $('model').onchange = () => { store.set('model', $('model').value); api.setModel($('model').value); };

  $('btn-send').onclick = send;
  $('btn-stop').onclick = stop;
  $('btn-new').onclick = () => newSession();
  $('btn-folder').onclick = pickFolder;
  $('btn-token').onclick = () => showToken(true);

  const toggleSidebar = () => {
    const hidden = $('app').classList.toggle('no-sidebar');
    store.set('sidebarHidden', hidden);
  };
  $('btn-sidebar').onclick = toggleSidebar;
  if (store.get('sidebarHidden', false)) $('app').classList.add('no-sidebar');

  // Link trong câu trả lời -> mở trình duyệt
  thread.addEventListener('click', (e) => {
    const a = e.target.closest('a[href]');
    if (a) { e.preventDefault(); window.open(a.href); }
  });

  // ---------- Kết nối với main ----------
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
      case 'change-token': showToken(true); break;
      case 'token-cleared': newSession(); showToken(); break;
    }
  });

  // ---------- Khởi động ----------
  (async () => {
    const h = new Date().getHours();
    $('greeting').textContent = h < 11 ? 'Chào buổi sáng! Hôm nay làm gì?' : h < 18 ? 'Chào buổi chiều! Mình làm gì tiếp?' : 'Chào buổi tối! Còn việc gì không?';
    setTitle('Phiên mới');
    updateFolder();
    refreshSessions();
    if (!(await api.hasToken())) showToken();
    else input.focus();
  })();
})();
