# MCP Server for Thunderbird · GZX Mail

[Русский](docs/README-ru.md) · [Offline demo](docs/demo.html) · [Connect a client](docs/store.md) · [Tool reference](docs/tools.md) · [Privacy](PRIVACY.md) · [Changelog](CHANGELOG.md)

Ask your AI assistant to **find unanswered mail, prepare for a meeting or draft a reply** using the accounts and calendars you already have in Thunderbird. GZX Mail runs the Model Context Protocol server inside Thunderbird. You install one extension and give a local client its own access key.

![Example briefing with synthetic messages showing one reply owed, one pending answer and a meeting](docs/assets/demo.svg)

**[Download GZX-Mail-MCP.xpi for Windows](https://github.com/Gizex/gzx-mail-mcp/releases/download/v1.0.0/GZX-Mail-MCP.xpi) · v1.0.0 · Thunderbird desktop 153.9–162.x**

[Moving from 0.6.1?](docs/store.md#migration-and-rollback) Replace the old stdio connection. The Thunderbird Add-ons listing may still offer 0.6.1, which needs the Windows companion. The GitHub XPI runs on its own.

## Try it with one mailbox

1. In Thunderbird open **Add-ons and Themes → ⚙ → Install Add-on From File** and select the downloaded XPI. Keep Thunderbird running.
2. Open the extension settings, share one mailbox for reading and save. Create a key for your client.
3. On Windows, [add the server](docs/store.md#windows-setup) for Codex, Claude Code, Cursor, VS Code, OpenCode 2 or Gemini CLI. Review the file path and confirm. Supply the key separately through the client environment or the VS Code password prompt. [Manual setup](docs/store.md#manual-setup) is also available.
4. Reopen the client and ask it to list shared mailboxes. Check the result against your selection before trying a briefing. Never paste the key into chat.

> List the accounts I shared. Review the last seven days of Inbox and Sent. Separate emails I owe from replies I’m waiting for. Show dates and sources. Flag any gaps in synchronization. Keep everything read-only.

| If you need… | Try asking… |
| --- | --- |
| A meeting brief | “Which emails mention tomorrow's design review? Show decisions and open questions.” |
| A draft | “Find the latest reply from Alex. Draft a short response here and leave my mailbox unchanged.” |
| Evidence | “Find the original message and the reply in Sent. Can we verify delivery?” |

Start with selected mailboxes and calendars. Full profile includes future accounts and allows broader access to contacts, attachments and tasks. Changes and sending require separate permissions. All valid keys share the same grants. Your AI client may send results to a cloud service. Exchange integration requires an existing licensed [Owl](https://www.beonex.com/owl/) setup.

[Compatibility](docs/store.md#compatibility) · [Usage guide](docs/agents.md) · [Documents](docs/documents.md) · [Security](SECURITY.md) · [Contributing](CONTRIBUTING.md) · [Credits and licenses](docs/credits.md)

Independent project based on [Thunderbird MCP by Tomasz Kasperczyk](https://github.com/TKasperczyk/thunderbird-mcp/tree/v0.11.0/extension).
