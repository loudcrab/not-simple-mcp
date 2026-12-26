# 📦 Installation & Setup Guide — Not Simple MCP v3.0

This bundle includes everything needed to control your real Google Chrome browser via **MCP Stdio**, **Streamable HTTP (`/mcp`)**, **the command line**, or **local HTTP API** (**48 tools**) from any MCP-compatible AI coding assistant (Claude Code, Cursor, Windsurf, Codex, Cline, Gemini CLI, etc.).

---

## ⚡ Option 1: 1-Click Automated Setup (Windows)

1. Extract the bundle archive to a persistent directory (for example, `C:\projects\not-simple-mcp`).
2. Double-click **`install.cmd`** or run in PowerShell:
   ```powershell
   powershell -ExecutionPolicy Bypass -File .\install.ps1
   ```
   The installer installs the server's dependencies (from a source checkout it also builds `mcp-server/dist`, `extension/`, and the release archives, then runs the test suite), writes the rule to use your real Chrome where a folder `~/.gemini` exists, runs `setup` (see below) and copies the `extension/` folder path to your clipboard.
3. Open `chrome://extensions/` in Google Chrome, enable **Developer mode**, click **Load unpacked**, and paste the extension path (`Ctrl+V`).
4. Open **Details** on the **Not Simple MCP** card in `chrome://extensions/` and enable **"Allow User Scripts"** (required by Chrome Manifest V3 for persistent `.user.js` automation scripts).
5. Pair the browser: click the **Not Simple MCP** toolbar icon, copy the setup prompt and send it to your agent. Tell the agent to run `node C:\projects\not-simple-mcp\mcp-server\dist\index.js setup --pair <code>` with your folder instead of the `npx` command: agents use the program that ran `setup` last.

---

## 🛠️ Option 2: npm or a source checkout (Windows / macOS / Linux)

1. Get the program. It needs Node.js 18 or newer, building and testing a source checkout needs 22 or newer. From npm there is nothing to do: `npx -y not-simple-mcp@latest <command>` brings it. From a source checkout, build it in the repository root, and read `node mcp-server/dist/index.js` wherever this guide says `not-simple-mcp`:
   ```
   npm install
   npm --prefix mcp-server install
   npm run build
   npm test
   ```
