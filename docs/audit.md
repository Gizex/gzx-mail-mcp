# Backend selection for v0.1

Scope: static review of release XPIs (manifest, LICENSE, mcp_server/api.js),
Node bridges and local discovery. This is not a full security audit.

| | [Commonpost 0.30.0](https://github.com/commonpost/thunderbird-mcp/releases/tag/v0.30.0) | [Thunderbird MCP 0.11.0](https://github.com/TKasperczyk/thunderbird-mcp/releases/tag/v0.11.0) |
|---|---|---|
| XPI SHA256 | 8683f40d9eec2a73fd9f8ed7188f2163018e3a56d2881d7ddc248b53186268fd | 5a0d3798bd811096dbba959beaae18f738d916c5a4a5c73e36fa754c9a13629a |
| License | MIT, Tomasz Kasperczyk and Commonpost contributors | MIT, Tomasz Kasperczyk |
| Manifest range | 140–200.* | 128–200.* |
| Observed tools | 43 | 53 |
| Direct new mail | sendMessageDirectly → nsIMsgSend.createAndSendMessage (18127, 11560) | sendThroughCompose → nsIMsgCompose.sendMsg (14031, 6644) |

Both require privileged Thunderbird Experiment access and use a local
bearer-authenticated endpoint. Protect the discovery file as a credential.
The extension's independent permissions and updates remain a trust boundary.
Both default to blocking skipReview. Enabling it affects other connected clients too.

Commonpost's direct path skips the compose observer used by Owl to replace
the outgoing transport. A local test showed that even the correct identity
in Sent can coexist with a rewritten From at the recipient. Avoid this path.
The second backend uses windowless compose with an explicit account key
for new mail, replies and forwards. Its dryRunCompose resolves identity
and recipient counts without dispatch. Its send callback does not prove receipt.

Decision: use the latter release as a separately installed dependency.
No extension, Owl code or bridge is redistributed. The public server narrows
the interface to avoid generic tool forwarding. Preflight cannot establish
that Owl will intercept a future compose operation. A profile change between
calls or a disabled provider can change routing. Verify at the receiving mailbox.
Re-audit on backend changes.
