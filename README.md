<p align="center"><img src="https://raw.githubusercontent.com/Gizex/gzx-mail-mcp/main/docs/assets/banner.svg" width="100%" alt="GZX Mail · Thunderbird MCP"></p>

<p align="center"><b>English</b> · <a href="docs/README-ru.md">Русский</a> · <a href="https://github.com/Gizex/gzx-mail-mcp/releases/latest">Download</a> · <a href="docs/setup.md">Setup</a> · <a href="docs/tools.md">Tools</a> · <a href="PRIVACY.md">Privacy</a></p>

# GZX Mail MCP for Thunderbird

**New to Codex on Windows?** [Try Reader beta](docs/store.md) for read-only access with bundled Node.js and automatic configuration. For sending and dedicated Owl support, follow the full-edition guide below. [Thunderbird Add-ons](https://addons.thunderbird.net/en-US/thunderbird/addon/gzx-mail-mcp-reader/)

Ask your AI assistant who still needs a reply, what you promised last week, or which emails matter for tomorrow’s meeting. GZX Mail connects an MCP client to the **mail and calendars already in Thunderbird**. It uses your existing accounts, including Exchange through [Owl](https://www.beonex.com/owl/).

[![Tests](https://github.com/Gizex/gzx-mail-mcp/actions/workflows/test.yml/badge.svg)](https://github.com/Gizex/gzx-mail-mcp/actions/workflows/test.yml)
[![Release](https://img.shields.io/github/v/release/Gizex/gzx-mail-mcp?color=16665B)](https://github.com/Gizex/gzx-mail-mcp/releases/latest)
[![MCP Registry](https://img.shields.io/badge/MCP_Registry-io.github.Gizex%2Fgzx--mail--mcp-1956B4)](https://registry.modelcontextprotocol.io/v0.1/servers?search=gzx-mail-mcp)
[![License](https://img.shields.io/badge/license-MIT-44546a)](docs/credits.md)

> **Try it** — “Review the last seven days of work mail. Separate requests I owe from replies I’m waiting for. Show the source for each item and flag anything that conflicts with tomorrow’s meetings. Don’t send anything.”

| Task | What the agent can do |
| --- | --- |
| Clear your inbox | Search folders, follow threads across Inbox and Sent, group Jira and GitLab notifications and link to originals. |
| Prepare for a meeting | Find related correspondence, flag calendar conflicts and check shared availability. Unknown Exchange availability stays unknown. |
| Write a reply | Draft text, preview Reply-To and Cc, inspect attachments and check for changes to the original before submitting. |
| Check delivery | Look for matching evidence in Sent and an accessible destination inbox. External delivery can remain unverified. |

## Install in two parts

Use **Thunderbird 162.x** and an MCP client on the same computer. The tested Exchange combination is Owl 1.6.2. Owl is optional for IMAP and CalDAV. The default client setup is read-only.

**1. Install the [Thunderbird add-on (.xpi)](https://github.com/Gizex/gzx-mail-mcp/releases/download/v0.4.2/gzx-mail-0.4.2.xpi).** Back up your profile first. In Thunderbird, open Add-ons and Themes → Extensions → gear → Install Add-on From File. Review the privileged permissions and restrict account and tool access in GZX Mail options. Keep Thunderbird running for live calls.

**2. Choose one client package from the same release.**

| Client | Package |
| --- | --- |
| Codex, Cursor, OpenCode, Claude Desktop | [Node package (.tgz)](https://github.com/Gizex/gzx-mail-mcp/releases/download/v0.4.2/gzx-mail-mcp-0.4.2.tgz) · Node.js 22.18+ and npm |
| Desktop clients with MCPB support | [Read-only bundle (.mcpb)](https://github.com/Gizex/gzx-mail-mcp/releases/download/v0.4.2/gzx-mail-mcp-0.4.2.mcpb) · [Bundle setup](docs/mcpb.md) |

For Node, put the downloaded archive in a dedicated folder and run these commands there. Replace `codex` with `cursor`, `opencode` or `claude` as needed.

```sh
npm install --ignore-scripts ./gzx-mail-mcp-0.4.2.tgz
npx --no-install gzx-mail-mcp setup --client codex --with-skill
```

Review the preview. Close the client before applying. Omit `--with-skill` from both commands if you don’t use [agent skills](skills/gzx-mail/SKILL.md).

```sh
npx --no-install gzx-mail-mcp setup --client codex --with-skill --apply
npx --no-install gzx-mail-mcp doctor --client codex
```

Reopen the client and ask it to call `listAccounts` and `listCalendars`. The tool list can load before Thunderbird starts. A successful read confirms the connection. For multiple profiles, add `--profile "/path/to/profile"` to setup and doctor. [Existing installation or upgrade?](docs/setup.md#doctor)

## How access works

```text
MCP client  ── stdio ──  GZX Mail server  ── 127.0.0.1 ──  Thunderbird add-on  ──  accounts
```

- **Local bridge.** No GZX cloud account or separate mailbox password. Thunderbird still contacts your providers. Your AI client may send retrieved data to its model provider. [Privacy and data flow](PRIVACY.md)
- **Choose permissions.** Read-only setup exposes 26 everyday tools under standard extension settings. With write and send enabled there are 31, or 81 in full mode. The add-on enforces its own restrictions. [Permissions](docs/permissions.md) · [Sending safely](docs/tools.md#evidence-and-send-previews)
- **Check the evidence.** Briefings are candidates for review. A folder load in Owl does not prove Exchange freshness. Encrypted content can be withheld. Never paste `connection.json` into a chat or issue.

## Resources

[Setup and rollback](docs/setup.md) · [Agent guide](docs/agents.md) · [Tool reference](docs/tools.md) · [Document extraction](docs/documents.md) · [Changelog](CHANGELOG.md)

[Report a bug](https://github.com/Gizex/gzx-mail-mcp/issues/new/choose) · [Security](SECURITY.md) · [Contribute](CONTRIBUTING.md) · [Credits and licenses](docs/credits.md)

Independent project based on the [Thunderbird MCP extension by Tomasz Kasperczyk](https://github.com/TKasperczyk/thunderbird-mcp/tree/v0.11.0/extension). GZX code is MIT-licensed. See the [upstream license](extension/LICENSE) and [MPL 2.0 component](docs/credits.md).
