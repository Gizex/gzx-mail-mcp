# GZX Mail MCP

Local mail and calendar tools for Thunderbird 162.x. The TypeScript server
talks to the GZX Mail extension over authenticated IPv4 loopback.
Exchange uses your existing Owl session. No other MCP server is required.

## Get started

Download the [matching XPI and Node package](https://github.com/Gizex/gzx-mail-mcp/releases/tag/v0.4.1).
Install the XPI in Thunderbird after reviewing its privileged Experiment access.
Keep Thunderbird running. With Node 22.18+ in a stable directory, run

```sh
npm install --ignore-scripts ./gzx-mail-mcp-0.4.1.tgz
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
0.4.1 package, add just the skill without changing the server entry or profile.

```sh
npx --no-install gzx-mail-mcp setup --skill-only
npx --no-install gzx-mail-mcp setup --skill-only --apply
```

Restart your agent and try `$gzx-mail Разбери рабочую почту за неделю и проверь календарь на завтра`.
Setup skips existing skill paths. See [updates and removal](docs/setup.md#agent-skill)
and the [optional read-only Codex helper](skills/gzx-mail/references/read.md).

## Diagnostics and updates

Run `npx --no-install gzx-mail-mcp doctor --client codex` with Thunderbird running.
Test a real call to `listAccounts`. Starting with 0.4.1 the everyday catalog
can appear before Thunderbird starts. When the extension cannot answer discovery
within 1.5 seconds, the server uses bundled schemas filtered by local permissions.
With both flags enabled this gives 31 tools regardless of startup order.
Calls still require the live extension and its current permissions. Disabled
tools may appear in a cached list but cannot be used. No operation is queued
or replayed. Start Thunderbird, wait for GZX Mail and retry a read in the same
session. Full mode needs live discovery for its additional low-level tools.
Use a dedicated installation directory so a development build cannot replace your live server.
Refresh the agent's MCP catalog or start a new session after changing its config.

For installations starting at 0.4.0, preview a paired update with
`npx --no-install gzx-mail-mcp update --with-skill`. See
[installation, backup and rollback](docs/setup.md) and [release notes](CHANGELOG.md).
For older versions install the new package and matching XPI together, then
point the existing client entry to the new dist/index.js. Keep the old pair
available for rollback.

## Everyday mode

With send and write enabled the default view has 31 tools. The advanced view
uses `GZX_MODE=full` and exposes 81 including the original low-level tools.
The active catalog depends on local permissions and the installed extension.

| Request | Tools and boundaries |
|---|---|
| Search across accounts | mail_search scans Inbox and Sent by default, up to 100 folders. Use folderPath to target one. Pass nextCursor as cursor with identical filters for the next page (up to 200 messages). |
| Read a conversation | mail_thread uses RFC IDs, References and In-Reply-To. Similar subjects are separate candidates. Use offset=0 and nextOffset for ordered pages of up to 50. Set scanWindow to look for changed subjects. getMessage reads one message. A mid: link requires a registered handler. |
| Review pending requests | inbox_digest samples the latest 30 messages per folder and extracts possible commitments, questions and dates. Verify heuristics against the source. |
| Review a time range | mail_briefing groups notifications and highlights requests, deadlines and promises. Pass calendar to include a separate agenda window. Use mail_unanswered, mail_waiting, mail_commitments or mail_followups for individual views. |
| Check or send mail | mail_send, mail_reply and mail_forward preview by default. Optional isHtml supports basic markup. includeSignature uses the configured signature when available. |
| Confirm delivery | mail_receipt compares Message-ID, sender and recipient in Sent and an accessible destination Inbox. External delivery remains unknown without access to the receiving account. |
| Plan time | calendar_agenda highlights conflicts and possible absences. calendar_find_slot handles IANA zones, work hours, weekends and buffers. Optional participants use Exchange. Use absences to block leave and requireConfirmedFree to exclude gaps. |
| Prepare and compare | calendar_prepare finds earlier mail by subject. calendar_changes compares a fixed window with a previous snapshotId passed as since. Only eight snapshots are retained in the same running process. A missing event may simply be hidden. |
| Exchange | searchExchangeDirectory searches the GAL, including room names. getExchangeFreeBusy returns reported intervals. listExchangeSharedMailboxes lists locally mounted mailboxes. |
| Documents | searchAttachments locates files. gzx_documents reads, compares, searches and exports selected attachments with rule-based categories and SHA-256 deduplication. OCR requires Windows language packs. |
| Quick search and health | mail_index builds an in-memory FTS5 snapshot of up to 200 recent headers and previews in one folder. It expires after 60 seconds and rechecks its input before reuse. mail_health checks inboxes or a specific folderPath and accountId. Owl folder loads do not prove server freshness. |

Also available in everyday mode are listAccounts, saveDraft, listCalendars,
createEvent, updateEvent, deleteEvent and respondToInvitation. The advanced
mode adds folder and filter management, drafts, forwards, contacts, tasks,
bulk operations, direct MIME tools and the original guarded Owl helpers.
Outbound inline images require drafts. Scheduled drafts require Send Later.
Owl 1.6.2 provides no verified connector for vacation replies, server rules
or typed room booking here. Local mail filters operate in Thunderbird.

## Evidence and send previews

For reviews, pass one accountId and ISO startDate and endDate with offsets.
The review scans up to 500 messages per Inbox or Sent folder and uses the
first 16,000 characters for signals. Follow nextOffset and inspect partial,
warnings and counts. Narrow date ranges to recover truncated input. Review
the original thread before deciding who owes a reply. Grouped Jira and GitLab
notices do not establish the current status of an issue.

For replies and forwards, inspect the quoted source and reuse the preview's
confirmedOriginalSha256. A changed original requires a new preview.
For replyAll or a redirected Reply-To, also confirm the exact To and Cc list
via confirmedRecipients. Only a single Reply-To mailbox is supported.
For forwarding, inspect originalAttachments and confirm their names in order
via confirmedAttachments. Delivery checks address the primary recipient only.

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
package.json is the version source. The packager stamps the manifest template
and generates buildinfo.json. Install the built XPI only. CI tests pushes and
pull requests, including skill references against the catalog. A weekly
workflow compares the stable Thunderbird release with the declared range.
It does not install updates or prove runtime compatibility. Version tags build release artifacts.
The Node CLI is distributed via GitHub Releases. No npm registry login is required.

## Attribution

The extension is a fork of [Thunderbird MCP 0.11.0](https://github.com/TKasperczyk/thunderbird-mcp/tree/v0.11.0/extension)
by Tomasz Kasperczyk, with a separate ID, local-only transport, profile
discovery, headless dispatch, calendar extensions and access controls.
See [upstream MIT license](extension/LICENSE), [GZX MIT license](LICENSE)
and [historical backend audit](docs/audit.md). Mozilla's httpd.sys.mjs is
under [MPL 2.0](https://mozilla.org/MPL/2.0/) and included in source form.
No Owl code is bundled.
