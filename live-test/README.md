# Local Live Browser Test

Standalone local fixture server and manual verification scenario for exercising Not Simple MCP against a real Chrome browser.

This folder is excluded from `npm test` and from the release archives (`not-simple-mcp-cws-extension.zip` and `not-simple-mcp-bundle.zip`).

## Start the Server

```sh
node live-test/server.mjs
```

- Listens on `127.0.0.1` only (never exposed on other network interfaces).
- Uses ports `19401` and `19402` by default; override with `PORT1` and `PORT2`.
- Serves only its built-in test pages and synthetic API endpoints in memory (no filesystem serving). Static upload files for `file_upload` live in `live-test/fixtures/`.

## Follow the Scenario

1. Start the server (`node live-test/server.mjs`) and wait for both `TEST_SERVER_1_READY` and `TEST_SERVER_2_READY` lines.
2. Create an empty temporary directory `<tmp>` for screenshots, PDFs, GIFs, and WebM recordings.
3. Work through the numbered steps in [`SCENARIO.md`](./SCENARIO.md) inside an isolated ephemeral session window (`isolatedWindow: true`, `lifecycle: "ephemeral"`).
4. Finish with the cleanup step: close the session group (`tabs_manage_mcp` `close_group`), stop `server.mjs`, and remove `<tmp>`.

## Add a New Case

1. Add a route to `makeHandler` in [`server.mjs`](./server.mjs) using made-up local data only. If the case needs an uploaded file, place a small synthetic file in `live-test/fixtures/`.
2. Append the next numbered step to [`SCENARIO.md`](./SCENARIO.md) with the exact tool calls and expected outcomes.
3. Keep all fixtures self-contained and free of personal paths, real credentials, or external network dependencies.
