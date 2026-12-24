<p align="center"><img src="https://raw.githubusercontent.com/Gizex/gzx-mail-mcp/main/docs/assets/banner.svg" width="100%" alt="GZX Mail · Thunderbird MCP"></p>

<p align="center"><b>English</b> · <a href="docs/README-ru.md">Русский</a> · <a href="https://github.com/Gizex/gzx-mail-mcp/releases/latest">Download</a> · <a href="docs/store.md">Setup</a> · <a href="docs/tools.md">Tools</a> · <a href="PRIVACY.md">Privacy</a></p>

# GZX Mail MCP for Thunderbird

[**Thunderbird extension 0.6.0**](https://github.com/Gizex/gzx-mail-mcp/releases/download/v0.6.0/GZX-Mail-MCP.xpi) · [**Windows x64 setup**](https://github.com/Gizex/gzx-mail-mcp/releases/download/v0.6.0/GZX-Mail-Setup-Windows.zip) · [Thunderbird Add-ons](https://addons.thunderbird.net/en-US/thunderbird/addon/gzx-mail-mcp-reader/)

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

## Set up Codex on Windows

1. In Thunderbird 162.x open Add-ons and Themes → gear → Install Add-on From File. Choose the XPI above. Check the version while store review is pending. [Upgrading from Reader or 0.4.2?](docs/store.md#migration-and-rollback)
2. Close Thunderbird and Codex. Extract the Windows ZIP and double-click **setup.cmd**. Node.js is included.
3. Open GZX Mail settings in Thunderbird. Choose selected accounts and calendars for reading, or the entire profile for mail, contacts, meetings and tasks. Enable **sending** for Owl mail and **changes** for drafts and edits. Restart Codex.

Programs running as your OS user can use granted permissions without another prompt. Your client may send data to a cloud model. Exchange requires your own licensed Owl installation. Document processing is optional. [Setup and rollback](docs/store.md) · [Other clients](docs/mcpb.md)

## Resources

[Setup and rollback](docs/store.md) · [Agent guide](docs/agents.md) · [Tool reference](docs/tools.md) · [Document extraction](docs/documents.md) · [Changelog](CHANGELOG.md)

[Report a bug](https://github.com/Gizex/gzx-mail-mcp/issues/new/choose) · [Security](SECURITY.md) · [Contribute](CONTRIBUTING.md) · [Credits and licenses](docs/credits.md)

Independent project based on the [Thunderbird MCP extension by Tomasz Kasperczyk](https://github.com/TKasperczyk/thunderbird-mcp/tree/v0.11.0/extension). GZX code is MIT-licensed. See the [upstream license](extension/LICENSE) and [MPL 2.0 component](docs/credits.md).
