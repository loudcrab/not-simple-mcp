# not-simple-mcp

Local Model Context Protocol (MCP) server (**Stdio + Streamable HTTP `/mcp`**, **48 tools**) and paired loopback WebSocket hub for the **Not Simple MCP** Chrome Manifest V3 extension.

Requires **Node.js 18** or newer.

## Quick start

1. Install the Chrome extension from `not-simple-mcp-cws-extension.zip` on the [latest GitHub release](https://github.com/loudcrab/not-simple-mcp/releases/latest) (load unpacked in `chrome://extensions/` with Developer mode on, and enable **Allow User Scripts** in Details if you use `.user.js` scripts).
2. Click the extension toolbar icon to get a one-time pairing code (valid for 15 minutes), then run:
   ```sh
   npx -y not-simple-mcp@latest setup --pair <code>
   ```
   `setup` registers the MCP server and skill for supported local clients it finds, pairs the browser with this machine, and runs a health check.
3. Restart your MCP client and call `tabs_context_mcp`.

## Commands

```sh
npx -y not-simple-mcp@latest setup [--pair <code>] [--native-host]
npx -y not-simple-mcp@latest doctor [--json]
npx -y not-simple-mcp@latest status
npx -y not-simple-mcp@latest call <toolName> '<jsonArgs>' [--session <id>]
npx -y not-simple-mcp@latest --hub-only [--code-mode]
```

## Code Mode (optional)

Pass `--code-mode` or set `NSM_CODE_MODE=1` to expose three tools (`search_tools`, `run_script`, `screenshot`) backed by a QuickJS WASM sandbox instead of the default 48 tools. Off by default (WASM is not loaded unless `run_script` is called). Most useful for MCP clients that eagerly load all 48 tool schemas into every prompt; lazy-loading clients see smaller gains. Current benchmarks were run on Gemini only.

## Upgrading from 2.4

Manual HTTP clients connected to `http://127.0.0.1:18991/mcp` or `POST /api/tool` now require the hub key from the first line of `~/.not-simple-mcp/hub-key`:

```
Authorization: Bearer <hub-key>
```

`NSM_BRIDGE_TOKEN` is no longer read.

## Documentation

- [Repository & Overview](https://github.com/loudcrab/not-simple-mcp#readme)
- [Installation & Multi-Client Setup](https://github.com/loudcrab/not-simple-mcp/blob/main/INSTALL.md)
- [48-Tool Reference](https://github.com/loudcrab/not-simple-mcp/blob/main/AGENT_PROMPT.md)
- [Privacy Policy](https://github.com/loudcrab/not-simple-mcp/blob/main/PRIVACY.md)
