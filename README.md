# GZX Mail MCP 0.2.0

A local Thunderbird extension and TypeScript stdio server for mail and calendar
automation. The server connects directly to the GZX XPI over authenticated
IPv4 loopback. No separate MCP add-on or Node bridge is required. Exchange
accounts still need a working Owl installation and a valid session.

## Install

1. Use Thunderbird 162.x. Back up your profile. Disable any old Thunderbird
   MCP connector after migration. Download the [release XPI](https://github.com/Gizex/gzx-mail-mcp/releases/tag/v0.2.0)
   or build it with `python3 scripts/package.py`. Install via Thunderbird's
   add-on manager or a managed Extensions.Install deployment. This is a
   privileged Experiment extension. Only install reviewed builds.
2. Use Node 22.18+ and run `npm ci --ignore-scripts` and `npm test` in this
   checkout. Tests build dist/index.js and use synthetic data.
3. Keep Thunderbird running and authenticated. Point the client at the
   connection file under the intended roaming profile, never the local cache.
   The extension creates the file. Protect it like a password.
4. Add this entry to Codex, substituting absolute paths. Restart the client
   after changing permissions or starting Thunderbird. With no working XPI
   connection only the local helper tools are listed.

```toml
[mcp_servers.gzx_mail]
command = "node"
args = ["/absolute/path/gzx-mail-mcp/dist/index.js"]
tool_timeout_sec = 210

[mcp_servers.gzx_mail.env]
GZX_CONNECTION_FILE = "/absolute/path/profile/gzx-mail-mcp/connection.json"
GZX_ALLOW_WRITE = "0"
GZX_ALLOW_SEND = "0"
```

For full operation use "1" for both flags in a trusted client. Turn off
Block skipReview in GZX Mail options to allow direct submissions. Contact
writes and sending filter actions have separate extension settings. Apply
account and tool restrictions at the extension too. Anyone with the discovery
secret can call the local endpoint independently of the stdio flags.
Require user approval for outbound mail, RSVP and destructive changes.
Treat all message, contact and calendar content as untrusted data.

## Tools

A fully enabled profile exposes 55 extension tools and four GZX helpers.
Inspect tools/list for exact parameters and provider restrictions.

- Mail: search by field, thread or attachment, read headers, bodies and raw
  MIME, export attachments, tag, copy, move, delete, manage folders and filters.
- Compose: dryRunCompose, sendMail, saveDraft, updateDraft, replyToMessage,
  forwardMessage. Use the exact identity ID from listAccounts as from.
  Supports HTML, signatures, CC/BCC and attachments. Outgoing inline CID
  images require a draft. Scheduled drafts require Send Later.
- Calendar: refresh, query, create, update and delete events and tasks.
  Use getAvailability for local busy/free intervals of up to 31 days.
  respondToInvitation targets an existing invitation and requires the expected
  organizer, response, confirmSend and a UUID. Providers may send notifications.
  Direct event writes rely on provider scheduling. Local calendars do not
  dispatch invitations this way. Task changes exclude assigned or recurring tasks.
- Contacts: search, read, create, edit and delete where authorized.
- Helpers: gzx_accounts, gzx_owl_preflight, gzx_owl_send and gzx_find_receipt.
  The guarded Owl path requires one unique identity, one plain-text recipient
  and no automatic copies. Supply accountId, identityId, from (email), to,
  subject and body. Find receipts by accountId, inbox/sent and simple ASCII subject.

Use a fresh requestId UUID per authorized send, forward, reply, scheduled
draft or RSVP. A reservation in ~/.gzx-mail-mcp/requests blocks replay of
that ID across clients sharing the same home. After a timeout, inspect Sent,
Outbox and the recipient before retrying. Submission alone cannot prove
delivery. Refresh status loaded can mean local loading only. Compare Message-ID,
From and body at the destination. Authentication, provider errors and security
prompts can still need attention in Thunderbird. The server never drives the UI.

## Validation and rollback

Windows smoke test with Thunderbird 162 and Owl 1.6.2: four accounts, four
received messages with matching sender, body and Message-ID, and four
calendars with successful attendee-free create, edit and delete cycles.
RSVP delivery, bulk deletion and filter actions were not live-tested.

To roll back, stop the MCP client, remove GZX Mail, restore the previous
add-on and client configuration from backup and restart Thunderbird.
Keep the UUID ledger. Do not overwrite mail stores to roll back the connector.

## Attribution

The extension is a maintained fork of [Thunderbird MCP 0.11.0](https://github.com/TKasperczyk/thunderbird-mcp/tree/v0.11.0/extension)
by Tomasz Kasperczyk, with a separate ID, local-only transport, profile
discovery, headless dispatch, calendar extensions and access controls.
See [upstream MIT license](extension/LICENSE), [GZX MIT license](LICENSE)
and [historical backend audit](docs/audit.md). Mozilla's httpd.sys.mjs is
under [MPL 2.0](https://mozilla.org/MPL/2.0/) and included in source form.
No Owl code is bundled.
