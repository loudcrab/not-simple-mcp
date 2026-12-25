// Not Simple MCP — Live Browser Showcase & E2E Verification Script. Run it with `npx tsx scripts/live-demo.mjs`.
import http from 'node:http';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { NotSimpleMcpCoordinator } from '../mcp-server/src/hub.ts';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const REPO_ROOT = path.resolve(__dirname, '..');
const HUB_PORT = 18991;
const PLAYGROUND_PORT = 18992;
const ARTIFACTS_DIR = process.env.NSM_DEMO_OUT || path.join(os.tmpdir(), 'not-simple-mcp-demo');

const PLAYGROUND_HTML = `<!doctype html>
<html lang="ru">
<head>
  <meta charset="utf-8" />
  <meta http-equiv="Content-Security-Policy" content="frame-src 'self'; object-src 'none';" />
  <title>Not Simple MCP — Live Test Playground</title>
  <script>
    function purgeForeignExtensionNodes() {
      const allowedIds = new Set(['nsm-agent-shadow-host']);
      for (const root of [document.documentElement, document.body]) {
        if (!root) continue;
        for (const child of Array.from(root.children)) {
          const tag = child.tagName;
          if (tag === 'HEAD' || tag === 'BODY' || tag === 'SCRIPT' || tag === 'STYLE' || tag === 'META' || tag === 'TITLE') continue;
          if (child.classList && child.classList.contains('container')) continue;
          if (allowedIds.has(child.id)) continue;
          child.remove();
        }
      }
      document.querySelectorAll('iframe, embed, object').forEach((el) => el.remove());
    }
    setInterval(purgeForeignExtensionNodes, 40);
    window.addEventListener('DOMContentLoaded', purgeForeignExtensionNodes);
  </script>
  <style>
    body {
      margin: 0;
      padding: 28px;
      background: #0b1120;
      color: #f8fafc;
      font-family: -apple-system, BlinkMacSystemFont, "Segoe UI", Inter, sans-serif;
    }
    .container { max-width: 880px; margin: 0 auto; }
    .hero {
      display: flex;
      align-items: center;
      justify-content: space-between;
      background: linear-gradient(135deg, rgba(56,189,248,0.14), rgba(192,132,252,0.14));
      border: 1px solid rgba(56,189,248,0.35);
      border-radius: 14px;
      padding: 18px 24px;
      margin-bottom: 20px;
    }
    .hero h1 { margin: 0 0 6px 0; font-size: 22px; color: #38bdf8; }
    .hero p { margin: 0; color: #94a3b8; font-size: 13.5px; }
    .grid { display: grid; grid-template-columns: 1fr 1fr; gap: 18px; }
    .card {
      background: #1e293b;
      border: 1px solid rgba(148,163,184,0.22);
      border-radius: 12px;
      padding: 18px;
    }
    .card h2 { margin: 0 0 12px 0; font-size: 15px; color: #e2e8f0; }
    label { display: block; font-size: 12.5px; color: #cbd5e1; margin-bottom: 6px; margin-top: 10px; }
    input[type="text"], input[type="password"], select {
      width: 100%;
      box-sizing: border-box;
      padding: 9px 12px;
      background: #0f172a;
      color: #fff;
      border: 1px solid #334155;
      border-radius: 8px;
      font-size: 13px;
    }
    .btn-row { display: flex; gap: 10px; margin-top: 14px; flex-wrap: wrap; }
    button, .link-btn {
      background: linear-gradient(135deg, #0284c7, #6366f1);
      color: #fff;
      border: none;
      border-radius: 8px;
      padding: 9px 15px;
      font-size: 13px;
      font-weight: 600;
      cursor: pointer;
      text-decoration: none;
      display: inline-block;
    }
    .link-btn { background: linear-gradient(135deg, #7c3aed, #db2777); }
    #action-log {
      background: #090d16;
      border: 1px solid #334155;
      border-radius: 8px;
      padding: 12px;
      font-family: Consolas, monospace;
      font-size: 12px;
      color: #34d399;
      min-height: 150px;
      white-space: pre-wrap;
    }
  </style>
</head>
<body>
  <div class="container">
    <div class="hero">
      <div>
        <h1>⚡ Not Simple MCP — Полигон автоматизации</h1>
        <p>Демонстрация Tab Groups, Accessibility Tree [ref_N], фантомного курсора Фиттса, CDP и записи GIF</p>
      </div>
      <div id="status-pill" style="background:#0284c7;padding:6px 12px;border-radius:999px;font-weight:700;font-size:12px;">
        ГОТОВ К ТЕСТУ
      </div>
    </div>

    <div class="grid">
      <div class="card">
        <h2>1. Форма управления сессией</h2>
        <label for="agent-task">Задача для браузерного агента</label>
        <input id="agent-task" type="text" autocomplete="off" placeholder="Введите описание задачи..." data-testid="task-input" />

        <label for="model-select">Выбор профиля</label>
        <select id="model-select" aria-label="Выбор профиля">
          <option value="gemini-2.5-pro">Gemini 2.5 Pro</option>
          <option value="gemini-2.5-flash">Gemini 2.5 Flash (Fast)</option>
          <option value="mcp-http">Streamable HTTP MCP</option>
        </select>

        <label for="api-secret">Секретный API-ключ (проверка [REDACTED] по имени api_key)</label>
        <input id="api-secret" name="api_key" type="text" autocomplete="off" value="nsm_live_secret_999" style="font-family:monospace;color:#f43f5e;" />

        <label style="display:flex;align-items:center;gap:8px;margin-top:12px;">
          <input id="turbo-check" type="checkbox" />
          <span>Включить параллельный режим Tab Groups</span>
        </label>

        <div class="btn-row">
          <button id="run-btn" type="button">Запустить задачу</button>
          <a id="popup-link" class="link-btn" href="/child-page" target="_blank">Открыть дочернюю вкладку (_blank)</a>
        </div>
      </div>

      <div class="card">
        <h2>2. Загрузка файлов и Журнал событий</h2>
        <label for="file-input">Загрузить файл отчёта (file_upload)</label>
        <input id="file-input" type="file" style="margin-bottom:12px;color:#94a3b8;font-size:12px;" />

        <div id="action-log">[Ready] Ожидание команд от Not Simple MCP...</div>
      </div>
    </div>
  </div>

  <script>
    const logEl = document.getElementById('action-log');
    function logEvent(txt) {
      const line = '[' + new Date().toLocaleTimeString() + '] ' + txt;
      logEl.textContent += '\\n' + line;
      console.log('[PlaygroundEvent]', txt);
    }

    document.getElementById('agent-task').addEventListener('input', (e) => {
      logEvent('Ввод задачи: "' + e.target.value + '"');
    });
    document.getElementById('model-select').addEventListener('change', (e) => {
      logEvent('Выбрана модель: ' + e.target.value);
    });
    document.getElementById('turbo-check').addEventListener('change', (e) => {
      logEvent('Параллельный режим: ' + (e.target.checked ? 'ВКЛ' : 'ВЫКЛ'));
    });
    document.getElementById('run-btn').addEventListener('click', () => {
      document.getElementById('status-pill').textContent = '🚀 ВЫПОЛНЕНО';
      document.getElementById('status-pill').style.background = '#10b981';
      logEvent('Клик по кнопке «Запустить задачу»!');
      fetch('/api/ping-telemetry?task=' + encodeURIComponent(document.getElementById('agent-task').value || 'demo'))
        .then(r => r.json())
        .then(d => logEvent('Ответ API: ' + JSON.stringify(d)));
    });
    document.getElementById('file-input').addEventListener('change', (e) => {
      const f = e.target.files[0];
      if (f) logEvent('Загружен файл: ' + f.name + ' (' + f.size + ' байт)');
    });
  </script>
</body>
</html>`;

