import http from 'node:http';

const HOST = '127.0.0.1';
const PORT1 = Number(process.env.PORT1 || 19401);
const PORT2 = Number(process.env.PORT2 || 19402);

function html(body, title = 'NSM Live Test', extraHead = '') {
  return `<!doctype html>
<html lang="en">
<head>
<meta charset="utf-8" />
<title>${title}</title>
<style>
  :root { --brand-color: #2563eb; }
  body { font-family: system-ui, sans-serif; margin: 20px; line-height: 1.4; }
  button { padding: 6px 12px; margin: 4px; cursor: pointer; }
  input, select { padding: 5px; margin: 4px; }
  .box { border: 1px solid #ccc; padding: 12px; margin: 12px 0; border-radius: 8px; }
  #drag-item { display: inline-block; padding: 10px 16px; background: var(--brand-color); color: white; border-radius: 6px; cursor: grab; user-select: none; }
  #drop-zone { display: inline-block; width: 220px; height: 80px; border: 2px dashed #666; padding: 12px; margin-left: 20px; vertical-align: top; }
  #drop-zone.dropped { background: #dcfce7; border-color: #16a34a; }
  #cutout-box { width: 180px; padding: 16px; background: #1e293b; color: #f8fafc; border-radius: 14px; border: 2px solid #38bdf8; }
  .anim-spin { width: 32px; height: 32px; background: #f59e0b; animation: spin 1s linear infinite; display: inline-block; }
  @keyframes spin { from { transform: rotate(0deg); } to { transform: rotate(360deg); } }
</style>
${extraHead}
</head>
<body>
${body}
</body>
</html>`;
}

