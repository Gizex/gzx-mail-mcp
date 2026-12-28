# MCP Server for Thunderbird · GZX Mail

[Русский](docs/README-ru.md) · [Offline demo](docs/demo.html) · [Connect a client](docs/store.md) · [Tool reference](docs/tools.md) · [Privacy](PRIVACY.md) · [Changelog](CHANGELOG.md)

**“Who is waiting for my reply, and who am I still waiting to hear from?”**

GZX Mail connects your AI assistant to the mailboxes and calendars you choose in Thunderbird. Ask it to compare your inbox with sent messages, pull together decisions before a meeting or draft a reply. The MCP server runs inside Thunderbird.

![Example briefing with synthetic messages showing one reply owed, one pending answer and a meeting](docs/assets/demo.svg)

**[Download GZX-Mail-MCP.xpi for Windows](https://github.com/Gizex/gzx-mail-mcp/releases/download/v1.0.1/GZX-Mail-MCP.xpi) · v1.0.1 · Thunderbird desktop 153.9–162.x**

[Installation and updates](docs/store.md) · [Thunderbird Add-ons](https://addons.thunderbird.net/en-US/thunderbird/addon/gzx-mail-mcp-reader/)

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
