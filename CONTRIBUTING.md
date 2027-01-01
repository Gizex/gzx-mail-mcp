# Contributing

Use synthetic messages, events and attachments for reports and tests. Never include live credentials, mailbox data or profiles. Report security issues [privately](SECURITY.md).

## First contribution

Start with the [offline briefing](docs/verification.md). It exercises the bundled extension without a mailbox. Try changing who receives the copy or removing the reference on the reply. Compare the candidate IDs before changing an expectation.

For a desktop check, [follow the read-only procedure](docs/verification.md#check-a-desktop-client) and record versions and outcomes. For a code change, choose a [maintenance priority](ROADMAP.md), reproduce the behavior with invented input and include the smallest regression test that explains the change.

## Build the standalone XPI

Packaging alone requires Node.js 22.18+ and npm. Start from a clean source checkout or the matching review source archive.

```sh
npm ci --ignore-scripts
node scripts/store.mjs
```

Find the XPI and matching review source archive under `dist/store/`. The packaging step assembles the privileged Experiment APIs, bundles the browser-compatible tool code and includes document libraries and OCR data. Rebuild the review archive in an empty directory and compare the XPI bytes. Keep dependencies pinned and check [licenses](docs/credits.md). Never place keys or profile data in these artifacts.

## Test from the repository

Use Node.js 26 as specified in `.nvmrc` (run `nvm use` with nvm-sh). The browser PDF.js tests require native `Promise.try` and `Uint8Array.prototype.toHex`. Install optional dependencies so the offline PDF test can load `@napi-rs/canvas`. Run `node scripts/everyday.mjs --check` and `npm test`. Legacy worker tests also need the Python environment described in the [0.6.1 document guide](https://github.com/Gizex/gzx-mail-mcp/blob/v0.6.1/docs/documents.md). The installed 1.0.1 extension requires neither Python nor Node.js.

Check startup, restricted sources, full profile with sending and changes off, key revocation, partial results and unavailable providers. Test mutations only against controlled fixtures. Keep tool schemas, both READMEs, the [agent guide](docs/agents.md) and [skill](skills/gzx-mail/SKILL.md) aligned.

## Release review

Check the GitHub XPI and matching source ZIP against `SHA256SUMS`. Follow the [Thunderbird Add-ons review checklist](docs/addons.md) separately. The old MCPB and Windows companion target 0.6.1.

Exercise Windows setup only with disposable user settings and synthetic secrets. Check cancellation, new files, existing settings, duplicate `gzx_mail` entries, backup contents and recovery. Confirm that neither the setup template nor the new server entry contains the raw key. Never upload client files or their `.gzx-backup-<uuid>` copies.
