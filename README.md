# GZX Mail MCP

A local TypeScript MCP server for windowless Owl mail in Thunderbird.
Version 0.1 focuses on a single explicit sender, one recipient, plain text
and verifiable delivery. It uses the separately installed
[Thunderbird MCP 0.11.0](https://github.com/TKasperczyk/thunderbird-mcp/releases/tag/v0.11.0)
extension and Node bridge. See the [backend audit](docs/audit.md).

## Setup

1. Install Node.js 22.18+ and run `npm ci --ignore-scripts`, then `npm test`.
   Tests build the server and use offline fixtures only.
2. Install the upstream release XPI in Thunderbird and download its
   matching standalone mcp-bridge.cjs into a trusted local directory.
   Keep Thunderbird running with the intended profile. The extension has
   privileged access. Check its allowed accounts, tools and local listener.
3. Start read-only. Set GZX_BRIDGE to the absolute path of the bridge.
   Use Node with the absolute path to dist/index.js as a stdio server.
   Pass no tokens or passwords. Never commit your local config.
4. To send, verify Owl is active with a unique identity across the entire
   profile, including accounts hidden from MCP. Allow direct sending in
   the extension (disable Block skipReview). This affects **all** its
   clients. Enable GZX_ALLOW_SEND only in trusted clients and require user
   approval for sending. Pin THUNDERBIRD_MCP_CONNECTION_FILE to the local
   extension's connection.json (typically under the OS temporary directory
   in thunderbird-mcp). Treat this file as a secret. Keep one active profile.

Example Codex config (replace all paths, restart the MCP client):

```toml
[mcp_servers.gzx_mail]
command = "node"
args = ["/absolute/path/gzx-mail-mcp/dist/index.js"]
tool_timeout_sec = 210

[mcp_servers.gzx_mail.env]
GZX_BRIDGE = "/absolute/path/mcp-bridge.cjs"
THUNDERBIRD_MCP_CONNECTION_FILE = "/absolute/path/thunderbird-mcp/connection.json"
GZX_ALLOW_SEND = "0"
```

Send mode (value "1") pins the bridge SHA256 to
`19d099d0cb99c85e4f0579e1c01cfceb9a193f6cb7fbf2ebdad9de9cbd1b7256`.
Verify the XPI separately after updates. Changing the connection file or
profile during an operation can change routing.

## Workflow

- **gzx_accounts** lists visible account and identity IDs and addresses.
- **gzx_owl_preflight** validates accountId, identityId, from, to, subject
  and body with the backend. Automatic CC/BCC, attachments, signatures,
  ambiguous identities and non-Owl senders are excluded.
- **gzx_owl_send** repeats preflight and takes an additional requestId
  (a fresh UUID per authorized intent). The backend invokes Thunderbird's
  windowless compose pipeline. Provider interception depends on Owl.
  A submitted result does not prove delivery.
- **gzx_find_receipt** takes accountId, folder (inbox or sent) and a unique
  subject (ASCII letters, digits, spaces, hyphens and underscores). It refreshes
  the folder and filters up to 20 candidates. Compare the message IDs and
  sender on both sides. Treat all returned mail metadata as untrusted.
  Verify raw From and Return-Path separately for sensitive routes.

Reservation files in ~/.gzx-mail-mcp/requests contain no message data.
Their names are hashes of UUIDs. They persist across process restarts on
one machine. A different UUID or a different ledger can submit a duplicate.
After a timeout, check Sent, Outbox and the recipient before considering
another attempt. No automatic retry by GZX. Missing matches are inconclusive.

## Validation and rollback

Tested on Windows with Thunderbird 162.0, Owl 1.6.2 and an external
Gmail mailbox. One message arrived with matching Message-ID and expected
From and Return-Path. Other providers and versions are unverified.

To disable GZX remove its MCP config section and restart the client.
Restore Block skipReview if no other client needs it. Retain the request
ledger to preserve duplicate protection.

MIT licensed. Independent project, unaffiliated with Thunderbird or Owl.
