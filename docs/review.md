# Review notes for MCP Server for Thunderbird 1.0

Build the matching XPI with Node 22.18+ and npm in an empty directory from the source ZIP. Run `npm ci --ignore-scripts` then `node scripts/store.mjs`. Compare the SHA-256 of `dist/store/GZX-Mail-MCP.xpi`. No postinstall scripts or remote runtime code are needed.

## Review in a disposable profile

1. Install the XPI on Thunderbird 153.9 ESR or 162 with a test account and calendar. The options page should open. A fresh install has no client access. Existing installations can retain their grants but need a new key.
2. Share a single test mailbox for reading, save and create a key. Copy the key into a local Streamable HTTP MCP client as a bearer credential. Do not put it in a URL. The fixed endpoint is `http://127.0.0.1:17831/mcp`. No website or hosted AI account is required.
3. Initialize the MCP client and run `tools/list`, then call `listAccounts`. Only the selected source should be available. Check the last successful tool call in settings. Revoking the key must stop new authenticated calls. Unauthenticated requests receive HTTP 401. Requests with an Origin header are refused.
4. Full profile, changes and sending are separate options. Check the permissions prompt before broadening existing grants. Use synthetic data only. No actual sending is required for review.
5. The Windows setup button is optional. Preview the target, cancel and check the file was not written. Only confirm in a disposable Windows user account. The previous file, if any, stays in the same directory as a backup. No credential is inserted. The MCP interface cannot invoke setup.

## Privileged code and dependencies

- The calendar and full-profile Experiments bridge missing mail, calendar, filter and Exchange operations. See `extension/full-native.inc`, `scripts/experiment.mjs` and the included source parts. The assembly reuses the upstream MIT Thunderbird MCP code and does not start its legacy server.
- The loopback Experiment uses the included Mozilla MPL 2.0 HTTP server source in `extension/httpd.sys.mjs`. It accepts native local clients only. HTTP is unencrypted on loopback, not exposed to the LAN. Only token digests are persisted by the add-on.
- The ledger reserves request hashes for duplicate prevention. The documents Experiment saves authorized exports under the profile. Setup accepts fixed client IDs and short-lived confirmations, with no arbitrary paths, commands or key input.
- The lockfile pins package sources and integrity hashes. The bundler runs esbuild without minification. PDF.js comes from pdfjs-dist. The OCR worker uses the distributed LSTM WebAssembly and glue from [tesseract.js-core](https://github.com/naptha/tesseract.js-core) and the English and Russian trained data in the pinned @tesseract.js-data packages. The packaging script copies these bytes directly from npm. WebAssembly is enabled for local OCR. The XPI includes third-party notices and licenses.

## Thunderbird validation and PDF imports

- The selected-mailbox reader uses Thunderbird's accountsRead and messagesRead permissions for accounts, folders and messages. It converts HTML with messengerUtilities.convertToPlainText. The options page also calls accounts.list to populate the account picker. The privileged message view helpers use Thunderbird's internal gMessage to verify the displayed message before closing a view.
- The PDF.js fallback worker import resolves to the extension's pdf.worker.mjs. The worker resolves its JS-only decoders relative to the packaged pdf-decoders/ directory. Both paths come from browser.runtime.getURL in src/web-scan.ts. The client and attachment cannot set either path. PDF.js runs with useWasm and useWorkerFetch disabled.
- scripts/store.mjs copies the two decoder modules and their four license files unchanged from the locked pdfjs-dist/wasm package directory. For the optional offline Windows regression check, install Pillow 13 in a test environment, set TEST_PDF_SCANS=1 and run python test/thunderbird-local.py from the repository checkout after building the XPI. It uses a temporary profile with a local draft containing synthetic CCITT and JPEG 2000 PDFs.

The local add-on provides no telemetry service. Data supplied to a connected AI client can leave the machine according to that client's settings. See PRIVACY.md.
