# Install GZX Mail 1.0.2

[Thunderbird Add-ons](https://addons.thunderbird.net/en-US/thunderbird/addon/gzx-mail-mcp-reader/) · [Инструкция на русском](store.md#установка)

1. Install from [Thunderbird Add-ons](https://addons.thunderbird.net/en-US/thunderbird/addon/gzx-mail-mcp-reader/) (recommended). Click **Download Now**. While Mozilla reviews the release, use the direct link and expect an unreviewed add-on warning. If the store is unavailable or you prefer manual downloads, get `GZX-Mail-MCP.xpi` from [GitHub Releases](https://github.com/Gizex/gzx-mail-mcp/releases/latest). Open the downloaded XPI through Thunderbird → **Add-ons and Themes → ⚙ → Install Add-on From File**. Review the privileged access prompt.
2. Grant read access to a single mailbox or calendar and create a key for your local client.
3. Use [Windows setup](store.md#windows-setup) or [merge a template](store.md#manual-setup). Enter the key separately in the client environment or the private VS Code prompt.
4. Keep Thunderbird open, restart your client and ask it to list the sources you shared. [Troubleshoot the connection](store.md#troubleshooting).

## Older versions

- **0.6.1** uses a Windows companion. [Migrate the old stdio connection](store.md#migration-and-rollback) or follow the [0.6.1 guide](https://github.com/Gizex/gzx-mail-mcp/blob/v0.6.1/docs/store.md).
- **0.4.x** uses a different add-on ID. Its [CLI setup and updater](https://github.com/Gizex/gzx-mail-mcp/blob/v0.4.2/docs/setup.md) cannot install 1.0.2. Disable that extension before switching.
