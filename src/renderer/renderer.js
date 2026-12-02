/* global Terminal, FitAddon, WebLinksAddon */
(() => {
  const api = window.codedesk;
  const $ = (id) => document.getElementById(id);

  const DEFAULT_FONT = 13;
  const RECENT_KEY = 'codedesk.recent';

  let cwd = null;
  let running = false;
  let fontSize = DEFAULT_FONT;

  // ---------- Terminal ----------
  const term = new Terminal({
    fontFamily: 'Menlo, "SF Mono", Monaco, monospace',
    fontSize,
    lineHeight: 1.15,
    cursorBlink: true,
    allowProposedApi: true,
    macOptionIsMeta: true,
    scrollback: 10000,
    theme: {
      background: '#1a1918',
      foreground: '#ece9e2',
      cursor: '#d97757',
      selectionBackground: '#d9775755',
      black: '#1a1918', brightBlack: '#6b6964',
      red: '#ff6b6b', brightRed: '#ff8a80',
      green: '#8cc58a', brightGreen: '#a6d9a4',
      yellow: '#e6c07b', brightYellow: '#f0d290',
      blue: '#7aa2f7', brightBlue: '#9bb8ff',
      magenta: '#c49bd6', brightMagenta: '#d7b4e6',
      cyan: '#6fc3c9', brightCyan: '#8fd6db',
      white: '#ece9e2', brightWhite: '#ffffff',
    },
  });
  const fit = new FitAddon.FitAddon();
  term.loadAddon(fit);
  term.loadAddon(new WebLinksAddon.WebLinksAddon((_e, url) => window.open(url)));
  term.open($('terminal'));

  const doFit = () => {
    try {
      fit.fit();
      api.resize(term.cols, term.rows);
    } catch { /* chưa hiển thị */ }
  };
  new ResizeObserver(doFit).observe($('terminal'));

  term.onData((data) => {
    if (running) {
      api.input(data);
    } else if (cwd && data === '\r') {
      start();
    }
  });

  // ⌘C copy vùng chọn trong terminal (Ctrl+C vẫn gửi tín hiệu ngắt cho Claude Code).
  const copySelection = () => {
    const sel = term.getSelection() || String(window.getSelection() || '');
    if (sel) navigator.clipboard.writeText(sel);
  };

  api.onData((data) => term.write(data));
  api.onExit((code) => {
    running = false;
    setStatus();
    term.write(`\r\n\x1b[2m[Phiên kết thúc, mã ${code}. Nhấn Enter để chạy lại.]\x1b[0m\r\n`);
  });

  // ---------- UI state ----------
  function setStatus() {
    $('status').textContent = running ? '● đang chạy' : cwd ? '○ đã dừng' : '';
    $('status').className = 'status' + (running ? ' running' : '');
    $('cwd').textContent = cwd || '';
    $('cwd').title = cwd || '';
    api.setTitle(cwd ? `CodeDesk — ${cwd.split('/').pop()}` : 'CodeDesk');
  }

  function show(id) {
    for (const o of ['welcome', 'token']) $(o).hidden = o !== id;
    if (!id) term.focus();
  }

  // ---------- Recent folders ----------
  function getRecent() {
    try { return JSON.parse(localStorage.getItem(RECENT_KEY)) || []; } catch { return []; }
  }
  function pushRecent(dir) {
    const list = [dir, ...getRecent().filter((d) => d !== dir)].slice(0, 8);
    try { localStorage.setItem(RECENT_KEY, JSON.stringify(list)); } catch { /* bỏ qua */ }
  }
  function renderRecent() {
    const list = getRecent();
    $('recent-wrap').hidden = list.length === 0;
    $('recent').replaceChildren(...list.map((dir) => {
      const li = document.createElement('li');
      li.textContent = dir;
      li.title = dir;
      li.onclick = () => openFolder(dir);
      return li;
    }));
  }

  // ---------- Session ----------
  async function start(args = []) {
    if (!cwd) return;
    term.reset();
    doFit();
    try {
      await api.start({ cwd, cols: term.cols, rows: term.rows, args });
      running = true;
    } catch (err) {
      running = false;
      const msg = String(err.message || err).replace(/^Error invoking remote method '[^']+': (Error: )?/, '');
      term.write(`\x1b[31m${msg}\x1b[0m\r\n`);
      if (/token/i.test(msg)) showToken();
    }
    setStatus();
    term.focus();
  }

  async function openFolder(dir) {
    cwd = dir;
    pushRecent(dir);
    show(null);
    await start();
  }

  async function pickFolder() {
    const dir = await api.pickFolder();
    if (dir) openFolder(dir);
  }

  // ---------- Token ----------
  function showToken(cancellable = false) {
    $('token-input').value = '';
    $('token-error').textContent = '';
    $('token-cancel').hidden = !cancellable;
    show('token');
    $('token-input').focus();
  }

  $('token-form').addEventListener('submit', async (e) => {
    e.preventDefault();
    try {
      await api.saveToken($('token-input').value);
      $('token-input').value = '';
      afterToken();
    } catch (err) {
      $('token-error').textContent = String(err.message || err)
        .replace(/^Error invoking remote method '[^']+': (Error: )?/, '');
    }
  });
  $('token-cancel').onclick = () => afterToken(false);

  function afterToken(restart = true) {
    if (cwd) {
      show(null);
      if (restart) start();
    } else {
      renderRecent();
      show('welcome');
    }
  }

  // ---------- Buttons & menu ----------
  $('btn-pick').onclick = pickFolder;
  $('btn-folder').onclick = pickFolder;
  $('btn-restart').onclick = () => start();

  const setFont = (n) => {
    fontSize = Math.max(9, Math.min(28, n));
    term.options.fontSize = fontSize;
    doFit();
  };

  api.onMenu((cmd) => {
    switch (cmd) {
      case 'open-folder': pickFolder(); break;
      case 'restart': start(); break;
      case 'continue': start(['--continue']); break;
      case 'copy': copySelection(); break;
      case 'clear': term.clear(); break;
      case 'font+': setFont(fontSize + 1); break;
      case 'font-': setFont(fontSize - 1); break;
      case 'font0': setFont(DEFAULT_FONT); break;
      case 'change-token': showToken(true); break;
      case 'token-cleared':
        running = false;
        setStatus();
        showToken();
        break;
    }
  });

  // ---------- Boot ----------
  (async () => {
    setStatus();
    if (await api.hasToken()) {
      renderRecent();
      show('welcome');
    } else {
      showToken();
    }
  })();
})();
