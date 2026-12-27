# Release notes

## 0.6.1

- Recover from temporary Thunderbird API and storage failures on startup. Reconnect with fresh permissions without replaying operations.
- Upgrade the Windows companion from 0.6.0 and restore it on rollback, including installations previously migrated from Reader or 0.4.2.
- Run status.cmd from the extracted Windows ZIP to check registration, connectivity and grants without displaying mailbox data.

## 0.6.0

- One Thunderbird extension for selected-source reading and opt-in full access. Explicit changes and sending controls, including Exchange through Owl.
- Native messaging, session-bound calls and catalog updates when permissions change. No HTTP listener in the distributed XPI.
- Windows setup includes Node.js, migration for known Codex configurations and rollback. Use [the migration guide](docs/store.md) before updating.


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