2. Load the extension: download `not-simple-mcp-cws-extension.zip` from the [latest release](https://github.com/loudcrab/not-simple-mcp/releases/latest) and unzip it into a folder that stays (a source checkout has it in `extension/` after the build). Open `chrome://extensions/`, enable **Developer mode**, click **Load unpacked** and choose that folder. Then turn on **Allow User Scripts** as in step 4 above.
3. Copy the setup prompt from the extension and send it to your agent, or run its command yourself:
   ```
   npx -y not-simple-mcp@latest setup --pair <code from the extension>
   ```
4. Restart the agents that `setup` names. An agent reads its servers when it starts.

---

## What `setup` does

- Finds Claude Code, Codex, Cursor (`~/.cursor/mcp.json`) and Gemini (`~/.gemini/config/mcp_config.json`) and adds one server entry to each. Other servers stay. A changed file gets a `.bak` copy next to it, and a file that cannot be parsed is left as it is. An entry you made earlier under another name is updated, not doubled. It keeps its other settings, such as time limits and tools that ask first. An entry that you have switched off in Codex or Gemini stays off, and `setup` and `doctor` say so. When Codex has an entry in a form that would lose them, it is left as it is and `setup` says what to change.
- Installs the `not-simple-mcp` skill for these agents.
- With `--pair <code>`, pairs the browser. The code comes from the extension, works once and lives 15 minutes.
- Checks every part, as `doctor` does.

Running it again changes nothing that is already right. It leaves no hub running: the first agent that starts brings the hub, and when that agent ends another one takes over.

The entry points to the program that ran `setup`. After `npx` that is npm's own npx folder. If you clear it, `doctor` says so and `setup` repairs it. For a place that stays, use `npm install -g not-simple-mcp` and `not-simple-mcp setup`.

Another stdio client takes this entry. Gemini CLI is one of them: it reads `~/.gemini/settings.json`, which `setup` does not write.
```json
{
  "mcpServers": {
    "not-simple-mcp": {
      "command": "node",
      "args": ["/ABS/PATH/TO/not-simple-mcp/mcp-server/dist/index.js"],
      "env": { "NSM_PORT": "18991" }
    }
  }
}
```

---

## Command line

```
not-simple-mcp doctor [--json]
not-simple-mcp status
not-simple-mcp call web_search '{"query":"chrome devtools protocol","openTopN":2}' --session research
not-simple-mcp --hub-only [--code-mode]
```

A command uses the hub that is running. If there is none, the command is the hub until it ends, and then it waits a few seconds for the browser. For many calls without an agent, keep `not-simple-mcp --hub-only` open in a terminal.

Commands without `--session` are all one agent, `nsm-default`, and HTTP calls without `sessionId` are all `http-session`. A permission you give one of them for the session holds for the next program too, so give each program a name of its own.

## Code Mode (optional)

Code Mode is **off by default**. Without it, `tools/list` exposes all 48 tools as usual and the QuickJS WASM runtime is never loaded.

Enable it by adding `--code-mode` to the server arguments or setting `NSM_CODE_MODE=1` in the server `env`:

```json
{
  "mcpServers": {
    "not-simple-mcp": {
      "command": "node",
      "args": ["/ABS/PATH/TO/not-simple-mcp/mcp-server/dist/index.js", "--code-mode"],
      "env": { "NSM_PORT": "18991" }
    }
  }
}
```

When enabled, the server exposes three tools (`search_tools`, `run_script`, `screenshot`). Passing `--code-mode` to a stdio client affects only that client's session (shared HTTP `/mcp` stays in standard 48-tool mode unless started explicitly with `not-simple-mcp --hub-only --code-mode`). Scripts run in an isolated QuickJS WASM worker thread with capped WASM linear memory and no filesystem, network, `process`, or environment access, and every `nsm.<tool>(args)` call routes through the same hub guards, tab-group confinement, blocked-site rules, approval prompts, and Emergency Stop as ordinary tool calls.

- **When it helps:** MCP clients that eagerly send all 48 tool schemas on every turn, and multi-step chains, conditional loops, or filtering large pages inside one script.
- **When it helps less:** MCP clients that defer/lazy-load tool schemas on demand (where standard mode already sends only selected schemas).
- **Benchmark note:** Current token and cost measurements were run on Gemini only; behavior on other model families has not been measured yet.

## Streamable HTTP and the local API

`http://127.0.0.1:18991/mcp` and `POST /api/tool` answer while an agent or `not-simple-mcp --hub-only` runs. Every request needs the hub key, the first line of `~/.not-simple-mcp/hub-key`:

```
Authorization: Bearer <key>
```

An MCP client takes it as a header of its server entry. The names of the fields differ from client to client, most use these:

```json
{
  "mcpServers": {
    "not-simple-mcp": {
      "type": "http",
      "url": "http://127.0.0.1:18991/mcp",
      "headers": { "Authorization": "Bearer <key>" }
    }
  }
}
```

Up to version 2.4 `/mcp` and `/api/tool` worked without a key. **A client that you set up by hand then gets the answer 401 now**, until you add this header. The hub no longer reads `NSM_BRIDGE_TOKEN`: there is only the hub key. Deleting `~/.not-simple-mcp` makes a new key, and then these clients need the new one.

---

## Security: the key and pairing

- `~/.not-simple-mcp` holds the hub key and the keys of paired browsers. Only your user can open it, on Windows also SYSTEM and Administrators. The hub checks this when it starts.
- **Limit:** when others have access to this folder and that cannot be changed, no hub starts, and `setup`, `doctor` and the agent say why. When its access rights cannot be read or set, the hub starts and warns in its log, in `doctor` and in `setup`: other accounts may be able to read the keys then. This is so when your user folder is on a disk that keeps no access rights (FAT32, exFAT, some network folders), and when a company rule blocks `icacls.exe` or `whoami.exe` on Windows.
- When they connect, the hub and the extension prove to each other that they hold the same key. The key itself is not sent. Calls go only over a connection that was opened to the program that has just proved the key, and that proves it there again. The commands and the hub processes of several agents do the same. So a program that has the port, or had it before the hub and passes messages on, gets neither the key nor a call.
- This keeps out web pages and programs of other accounts on this computer. The sandbox of an agent can be such an account too. What another account can do is hold the port, so that nothing works until it lets go, and ask the hub for its version, its process number, whether a browser is connected and where the folder with the keys is.
- **It does not keep out a program that runs as you: it can read the key and then use your browser as an agent does.** Run only programs you trust.
- An HTTP client that you set up by hand sends the key with every request to whoever has the port. Where programs of other accounts run, use the MCP server over stdio.
- The pairing code is part of the command line, and other programs can see it there while `setup` runs, on macOS and Linux those of other accounts too. It works once.
- `file_upload` reads files from the disk only for a paired browser.
- Tools do not read or write the known places of keys and sign-in files, and do not write scripts and settings into the folders from which agents and editors start things. **These lists are a help and not a border:** they cannot name every such place, and an agent that may run commands on this computer does not need the tools for it.
- An extension of version 2.4 or older still connects on a computer that used it before, until the first pairing. After that only paired browsers connect.

To pair again, take a new code from the extension and run `setup --pair <code>`.

---

## Native messaging host (optional)

Normally the extension waits until an agent starts the hub. With the native host the extension can start it itself:

```
not-simple-mcp setup --native-host
not-simple-mcp native-host --remove
```

Then turn on **Start the hub from Chrome** in the extension's Settings → Hub. Chrome asks for the permission to talk to programs on this computer at that moment, and turning the switch off gives it back. When the host cannot be used, the extension connects as usual and the settings show the reason.

Pair the browser first: only paired extensions may start the host. It is registered for the current user, its files are in `~/.not-simple-mcp/native-host`, and `setup` never does this without the flag. It uses the `NSM_PORT` that `setup` was run with: after a change of the port run the command again. On Windows, Chrome starts such a host through `cmd.exe`, and an antivirus may question that. Do not add an exclusion for it: remove the host, everything else works without it.

---

## Update

1. Close the agents.
2. Run `npx -y not-simple-mcp@latest setup`, or `install.cmd` of the new bundle.
3. Put the new files of the extension into the folder it was loaded from, in place of the old ones, and press the reload arrow on its card in `chrome://extensions/`. Loaded from another folder it is a second extension with empty settings.
4. If the extension asks for pairing, send its prompt to your agent.
5. Start the agents again.
6. From version 2.4 or older: a client that you connected to `/mcp` or `/api/tool` by hand now needs the hub key, see [Streamable HTTP and the local API](#streamable-http-and-the-local-api). `setup` changes such entries only for the agents it finds.

If an agent says that the port is held by an older version, some process of it still runs. The message names the process and the command that ends it.

## Remove

1. `not-simple-mcp native-host --remove`, if you registered it.
2. Take the `not-simple-mcp` entry out of each agent: `claude mcp remove --scope user not-simple-mcp`, `codex mcp remove not-simple-mcp`, and by hand in the files of Cursor and Gemini.
3. Delete the skill folders `not-simple-mcp` in `~/.claude/skills`, `~/.agents/skills` and `~/.gemini/config/skills`, the rule `~/.gemini/config/rules/real-chrome-browser.md` that `install.cmd` wrote, and the folder `~/.not-simple-mcp` with the keys.
4. Remove the extension in `chrome://extensions/`.

---

## 🏪 Publishing to Chrome Web Store

For Chrome Web Store Developer Dashboard uploads, use **`not-simple-mcp-cws-extension.zip`** (flat `extension/` contents with `manifest.json` directly at the ZIP root), together with:
- **[PRIVACY.md](./PRIVACY.md)** — Local-first data handling and privacy disclosures.
- **[CHROME_WEB_STORE.md](./CHROME_WEB_STORE.md)** — Single-Purpose Statement, complete permission justifications, and 2-minute reviewer test steps.

---

## Rules for a whole organisation
An administrator can lock settings of the extension with Chrome's policies for extensions (`3rdparty` → `extensions` → *extension id* → `policy`). All keys and their meaning are in [`managed-schema.json`](https://github.com/loudcrab/not-simple-mcp/blob/main/extension-src/managed-schema.json). Example:

```json
{ "minimumPreset": "smart_guard", "confirmJsExecution": true, "allowFileUrls": false, "blockedDomains": ["*.bank.example", "wiki.example/hr"] }
```

- A rule can only make the settings stricter. One that would loosen them (`"confirmJsExecution": false`, `"allowFileUrls": true`) does nothing.
- A locked question also rules out Autopilot, which asks only before an agent takes or closes a tab of the person.
- Settings and the popup show what is locked. `chrome://policy` shows what Chrome has read.