function makeHandler(portLabel) {
  let cacheHits = 0;
  return (req, res) => {
    let url;
    try {
      url = new URL(req.url || '/', `http://${HOST}:${PORT1}`);
    } catch {
      res.writeHead(400, { 'Content-Type': 'text/plain' });
      res.end('Bad request');
      return;
    }
    const p = url.pathname;

    if (p === '/health') {
      res.writeHead(200, { 'Content-Type': 'application/json' });
      res.end(JSON.stringify({ ok: true, port: portLabel }));
      return;
    }

    if (p === '/') {
      res.writeHead(200, { 'Content-Type': 'text/html; charset=utf-8' });
      res.end(html(`
        <h1>Live Test Page (${portLabel})</h1>
        <p id="intro">Local test page. Marker: NSM_MAIN_MARKER.</p>
        <div class="box">
          <h2>Actions &amp; Dialogs</h2>
          <button id="click-btn">Click Me</button>
          <span id="click-count">Clicks: 0</span>
          <button id="dbl-btn">Double Click Me</button>
          <span id="dbl-count">Dbl: 0</span>
          <button id="alert-btn">Open Alert</button>
          <button id="confirm-btn">Open Confirm</button>
          <button id="prompt-btn">Open Prompt</button>
          <span id="dialog-result">Dialog: none</span>
          <br />
          <a id="download-link" href="/download.txt">Download Test File</a>
          <button id="fetch-btn">Trigger Network</button>
          <button id="console-btn">Log Console</button>
          <button id="long-press-btn">Hold For Menu</button>
          <div id="long-press-menu" style="display:none; padding:6px; background:#fef3c7; border:1px solid #d97706;">Long Press Menu Opened!</div>
          <span class="anim-spin" id="spinner"></span>
        </div>

        <div class="box">
          <h2>Form &amp; Inputs</h2>
          <form id="main-form">
            <label>Name <input id="name" name="name" type="text" placeholder="Your name" /></label>
            <label>Email <input id="email" name="email" type="email" placeholder="a@b.test" /></label>
            <label>Quantity <input id="qty" name="qty" type="number" min="1" max="100" value="5" /></label>
            <label>Short <input id="short" name="short" type="text" maxlength="8" /></label>
            <label>Color <select id="color" name="color"><option value="red">Red</option><option value="green">Green</option><option value="blue">Blue</option></select></label>
            <label>Disabled <input id="disabled-inp" name="disabled" type="text" value="locked" disabled /></label>
            <label><input id="agree" type="checkbox" /> Agree to terms</label>
            <div id="ce" contenteditable="true" style="border:1px solid #999; padding:6px; min-height:24px;">Editable text</div>
            <button id="submit-btn" type="submit">Submit Form</button>
          </form>
          <div id="form-result">Form: not submitted</div>
          <div id="key-result">Keys: none</div>
        </div>

        <div class="box">
          <h2>Form with name="id" and name="children"</h2>
          <form id="tricky-form">
            <input name="id" placeholder="Field named id" />
            <input name="children" placeholder="Field named children" />
            <button type="button" id="tricky-btn">Tricky Submit</button>
          </form>
        </div>

        <div class="box">
          <h2>Drag &amp; Drop</h2>
          <div id="drag-item" draggable="true">Drag Me</div>
          <div id="drop-zone">Drop Here</div>
          <p id="non-drop">Plain text non-drop target</p>
          <div id="drag-result">Drag: none</div>
        </div>

        <div class="box">
          <h2>File Upload</h2>
          <label>Single .txt <input id="file-single" type="file" accept=".txt" /></label>
          <label>Multi <input id="file-multi" type="file" multiple /></label>
          <div id="upload-result">Uploaded: none</div>
        </div>

        <div class="box">
          <h2>Element Cutout &amp; Delayed Element</h2>
          <div id="cutout-box"><strong>Cutout Card</strong><br/>Clean PNG target</div>
          <button id="spawn-delayed">Spawn Delayed</button>
          <div id="delayed-host"></div>
        </div>

        <nav>
          <a href="/page2">Page 2</a> |
          <a href="/page3">Page 3</a> |
          <a href="/long">Long Page</a> |
          <a href="/iframe-host">Iframe Host</a> |
          <a href="/secrets">Secrets</a> |
          <a href="/shadow">Shadow</a> |
          <a href="/smart-act">Smart Act</a> |
          <a href="/beforeunload">BeforeUnload</a> |
          <a href="/a11y">A11y</a> |
          <a href="/memory">Memory</a> |
          <a href="/perf">Perf</a> |
          <a href="/debugger">Debugger</a> |
          <a href="/late-beacon">Late Beacon</a> |
          <a href="/big-dom">Big DOM</a>
        </nav>

        <script>
          let clicks = 0, dbls = 0, submits = 0;
          document.getElementById('click-btn').onclick = () => {
            clicks++;
            document.getElementById('click-count').textContent = 'Clicks: ' + clicks;
          };
          document.getElementById('dbl-btn').ondblclick = () => {
            dbls++;
            document.getElementById('dbl-count').textContent = 'Dbl: ' + dbls;
          };
          document.getElementById('alert-btn').onclick = () => {
            alert('Hello Alert');
            document.getElementById('dialog-result').textContent = 'Dialog: alert-done';
          };
          document.getElementById('confirm-btn').onclick = () => {
            const ok = confirm('Proceed with confirm?');
            document.getElementById('dialog-result').textContent = 'Dialog: confirm=' + ok;
          };
          document.getElementById('prompt-btn').onclick = () => {
            const val = prompt('Enter code:', 'default');
            document.getElementById('dialog-result').textContent = 'Dialog: prompt=' + val;
          };
          document.getElementById('console-btn').onclick = () => {
            console.log('TEST_CONSOLE_LOG');
            console.warn('TEST_CONSOLE_WARN');
            console.error('TEST_CONSOLE_ERR');
          };
          document.getElementById('fetch-btn').onclick = async () => {
            await fetch('/api/echo', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ hello: 'world', n: 1 }) });
            await fetch('/api/cyrillic.json');
            await fetch('/api/binary.bin');
            await fetch('/api/large', { method: 'POST', body: 'X'.repeat(70000) });
            await fetch('/api/status/404');
          };
          document.getElementById('main-form').onsubmit = (e) => {
            e.preventDefault();
            submits++;
            const fd = new FormData(e.target);
            document.getElementById('form-result').textContent = 'Form #' + submits + ': ' + JSON.stringify(Object.fromEntries(fd)) + ' agree=' + document.getElementById('agree').checked + ' ce=' + document.getElementById('ce').textContent;
          };
          window.addEventListener('keydown', (e) => {
            if (e.key === 'F9' || (e.ctrlKey && e.key.toLowerCase() === 'k')) {
              e.preventDefault();
              document.getElementById('key-result').textContent = 'Keys: ' + (e.ctrlKey ? 'Ctrl+' : '') + e.key;
            }
          });
          const dragItem = document.getElementById('drag-item');
          const dropZone = document.getElementById('drop-zone');
          dragItem.addEventListener('dragstart', (e) => {
            e.dataTransfer.setData('text/plain', 'dragged-ok');
          });
          dropZone.addEventListener('dragover', (e) => e.preventDefault());
          dropZone.addEventListener('drop', (e) => {
            e.preventDefault();
            dropZone.classList.add('dropped');
            dropZone.textContent = 'Dropped!';
            document.getElementById('drag-result').textContent = 'Drag: dropped=' + e.dataTransfer.getData('text/plain');
          });
          let lpTimer = null;
          const lpBtn = document.getElementById('long-press-btn');
          lpBtn.addEventListener('pointerdown', () => {
            lpTimer = setTimeout(() => {
              document.getElementById('long-press-menu').style.display = 'block';
            }, 700);
          });
          lpBtn.addEventListener('pointerup', () => clearTimeout(lpTimer));
          lpBtn.addEventListener('pointercancel', () => clearTimeout(lpTimer));
          for (const id of ['file-single', 'file-multi']) {
            document.getElementById(id).addEventListener('change', (e) => {
              const names = Array.from(e.target.files).map(f => f.name + ':' + f.size);
              document.getElementById('upload-result').textContent = 'Uploaded (' + id + '): ' + names.join(', ');
            });
          }
          document.getElementById('spawn-delayed').onclick = () => {
            setTimeout(() => {
              const el = document.createElement('div');
              el.id = 'delayed-ready';
              el.textContent = 'DELAYED_ELEMENT_READY';
              document.getElementById('delayed-host').appendChild(el);
            }, 600);
          };
        </script>
      `, 'Live Main Test'));
      return;
    }

    if (p === '/page2') {
      cacheHits++;
      res.writeHead(200, {
        'Content-Type': 'text/html; charset=utf-8',
        'Cache-Control': 'public, max-age=3600',
      });
      res.end(html(`
        <h1>Page 2</h1>
        <p id="cache-hit">Hit #${cacheHits} at ${Date.now()}</p>
        <p id="init-check">initScript: <span id="init-val">none</span></p>
        <p id="cors-result">cors: pending</p>
        <button id="cors-btn">Fetch Port 2</button>
        <script>
          document.getElementById('init-val').textContent = String(window.__testInit || 'none');
          document.getElementById('cors-btn').onclick = async () => {
            try {
              const r = await fetch('http://localhost:${PORT2}/api/cors-test');
              document.getElementById('cors-result').textContent = 'cors: ' + r.status + ' ' + await r.text();
            } catch (e) {
              document.getElementById('cors-result').textContent = 'cors-error: ' + e.message;
            }
          };
        </script>
      `, 'Live Page 2'));
      return;
    }

    if (p === '/page3') {
      res.writeHead(200, { 'Content-Type': 'text/html; charset=utf-8' });
      res.end(html(`<h1>Page 3</h1><p>Third page for history navigation checks.</p>`, 'Live Page 3'));
      return;
    }

    if (p === '/long') {
      let blocks = '';
      for (let i = 0; i < 90; i++) {
        blocks += `<div style="height:200px; border-bottom:1px solid #ddd; padding:10px; background:${i % 2 ? '#f8fafc' : '#fff'}">Section #${i} (y~${i * 200}px)</div>`;
      }
      res.writeHead(200, { 'Content-Type': 'text/html; charset=utf-8' });
      res.end(html(`
        <h1>Long Page (&gt;18000px)</h1>
        ${blocks}
        <button id="bottom-btn" onclick="this.textContent='Bottom Clicked!'">Bottom Target</button>
      `, 'Live Long Page'));
      return;
    }

    if (p === '/iframe-host') {
      res.writeHead(200, { 'Content-Type': 'text/html; charset=utf-8' });
      res.end(html(`
        <h1>Iframe &amp; Screencast Host</h1>
        <canvas id="anim-canvas" width="320" height="120" style="border:1px solid #333"></canvas>
        <div id="tick-val">Tick: 0</div>
        <button id="load-iframe-btn">Load Dynamic Iframe</button>
        <div id="iframe-container"></div>
        <h2>Same-origin &amp; Cross-origin Static Iframes</h2>
        <iframe id="same-frame" src="/iframe-child?kind=same" width="320" height="90"></iframe>
        <iframe id="cross-frame" src="http://127.0.0.1:${PORT1}/iframe-child?kind=cross" width="320" height="90"></iframe>
        <script>
          const cv = document.getElementById('anim-canvas');
          const ctx = cv.getContext('2d');
          let tick = 0;
          setInterval(() => {
            tick++;
            document.getElementById('tick-val').textContent = 'Tick: ' + tick;
            ctx.fillStyle = tick % 2 ? '#0f172a' : '#1e3a8a';
            ctx.fillRect(0, 0, 320, 120);
            ctx.fillStyle = '#38bdf8';
            ctx.fillRect((tick * 15) % 280, 20, 40, 40);
            ctx.fillStyle = '#ffffff';
            ctx.font = '24px monospace';
            ctx.fillText('FRAME #' + tick, 16, 98);
          }, 120);
          document.getElementById('load-iframe-btn').onclick = () => {
            const f = document.createElement('iframe');
            f.id = 'dynamic-iframe';
            f.src = '/iframe-child?kind=dynamic&t=' + Date.now();
            f.width = 320;
            f.height = 80;
            document.getElementById('iframe-container').appendChild(f);
          };
        </script>
      `, 'Live Iframe Host'));
      return;
    }

    if (p === '/iframe-child') {
      const kind = url.searchParams.get('kind') || 'child';
      res.writeHead(200, { 'Content-Type': 'text/html; charset=utf-8' });
      res.end(html(`
        <p>Iframe (${kind})</p>
        <input id="frame-inp" placeholder="Frame input ${kind}" />
        <button id="frame-btn" onclick="this.textContent='Frame Clicked'">Frame Button</button>
      `, 'Iframe Child'));
      return;
    }

    if (p === '/secrets') {
      res.writeHead(200, { 'Content-Type': 'text/html; charset=utf-8' });
      res.end(html(`
        <h1>Sensitive Fields Test (Made-up Values)</h1>
        <form id="sec-form" onsubmit="event.preventDefault(); document.getElementById('sec-out').textContent='submitted';">
          <div>
            <label for="pw1">Пароль (не менее 8 символов)</label>
            <input id="pw1" type="password" value="FakePass!99" />
            <button type="button" id="toggle-pw" onclick="const i=document.getElementById('pw1'); i.type = i.type==='password'?'text':'password';">Показать</button>
          </div>
          <div>
            <label for="disc1">Disc Password</label>
            <input id="disc1" type="text" style="-webkit-text-security: disc" value="DiscSecret88" />
          </div>
          <div><label for="backup1">Резервный код</label><input id="backup1" type="text" value="BACKUP-4455" /></div>
          <div><label for="tname">Token name</label><input id="tname" type="text" value="sample-token-label" /></div>
          <div><label for="mtok">Max tokens</label><input id="mtok" type="number" value="2048" /></div>
          <div><label for="sms">Код</label><input id="sms" type="text" placeholder="Код из СМС" value="654321" /></div>
          <div><label for="sber">Номер карты Сбера</label><input id="sber" type="text" value="4111-2222-3333-4444" /></div>
          <div><label for="loyal">Номер карты лояльности</label><input id="loyal" type="text" value="LOYAL-777" /></div>
          <div><label for="kpin">PIN을 입력하세요</label><input id="kpin" type="text" value="9988" /></div>
          <div><label for="apikey">API key</label><input id="apikey" type="text" value="api-key-sample-12345" /></div>
          <div><label for="searchcode">Search by code</label><input id="searchcode" type="text" value="ITEM-42" /></div>
          <div><label for="ship">Shipping</label><input id="ship" name="shipping_address" type="text" value="123 Main St" /></div>
          <div><label for="passname">Passenger</label><input id="passname" name="passenger_name" type="text" value="Ivan Petrov" /></div>
          <div><label for="postalpin">PIN code</label><input id="postalpin" type="text" autocomplete="postal-code" value="90210" /></div>
          <div><label for="resetemail">Email to reset your password</label><input id="resetemail" type="email" value="reset@example.test" /></div>
          <div class="print-only-cvv"><label for="cvv">CVV</label><input id="cvv" name="cvv" type="text" value="987" /></div>
        </form>
        <div id="sec-out"></div>
        <hr />
        <h2>GET form with password</h2>
        <form id="get-pw-form" method="GET" action="/page2">
          <input name="user" value="alice" />
          <input name="password" type="password" value="FakeGetPass!1" />
          <button id="get-pw-submit" type="submit">Send GET Password</button>
        </form>
      `, 'Live Secrets Test', `<style>.print-only-cvv { display: none; } @media print { .print-only-cvv { display: block !important; } }</style>`));
      return;
    }

    if (p === '/shadow') {
      res.writeHead(200, { 'Content-Type': 'text/html; charset=utf-8' });
      res.end(html(`
        <h1>Shadow DOM &amp; CSS Cascade Test</h1>
        <style>
          .target-card { color: red; background: #eee; padding: 10px; }
          #cascade-target.target-card { color: var(--brand-color); border: 2px solid #0ea5e9; }
        </style>
        <div id="cascade-target" class="target-card">Cascade Inspect Target</div>
        <x-closed-panel id="custom-closed"></x-closed-panel>
        <div id="plain-closed"></div>
        <x-open-panel id="custom-open"><span>Slotted Light Text</span></x-open-panel>
        <div id="shadow-out">Shadow clicks: 0</div>
        <script>
          let sc = 0;
          class XClosedPanel extends HTMLElement {
            constructor() {
              super();
              const sr = this.attachShadow({ mode: 'closed' });
              sr.innerHTML = '<div style="padding:8px;border:1px solid #333"><p>Closed Custom Element Text</p><button id="cs-btn">Shadow Click</button><input id="cs-inp" placeholder="Closed shadow input" /></div>';
              sr.getElementById('cs-btn').onclick = () => {
                sc++;
                document.getElementById('shadow-out').textContent = 'Shadow clicks: ' + sc;
              };
            }
          }
          customElements.define('x-closed-panel', XClosedPanel);

          const plainSr = document.getElementById('plain-closed').attachShadow({ mode: 'closed' });
          plainSr.innerHTML = '<p>PLAIN_DIV_CLOSED_HIDDEN</p><button>Hidden Plain Button</button>';

          class XOpenPanel extends HTMLElement {
            constructor() {
              super();
              const sr = this.attachShadow({ mode: 'open' });
              sr.innerHTML = '<div style="padding:8px;border:1px dashed #666">Open Shadow: <slot></slot></div>';
            }
          }
          customElements.define('x-open-panel', XOpenPanel);
        </script>
      `, 'Live Shadow Test'));
      return;
    }

    if (p === '/beforeunload') {
      res.writeHead(200, { 'Content-Type': 'text/html; charset=utf-8' });
      res.end(html(`
        <h1>BeforeUnload Guard Test</h1>
        <input id="dirty-inp" placeholder="Type to make dirty" />
        <div id="dirty-state">clean</div>
        <script>
          let dirty = false;
          document.getElementById('dirty-inp').addEventListener('input', () => {
            dirty = true;
            document.getElementById('dirty-state').textContent = 'dirty';
          });
          window.addEventListener('beforeunload', (e) => {
            if (dirty) {
              e.preventDefault();
              e.returnValue = '';
            }
          });
        </script>
      `, 'Live BeforeUnload'));
      return;
    }

    if (p === '/smart-act') {
      res.writeHead(200, { 'Content-Type': 'text/html; charset=utf-8' });
      res.end(html(`
        <h1>Smart Act Cases</h1>
        <div id="sa-log">Log: none</div>
        <div class="box">
          <h2>Single Action</h2>
          <button id="only-pay" onclick="log('only-pay')">Pay</button>
        </div>
        <div class="box">
          <h2>Row List</h2>
          <ul id="pay-list">
            <li><div>Total 1</div><div>42</div><div>EUR</div><button onclick="log('row1')">PayRow</button></li>
            <li><div>Total 2</div><div>99</div><div>EUR</div><button onclick="log('row2')">PayRow</button></li>
          </ul>
        </div>
        <div class="box">
          <h2>Search input + Search button</h2>
          <input aria-label="Search" id="sa-search-inp" />
          <button id="sa-search-btn" onclick="log('search-btn')">Search</button>
        </div>
        <div class="box">
          <h2>Cart Remove links</h2>
          <div>Item A <a href="/cart" onclick="event.preventDefault();log('rmA')">Remove</a></div>
          <div>Item B <a href="/cart" onclick="event.preventDefault();log('rmB')">Remove</a></div>
        </div>
        <div class="box">
          <h2>Two Delete buttons (first disabled)</h2>
          <button disabled onclick="log('del1')">DeleteRow</button>
          <button onclick="log('del2')">DeleteRow</button>
        </div>
        <div class="box" style="position:relative; height:60px;">
          <button id="occluded-btn" onclick="log('occluded-save')">Occluded Save</button>
          <div id="glass-overlay" style="position:absolute; inset:0; background:rgba(0,0,0,0.02); z-index:10;"></div>
        </div>
        <div class="box">
          <h2>Opacity 0 checkbox</h2>
          <label style="position:relative; display:inline-flex; align-items:center; gap:8px; cursor:pointer;">
            <span style="width:20px;height:20px;border:2px solid #333;display:inline-block;"></span>
            <input id="op0-cb" type="checkbox" style="position:absolute; opacity:0; width:20px; height:20px; left:0; top:0;" onchange="log('enabled=' + this.checked)" />
            Enabled
          </label>
        </div>
        <div class="box">
          <h2>Modal Save vs Background Save</h2>
          <button id="bg-save" onclick="log('bg-save')">Save</button>
          <button id="open-modal-btn" onclick="document.getElementById('my-modal').style.display='block'">Open Modal</button>
          <div id="my-modal" role="dialog" aria-modal="true" style="display:none; position:fixed; inset:0; background:rgba(0,0,0,0.4); z-index:100;">
            <div style="background:#fff; padding:20px; margin:80px auto; width:300px;">
              <h3>Confirm Dialog</h3>
              <label>Email <input id="modal-email" /></label>
              <button id="modal-save" onclick="log('modal-save'); document.getElementById('my-modal').style.display='none';">Save</button>
            </div>
          </div>
        </div>
        <footer><label>Email <input id="footer-email" /></label></footer>
        <button id="bottom-center-btn" style="position:fixed; bottom:10px; left:50%; transform:translateX(-50%); z-index:5;" onclick="log('bottom-center-clicked')">Under Stop Banner</button>
        <script>
          function log(msg) { document.getElementById('sa-log').textContent = 'Log: ' + msg; }
        </script>
      `, 'Live Smart Act'));
      return;
    }

    if (p === '/a11y') {
      res.writeHead(200, { 'Content-Type': 'text/html; charset=utf-8' });
      res.end(html(`
        <h1>A11y OKLCH &amp; Contrast Test</h1>
        <div style="background: oklch(0.2 0.02 250); color: oklch(0.98 0 0); padding: 12px;">Good white on dark oklch</div>
        <div style="background: oklch(0.98 0 0); color: oklch(0.85 0.01 250); padding: 12px;">Bad pale text on light oklch</div>
        <div style="background: linear-gradient(90deg, #000, #fff); color: #ccc; padding: 12px;">Text over gradient background</div>
      `, 'Live A11y'));
      return;
    }

    if (p === '/memory') {
      res.writeHead(200, { 'Content-Type': 'text/html; charset=utf-8' });
      res.end(html(`
        <h1>Memory Diagnostics Test</h1>
        <div id="temp-list"></div>
        <script>
          class LeakedWidget { constructor(i) { this.i = i; } }
          window.LeakedWidget = LeakedWidget;
          window.__widgets = Array.from({ length: 17 }, (_, i) => new LeakedWidget(i));
          const host = document.getElementById('temp-list');
          const ul = document.createElement('ul');
          for (let i = 0; i < 40; i++) {
            const li = document.createElement('li');
            li.textContent = 'Detached item ' + i;
            ul.appendChild(li);
          }
          host.appendChild(ul);
          window.__detachedUl = ul;
          host.removeChild(ul);
        </script>
      `, 'Live Memory'));
      return;
    }

    if (p === '/perf') {
      res.writeHead(200, { 'Content-Type': 'text/html; charset=utf-8' });
      res.end(html(`
        <div id="shift-banner"></div>
        <h1 style="font-size:48px; margin:20px 0;">Large Hero Element for LCP Measurement</h1>
        <p>Performance audit test page.</p>
        <script>
          performance.mark('test-start');
          setTimeout(() => {
            document.getElementById('shift-banner').style.height = '60px';
            document.getElementById('shift-banner').textContent = 'Shifted banner';
            performance.mark('test-end');
            performance.measure('test-custom-span', 'test-start', 'test-end');
          }, 150);
        </script>
      `, 'Live Perf'));
      return;
    }

    if (p === '/debugger') {
      res.writeHead(200, { 'Content-Type': 'text/html; charset=utf-8' });
      res.end(html(`
        <h1>Logpoints &amp; Debugger Test</h1>
        <button id="dbg-btn">Run With Debugger Statement</button>
        <div id="dbg-out">Count: 0</div>
        <script src="/debugger.js"></script>
      `, 'Live Debugger'));
      return;
    }

    if (p === '/debugger.js') {
      res.writeHead(200, { 'Content-Type': 'application/javascript; charset=utf-8' });
      res.end([
        'let dbgCount = 0;',
        'function handleDbgClick() {',
        '  dbgCount += 1;',
        '  debugger;',
        '  document.getElementById("dbg-out").textContent = "Count: " + dbgCount;',
        '  return dbgCount;',
        '}',
        'document.getElementById("dbg-btn").addEventListener("click", handleDbgClick);',
      ].join('\n'));
      return;
    }

    if (p === '/late-beacon') {
      res.writeHead(200, { 'Content-Type': 'text/html; charset=utf-8' });
      res.end(html(`
        <h1>Late Beacon &amp; Blank Opener Page</h1>
        <p id="origin-info"></p>
        <button id="open-blank-btn">Open about:blank and log</button>
        <script>
          document.getElementById('origin-info').textContent = 'Origin: ' + location.origin;
          window.addEventListener('pagehide', () => {
            navigator.sendBeacon('/api/beacon', 'LATE_BEACON_DATA');
            fetch('/api/late-fetch', { method: 'POST', keepalive: true, body: 'LATE_FETCH_DATA' });
          });
          document.getElementById('open-blank-btn').onclick = () => {
            const w = window.open('about:blank', '_self');
            if (w) w.console.log('BLANK_CONSOLE_FROM_OPENER');
          };
        </script>
      `, 'Live Late Beacon'));
      return;
    }

    if (p === '/big-dom') {
      let divs = '';
      for (let i = 0; i < 20000; i++) divs += `<div>d${i}</div>`;
      let inputs = '';
      for (let i = 0; i < 500; i++) inputs += `<input name="f${i}" value="v${i}" />`;
      res.writeHead(200, { 'Content-Type': 'text/html; charset=utf-8' });
      res.end(html(`<h1>Big DOM (20k divs + 500 inputs)</h1><form>${inputs}</form><div style="display:flex;flex-wrap:wrap;font-size:8px">${divs}</div>`, 'Live Big DOM'));
      return;
    }

    if (p === '/download.txt') {
      res.writeHead(200, {
        'Content-Type': 'text/plain; charset=utf-8',
        'Content-Disposition': 'attachment; filename="nsm-test-download.txt"',
      });
      res.end('Downloaded from local live test server.\n');
      return;
    }

    if (p === '/api/echo') {
      let body = '';
      req.on('data', c => body += c);
      req.on('end', () => {
        res.writeHead(200, { 'Content-Type': 'application/json' });
        res.end(JSON.stringify({ echoed: body, headers: req.headers }));
      });
      return;
    }

    if (p === '/api/cyrillic.json') {
      res.writeHead(200, { 'Content-Type': 'application/json; charset=utf-8' });
      res.end(JSON.stringify({ message: 'Привет из локального тестового сервера!' }));
      return;
    }

    if (p === '/api/binary.bin') {
      res.writeHead(200, { 'Content-Type': 'application/octet-stream' });
      res.end(Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x00, 0xff, 0xfe, 0x01, 0x02, 0x03, 0x04, 0x05]));
      return;
    }

    if (p === '/api/large') {
      let body = '';
      req.on('data', c => body += c);
      req.on('end', () => {
        res.writeHead(200, { 'Content-Type': 'text/plain; charset=utf-8' });
        res.end('LARGE_RESP:' + 'A'.repeat(68000) + ':END_LEN_' + body.length);
      });
      return;
    }

    if (p === '/api/beacon' || p === '/api/late-fetch') {
      let body = '';
      req.on('data', c => body += c);
      req.on('end', () => {
        res.writeHead(200, { 'Content-Type': 'application/json' });
        res.end(JSON.stringify({ received: p, body }));
      });
      return;
    }

    if (p === '/api/cors-test') {
      res.writeHead(200, { 'Content-Type': 'text/plain' });
      res.end('REAL_PORT2_RESPONSE');
      return;
    }

    if (p === '/api/status/404') {
      res.writeHead(404, { 'Content-Type': 'text/plain' });
      res.end('Not Found 404');
      return;
    }

    if (p === '/api/status/500') {
      res.writeHead(500, { 'Content-Type': 'text/plain' });
      res.end('Internal Error 500');
      return;
    }

    res.writeHead(404, { 'Content-Type': 'text/plain' });
    res.end('Not found: ' + p);
  };
}

const s1 = http.createServer(makeHandler('port1'));
const s2 = http.createServer(makeHandler('port2'));

s1.listen(PORT1, HOST, () => console.log(`TEST_SERVER_1_READY:${HOST}:${PORT1}`));
s2.listen(PORT2, HOST, () => console.log(`TEST_SERVER_2_READY:${HOST}:${PORT2}`));
