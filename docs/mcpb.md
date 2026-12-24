# Connecting other MCP clients

Use the [Windows setup](store.md) for Codex. The optional MCPB is a read-only client for the same extension. It requires an existing local native messaging host. It cannot send, change data or process documents even when the extension allows them. Install the matching .mcpb from [Releases](https://github.com/Gizex/gzx-mail-mcp/releases) in a compatible desktop client. No connection file is needed.

## Manual setup

For a client such as Cursor, Claude Desktop or OpenCode, use the installed companion or a persistent checkout. Windows setup registers the host and also configures Codex. To avoid changing Codex, use the following commands instead in the release checkout with Node 22.18+ and npm. Linux and macOS host registration uses Mozilla user directories and requires a Thunderbird installation that can reach them. The end-to-end test platform is Windows x64.

```sh
npm ci --ignore-scripts
npm run build
node dist/native.js --register
```

Install the matching XPI, select access and check Connected. Configure an MCP stdio server named `gzx_mail` with the absolute path to the same Node executable as its command. Use the absolute path to `dist/store-server.js` as the sole argument. This direct client can use all permissions granted to the companion. The optional environment variable `GZX_MODE=everyday` shortens the tool list. It is not an access control. The optional [agent skill](../skills/gzx-mail/SKILL.md) documents safe usage.

To remove manual registration, revoke access in Thunderbird, close Thunderbird and the MCP client, run `node dist/native.js --unregister` from the same checkout and remove the client entry. Do this before moving the checkout or switching Node installations. For a Windows setup.cmd installation use rollback.cmd instead.
