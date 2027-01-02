# Release notes

## 1.0.2

- Fix prefix searches in `mail_index` when a pasted word uses combining marks. For example, both Unicode forms of “Отчёт” now return the same matches.
- Keep all-day events on the requested calendar date when creating them across time zones. Timed events are unchanged.
- Report an incomplete calendar when recurring events cannot be loaded. This prevents a failed lookup from making meetings appear to have disappeared.
- Install over 1.0.0 or 1.0.1 in the same Thunderbird profile. No changes to client configuration or permissions are required.

## 1.0.1

- Restore offline OCR for PDF scans encoded with CCITT, JBIG2 or JPEG 2000. The extension now includes both JavaScript image decoders from the pinned PDF.js package and their licenses.
- Install over 1.0.0 in the same Thunderbird profile to keep your existing permissions, client keys and connection settings.

## [1.0.0](https://github.com/Gizex/gzx-mail-mcp/releases/tag/v1.0.0)

[Download the XPI](https://github.com/Gizex/gzx-mail-mcp/releases/download/v1.0.0/GZX-Mail-MCP.xpi) · [Upgrade from 0.6.1](docs/store.md#migration-and-rollback)

- Target Thunderbird desktop 153.9 through 162.x, including 153.9 ESR. Check the [compatibility notes](docs/store.md#compatibility) before upgrading.
- Install one Thunderbird extension with a local Streamable HTTP endpoint. Replace the old stdio client configuration using the [migration guide](docs/store.md#migration-and-rollback).
- Add optional Windows setup for Codex, Claude Code, Cursor, VS Code, OpenCode 2 and Gemini CLI. After confirmation, setup adds a server to the default user file and backs up existing settings. It leaves existing `gzx_mail` entries untouched. Supply the key separately through an environment variable or the VS Code password prompt.
- Issue separate revocable bearer keys for local clients. Review shared profile permissions and approximate key activity in English or Russian.
- Run mail workflows and document processing in Thunderbird. The local document engine changes OCR, Office extraction and export paths. See the [document guide](docs/documents.md).
- Confirm the first successful tool call in settings and review permission increases before applying them to existing keys.
- Stop pending write steps on cancellation or expiry. Operations already passed to Thunderbird can still finish.
- Require a unique request ID for manual filter runs and calendar actions that can notify attendees. Check the [tool guide](docs/tools.md) before updating existing workflows.
- Preserve request reservations from previous installs. The earlier Windows companion and MCPB remain separate legacy integrations.

## 0.6.1

- Recover from temporary Thunderbird API and storage failures on startup. Reconnect with fresh permissions without replaying operations.
- Upgrade the Windows companion from 0.6.0 and restore it on rollback, including installations previously migrated from Reader or 0.4.2.
- Run status.cmd from the extracted Windows ZIP to check registration, connectivity and grants without displaying mailbox data.

## 0.6.0

- One Thunderbird extension for selected-source reading and opt-in full access. Explicit changes and sending controls, including Exchange through Owl.
- Native messaging, session-bound calls and catalog updates when permissions change. No HTTP listener in the distributed XPI.
- Windows setup includes Node.js, migration for known Codex configurations and rollback. Use [the 0.6.1 migration guide](https://github.com/Gizex/gzx-mail-mcp/blob/v0.6.1/docs/store.md) before updating.


## 0.4.2

- Exclude mail between visible own identities from follow-up candidates, including cross-account mail. Mixed external recipients still count.
- Separate normal paging (hasMore), incomplete coverage (partial) and synchronization evidence (providerConfirmed).
- Added a read-only desktop MCP bundle, registry metadata, a reproducible Thunderbird source archive and new add-on icons.
- Added English and Russian guides, privacy and security information and updated agent instructions.

## 0.4.1

- Fixed incomplete everyday tool discovery when Codex starts before Thunderbird. Bundled schemas cover startup, while live extension checks still govern each call.
- Updated the skill with a connection check and added tests for late startup and disabled tools.

## 0.4.0

- Added account-scoped reviews for replies, follow-ups, commitments and daily briefings. Search now supports resumable pages and thread windows.
- Added calendar conflict and absence indicators, meeting preparation, multi-person availability checks and session-local schedule comparisons.
- Added reply-all and Reply-To previews, original attachment confirmation for forwarding, simple HTML and optional signatures. Inspect previews before submitting.
- Revalidate the short-lived search index, expose folder freshness and include Thunderbird message links where available.
- Added doctor, paired updates and rollback for installed packages. The CLI and XPI now derive their version from package.json.
- Updated the bundled skill and added compatibility checks. A matching 0.4.0 XPI is required. Earlier CLIs need a manual paired upgrade.

## 0.3.2

- Added optional installation of the gzx-mail agent skill.

## 0.3.1

- Fixed reading verified offline Owl messages without relaxing encrypted-message protections.

## 0.3.0

- Added everyday tools, delivery checks and client setup.
