# 📦 Installation & Setup Guide — Not Simple MCP v2.4

This bundle includes everything needed to control your real Google Chrome browser via **MCP Stdio**, **Streamable HTTP (`/mcp`)**, **CLI (`nsm-cli.mjs`)**, or **local HTTP API** (**48 tools**) from any MCP-compatible AI coding assistant (Claude Code, Cursor, Windsurf, Codex, Cline, Gemini CLI, etc.).

---

## ⚡ Option 1: 1-Click Automated Setup (Windows)

1. Extract the bundle archive to a persistent directory (for example, `C:\projects\not-simple-mcp`).
2. Double-click **`install.cmd`** or run in PowerShell:
   ```powershell
   powershell -ExecutionPolicy Bypass -File .\install.ps1
   ```
   The installer installs the server's dependencies (from a source checkout it also builds `mcp-server/dist` and `extension/` and runs the test suite), installs the global `not-simple-mcp` skill and real-Chrome usage rule, registers `not-simple-mcp` in your `mcp_config.json` and Cursor `mcp.json` (other servers stay, a `.bak` copy is made first, a file with invalid JSON is left as is), and copies the `extension/` folder path to your clipboard.
3. Open `chrome://extensions/` in Google Chrome, enable **Developer mode**, click **Load unpacked**, and paste the extension path (`Ctrl+V`).
4. Open **Details** on the **Not Simple MCP** card in `chrome://extensions/` and enable **"Allow User Scripts"** (required by Chrome Manifest V3 for persistent `.user.js` automation scripts).
5. *(Recommended)* Click the **Not Simple MCP** toolbar icon and click the auto-pair token button (`🔗`) to bind the extension with your local Hub on `127.0.0.1:18991`.

---

## 🛠️ Option 2: Manual Build & Configuration (Windows / macOS / Linux)

1. Build and verify the local MCP hub & server and the `extension/` folder (`Node.js >= 18` required), from the repository root:
   ```powershell
   npm install
   npm --prefix mcp-server install
   npm run build
   npm test
   ```
2. Configure your MCP client using **Stdio** or **Streamable HTTP**:
   - **Stdio (`mcp_config.json`):**
     ```json
     {
       "mcpServers": {
         "not-simple-mcp": {
           "command": "node",
           "args": ["/ABS/PATH/TO/not-simple-mcp/mcp-server/dist/index.js"],
           "env": {
             "NSM_PORT": "18991"
           }
         }
       }
     }
     ```
   - **Streamable HTTP (`/mcp` when Hub is running):**
     Point any Streamable-HTTP MCP client to `http://127.0.0.1:18991/mcp`.
3. *(CLI & Health Doctor)* Verify health or call tools directly from any terminal using [`skill/not-simple-mcp/scripts/nsm-cli.mjs`](./skill/not-simple-mcp/scripts/nsm-cli.mjs):
   ```powershell
   node /ABS/PATH/TO/not-simple-mcp/skill/not-simple-mcp/scripts/nsm-cli.mjs doctor
   node /ABS/PATH/TO/not-simple-mcp/skill/not-simple-mcp/scripts/nsm-cli.mjs status
   node /ABS/PATH/TO/not-simple-mcp/skill/not-simple-mcp/scripts/nsm-cli.mjs call web_search '{"query":"chrome devtools protocol","openTopN":2}' --session research
   ```

---

## 🏪 Publishing to Chrome Web Store

For Chrome Web Store Developer Dashboard uploads, use **`not-simple-mcp-cws-extension.zip`** (flat `extension/` contents with `manifest.json` directly at the ZIP root), together with:
- **[PRIVACY.md](./PRIVACY.md)** — Local-first data handling and privacy disclosures.
- **[CHROME_WEB_STORE.md](./CHROME_WEB_STORE.md)** — Single-Purpose Statement, complete permission justifications, and 2-minute reviewer test steps.

---

## Rules for a whole organisation
An administrator can lock settings of the extension with Chrome's policies for extensions (`3rdparty` → `extensions` → *extension id* → `policy`). All keys and their meaning are in [`managed-schema.json`](./extension-src/managed-schema.json). Example:

```json
{ "minimumPreset": "smart_guard", "confirmJsExecution": true, "allowFileUrls": false, "blockedDomains": ["*.bank.example", "wiki.example/hr"] }
```

- A rule can only make the settings stricter. One that would loosen them (`"confirmJsExecution": false`, `"allowFileUrls": true`) does nothing.
- A locked question also rules out Autopilot, which asks nothing.
- Settings and the popup show what is locked. `chrome://policy` shows what Chrome has read.