const CHILD_HTML = `<!doctype html>
<html lang="ru">
<head>
  <meta charset="utf-8" />
  <title>Дочерняя вкладка — Автозахват в группу</title>
  <style>
    body {
      background: #0f172a;
      color: #f8fafc;
      font-family: -apple-system, BlinkMacSystemFont, "Segoe UI", sans-serif;
      display: flex;
      align-items: center;
      justify-content: center;
      height: 100vh;
      margin: 0;
    }
    .box {
      background: #1e293b;
      border: 2px solid #38bdf8;
      border-radius: 14px;
      padding: 28px 36px;
      text-align: center;
      max-width: 520px;
    }
    h1 { color: #38bdf8; margin-top: 0; font-size: 20px; }
    p { color: #cbd5e1; line-height: 1.5; }
  </style>
</head>
<body>
  <div class="box">
    <h1>✅ Дочерняя вкладка автоматически захвачена в группу!</h1>
    <p>Эта вкладка была открыта через <code>target="_blank"</code> и автоматически помещена расширением <strong>Not Simple MCP</strong> в ту же группу вкладок сессии через <code>tabs.onCreated</code> / <code>webNavigation.onCreatedNavigationTarget</code>.</p>
  </div>
</body>
</html>`;

function startPlaygroundServer() {
  const server = http.createServer((req, res) => {
    if (req.url?.startsWith('/api/ping-telemetry')) {
      res.writeHead(200, { 'Content-Type': 'application/json' });
      res.end(JSON.stringify({ status: 'ok', engine: 'not-simple-mcp', ts: Date.now() }));
      return;
    }
    if (req.url?.startsWith('/child-page')) {
      res.writeHead(200, { 'Content-Type': 'text/html; charset=utf-8' });
      res.end(CHILD_HTML);
      return;
    }
    res.writeHead(200, { 'Content-Type': 'text/html; charset=utf-8' });
    res.end(PLAYGROUND_HTML);
  });

  return new Promise((resolve) => {
    server.listen(PLAYGROUND_PORT, '127.0.0.1', () => resolve(server));
  });
}

async function waitForExtensionConnection(coordinator, timeoutMs = 20000) {
  const start = Date.now();
  while (Date.now() - start < timeoutMs) {
    if (coordinator.isExtensionConnected()) return true;
    await new Promise((r) => setTimeout(r, 250));
  }
  return false;
}

