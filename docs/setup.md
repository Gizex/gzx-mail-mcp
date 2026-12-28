# Install GZX Mail 1.0.1

[Download GZX-Mail-MCP.xpi](https://github.com/Gizex/gzx-mail-mcp/releases/download/v1.0.1/GZX-Mail-MCP.xpi) · [Инструкция на русском](store.md#установка)

1. In Thunderbird desktop 153.9–162.x open **Add-ons and Themes → ⚙ → Install Add-on From File**. Choose the GitHub XPI and review the privileged access prompt.
2. Grant read access to a single mailbox or calendar and create a key for your local client.
3. Use [Windows setup](store.md#windows-setup) or [merge a template](store.md#manual-setup). Enter the key separately in the client environment or the private VS Code prompt.
4. Keep Thunderbird open, restart your client and ask it to list the sources you shared. [Troubleshoot the connection](store.md#troubleshooting).

## Older versions

- **0.6.1** uses a Windows companion. [Migrate the old stdio connection](store.md#migration-and-rollback) or follow the [0.6.1 guide](https://github.com/Gizex/gzx-mail-mcp/blob/v0.6.1/docs/store.md).
- **0.4.x** uses a different add-on ID. Its [CLI setup and updater](https://github.com/Gizex/gzx-mail-mcp/blob/v0.4.2/docs/setup.md) cannot install 1.0.1. Disable that extension before switching.
