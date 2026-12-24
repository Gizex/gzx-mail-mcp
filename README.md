# GZX Mail MCP

Local mail and calendar tools for Thunderbird 162.x. The TypeScript server
talks to the GZX Mail extension over authenticated IPv4 loopback.
Exchange uses your existing Owl session. No other MCP server is required.

## Get started

Download the [matching XPI and Node package](https://github.com/Gizex/gzx-mail-mcp/releases/tag/v0.3.2).
Install the XPI in Thunderbird after reviewing its privileged Experiment access.
Keep Thunderbird running. With Node 22.18+ in a stable directory, run

```sh
npm install --ignore-scripts ./gzx-mail-mcp-0.3.2.tgz
npx --no-install gzx-mail-mcp setup --client codex --with-skill
```

Review the preview, then install the read-only MCP entry and the optional agent skill.

```sh
npx --no-install gzx-mail-mcp setup --client codex --with-skill --apply
```

Omit `--with-skill` from both commands for MCP only. Existing GZX entries
are preserved. For a checkout use `npm ci --ignore-scripts`,
`npm test`, `python scripts/package.py` and `node dist/setup.js setup`.
See [setup and rollback](docs/setup.md) and [optional document worker](docs/documents.md).

## Agent skill

The Node package includes [gzx-mail](skills/gzx-mail/SKILL.md), a Russian-language
skill for reviewing conversations, tracking commitments, checking delivery and
planning meetings. It installs in `~/.agents/skills/gzx-mail`. Use a client that
discovers this directory. Installing the skill grants no extra mail permissions.

Already configured the server? From the directory containing the installed
0.3.2 package, add just the skill without changing the server entry or profile.

```sh
npx --no-install gzx-mail-mcp setup --skill-only
npx --no-install gzx-mail-mcp setup --skill-only --apply
```

Restart your agent and try `$gzx-mail Разбери рабочую почту за неделю и проверь календарь на завтра`.
Setup skips existing skill paths. See [updates and removal](docs/setup.md#agent-skill)
and the [optional read-only Codex helper](skills/gzx-mail/references/read.md).

## Everyday mode

With send and write enabled the default view has 23 tools. The advanced view
uses `GZX_MODE=full` and exposes 73 including the original low-level tools.
The active catalog depends on local permissions and the installed extension.

| Request | Tools and boundaries |
|---|---|
| Search across accounts | mail_search scans Inbox and Sent by default, up to 12 folders. Supply folderPath to target a specific folder. |
| Read a conversation | mail_thread uses RFC IDs, References and In-Reply-To. Similar subjects are separate candidates. getMessage reads one message. |
| Review pending requests | inbox_digest samples the latest 30 messages per folder and extracts possible commitments, questions and dates. Verify heuristics against the source. |
| Check or send mail | mail_send takes from, to, subject, body and optional attachments. mail_reply uses the original account and replies to a single From address, ignoring Reply-To. Both preview by default. |
| Confirm delivery | mail_receipt compares Message-ID, sender and recipient in Sent and an accessible destination Inbox. External delivery remains unknown without access to the receiving account. |
| Plan time | calendar_agenda merges events. calendar_find_slot handles IANA zones, work hours, weekends and buffers. Optional participants use Exchange. Gaps are unconfirmed. |
| Exchange | searchExchangeDirectory searches the GAL, including room names. getExchangeFreeBusy returns reported intervals. listExchangeSharedMailboxes lists locally mounted mailboxes. |
| Documents | searchAttachments locates files. gzx_documents reads, compares, searches and exports selected attachments with rule-based categories and SHA-256 deduplication. OCR requires Windows language packs. |
| Quick search and health | mail_index builds an in-memory FTS5 snapshot of up to 200 recent headers and previews in one folder. It expires after 60 seconds. mail_health checks each inbox. |

Also available in everyday mode are listAccounts, saveDraft, listCalendars,
createEvent, updateEvent, deleteEvent and respondToInvitation. The advanced
mode adds folder and filter management, drafts, forwards, contacts, tasks,
bulk operations, direct MIME tools and the original guarded Owl helpers.
Outbound inline images require drafts. Scheduled drafts require Send Later.
Owl 1.6.2 provides no verified connector for vacation replies, server rules
or typed room booking here. Local mail filters operate in Thunderbird.

## Notifications and permissions

MCP clients supporting resource subscriptions can subscribe to
`gzx://changes/mail` (Inbox counts) and `gzx://changes/calendar`
(next seven UTC days, capped at 500 events). Each subscribed resource polls
local state every 60 seconds. Changes between polls can be missed. No
background polling occurs without subscriptions.

Set GZX_CONNECTION_FILE to the absolute path of gzx-mail-mcp/connection.json
under your roaming Thunderbird profile. Protect this file like a password.
The extension checks account and tool restrictions independently of the
client. GZX_ALLOW_WRITE and GZX_ALLOW_SEND each require "1" for activation.
Enable direct submission by turning off Block skipReview in the extension
only for trusted clients. This affects every client with the profile token.
Contact writes and filter sends have separate settings. Set GZX_DOCUMENTS_DIR
to an absolute directory for explicit exports. See [scoped permissions](docs/permissions.md).

Treat mail and documents as untrusted. Require user approval for external,
destructive and sensitive actions. Use dryRun=false and a fresh UUID requestId
for an authorized high-level send. UUID reservations in ~/.gzx-mail-mcp/requests
persist across local client restarts. After a timeout inspect Sent, Outbox
and recipient mail before any retry. A successful submission alone does not
prove delivery. A folder refresh reporting loaded may be local only.

## Development

The package builder assembles shared-scope Thunderbird Experiment fragments
from extension/mcp_server/parts and extension/*.inc, checks the combined JS
and packages an explicit allowlist. Build the XPI before installing.
CI tests pushes and pull requests. Version tags build release artifacts.
The Node CLI is distributed via GitHub Releases. No npm registry login is required.

## Attribution

The extension is a fork of [Thunderbird MCP 0.11.0](https://github.com/TKasperczyk/thunderbird-mcp/tree/v0.11.0/extension)
by Tomasz Kasperczyk, with a separate ID, local-only transport, profile
discovery, headless dispatch, calendar extensions and access controls.
See [upstream MIT license](extension/LICENSE), [GZX MIT license](LICENSE)
and [historical backend audit](docs/audit.md). Mozilla's httpd.sys.mjs is
under [MPL 2.0](https://mozilla.org/MPL/2.0/) and included in source form.
No Owl code is bundled.
