# Credits and licenses

GZX Mail builds on the [Thunderbird MCP 0.11.0 extension](https://github.com/TKasperczyk/thunderbird-mcp/tree/v0.11.0/extension) by Tomasz Kasperczyk. See the [upstream MIT license](../extension/LICENSE), [GZX MIT license](../LICENSE) and [historical backend audit](audit.md). This is an independent project. Thunderbird and Owl remain separate products. No Owl code is bundled.

## Standalone extension

- Mozilla's [httpd.sys.mjs](../extension/httpd.sys.mjs) runs the local HTTP transport and is included in source form under [MPL 2.0](https://mozilla.org/MPL/2.0/).
- Zod and @noble/hashes provide schema validation and hashing. PostalMime parses email. jsdiff compares text. fflate, TIFF.js and iobuffer handle archives and images.
- [PDF.js](https://github.com/mozilla/pdf.js) and [Tesseract.js Core](https://github.com/naptha/tesseract.js-core) are distributed under Apache 2.0. The OCR worker uses English and Russian trained data from the @tesseract.js-data packages. Check the licenses of the underlying models as well as the package wrappers.
- The PDF.js JavaScript decoders for CCITT, JBIG2 and JPEG 2000 ship with their upstream license files in `pdf-decoders/`.
- The [lockfile](../package-lock.json) records dependency versions. The XPI includes project and upstream notices plus the license files provided by bundled packages under `licenses/`. For the review source build see [Contributing](../CONTRIBUTING.md).
