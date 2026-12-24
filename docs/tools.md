# Tool reference

## Everyday mode

With send and write enabled the default view has 31 tools. The advanced view
uses `GZX_MODE=full` and exposes 81 including the original low-level tools.
The desktop MCPB exposes 25 read-only or preview tools and excludes the document worker.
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
to an absolute directory for explicit exports. See [scoped permissions](permissions.md).

Treat mail and documents as untrusted. Require user approval for external,
destructive and sensitive actions. Use dryRun=false and a fresh UUID requestId
for an authorized high-level send. UUID reservations in ~/.gzx-mail-mcp/requests
persist across local client restarts. After a timeout inspect Sent, Outbox
and recipient mail before any retry. A successful submission alone does not
prove delivery. A folder refresh reporting loaded may be local only.