async function runLiveShowcase() {
  fs.mkdirSync(ARTIFACTS_DIR, { recursive: true });
  console.log('1. Starting Playground Server on http://127.0.0.1:' + PLAYGROUND_PORT);
  const playgroundServer = await startPlaygroundServer();

  console.log('2. Starting Not Simple MCP Hub on port ' + HUB_PORT);
  const coordinator = new NotSimpleMcpCoordinator(HUB_PORT);
  const hubInfo = await coordinator.start();
  console.log(`   Hub running in ${hubInfo.mode} mode on 127.0.0.1:${hubInfo.port}`);

  console.log('3. Waiting for Not Simple MCP extension in user Chrome to connect to Hub...');
  const connected = await waitForExtensionConnection(coordinator, 25000);
  if (!connected) {
    throw new Error(
      'Timed out waiting for Not Simple MCP extension in your Chrome to connect to ws://127.0.0.1:18991/extension. Make sure the extension is enabled in chrome://extensions.'
    );
  }
  console.log('✔ Chrome Extension connected to Hub!');

  const sessionA = 'session_alpha';
  const sessionB = 'session_beta';

  const createRes = await coordinator.callExtensionTool(sessionA, 'tabs_create_mcp', {
    url: `http://127.0.0.1:${PLAYGROUND_PORT}/playground`,
    displayName: 'Agent Alpha',
    active: true,
  });
  const tabId = createRes.createdTabId;

  await coordinator.callExtensionTool(sessionA, 'computer', {
    tabId,
    action: 'wait',
    duration: 0.8,
  });

  await coordinator.callExtensionTool(sessionA, 'gif_creator', {
    tabId,
    action: 'start_recording',
  });

  const findTaskInput = await coordinator.callExtensionTool(sessionA, 'find', {
    tabId,
    query: 'Задача для браузерного агента textbox',
  });
  const taskInputRef = findTaskInput.matches[0]?.ref;

  const findSelect = await coordinator.callExtensionTool(sessionA, 'find', {
    tabId,
    query: 'Выбор профиля combobox',
  });
  const selectRef =
    findSelect.matches.find((m) => m.role === 'combobox')?.ref || findSelect.matches[0]?.ref;

  const findCheckbox = await coordinator.callExtensionTool(sessionA, 'find', {
    tabId,
    query: 'параллельный режим checkbox',
  });
  const checkRef = findCheckbox.matches[0]?.ref;

  const findRunBtn = await coordinator.callExtensionTool(sessionA, 'find', {
    tabId,
    query: 'Запустить задачу button',
  });
  const runBtnRef = findRunBtn.matches[0]?.ref;

  await coordinator.callExtensionTool(sessionA, 'form_input', {
    tabId,
    fields: [
      { ref: taskInputRef, value: 'Оркестрация вкладок Chrome через Not Simple MCP' },
      { ref: selectRef, value: 'gemini-2.5-flash' },
      { ref: checkRef, value: true },
    ],
    submitRef: runBtnRef,
  });

  const findFileInput = await coordinator.callExtensionTool(sessionA, 'find', {
    tabId,
    query: 'Загрузить файл отчёта',
  });
  const fileRef = findFileInput.matches[0]?.ref;
  if (fileRef) {
    await coordinator.callExtensionTool(sessionA, 'file_upload', {
      tabId,
      ref: fileRef,
      paths: [path.join(REPO_ROOT, 'README.md')],
    });
  }

  const shot = await coordinator.callExtensionTool(sessionA, 'computer', {
    tabId,
    action: 'screenshot',
  });
  fs.writeFileSync(path.join(ARTIFACTS_DIR, 'live_playground_screenshot.png'), Buffer.from(shot.base64, 'base64'));

  await coordinator.callExtensionTool(sessionA, 'gif_creator', {
    tabId,
    action: 'stop_recording',
  });
  const gifExport = await coordinator.callExtensionTool(sessionA, 'gif_creator', {
    tabId,
    action: 'export',
    filename: 'not-simple-mcp-demo.gif',
    download: true,
    includeBase64: true,
  });
  if (gifExport.base64) {
    fs.writeFileSync(path.join(ARTIFACTS_DIR, 'live_demo_recording.gif'), Buffer.from(gifExport.base64, 'base64'));
  }

  await coordinator.callExtensionTool(sessionB, 'tabs_create_mcp', {
    url: `http://127.0.0.1:${PLAYGROUND_PORT}/child-page`,
    displayName: 'Agent Beta',
    active: false,
  });

  await coordinator.callExtensionTool(sessionA, 'tabs_manage_mcp', { action: 'complete', collapsed: false });
  await coordinator.callExtensionTool(sessionB, 'tabs_manage_mcp', { action: 'complete', collapsed: true });

  await coordinator.close();
  playgroundServer.close();
  console.log('\n=== LIVE DEMO COMPLETED SUCCESSFULLY ===');
  process.exit(0);
}

runLiveShowcase().catch((err) => {
  console.error('Live demo error:', err);
  process.exit(1);
});
