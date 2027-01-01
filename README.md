# MCP Server for Thunderbird · GZX Mail

[![Thunderbird Add-ons](https://img.shields.io/badge/Thunderbird-Get%20the%20add--on-0D73CC?style=for-the-badge&logo=thunderbird&logoColor=white)](https://addons.thunderbird.net/en-US/thunderbird/addon/gzx-mail-mcp-reader/)
[![GitHub Releases](https://img.shields.io/badge/GitHub-Manual%20install-24292F?style=for-the-badge&logo=github&logoColor=white)](https://github.com/Gizex/gzx-mail-mcp/releases/latest)
[![MCP Registry](https://img.shields.io/badge/MCP-Registry-6D45C5?style=for-the-badge&logo=modelcontextprotocol&logoColor=white)](https://registry.modelcontextprotocol.io/v0.1/servers/io.github.Gizex%2Fgzx-mail-mcp/versions/latest)

[Русский](docs/README-ru.md) · [Setup guide](docs/store.md) · [Live demo](https://gizex.github.io/gzx-mail-mcp/demo.html) · [How it works (RU)](https://gizex.pro/posts/thunderbird-mcp/) · [Changelog](CHANGELOG.md)

Connect your AI assistant to Thunderbird. Ask it to find emails that need a reply, catch you up before a meeting, compare attachments or draft a response. The MCP server runs inside Thunderbird.

<p align="center">
  <a href="docs/assets/screenshots/connection-en.png"><img src="docs/assets/screenshots/connection-en.png" alt="Mailbox access and client setup" width="46%"></a>
  <a href="docs/assets/screenshots/permissions-ru.png"><img src="docs/assets/screenshots/permissions-ru.png" alt="Optional permissions in Russian dark mode" width="46%"></a>
  <br><em>GZX Mail 1.0.1 settings with demo accounts.</em>
</p>

**Try it without connecting your inbox.** [Play the browser demo](https://gizex.github.io/gzx-mail-mcp/demo.html) or [run the offline checks](docs/verification.md) with five invented messages. See why a missing Sent folder can make an answered question look open.

## What you can do

- **Stay on top of email.** See who needs a reply and who you're waiting to hear from.
- **Prepare for meetings.** Find related conversations, past decisions and open questions.
- **Work with attachments.** Search and compare PDF, Word and Excel documents, including scanned PDFs with local OCR.
- **Manage mail and calendars.** Create drafts, send messages and edit events when you enable those permissions.

## Get started

Tested on Windows with Thunderbird 153.9 ESR and 162.0. Supported Thunderbird range is 153.9–162.x.

1. Install from [Thunderbird Add-ons](https://addons.thunderbird.net/en-US/thunderbird/addon/gzx-mail-mcp-reader/) (recommended). Click **Download Now**. While Mozilla reviews the release, use the direct link and expect an unreviewed add-on warning. If the store is unavailable or you prefer manual downloads, get `GZX-Mail-MCP.xpi` from [GitHub Releases](https://github.com/Gizex/gzx-mail-mcp/releases/latest). Open the downloaded XPI through Thunderbird → **Add-ons and Themes → ⚙ → Install Add-on From File**.
2. Open GZX Mail settings, select a mailbox or calendar, allow read access and create a client key.
3. Connect your assistant using the [setup guide](docs/store.md). Guided Windows setup supports Codex, Claude Code, Cursor, VS Code, OpenCode 2 and Gemini CLI. Other local Streamable HTTP clients can connect manually. Keep Thunderbird open and the key private.

Try this request.

> Compare my Inbox and Sent over the last seven days. Who is waiting for my reply, and who am I waiting to hear from? Include links to the original messages and keep everything read-only.

<details>
<summary>See an example email briefing</summary>

<img src="docs/assets/screenshots/mail-briefing-demo.png" alt="Example briefing from synthetic emails" width="680">

</details>

## Your access, your choice

Start with one mailbox or calendar. Full-profile access includes current and future accounts, contacts and attachments. Changes and sending are separate permissions. All client keys share your chosen permissions and can be revoked individually. Thunderbird requires full system access for privileged features. Your AI client may send data to its provider. Exchange requires a licensed [Owl](https://www.beonex.com/owl/) installation.

## Help test GZX Mail

Tried a new client or Thunderbird version? [Check compatibility](docs/verification.md#check-a-desktop-client) with a disposable profile and share just the versions and results. [See current priorities](ROADMAP.md) for small contributions to mail and document tests.

[Tool reference](docs/tools.md) · [Document processing](docs/documents.md) · [Privacy](PRIVACY.md) · [Security](SECURITY.md) · [Contributing](CONTRIBUTING.md) · [Credits and licenses](docs/credits.md)

Independent project based on [Thunderbird MCP by Tomasz Kasperczyk](https://github.com/TKasperczyk/thunderbird-mcp/tree/v0.11.0/extension). MIT license.
