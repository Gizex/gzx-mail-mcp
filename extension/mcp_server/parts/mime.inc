            function rawMimeToByteString(input) {
              if (typeof input === "string") return input;
              if (input instanceof Uint8Array) {
                let out = "";
                const chunkSize = 0x8000;
                for (let i = 0; i < input.length; i += chunkSize) {
                  out += String.fromCharCode(...input.subarray(i, i + chunkSize));
                }
                return out;
              }
              return "";
            }

            function rawMimeBytesFromByteString(s) {
              const bytes = new Uint8Array(s.length);
              for (let i = 0; i < s.length; i++) bytes[i] = s.charCodeAt(i) & 0xFF;
              return bytes;
            }

            function findRawMimeHeaderBodySplit(s) {
              // With no MIME headers, the first newline is the header terminator.
              const emptyHeaders = /^(?:\r\n|\n|\r)/.exec(s);
              if (emptyHeaders) return { header: "", body: s.slice(emptyHeaders[0].length) };
              const matches = [
                { idx: s.indexOf("\r\n\r\n"), len: 4 },
                { idx: s.indexOf("\n\n"), len: 2 },
                { idx: s.indexOf("\r\r"), len: 2 },
              ].filter(m => m.idx >= 0).sort((a, b) => a.idx - b.idx);
              if (matches.length === 0) return null;
              return {
                header: s.slice(0, matches[0].idx),
                body: s.slice(matches[0].idx + matches[0].len),
              };
            }

            function parseRawMimeHeaders(headerBlock) {
              const headers = Object.create(null);
              const unfolded = String(headerBlock || "").replace(/(?:\r\n|\r|\n)[ \t]+/g, " ");
              for (const line of unfolded.split(/\r\n|\r|\n/)) {
                const colonIdx = line.indexOf(":");
                if (colonIdx < 0) continue;
                const name = line.slice(0, colonIdx).trim().toLowerCase();
                const value = line.slice(colonIdx + 1).trim();
                if (!name) continue;
                if (!headers[name]) headers[name] = [];
                headers[name].push(value);
              }
              return headers;
            }

            function splitRawMimeHeaderParameters(value) {
              const parts = [];
              let current = "";
              let quoted = false;
              let escaped = false;
              for (let i = 0; i < value.length; i++) {
                const ch = value[i];
                if (escaped) {
                  current += ch;
                  escaped = false;
                  continue;
                }
                if (quoted && ch === "\\") {
                  current += ch;
                  escaped = true;
                  continue;
                }
                if (quoted) {
                  current += ch;
                  if (ch === "\"") quoted = false;
                  continue;
                }
                if (ch === "\"") {
                  current += ch;
                  quoted = true;
                  continue;
                }
                if (ch === ";") {
                  parts.push(current.trim());
                  current = "";
                  continue;
                }
                current += ch;
              }
              parts.push(current.trim());
              return parts;
            }

            function unquoteRawMimeParameter(value) {
              let v = String(value || "").trim();
              if (v.startsWith("\"") && v.endsWith("\"")) {
                v = v.slice(1, -1).replace(/\\(["'\\])/g, "$1");
              }
              return v;
            }

            function decodeRawMimePercentBytes(s) {
              const bytes = [];
              for (let i = 0; i < s.length; i++) {
                if (s[i] === "%" && i + 2 < s.length && /^[0-9A-Fa-f]{2}$/.test(s.slice(i + 1, i + 3))) {
                  bytes.push(parseInt(s.slice(i + 1, i + 3), 16));
                  i += 2;
                } else {
                  bytes.push(s.charCodeAt(i) & 0xFF);
                }
              }
              return new Uint8Array(bytes);
            }

            function decodeRawMimeExtendedParameter(value) {
              const raw = unquoteRawMimeParameter(value);
              const match = raw.match(/^([^']*)'[^']*'(.*)$/);
              if (!match) return raw;
              const charset = (match[1] || "utf-8").trim() || "utf-8";
              const encoded = match[2] || "";
              try {
                return new TextDecoder(charset, { fatal: false }).decode(decodeRawMimePercentBytes(encoded));
              } catch {
                try {
                  return new TextDecoder("utf-8", { fatal: false }).decode(decodeRawMimePercentBytes(encoded));
                } catch {
                  return raw;
                }
              }
            }

            function parseRawMimeHeaderValue(value) {
              const pieces = splitRawMimeHeaderParameters(String(value || ""));
              const main = (pieces.shift() || "").trim().toLowerCase();
              const params = Object.create(null);
              for (const piece of pieces) {
                const eqIdx = piece.indexOf("=");
                if (eqIdx < 0) continue;
                const key = piece.slice(0, eqIdx).trim().toLowerCase();
                const val = piece.slice(eqIdx + 1).trim();
                if (!key) continue;
                params[key] = key.endsWith("*")
                  ? decodeRawMimeExtendedParameter(val)
                  : unquoteRawMimeParameter(val);
              }
              return { value: main, params };
            }

            function getRawMimeHeader(headers, name) {
              return headers[name]?.[0] || "";
            }

            // Decodes bytes with a declared charset, or returns null when the
            // charset is unknown or the bytes are not valid in it.
            function decodeRawMimeNameBytes(bytes, charset) {
              try {
                return new TextDecoder(charset, { fatal: true }).decode(new Uint8Array(bytes));
              } catch {
                return null;
              }
            }

            // RFC 2231 %xx decoding that rejects anything it cannot read exactly.
            function decodeRawMimeStrictPercent(value, bytes) {
              for (let i = 0; i < value.length; i++) {
                const code = value.charCodeAt(i);
                if (value[i] === "%") {
                  const hex = value.slice(i + 1, i + 3);
                  if (!/^[0-9A-Fa-f]{2}$/.test(hex)) return false;
                  bytes.push(parseInt(hex, 16));
                  i += 2;
                } else if (code > 0x7e || code < 0x21) {
                  return false;
                } else {
                  bytes.push(code);
                }
              }
              return true;
            }

            const RAW_MIME_ENCODED_WORD_MARKER = "=?";
            // RFC 2047 encoded words. Returns null when an encoded word, or
            // something that looks like one, cannot be decoded with certainty.
            function decodeRawMimeEncodedWords(value, { strict = false } = {}) {
              if (!value.includes(RAW_MIME_ENCODED_WORD_MARKER)) return value;
              const wordRe = /=\?([^?\s]+)\?([BbQq])\?([^?\s]*)\?=/g;
              let decoded = "";
              let end = 0;
              let decoder;
              let previousCharset;
              try {
                for (const match of value.matchAll(wordRe)) {
                  const [word, charsetSpec, encoding, text] = match;
                  const charset = charsetSpec.split("*", 1)[0].toLowerCase();
                  const gap = value.slice(end, match.index);
                  const keepGap = !decoder || /[^ \t\r\n]/.test(gap);
                  if (keepGap || charset !== previousCharset) {
                    if (decoder) decoded += decoder.decode();
                    if (keepGap) decoded += gap;
                    decoder = new TextDecoder(charset, { fatal: true });
                    previousCharset = charset;
                  }
                  let bytes;
                  if (encoding.toUpperCase() === "B") {
                    const padded = strict ? text : text + "=".repeat((4 - (text.length % 4)) % 4);
                    if (!isValidBase64(padded)) return null;
                    bytes = decodeRawMimeBase64ToBytes(padded, true);
                  } else {
                    if (/=(?![0-9a-f]{2})/i.test(text)) return null;
                    bytes = decodeRawMimeQuotedPrintableToBytes(text.replace(/_/g, " "));
                  }
                  if (strict && !bytes.length) return null;
                  // Like jsmime, carry state across adjacent same-charset words
                  // unless an ISO-2022-JP word explicitly ends with ESC ( B.
                  const asciiShift = decoder.encoding === "iso-2022-jp" &&
                    bytes.at(-3) === 0x1B && bytes.at(-2) === 0x28 && bytes.at(-1) === 0x42;
                  decoded += decoder.decode(bytes, { stream: !asciiShift });
                  end = match.index + word.length;
                }
                if (decoder) decoded += decoder.decode();
              } catch {
                return null;
              }
              decoded += value.slice(end);
              return decoded.includes(RAW_MIME_ENCODED_WORD_MARKER) ? null : decoded;
            }

            // Name values of one parameter (RFC 2231 continuation or extended
            // form, then the plain form) from a single header value.
            function collectRawMimeParameterNames(headerValue, base, out) {
              const segments = new Map();
              let single = null;
              let plain = null;
              let invalid = false;
              const keyRe = new RegExp(`^${base}(?:\\*(\\d+))?(\\*)?$`);
              for (const piece of splitRawMimeHeaderParameters(String(headerValue || "")).slice(1)) {
                const eqIdx = piece.indexOf("=");
                if (eqIdx < 0) continue;
                const match = keyRe.exec(piece.slice(0, eqIdx).trim().toLowerCase());
                if (!match) continue;
                const value = piece.slice(eqIdx + 1).trim();
                if (match[1] !== undefined) {
                  // Continuation segment: base*N or base*N*.
                  const index = Number(match[1]);
                  if (segments.has(index) || /^0\d/.test(match[1])) invalid = true;
                  segments.set(index, { value, extended: !!match[2] });
                } else if (match[2]) {
                  if (single !== null) invalid = true;
                  single = { value, extended: true }; // base* without an index
                } else {
                  if (plain !== null) invalid = true;
                  plain = value;
                }
              }
              if (single !== null) {
                if (segments.size) invalid = true;
                segments.set(0, single);
              }
              if (invalid) {
                out.undecodable = true;
                return;
              }
              if (segments.size) {
                const bytes = [];
                let charset = null;
                for (let i = 0; i < segments.size; i++) {
                  const segment = segments.get(i);
                  if (!segment) {
                    out.undecodable = true;
                    return;
                  }
                  let value = segment.value;
                  if (segment.extended) {
                    if (i === 0) {
                      const match = /^([^']*)'[^']*'(.*)$/.exec(value);
                      if (!match) {
                        out.undecodable = true;
                        return;
                      }
                      charset = match[1] || "us-ascii";
                      value = match[2];
                    } else if (charset === null) {
                      out.undecodable = true;
                      return;
                    }
                    if (!decodeRawMimeStrictPercent(value, bytes)) {
                      out.undecodable = true;
                      return;
                    }
                  } else {
                    for (const ch of unquoteRawMimeParameter(value)) bytes.push(ch.charCodeAt(0) & 0xFF);
                  }
                }
                const name = decodeRawMimeNameBytes(bytes, charset || "utf-8");
                if (name === null) out.undecodable = true;
                else out.names.push(name);
              }
              if (plain !== null) out.names.push(unquoteRawMimeParameter(plain));
            }

            // Name header syntax that Mozilla's parameter parser reads differently
            // from ours: backslashes (dropped before any character), NUL, text
            // after a closing quote, an unterminated quote, and for
            // parameterized headers a comma or '=' before the first ';'.
            function isAmbiguousRawMimeNameHeader(value, parameterized) {
              if (/[\\\0]/.test(value)) return true;
              const pieces = splitRawMimeHeaderParameters(value);
              if (parameterized && /[,=]/.test(pieces[0])) return true;
              const values = parameterized
                ? pieces.slice(1).map(piece => piece.slice(piece.indexOf("=") + 1))
                : [value];
              return values.some(raw => {
                const trimmed = raw.trim();
                if (!trimmed.startsWith("\"")) return false;
                const close = trimmed.indexOf("\"", 1);
                return close < 0 || trimmed.slice(close + 1).trim() !== "";
              });
            }

            // Every name a part carries, in libmime's MimeHeaders_get_name order:
            // Content-Disposition filename, Content-Type name, Content-Name,
            // X-Sun-Data-Name, each RFC 2047-decoded. undecodable is true when a
            // name is present but cannot be decoded with certainty.
            function getRawMimeNames(headers) {
              const out = { names: [], undecodable: false };
              const single = (name, parameterized = false) => {
                const values = headers[name] || [];
                if (values.length > 1 ||
                    (values.length && isAmbiguousRawMimeNameHeader(values[0], parameterized))) {
                  out.undecodable = true;
                }
                return values[0];
              };
              const disposition = single("content-disposition", true);
              if (disposition !== undefined) collectRawMimeParameterNames(disposition, "filename", out);
              const contentType = single("content-type", true);
              if (contentType !== undefined) collectRawMimeParameterNames(contentType, "name", out);
              for (const header of ["content-name", "x-sun-data-name"]) {
                const value = single(header);
                if (value !== undefined && value !== "") out.names.push(unquoteRawMimeParameter(value));
              }
              out.names = out.names.map(name => {
                const decoded = decodeRawMimeEncodedWords(name);
                if (decoded === null) out.undecodable = true;
                return decoded;
              }).filter(name => name);
              return out;
            }

            function getRawMimeFilename(headers) {
              return getRawMimeNames(headers).names[0] || "";
            }

            function normalizeRawMimeContentId(value) {
              return String(value || "").trim().replace(/^<|>$/g, "");
            }

            function normalizeRawMimeContentIdForMatch(value) {
              return String(value || "")
                .trim()
                .replace(/^<+|>+$/g, "")
                .trim()
                .toLowerCase();
            }

            function decodeRawMimeBase64ToBytes(body, strict = false) {
              const raw = String(body || "");
              const clean = strict
                ? raw.replace(/\s/g, "")
                : raw.replace(/[^A-Za-z0-9+/=]/g, "");
              if (!clean) return new Uint8Array(0);
              if (typeof atob === "function") {
                const binary = atob(clean);
                return rawMimeBytesFromByteString(binary);
              }
              if (strict && /[^A-Za-z0-9+/=]/.test(clean)) {
                throw new Error("invalid base64 body");
              }
              const chars = "ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789+/";
              const lookup = new Uint8Array(256);
              for (let i = 0; i < chars.length; i++) lookup[chars.charCodeAt(i)] = i;
              const out = [];
              for (let i = 0; i < clean.length; i += 4) {
                const a = clean[i];
                const b = clean[i + 1];
                const c = clean[i + 2];
                const d = clean[i + 3];
                if (!a || !b || a === "=" || b === "=") break;
                const av = lookup[a.charCodeAt(0)];
                const bv = lookup[b.charCodeAt(0)];
                out.push((av << 2) | (bv >> 4));
                if (c && c !== "=") {
                  const cv = lookup[c.charCodeAt(0)];
                  out.push(((bv & 15) << 4) | (cv >> 2));
                  if (d && d !== "=") {
                    const dv = lookup[d.charCodeAt(0)];
                    out.push(((cv & 3) << 6) | dv);
                  }
                }
              }
              return new Uint8Array(out);
            }

            function decodeRawMimeQuotedPrintableToBytes(body) {
              const qpBody = String(body || "").replace(/=(?:\r\n|\r|\n)/g, "");
              const decodedBytes = [];
              for (let i = 0; i < qpBody.length; i++) {
                if (qpBody[i] === "=" && i + 2 < qpBody.length) {
                  const hex = qpBody.slice(i + 1, i + 3);
                  if (/^[0-9A-Fa-f]{2}$/.test(hex)) {
                    decodedBytes.push(parseInt(hex, 16));
                    i += 2;
                    continue;
                  }
                }
                decodedBytes.push(qpBody.charCodeAt(i) & 0xFF);
              }
              return new Uint8Array(decodedBytes);
            }

            function decodeRawMimeTransferBody(body, transferEncoding, options = {}) {
              const cte = (transferEncoding || "7bit").split(";")[0].trim().toLowerCase() || "7bit";
              if (cte === "base64") {
                return decodeRawMimeBase64ToBytes(body, options.strictBase64 === true);
              }
              if (cte === "quoted-printable") return decodeRawMimeQuotedPrintableToBytes(body);
              if (cte === "7bit" || cte === "8bit" || cte === "binary") {
                return rawMimeBytesFromByteString(body || "");
              }
              return null;
            }

            function escapeRawMimeRegExp(s) {
              return String(s).replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
            }

            // Optional allocation bound for callers doing a work preflight. Null
            // means the bound was exceeded; existing unbounded callers retain
            // their historical array result and damaged-message recovery.
            function splitRawMimeMultipartBody(body, boundary, maxParts = Infinity, requireComplete = false) {
              if (!boundary) return requireComplete ? null : [];
              const markerRe = new RegExp(
                "(^|\\r\\n|\\n|\\r)--" + escapeRawMimeRegExp(boundary) +
                  "(--)?[ \\t]*(?:\\r\\n|\\n|\\r|$)",
                "g"
              );
              const parts = [];
              let partStart = null;
              let match;
              while ((match = markerRe.exec(body)) !== null) {
                if (partStart !== null) {
                  if (parts.length >= maxParts) return null;
                  let part = body.slice(partStart, match.index);
                  // The delimiter's leading newline can be the second half
                  // of the header separator when the part has no body bytes.
                  if (requireComplete && !findRawMimeHeaderBodySplit(part)) part += match[1];
                  parts.push(part);
                }
                if (match[2]) {
                  return parts;
                }
                partStart = markerRe.lastIndex;
                if (match[0].length === 0) markerRe.lastIndex++;
              }
              if (requireComplete) return null;
              // A missing terminal boundary is common in damaged/imported mbox
              // messages. Preserve the final open part instead of rejecting it.
              if (partStart !== null && partStart < body.length) {
                if (parts.length >= maxParts) return null;
                parts.push(body.slice(partStart));
              }
              return parts;
            }

            // libmime renders all of these with its message class, so their
            // content is a whole embedded message.
            const RAW_MIME_EMBEDDED_MESSAGE_TYPES = new Set(["message/rfc822", "message/news", "message/global"]);

            // RFC 2046 / mimemdig.cpp: digest children default to message/rfc822.
            function getRawMimeDefaultChildType(parentType) {
              return parentType === "multipart/digest" ? "message/rfc822" : "text/plain";
            }

            function isRawMimeEmbeddedMessage(entity) {
              return RAW_MIME_EMBEDDED_MESSAGE_TYPES.has(entity.contentType.value);
            }

            // libmime picks the class of an untyped or generic part from its file
            // name, which can make it an embedded message or opaque S/MIME data.
            const RAW_MIME_NAME_TYPED_CONTENT_TYPES = new Set(["", "application/octet-stream", "application/x-unknown-content-type"]);
            const RAW_MIME_PROTECTED_NAME_RE = /\.(?:eml|mail|art|nws|mht|mhtml|msg|p7m|p7c|p7z|pgp|gpg|asc)\s*$/i;
            const RAW_MIME_CRYPTO_NAME_RE = /\.(?:p7[a-z0-9]*|p10|p12|pfx|pem|pkcs7|pgp|gpg|asc|sig)$/i;
            const RAW_MIME_CRYPTO_TYPE_RE = /\/[^/;=]*(?:pkcs|s-?mime|pgp)|multipart\/encrypted/i;
            const RAW_MIME_PERCENT_ESCAPE_RE = /%[0-9a-f]{2}/i;
            // A message part is already rendered as a message, so only names of
            // encrypted or signed data matter on it (fwd.eml is the normal case).
            const RAW_MIME_PROTECTED_DATA_NAME_RE = /\.(?:p7m|p7c|p7z|pgp|gpg|asc)\s*$/i;

            function parseRawMimeEntity(rawBytes, options = {}) {
              const maxDepth = Number.isInteger(options.maxDepth) && options.maxDepth >= 0
                ? options.maxDepth
                : 32;
              const requireComplete = options.requireComplete === true;
              const raw = rawMimeToByteString(rawBytes);

              function parseEntity(partRaw, depth, partName, defaultType = "text/plain") {
                const split = findRawMimeHeaderBodySplit(partRaw);
                if (!split) return null;
                const headers = parseRawMimeHeaders(split.header);
                if (requireComplete && ["content-type", "content-disposition", "content-transfer-encoding"]
                  .some(name => headers[name]?.length > 1)) return null;
                const contentType = parseRawMimeHeaderValue(
                  getRawMimeHeader(headers, "content-type") || defaultType
                );
                const contentDisposition = parseRawMimeHeaderValue(
                  getRawMimeHeader(headers, "content-disposition") || ""
                );
                const entity = {
                  headers,
                  contentType,
                  contentDisposition,
                  body: split.body,
                  parts: [],
                  partName,
                  depthLimitReached: false,
                };

                if (contentType.value.startsWith("multipart/")) {
                  entity.body = "";
                  if (depth >= maxDepth) {
                    entity.depthLimitReached = true;
                    return entity;
                  }
                  const children = splitRawMimeMultipartBody(
                    split.body,
                    contentType.params.boundary || "",
                    Infinity,
                    requireComplete
                  );
                  if (!children) return null;
                  for (let index = 0; index < children.length; index++) {
                    const child = parseEntity(
                      children[index],
                      depth + 1,
                      `${partName}.${index + 1}`,
                      getRawMimeDefaultChildType(contentType.value)
                    );
                    if (child) entity.parts.push(child);
                    else if (requireComplete) return null;
                  }
                }
                return entity;
              }

              return parseEntity(raw, 0, "1");
            }

            function decodeRawMimeTextPart(entity, { fatal = false } = {}) {
              const contentType = entity?.contentType?.value || "text/plain";
              if (contentType !== "text/plain" && contentType !== "text/html") return null;
              const transferEncoding = getRawMimeHeader(entity.headers, "content-transfer-encoding");
              const bodyBytes = decodeRawMimeTransferBody(entity.body, transferEncoding, {
                // Preserve the original singlepart fallback: whitespace is ignored,
                // but other non-base64 input makes atob reject the part.
                strictBase64: true,
              });
              if (!bodyBytes) return null;

              const contentTypeValue = getRawMimeHeader(entity.headers, "content-type") || "text/plain";
              const charsetMatch = contentTypeValue.match(
                /(?:^|;)\s*charset\s*=\s*(?:"([^"]+)"|'([^']+)'|([^;\s]+))/i
              );
              const charset = (
                charsetMatch?.[1] || charsetMatch?.[2] || charsetMatch?.[3] || "utf-8"
              ).trim();
              try {
                return {
                  text: new TextDecoder(charset, { fatal }).decode(bodyBytes),
                  isHtml: contentType === "text/html",
                  charset,
                  charsetFallback: false,
                };
              } catch (e) {
                if (fatal || (!(e instanceof RangeError) && e?.name !== "RangeError")) throw e;
                return {
                  text: new TextDecoder("utf-8", { fatal: false }).decode(bodyBytes),
                  isHtml: contentType === "text/html",
                  charset,
                  charsetFallback: true,
                };
              }
            }

            function extractBodyPartFromRawMime(rawBytes, bodyFormat, diagnostic = null) {
              // Body extraction runs synchronously on Thunderbird's main thread.
              // Ten MIME levels covers normal nesting while bounding adversarial input.
              const root = parseRawMimeEntity(rawBytes, { maxDepth: 10 });
              if (!root) {
                if (diagnostic) {
                  diagnostic.bodyNote = "raw MIME body extraction could not parse message";
                }
                return null;
              }
              const preferHtml = bodyFormat === "html" || bodyFormat === "markdown";
              let depthLimitReached = false;

              function findBody(entity, isRoot = false) {
                const contentType = entity.contentType.value || "text/plain";
                // Attached messages are intentionally out of scope for this fallback.
                if (isRawMimeEmbeddedMessage(entity)) return null;
                if (!isRoot && entity.contentDisposition.value === "attachment") return null;

                if (contentType.startsWith("multipart/")) {
                  if (entity.depthLimitReached) {
                    depthLimitReached = true;
                    return null;
                  }
                  if (contentType === "multipart/alternative") {
                    let fallback = null;
                    for (const child of entity.parts) {
                      const candidate = findBody(child);
                      if (!candidate) continue;
                      if (candidate.isHtml === preferHtml) return candidate;
                      if (!fallback) fallback = candidate;
                    }
                    return fallback;
                  }

                  if (contentType === "multipart/related") {
                    const start = normalizeRawMimeContentIdForMatch(
                      entity.contentType.params.start
                    );
                    const matchingRoot = start
                      ? entity.parts.find(child => normalizeRawMimeContentIdForMatch(
                        getRawMimeHeader(child.headers, "content-id")
                      ) === start)
                      : null;
                    // RFC 2387 defines one related root. An absent or unmatched
                    // start parameter falls back to the first child.
                    const relatedRoot = matchingRoot || entity.parts[0];
                    return relatedRoot ? findBody(relatedRoot) : null;
                  }

                  // mixed (and uncommon multipart subtypes) use the first suitable
                  // text part in depth-first message order.
                  for (const child of entity.parts) {
                    const candidate = findBody(child);
                    if (candidate) return candidate;
                  }
                  return null;
                }

                if (contentType !== "text/plain" && contentType !== "text/html") return null;
                try {
                  const decoded = decodeRawMimeTextPart(entity);
                  // Preserve the singlepart fallback's empty-body result shape;
                  // empty multipart candidates are not suitable alternatives.
                  return decoded && (isRoot || decoded.text) ? decoded : null;
                } catch {
                  return null;
                }
              }

              const bodyPart = findBody(root, true);
              if (!bodyPart && diagnostic) {
                diagnostic.bodyNote = depthLimitReached
                  ? "multipart body extraction hit depth cap"
                  : root.contentType.value.startsWith("multipart/")
                    ? "multipart body extraction found no suitable text part"
                    : "raw MIME body extraction found no suitable text part";
              }
              return bodyPart;
            }
            // END RAW MIME PARSING HELPERS

            // BEGIN RAW MIME ATTACHMENT HELPERS
            function attachmentSaveLooksWrong(declaredSize, actualSize) {
              if (typeof actualSize !== "number" || actualSize < 0) return true;
              if (actualSize === 0 && declaredSize !== 0) return true;
              if (typeof declaredSize !== "number" || declaredSize <= 0) return false;
              return Math.abs(actualSize - declaredSize) > Math.max(8, declaredSize * 0.05);
            }

            const MESSAGE_STREAM_READ_CHUNK_BYTES = 64 * 1024;
            // Ceiling for synchronous raw-MIME work on a whole stored message.
            const RAW_MESSAGE_MAX_BYTES = 50 * 1024 * 1024;
            const MESSAGE_STREAM_DEADLINE_ERROR = "message read deadline exceeded";
            const MESSAGE_STREAM_ZERO_ERROR = "Message has zero size - cannot read raw source";
            const MESSAGE_READ_STOPPED_ERROR = "Message read stopped";
            // A remote message with no complete local copy whose message service
            // could not deliver it (offline, server error, provider failure).
            const MESSAGE_BODY_UNAVAILABLE_ERROR = "Message body is not available offline and could not be downloaded from the server";
            function messageBodyUnavailableError(cause) {
              const error = new Error(MESSAGE_BODY_UNAVAILABLE_ERROR, { cause });
              error.isBodyUnavailable = true;
              return error;
            }
            // BEGIN STORED MESSAGE HELPERS
            const LOCAL_SERVER_TYPES = ["none", "pop3", "movemail", "rss"];
            function isLocalMessageStore(folder) {
              return LOCAL_SERVER_TYPES.includes(folder?.server?.type);
            }

            // Owl prepends a mailbox envelope line to its cached copy. The mbox
            // store can escape it to ">From " and leave the size one byte short,
            // inside the final CRLF. Repair these storage artifacts only.
            const MBOX_ENVELOPE_LINE_RE = /^>*From [^\r\n]*(?:\r\n|\n)/;
            // Owl bounds getLocalMsgStream to offlineMessageSize. The older
            // getMsgInputStream can run into neighboring Owl messages, so use it
            // only if the bounded API is absent or hits the 128/140 folder stub.
            function openStoredMessageStream(msgHdr) {
              const folder = msgHdr.folder;
              if (typeof folder.getLocalMsgStream === "function") {
                try {
                  return folder.getLocalMsgStream(msgHdr);
                } catch (error) {
                  const notImplemented = typeof Cr === "undefined" ? undefined : Cr.NS_ERROR_NOT_IMPLEMENTED;
                  const isStub = notImplemented !== undefined && (error === notImplemented || error?.result === notImplemented);
                  const isStubMessage = error?.result === undefined && error?.message === "NS_ERROR_NOT_IMPLEMENTED";
                  if (!isStub && !isStubMessage) throw error;
                }
              }
              return folder.getMsgInputStream(msgHdr, {});
            }

            // END STORED MESSAGE HELPERS

            function normalizeStoredMessageCopy(raw) {
              const envelope = MBOX_ENVELOPE_LINE_RE.exec(raw)?.[0];
              if (!envelope) return raw;
              const message = raw.slice(envelope.length);
              return envelope.startsWith(">") && message.endsWith("\r") ? message + "\n" : message;
            }

            // Owl can serve its offline mbox record through streamMessage too.
            // The escaped separator consumes one byte of the recorded length,
            // leaving the last CR without its LF. Match only Owl's store framing.
            function normalizeOwlStream(raw, hdr) {
              try {
                if (!raw.startsWith(">From - ") || !raw.endsWith("\r") ||
                    !["owl", "owl-ews", "owl-eas", "owl-graph"].includes(hdr.folder.server.type) ||
                    raw.length !== hdr.offlineMessageSize ||
                    !(hdr.flags & Ci.nsMsgMessageFlags.Offline) || (hdr.flags & Ci.nsMsgMessageFlags.Partial) ||
                    hasRecordedEncryption(hdr)) return raw;
                const prefix = /^>From - [A-Za-z]{3} [A-Za-z]{3} \d{2} \d{4} \d{2}:\d{2}:\d{2}\r\nX-Mozilla-Status: 0001\r\nX-Mozilla-Status2: 00000000\r\n/;
                if (!prefix.test(raw)) return raw;
                const candidate = normalizeStoredMessageCopy(raw);
                const split = findRawMimeHeaderBodySplit(candidate);
                if (!split || !hdr.messageId) return raw;
                const ids = parseRawMimeHeaders(split.header)["message-id"];
                if (ids?.length !== 1 || normalizeHeaderMessageId(ids[0]) !== hdr.messageId) return raw;
                return candidate;
              } catch {
                return raw;
              }
            }

            // Reads a message stream fully, looping on stream.available() to handle
            // mbox-stored messages where msgHdr.offlineMessageSize/messageSize can
            // underreport (observed at ~56% of true size for locally-injected mbox
            // entries). Returns the raw Latin-1 bytestring or throws. Caller must
            // close the stream.
            function readMessageStreamFully(stream, maxBytes, deadline) {
              let raw = "";
              const hasByteLimit = typeof maxBytes === "number" && Number.isFinite(maxBytes);
              while (true) {
                if (deadline !== undefined && Date.now() >= deadline) throw new Error(MESSAGE_STREAM_DEADLINE_ERROR);
                let available;
                try {
                  available = stream.available();
                } catch (e) {
                  if (e === Cr.NS_BASE_STREAM_CLOSED || e?.result === Cr.NS_BASE_STREAM_CLOSED) break;
                  throw e;
                }
                if (available <= 0) break;

                let bytesToRead = Math.min(available, MESSAGE_STREAM_READ_CHUNK_BYTES);
                if (hasByteLimit) {
                  // Reading one byte beyond the remaining budget proves overflow
                  // from returned data, rather than from the available byte count.
                  bytesToRead = Math.min(bytesToRead, Math.max(1, maxBytes - raw.length + 1));
                }
                const chunk = NetUtil.readInputStreamToString(stream, bytesToRead);
                if (!chunk || chunk.length === 0) {
                  throw new Error("message stream read made no progress");
                }
                raw += chunk;
                if (hasByteLimit && raw.length > maxBytes) {
                  const error = new Error(`message too large (> ${maxBytes} bytes)`);
                  error.isStreamSizeLimit = true;
                  throw error;
                }
              }
              if (deadline !== undefined && Date.now() >= deadline) throw new Error(MESSAGE_STREAM_DEADLINE_ERROR);
              return raw;
            }

            // Reads the stored message within RAW_MESSAGE_MAX_BYTES. Throws on
            // read failure or overflow.
            function readBoundedRawMessage(msgHdr, deadline, maxBytes = RAW_MESSAGE_MAX_BYTES) {
              let stream = null;
              try {
                stream = openStoredMessageStream(msgHdr);
                return readMessageStreamFully(stream, Math.min(maxBytes, RAW_MESSAGE_MAX_BYTES), deadline);
              } finally {
                if (stream) try { stream.close(); } catch { /* ignore */ }
              }
            }

            const MESSAGE_READ_TIMEOUT_MS = 120000;
            const MESSAGE_READ_OUTPUT_MAX_BYTES = RAW_MESSAGE_MAX_BYTES;

            // Keep native errors (which can contain store paths) in the log.
            // Only the bounded reader's known outcomes are safe to disclose.
            function getMessageReadFailure(error, fallback) {
              console.error("gzx-mail-mcp: message read failed:", error);
              if (error?.isStreamSizeLimit) return `message too large (> ${RAW_MESSAGE_MAX_BYTES} bytes)`;
              if (error?.message === MESSAGE_STREAM_DEADLINE_ERROR) return MESSAGE_STREAM_DEADLINE_ERROR;
              if (error?.message === MESSAGE_STREAM_ZERO_ERROR) return MESSAGE_STREAM_ZERO_ERROR;
              if (error?.isBodyUnavailable) return MESSAGE_BODY_UNAVAILABLE_ERROR;
              return fallback;
            }

            // Streaming callbacks revalidate the already resolved key and ID.
            // Never refresh or scan a folder from a synchronous access check.
            function getMessageReadAccessError(toolName, location) {
              if (!isToolEnabled(toolName)) return `Tool '${toolName}' is disabled in extension options`;
              return location ? readLocatedMessage(location).error || null : null;
            }

            /**
             * Reads a message's complete raw source. A remote message's local copy
             * is usable only with Offline set and Partial clear. Otherwise the
             * store can hold a prefix (observed: a 15.2 MB IMAP message read back
             * as 7.9 MB without any error) or nothing
             * at all (an Owl message never opened in Thunderbird), so such messages
             * are streamed from the server through their message service, the way
             * the direct-send preflight retrieves uncached originals. Rejects on failure,
             * timeout, or more than RAW_MESSAGE_MAX_BYTES. Bulk callers may impose a
             * smaller maxBytes and forbid server fallback with allowDownload:false.
             */
            function readCompleteRawMessage(msgHdr, {
              deadline = Date.now() + MESSAGE_READ_TIMEOUT_MS, checkAccess = () => {}, pending,
              allowDownload = true, maxBytes = RAW_MESSAGE_MAX_BYTES,
            } = {}) {
              maxBytes = Math.min(maxBytes, RAW_MESSAGE_MAX_BYTES);
              const check = () => {
                checkAccess();
                if (Date.now() >= deadline) throw new Error(MESSAGE_STREAM_DEADLINE_ERROR);
              };
              const { folder, flags } = msgHdr;
              const isRemote = !!folder?.server?.type && !isLocalMessageStore(folder);
              const flagValues = Ci.nsMsgMessageFlags;
              const localComplete = !(flags & flagValues?.Partial) && (!isRemote || !!(flags & flagValues?.Offline));
              try {
                check();
                if (!localComplete && (!allowDownload || !isRemote)) {
                  throw new Error("Complete local message unavailable");
                }
                if (localComplete) {
                  let raw;
                  try {
                    raw = normalizeStoredMessageCopy(readBoundedRawMessage(msgHdr, deadline, maxBytes));
                    if (!raw) throw new Error(MESSAGE_STREAM_ZERO_ERROR);
                  } catch (error) {
                    check();
                    // A stale Offline flag may hide a missing local store. Size
                    // failures are final, even when the server could be retried.
                    if (!allowDownload || !isRemote || error?.isStreamSizeLimit || error?.message === MESSAGE_STREAM_DEADLINE_ERROR) throw error;
                  }
                  check();
                  if (raw) return Promise.resolve(raw);
                }
              } catch (error) {
                return Promise.reject(error);
              }
              return new Promise((resolve, reject) => {
                let settled = false;
                let request = null;
                let raw = "";
                let timer = null;
                const cancel = () => settle(new Error(MESSAGE_STREAM_DEADLINE_ERROR));
                const settle = (error) => {
                  if (settled) return;
                  settled = true;
                  pending?.delete(cancel);
                  try { timer?.cancel(); } catch { /* already fired */ }
                  if (error) {
                    try { request?.cancel(Cr.NS_BINDING_ABORTED); } catch { /* finished */ }
                    raw = "";
                    reject(error);
                  } else {
                    resolve(raw);
                  }
                };
                try {
                  pending?.add(cancel);
                  check();
                  timer = Cc["@mozilla.org/timer;1"].createInstance(Ci.nsITimer);
                  timer.initWithCallback({ notify: cancel }, Math.max(1, deadline - Date.now()), Ci.nsITimer.TYPE_ONE_SHOT);
                  if (settled) return;
                  check();
                  let msgURI, service;
                  try {
                    msgURI = msgHdr.folder.getUriForMsg(msgHdr);
                    service = MailServices.messageServiceFromURI(msgURI);
                  } catch (error) {
                    settle(messageBodyUnavailableError(error));
                    return;
                  }
                  if (settled) return;
                  check();
                  try {
                    service.streamMessage(msgURI, {
                      QueryInterface: ChromeUtils.generateQI(["nsIStreamListener"]),
                      onStartRequest(startedRequest) {
                        if (settled) {
                          try { startedRequest.cancel(Cr.NS_BINDING_ABORTED); } catch {}
                          return;
                        }
                        request = startedRequest;
                        try { check(); } catch (error) { settle(error); }
                      },
                      onDataAvailable(_request, stream, _offset, count) {
                        if (settled) return;
                        try {
                          check();
                          if (count > maxBytes - raw.length) {
                            const error = new Error(`message too large (> ${maxBytes} bytes)`);
                            error.isStreamSizeLimit = true;
                            throw error;
                          }
                          while (count > 0) {
                            check();
                            const length = Math.min(count, MESSAGE_STREAM_READ_CHUNK_BYTES);
                            let bytes;
                            try {
                              bytes = NetUtil.readInputStreamToString(stream, length);
                              if (bytes.length !== length) throw new Error("message stream read made no progress");
                            } catch (error) {
                              if (error?.isStreamSizeLimit || error?.message === MESSAGE_STREAM_DEADLINE_ERROR) throw error;
                              throw messageBodyUnavailableError(error);
                            }
                            check();
                            raw += bytes;
                            count -= length;
                          }
                        } catch (e) {
                          settle(e);
                        }
                      },
                      onStopRequest(_request, status) {
                        if (settled) return;
                        try {
                          check();
                          if (!Components.isSuccessCode(status)) {
                            throw messageBodyUnavailableError(new Error(`raw message fetch failed (status 0x${status.toString(16)})`));
                          }
                          if (!raw) throw new Error(MESSAGE_STREAM_ZERO_ERROR);
                          raw = normalizeOwlStream(raw, msgHdr);
                          request = null;
                          settle(null);
                        } catch (error) {
                          settle(error);
                        }
                      },
                    }, null, null, false, "", false);
                  } catch (error) {
                    // A synchronous refusal by the message service.
                    settle(messageBodyUnavailableError(error));
                  }
                } catch (e) {
                  settle(e);
                }
              });
            }

            // True when a direct forward built from the raw message would drop
            // content: an attached message, or any leaf other than the first body
            // candidate that has an attachment disposition, a filename, or a
            // Content-ID. Detached signatures do not count. Unparseable input
            // counts, so the caller refuses instead of guessing.
            function rawMessageHasForwardableParts(rawBytes) {
              const root = parseRawMimeEntity(rawBytes, { maxDepth: 33 });
              if (!root) return true;
              const leaves = [];
              let incomplete = false;
              (function walk(entity) {
                const ct = entity.contentType.value || "text/plain";
                if (ct.startsWith("multipart/")) {
                  if (entity.depthLimitReached) incomplete = true;
                  const children = ct === "multipart/signed" ? entity.parts.slice(0, 1) : entity.parts;
                  for (const child of children) walk(child);
                  return;
                }
                leaves.push(entity);
              })(root);
              if (incomplete) return true;
              return leaves.some((leaf, index) => {
                if (isRawMimeEmbeddedMessage(leaf)) return true;
                const names = getRawMimeNames(leaf.headers);
                const hasAttachmentMarker = leaf.contentDisposition.value === "attachment" ||
                  names.undecodable || names.names.length > 0;
                if (index === 0) return hasAttachmentMarker;
                return hasAttachmentMarker || !!normalizeRawMimeContentId(getRawMimeHeader(leaf.headers, "content-id"));
              });
            }

            function parseAttachmentPartsFromRawMime(rawBytes, options = {}) {
              const includeInlineImages = options.includeInlineImages === true;
              // RFC 1847: the second part of multipart/signed is the detached
              // signature, which libmime never exposes as a user attachment.
              const skipDetachedSignatures = options.skipDetachedSignatures === true;
              // Lists attached messages as whole entries, as Gloda's
              // allUserAttachments does, without descending into them.
              const includeAttachedMessages = options.includeAttachedMessages === true;
              // Also lists images inside multipart/related, the rule the Gloda
              // path uses for isInline entries when inline images are not requested.
              const includeRelatedImages = options.includeRelatedImages === true;
              // Keep the attachment walk's historical depth allowance. Body
              // extraction uses the stricter main-thread cap in its own consumer.
              const top = options.root || parseRawMimeEntity(rawBytes, { maxDepth: 33 });
              if (!top || !top.contentType.value.startsWith("multipart/")) return [];

              const results = [];
              function walkPart(entity, insideRelated) {
                const contentType = entity.contentType;
                const contentDisposition = entity.contentDisposition;
                const ct = contentType.value || "text/plain";
                const disposition = contentDisposition.value || "";
                const isEmbeddedMessage = isRawMimeEmbeddedMessage(entity);
                if (isEmbeddedMessage && !includeAttachedMessages) return;
                if (ct.startsWith("multipart/")) {
                  const childInsideRelated = insideRelated || ct === "multipart/related";
                  const children = skipDetachedSignatures && ct === "multipart/signed"
                    ? entity.parts.slice(0, 1)
                    : entity.parts;
                  for (const child of children) walkPart(child, childInsideRelated);
                  return;
                }

                const filename = getRawMimeFilename(entity.headers);
                const contentId = normalizeRawMimeContentId(
                  getRawMimeHeader(entity.headers, "content-id")
                );
                const hasAttachmentDisposition = disposition === "attachment";
                const hasInlineFilename = disposition === "inline" && !!filename;
                const hasNonTextFilename = !!filename && !ct.startsWith("text/");
                const isInlineImage = ct.startsWith("image/") && disposition !== "attachment" &&
                  (insideRelated || disposition === "inline" || !!contentId);
                // Attached messages qualify like other attachments: by an
                // attachment disposition or a name, never as inline parts.
                const isAttachment = hasAttachmentDisposition || hasInlineFilename || hasNonTextFilename;
                if (!isAttachment && !(includeInlineImages && isInlineImage) &&
                    !(includeRelatedImages && ct.startsWith("image/") && insideRelated)) return;

                let bytes;
                try {
                  bytes = decodeRawMimeTransferBody(
                    entity.body,
                    getRawMimeHeader(entity.headers, "content-transfer-encoding"),
                    { strictBase64: options.strictBase64 === true }
                  );
                } catch {
                  bytes = null;
                }
                if (!bytes) return;
                results.push({
                  filename,
                  contentType: ct,
                  contentId,
                  disposition,
                  partName: entity.partName,
                  isInline: isInlineImage,
                  isAttachment,
                  insideRelated,
                  bytes,
                });
              }

              walkPart(top, false);
              return results;
            }
            // BEGIN SYSTEM PRINCIPAL FETCH GUARD
            // Attachment and inline-image bytes are fetched with the system principal.
            // Message-part URLs come from Thunderbird's message services and use
            // whatever scheme the account type registers (mailbox, imap, news,
            // x-moz-ews, x-moz-graph, add-on stores), so they cannot be allow-listed.
            // The one URL a message can control is an external attachment: libmime
            // honours X-Mozilla-External-Attachment-URL for http, https and file, and
            // the parsed attachment reports isExternal. Those are refused at the
            // source (see isExternalAttachment) and never reach a channel. The
            // deny-list below is defense in depth for schemes that are never a mail store.
            const EXTERNAL_ATTACHMENT_ERROR = "External attachment link refused: its content is not stored in the message";
            const SYSTEM_PRINCIPAL_DENIED_SCHEMES = new Set([
              "file", "http", "https", "ftp", "data", "blob", "jar",
              "resource", "chrome", "moz-extension", "about", "view-source",
            ]);

            // Fails closed: an attachment whose flag cannot be read counts as external.
            function isExternalAttachment(att) {
              try {
                return !!att?.isExternal;
              } catch {
                return true;
              }
            }

            // Mirrors URL parsing, which ignores tabs/newlines and strips leading
            // C0 controls and spaces before reading the scheme.
            function getFetchUrlScheme(url) {
              if (typeof url !== "string") return null;
              const normalized = url.replace(/[\t\n\r]/g, "").replace(/^[\x00-\x20]+/, "");
              const match = /^([a-z][a-z0-9+.-]*):/i.exec(normalized);
              return match ? match[1].toLowerCase() : null;
            }

            function isSystemPrincipalFetchDenied(url) {
              if (typeof url !== "string") return true;
              return SYSTEM_PRINCIPAL_DENIED_SCHEMES.has(getFetchUrlScheme(url));
            }

            function getSystemPrincipalFetchRefusal(url) {
              if (!isSystemPrincipalFetchDenied(url)) return null;
              const scheme = getFetchUrlScheme(url);
              return scheme
                ? `Refusing to fetch a ${scheme}: URL; it is not a mail-store URL`
                : "Refusing to fetch an invalid URL";
            }
            // END SYSTEM PRINCIPAL FETCH GUARD
            // END RAW MIME ATTACHMENT HELPERS

            // BEGIN ENCRYPTED MESSAGE GUARD
            function hasInlinePgpArmor(text, rawHtml = null) {
              // Presentation truncation must neither hide armor beyond the cap nor
              // create a standalone armor line by removing the rest of a line.
              if (typeof rawHtml === "string" && truncateHtmlForParsing(rawHtml).truncated) {
                return rawHtml.includes("-----BEGIN PGP MESSAGE-----");
              }
              return typeof text === "string" && /(?:^|\r\n|\n|\r)[^\S\r\n]*-----BEGIN PGP MESSAGE-----[^\S\r\n]*(?:\r\n|\n|\r|$)/.test(text);
            }

            function hasInlinePgpBodyArmor(aMimeMsg, body, preferHtml = false) {
              const { text, isHtml } = extractBodyContent(aMimeMsg, preferHtml);
              if (!isHtml) return hasInlinePgpArmor(body) || hasInlinePgpArmor(stripInvisibleCharacters(text));
              // Classify the joined visible content, even when the caller wants
              // raw HTML or Markdown formatting obscures a standalone armor line.
              // Keep the full HTML for the existing truncation-aware check.
              try {
                return hasInlinePgpArmor(body, text) || hasInlinePgpArmor(stripHtml(text, true), text);
              } catch {
                return true; // No reliable HTML classification: withhold content.
              }
            }

            function classifyMimeContentType(value) {
              const parsed = parseRawMimeHeaderValue(value);
              if (parsed.value && !/^[\w!#$%&'*+.^`|~-]+\/[\w!#$%&'*+.^`|~-]+$/.test(parsed.value)) return "unknown";
              // The sender-controlled smime-type parameter cannot authorize access.
              return ["multipart/encrypted", "application/pkcs7-mime", "application/x-pkcs7-mime"].includes(parsed.value)
                ? "encrypted" : "clear";
            }

            function getMimePartContentTypes(part) {
              // Gloda's contentType omits parameters; prefer the full original header
              // for that type, while still inspecting a different structural type.
              const contentTypes = [].concat(part.headers?.["content-type"] || []);
              if (part.contentType?.includes(";") || !contentTypes.some(value => parseRawMimeHeaderValue(value).value ===
                  parseRawMimeHeaderValue(part.contentType).value)) {
                contentTypes.push(part.contentType || "");
              }
              return contentTypes;
            }

            const DETACHED_SIGNATURE_PROTOCOLS = ["application/pgp-signature", "application/pkcs7-signature", "application/x-pkcs7-signature"];

            // Some Thunderbird versions route RFC 1847 multipart/signed through the
            // OpenPGP handler, whose libmime class derives from MimeEncrypted, so
            // Gloda flags the container as encrypted and, without
            // examineEncryptedParts, returns it with no children. That exact shape
            // only means "unknown until the raw message is checked". Any other
            // flagged part, including a flagged signed container that does have
            // children (possibly decrypted leaves), stays encrypted. Protocol
            // matching follows the approach proposed by @the78mole in #235.
            function isEmptyFlaggedSignedContainer(part, contentTypes) {
              if (!part.isEncrypted || !Array.isArray(part.parts) || part.parts.length !== 0) return false;
              return contentTypes.every(value => {
                const parsed = parseRawMimeHeaderValue(value);
                return parsed.value === "multipart/signed" &&
                  DETACHED_SIGNATURE_PROTOCOLS.includes(String(parsed.params.protocol || "").toLowerCase()) &&
                  splitRawMimeHeaderParameters(value).slice(1).filter(param => /^protocol\s*=/i.test(param)).length === 1;
              });
            }

            // Returns "encrypted", "clear", or "raw". "raw" means the tree holds
            // nothing encrypted except empty flagged signed containers, so the
            // caller must withhold unless classifyRawMessageEncryption on the
            // stored message returns "clear". Callers must never refetch with
            // examineEncryptedParts to fill such a container: that decrypts nested
            // encrypted content.
            function classifyMimeMessageEncryption(part) {
              if (!part) return "clear";
              const contentTypes = getMimePartContentTypes(part);
              const states = contentTypes.map(classifyMimeContentType);
              if (states.some(state => state === "encrypted" || state === "unknown")) return "encrypted";
              const needsRaw = isEmptyFlaggedSignedContainer(part, contentTypes);
              if (part.isEncrypted && !needsRaw) return "encrypted";
              const isHtml = contentTypes.some(value => parseRawMimeHeaderValue(value).value === "text/html");
              if (hasInlinePgpArmor(part.body, isHtml ? part.body : null)) return "encrypted";
              let result = needsRaw ? "raw" : "clear";
              for (const child of Array.isArray(part.parts) ? part.parts : []) {
                const state = classifyMimeMessageEncryption(child);
                if (state === "encrypted") return "encrypted";
                if (state === "raw") result = "raw";
              }
              return result;
            }

            // BEGIN STRICT RAW MIME GATE
            // The signed raw path only classifies MIME that every parser reads
            // the same way. Each round of review found another construct that
            // libmime reads differently from our parser (parameter quoting,
            // RFC 2231 forms, boundary separators), so any deviation from this
            // strict grammar withholds the message instead.
            const STRICT_MIME_TOKEN = "[!#$%&'*+.0-9A-Z^_`a-z{|}~-]+";
            const STRICT_MIME_TYPE_HEAD_RE = new RegExp(`^[ \\t]*${STRICT_MIME_TOKEN}/${STRICT_MIME_TOKEN}`);
            const STRICT_MIME_DISPOSITION_HEAD_RE = new RegExp(`^[ \\t]*${STRICT_MIME_TOKEN}`);
            // Some mailers, e.g. Italian certified email (PEC) gateways, send
            // name=Report 2026 (1).pdf unquoted. libmime reads an unquoted value
            // up to the next ';' and trims trailing whitespace
            // (nsMIMEHeaderParamImpl::DoParameterInternal), as
            // parseRawMimeHeaderValue does. Such values, with spaces and
            // parentheses but no quotes or backslashes, are accepted only for
            // name and filename, like their quoted form.
            const STRICT_MIME_NAME_WORD = "[!#$%&'()*+.0-9A-Z^_`a-z{|}~-]+";
            const STRICT_MIME_PARAMETER_RE = new RegExp(
              `[ \\t]*;[ \\t]*(${STRICT_MIME_TOKEN})[ \\t]*=[ \\t]*(${STRICT_MIME_NAME_WORD}(?:[ \\t]+${STRICT_MIME_NAME_WORD})*|"[^"\\\\\\0\\r\\n]*")`, "y"
            );
            const STRICT_MIME_TOKEN_RE = new RegExp(`^${STRICT_MIME_TOKEN}$`);
            const STRICT_MIME_TAIL_RE = /[ \t]*;?[ \t]*$/y;
            // RFC 2231 forms are accepted only for name and filename.
            const STRICT_MIME_RFC2231_KEY_RE = /^(?:name|filename)\*(?:\d+\*?)?$/;
            // Narrower than RFC 2046 bchars: no quotes (mimeVerify strips matching
            // quotes from the boundary), no spaces (folding is normalised
            // differently by each parser), no parentheses or commas (comment and
            // list delimiters in header syntax). "/", ":" and "?" are plain
            // characters in every parser and carry real traffic: Nodemailer's
            // default boundary is "----sinikael-?=_<n>-<id>", SendGrid-style
            // boundaries end in "=_?:", base64-derived ones contain "/".
            // Thunderbird, Outlook, Apple Mail, Gmail, K-9/FairEmail, Evolution and
            // KMail boundaries fit as before. Delimiters are matched literally
            // (indexOf, or a pattern built with escapeRawMimeRegExp).
            const STRICT_MIME_BOUNDARY_RE = /^[A-Za-z0-9_.=+\-/:?]{1,70}$/;
            const STRICT_MIME_LINE_RE = /([^\r\n]*)(\r\n|\n|\r|$)/y;
            const STRICT_MIME_SINGLE_HEADERS = ["content-type", "content-disposition", "content-transfer-encoding", "content-name", "x-sun-data-name"];

            function isRawMimeNameParameter(key) {
              return key === "name" || key === "filename";
            }

            function isStrictRawMimeParameterValue(key, value) {
              return isRawMimeNameParameter(key) || value.startsWith("\"") || STRICT_MIME_TOKEN_RE.test(value);
            }

            function isSafeRawMimeEncodedName(value) {
              if (!value.includes(RAW_MIME_ENCODED_WORD_MARKER) ||
                  /[^\x09\x20-\x7E]/.test(value) || RAW_MIME_PERCENT_ESCAPE_RE.test(value)) return false;
              const decoded = decodeRawMimeEncodedWords(value, { strict: true });
              if (!decoded || /[\x00-\x1F\x7F-\x9F]/.test(decoded)) return false;
              const compact = decoded.trim().replace(/[ \t"]/g, "");
              return !!compact && !compact.includes(RAW_MIME_ENCODED_WORD_MARKER) &&
                !RAW_MIME_PERCENT_ESCAPE_RE.test(compact) && !RAW_MIME_CRYPTO_TYPE_RE.test(compact) &&
                !RAW_MIME_CRYPTO_NAME_RE.test(compact) && !RAW_MIME_PROTECTED_NAME_RE.test(compact);
            }

            function isStrictRawMimeStructuredValue(value, headRe) {
              const head = headRe.exec(value);
              if (!head) return false;
              let index = head[0].length;
              const seen = new Set();
              for (;;) {
                STRICT_MIME_PARAMETER_RE.lastIndex = index;
                const match = STRICT_MIME_PARAMETER_RE.exec(value);
                if (!match) break;
                const key = match[1].toLowerCase();
                if (seen.has(key) || (key.includes("*") && !STRICT_MIME_RFC2231_KEY_RE.test(key))) return false;
                if (!isStrictRawMimeParameterValue(key, match[2])) return false;
                if (match[2].includes(RAW_MIME_ENCODED_WORD_MARKER) && !isRawMimeNameParameter(key)) {
                  // A literal "=?" can also be part of a strict boundary.
                  if (key !== "boundary" || /=\?[^?]*\?[bq]\?/i.test(match[2])) return false;
                }
                seen.add(key);
                index = STRICT_MIME_PARAMETER_RE.lastIndex;
              }
              STRICT_MIME_TAIL_RE.lastIndex = index;
              if (!STRICT_MIME_TAIL_RE.test(value)) return false;
              // Continuations must be complete and decodable, and a plain form
              // next to them must name the same file.
              for (const base of ["name", "filename"]) {
                const out = { names: [], undecodable: false };
                collectRawMimeParameterNames(value, base, out);
                if (out.undecodable || new Set(out.names).size > 1 ||
                    out.names.some(name => name.includes(RAW_MIME_ENCODED_WORD_MARKER) && !isSafeRawMimeEncodedName(name))) return false;
              }
              return true;
            }

            function isStrictlyWellFormedRawMime(rawBytes, depth = 0, defaultType = "text/plain") {
              if (depth > 10) return false;
              const raw = rawMimeToByteString(rawBytes);
              // Header lines end with CRLF or LF; the block ends at the first
              // empty line.
              const headerLines = [];
              let pos = 0;
              let bodyStart = -1;
              while (bodyStart < 0) {
                STRICT_MIME_LINE_RE.lastIndex = pos;
                const match = STRICT_MIME_LINE_RE.exec(raw);
                if (match[2] === "\r") return false;
                if (match[1] === "") {
                  bodyStart = STRICT_MIME_LINE_RE.lastIndex;
                } else {
                  if (match[2] === "") return false; // no empty line ends the headers
                  headerLines.push(match[1]);
                  pos = STRICT_MIME_LINE_RE.lastIndex;
                }
              }
              const headers = Object.create(null);
              let current = null;
              for (const line of headerLines) {
                // No C0 control other than HT, and no DEL, in any header: libmime
                // may decode escape sequences (e.g. ISO-2022-JP) into a name.
                if (/[\x00-\x08\x0A-\x1F\x7F]/.test(line)) return false;
                if (/^[ \t]/.test(line)) {
                  if (!current) return false;
                  current.value += line;
                  continue;
                }
                // RFC 5322 field name: printable US-ASCII except ':'.
                const match = /^([!-9;-~]+):(.*)$/.exec(line);
                if (!match) return false;
                current = { value: match[2] };
                const name = match[1].toLowerCase();
                (headers[name] ||= []).push(current);
              }
              const value = name => headers[name]?.[0]?.value;
              if (STRICT_MIME_SINGLE_HEADERS.some(name => (headers[name] || []).length > 1)) return false;
              const contentTypeValue = value("content-type");
              const dispositionValue = value("content-disposition");
              // The classifier and extractors read these headers through
              // parseRawMimeHeaders, which normalises folding differently; both
              // readings must give the same type and parameters.
              const collapsedHeaders = parseRawMimeHeaders(raw.slice(0, bodyStart));
              for (const [name, own] of [["content-type", contentTypeValue], ["content-disposition", dispositionValue]]) {
                if (own === undefined) continue;
                const mine = parseRawMimeHeaderValue(own);
                const theirs = parseRawMimeHeaderValue(getRawMimeHeader(collapsedHeaders, name));
                const keys = Object.keys(mine.params);
                if (mine.value !== theirs.value || keys.length !== Object.keys(theirs.params).length ||
                    keys.some(key => mine.params[key] !== theirs.params[key])) return false;
              }
              const encoding = (value("content-transfer-encoding") ?? "7bit").trim().toLowerCase();
              if (contentTypeValue !== undefined &&
                  !isStrictRawMimeStructuredValue(contentTypeValue, STRICT_MIME_TYPE_HEAD_RE)) return false;
              if (dispositionValue !== undefined &&
                  !isStrictRawMimeStructuredValue(dispositionValue, STRICT_MIME_DISPOSITION_HEAD_RE)) return false;
              if (!/^(?:7bit|8bit|binary|base64|quoted-printable)$/.test(encoding)) return false;
              for (const header of ["content-name", "x-sun-data-name"]) {
                const name = value(header) ?? "";
                if (/[\\"\0]/.test(name) ||
                    (name.includes(RAW_MIME_ENCODED_WORD_MARKER) && !isSafeRawMimeEncodedName(name))) return false;
              }
              if (value("x-sun-charset")?.includes(RAW_MIME_ENCODED_WORD_MARKER)) return false;

              const contentType = parseRawMimeHeaderValue(contentTypeValue ?? defaultType);
              const body = raw.slice(bodyStart);
              if (contentType.value.startsWith("multipart/")) {
                const boundary = contentType.params.boundary;
                if (!/^(?:7bit|8bit|binary)$/.test(encoding) || !boundary || !STRICT_MIME_BOUNDARY_RE.test(boundary)) return false;
                // Thunderbird's mimeVerify.sys.mjs splits multipart/signed itself
                // with indexOf. So every occurrence of the delimiter anywhere in
                // the body (preamble, parts and epilogue, which include all
                // descendants) must start a line and end at the line break, or
                // be the one closing delimiter. No padding and no lone CR.
                if (/\r(?!\n)/.test(body)) return false;
                const delimiter = `--${boundary}`;
                let closed = false;
                for (let index = body.indexOf(delimiter); index >= 0;
                  index = body.indexOf(delimiter, index + delimiter.length)) {
                  if (closed || (index > 0 && body[index - 1] !== "\n")) return false;
                  const after = body.slice(index + delimiter.length, index + delimiter.length + 4);
                  if (/^--(?:\r\n|\n|$)/.test(after)) closed = true;
                  else if (!/^(?:\r\n|\n)/.test(after)) return false;
                }
                if (!closed) return false;
                const parts = splitRawMimeMultipartBody(body, boundary);
                const childType = getRawMimeDefaultChildType(contentType.value);
                return parts.length > 0 && parts.every(part => isStrictlyWellFormedRawMime(part, depth + 1, childType));
              }
              if (RAW_MIME_EMBEDDED_MESSAGE_TYPES.has(contentType.value)) {
                // RFC 2046 forbids encoding these, and older Thunderbird does not
                // decode them, so an encoded one parses differently in libmime.
                if (!/^(?:7bit|8bit|binary)$/.test(encoding)) return false;
                return isStrictlyWellFormedRawMime(body, depth + 1);
              }
              return true;
            }
            // END STRICT RAW MIME GATE

            // A line libmime's untyped-text class decodes into an attachment whose
            // name could make it an embedded message or encrypted data. BinHex
            // hides the name inside the encoded data, so any BinHex block counts.
            function hasRawMimeEncodedProtectedFile(text) {
              return String(text || "").split(/\r\n|\n|\r/).some(line => {
                if (line.startsWith("(This file must be converted with BinHex")) return true;
                const name = /^begin [0-7]{3,4} (.+)$/.exec(line)?.[1] ?? /^=ybegin .*\bname=(.*)$/.exec(line)?.[1];
                return name !== undefined && RAW_MIME_PROTECTED_NAME_RE.test(name.trim());
              });
            }

            // options.defaultType: type of a part without Content-Type.
            // options.embeddedRoot: rawBytes is the whole of an embedded message.
            // options.insideEmbedded: rawBytes is in an embedded message.
            // options.signedRaw: require the strict libmime-differential checks
            // for withheld clear-signed content or direct-send preflight
            // (names, embedded roots, encoded files, header syntax). Other
            // callers keep the 0.9.1 classification.
            // options.rejectTruncatedHtml: direct sends require complete HTML
            // classification and quoting, including the clear-signed raw fallback.
            function classifyRawMessageEncryption(rawBytes, depth = 0, options = {}) {
              const defaultType = options.defaultType || "text/plain";
              const insideEmbedded = options.insideEmbedded === true;
              const signedRaw = options.signedRaw === true;
              const rejectTruncatedHtml = options.rejectTruncatedHtml === true;
              try {
                if (depth > 10) return "unknown";
                const raw = rawMimeToByteString(rawBytes);
                if (signedRaw && depth === 0 && !isStrictlyWellFormedRawMime(raw)) return "unknown";
                if (hasInlinePgpArmor(raw)) return "encrypted";
                const split = findRawMimeHeaderBodySplit(raw);
                if (!split) return "unknown";
                const headers = parseRawMimeHeaders(split.header);
                const lines = split.header.replace(/(?:\r\n|\r|\n)[ \t]+/g, " ").split(/\r\n|\r|\n/);
                // libmime ends headers at the first empty line under any line
                // terminator, so an empty line inside the block is ambiguous.
                if (signedRaw && split.header !== "" && lines.some(line => !line)) return "unknown";
                if (lines.some(line => line && !/^[!-9;-~]+:/.test(line)) ||
                    (headers["content-type"] || []).length > 1 ||
                    (headers["content-transfer-encoding"] || []).length > 1) return "unknown";
                if (headers["content-type"] && !headers["content-type"][0]) return "unknown";
                const contentTypeValue = getRawMimeHeader(headers, "content-type") || defaultType;
                const state = classifyMimeContentType(contentTypeValue);
                if (state === "encrypted" || state === "unknown") return state;
                // libmime gives a part with no or a generic type the class its
                // name suggests, and creates an embedded message root without
                // MIME-Version or Content-Type with no type at all. Withhold
                // whenever such a name could select a message or S/MIME class.
                const untyped = !headers["content-type"];
                const names = getRawMimeNames(headers);
                const hasNameHint = names.undecodable || names.names.length > 0;
                if (signedRaw && options.embeddedRoot && untyped && !headers["mime-version"]) {
                  // A pre-MIME embedded message must be plain text; a transfer
                  // encoding there could carry opaque data libmime classes by name.
                  const rootEncoding = getRawMimeHeader(headers, "content-transfer-encoding").trim().toLowerCase();
                  if (hasNameHint || !/^(?:7bit|8bit|binary)?$/.test(rootEncoding)) return "unknown";
                }
                const typeValue = parseRawMimeHeaderValue(contentTypeValue).value;
                if (signedRaw && (untyped || RAW_MIME_NAME_TYPED_CONTENT_TYPES.has(typeValue)) &&
                    (names.undecodable || names.names.some(name => RAW_MIME_PROTECTED_NAME_RE.test(name)))) {
                  return "unknown";
                }
                // An embedded message part's own name also withholds when it
                // stands for S/MIME or PGP data, or cannot be decoded.
                if (signedRaw && RAW_MIME_EMBEDDED_MESSAGE_TYPES.has(typeValue) &&
                    (names.undecodable || names.names.some(name => RAW_MIME_PROTECTED_DATA_NAME_RE.test(name)))) {
                  return "unknown";
                }
                const contentType = parseRawMimeHeaderValue(contentTypeValue);
                const encoding = getRawMimeHeader(headers, "content-transfer-encoding").trim().toLowerCase();
                if (!/^(?:7bit|8bit|binary|base64|quoted-printable)?$/.test(encoding)) return "unknown";
                if (contentType.value.startsWith("multipart/")) {
                  const boundary = contentType.params.boundary;
                  if (!boundary || !/^(?:7bit|8bit|binary)?$/i.test(encoding) ||
                      splitRawMimeHeaderParameters(contentTypeValue).slice(1).filter(param => /^boundary\s*=/i.test(param)).length !== 1 ||
                      !new RegExp("(?:^|\\r\\n|\\r|\\n)--" + escapeRawMimeRegExp(boundary) + "--[ \\t]*(?:\\r\\n|\\r|\\n|$)").test(split.body)) {
                    return "unknown";
                  }
                  const parts = splitRawMimeMultipartBody(split.body, boundary);
                  if (!parts.length) return "unknown";
                  const childType = getRawMimeDefaultChildType(contentType.value);
                  const states = parts.map(part => classifyRawMessageEncryption(part, depth + 1, {
                    defaultType: childType,
                    insideEmbedded,
                    signedRaw,
                    rejectTruncatedHtml,
                  }));
                  return states.includes("encrypted") ? "encrypted" : states.includes("unknown") ? "unknown" : "clear";
                }
                if (encoding === "base64" && split.body.trim() && !isValidBase64(split.body.replace(/\s/g, ""))) return "unknown";
                if (encoding === "quoted-printable" && /=(?![0-9a-f]{2}|\r\n|\r|\n)/i.test(split.body)) return "unknown";
                const bytes = decodeRawMimeTransferBody(split.body, encoding, { strictBase64: true });
                if (!bytes) return "unknown";
                const decoded = rawMimeToByteString(bytes);
                if (hasInlinePgpArmor(decoded)) return "encrypted";
                // Embedded messages are classified as whole messages, as libmime
                // renders them.
                if (RAW_MIME_EMBEDDED_MESSAGE_TYPES.has(contentType.value)) {
                  // Same rule as the strict gate on the signed raw path.
                  if (signedRaw && !/^(?:7bit|8bit|binary)?$/.test(encoding)) return "unknown";
                  return classifyRawMessageEncryption(decoded, depth + 1, { embeddedRoot: true, insideEmbedded: true, signedRaw, rejectTruncatedHtml });
                }
                if (contentType.value.startsWith("text/")) {
                  const charsetParams = splitRawMimeHeaderParameters(contentTypeValue).slice(1)
                    .filter(param => /^charset(?:\*[^=\s]*)?\s*=/i.test(param));
                  if (charsetParams.length > 1 || (charsetParams.length &&
                      (!/^charset\s*=/i.test(charsetParams[0]) || !contentType.params.charset))) return "unknown";
                  const text = decodeRawMimeTextPart({ headers, body: split.body, contentType: { value: "text/plain" } });
                  if (!text || text.charsetFallback) return "unknown";
                  if (signedRaw && (untyped || insideEmbedded) && hasRawMimeEncodedProtectedFile(text.text)) return "unknown";
                  const isHtml = contentType.value === "text/html";
                  if (rejectTruncatedHtml && isHtml && truncateHtmlForParsing(text.text).truncated) return "unknown";
                  if (hasInlinePgpArmor(text.text, isHtml ? text.text : null)) return "encrypted";
                  // Match the structured-body check: invisible characters and HTML
                  // markup must not hide a standalone armor line.
                  if (hasInlinePgpArmor(stripInvisibleCharacters(text.text))) return "encrypted";
                  if (isHtml) {
                    // A presentation-size limit is not a complete inspection of
                    // the stored snapshot. Reads can use the whole-snapshot
                    // indicator tier; direct sends already refuse this above.
                    if (signedRaw && truncateHtmlForParsing(text.text).truncated) return "unknown";
                    let visible;
                    try {
                      visible = stripHtml(text.text, true);
                    } catch {
                      return "unknown"; // No reliable HTML classification.
                    }
                    if (hasInlinePgpArmor(visible, text.text)) return "encrypted";
                  }
                }
                return contentType.value ? "clear" : "unknown";
              } catch {
                return "unknown";
              }
            }

            // The read-only fallback below is deliberately independent of MIME
            // tree/boundary parsing. Source audit: mailnews/mime/src/ in
            // https://hg.mozilla.org/releases/comm-esr128/file/tip/mailnews/mime/src/
            // https://hg.mozilla.org/releases/comm-esr140/file/tip/mailnews/mime/src/
            // https://hg.mozilla.org/releases/comm-release/file/THUNDERBIRD_153_0_RELEASE/mailnews/mime/src/
            // mimei.cpp: mime_find_class selects CMS/PGP handlers by media type
            // and protocol; mime_create also consults file_type_fn for untyped
            // and generic parts. These are indicators, not proof of encryption.

            // Only interpret ASCII quoted strings and balanced (possibly nested)
            // comments. mimehdrs.cpp: MimeHeaders_get_name tries disposition's
            // filename, type's name, Content-Name, then X-Sun-Data-Name; it strips
            // continuations, unescapes and decodes encoded words. Its parameter
            // service also handles RFC 2231. Leave encoded words in place for
            // the field-specific checks below, and reject ones hidden in comments.
            function normalizeRawReadMimeValue(value) {
              if (/[^\x09\x20-\x7E]|\\/.test(value) || RAW_MIME_PERCENT_ESCAPE_RE.test(value)) return null;
              let normalized = "";
              let commentDepth = 0;
              let quoted = false;
              for (let i = 0; i < value.length; i++) {
                const char = value[i];
                if (commentDepth) {
                  if (value.startsWith(RAW_MIME_ENCODED_WORD_MARKER, i)) return null;
                  if (char === "(") commentDepth++;
                  else if (char === ")") commentDepth--;
                } else if (char === '"') {
                  quoted = !quoted;
                  normalized += char;
                } else if (!quoted && char === "(") {
                  commentDepth++;
                } else if (!quoted && char === ")") {
                  return null;
                } else {
                  normalized += char;
                }
              }
              return commentDepth || quoted ? null : normalized.trim();
            }

            const RAW_READ_ARMOR_TAIL_LENGTH = 16;
            const RAW_READ_HTML_HYPHEN_CODEPOINT = 45;
            const RAW_READ_ARMOR_PREFIX_RE = /-(?:b(?:e(?:g(?:i(?:n(?:p(?:g)?)?)?)?)?)?|e(?:n(?:d(?:p(?:g)?)?)?)?)?$/;
            // TextDecoder canonical names, not MIME label aliases. UTF-8 and
            // these single-byte encodings keep ASCII separate from other text.
            // Other multibyte encodings can put ASCII-valued trail bytes inside
            // invisible characters (for example GB18030), masking byte armor.
            const RAW_READ_BYTE_SCAN_CHARSETS = new Set([
              "utf-8", "ibm866", "iso-8859-2", "iso-8859-3", "iso-8859-4",
              "iso-8859-5", "iso-8859-6", "iso-8859-7", "iso-8859-8", "iso-8859-8-i",
              "iso-8859-10", "iso-8859-13", "iso-8859-14", "iso-8859-15", "iso-8859-16",
              "koi8-r", "koi8-u", "macintosh", "windows-874", "windows-1250",
              "windows-1251", "windows-1252", "windows-1253", "windows-1254",
              "windows-1255", "windows-1256", "windows-1257", "windows-1258",
              "x-mac-cyrillic",
            ]);

            // A bounded rolling indicator, not a display parser. Ignoring
            // non-ASCII/control bytes also covers UTF-8 invisible characters
            // and UTF-16/32 NULs around ASCII armor. Preserve line breaks unless
            // folding occurs inside a marker already begun on the previous line;
            // an ordinary closing "-----" must not join the next line's prose.
            function hasRawReadPgpArmor(chunks) {
              let tail = "";
              let commentOpenerLength = 0;
              let reference = "";
              let radix = 0;
              let referenceValue = 0;
              let referenceDigits = false;
              for (const chunk of chunks) {
                for (const char of chunk) {
                  // enigmailMessengerOverlay.js checks DOM textContent for
                  // armor, after libmime charset conversion and HTML parsing.
                  // Do not duplicate a renderer (parseVisibleHtml also truncates
                  // at its display limit). Fail closed when markup, an entity,
                  // or a stateful charset escape can change an armor prefix.
                  // This also covers comments, malformed tags and long tags:
                  // their exact interpretation is deliberately not guessed.
                  if (char === "<" || char === "&" || char === "\x1B") {
                    if ((RAW_READ_ARMOR_PREFIX_RE.test(tail) && commentOpenerLength < 3) ||
                        (char === "\x1B" && (reference || radix))) return true;
                  }
                  // A real comment opener (e.g. Outlook's "<!--<![endif]-->")
                  // can end in dashes without rendering them. Track contiguous
                  // raw punctuation because the normalized tail joins gaps.
                  if (char === "<") commentOpenerLength = 1;
                  else if ((commentOpenerLength === 1 && char === "!") ||
                      (commentOpenerLength >= 2 && commentOpenerLength < RAW_READ_ARMOR_TAIL_LENGTH && char === "-")) {
                    commentOpenerLength++;
                  } else {
                    commentOpenerLength = 0;
                  }
                  // A numeric HTML reference can supply the FIRST ASCII dash,
                  // with no literal prefix. Read only its numeric value, across
                  // chunks, including optional semicolons and leading zeroes.
                  // Other references cannot introduce that ASCII character.
                  if ((reference || radix || char === "&") && ((char >= " " && char <= "~") || char === "\n" || char === "\t")) {
                    if (radix) {
                      const digit = "0123456789abcdef".indexOf(char.toLowerCase());
                      if (digit >= 0 && digit < radix) {
                        // Saturation bounds arbitrarily long numeric references.
                        referenceValue = Math.min(0x110000, referenceValue * radix + digit);
                        referenceDigits = true;
                      } else {
                        if (referenceDigits && referenceValue === RAW_READ_HTML_HYPHEN_CODEPOINT) return true;
                        radix = 0;
                      }
                    } else if (reference === "&" && char === "#") {
                      reference = "&#";
                    } else if (reference === "&#") {
                      referenceValue = 0;
                      referenceDigits = false;
                      if (char === "x" || char === "X") radix = 16;
                      else if (char >= "0" && char <= "9") {
                        radix = 10;
                        referenceValue = Number(char);
                        referenceDigits = true;
                      }
                      reference = "";
                    } else {
                      reference = "";
                    }
                    if (char === "&") { reference = "&"; radix = 0; }
                  }
                  if (char === "\n") {
                    tail = (tail + "\n").slice(-RAW_READ_ARMOR_TAIL_LENGTH);
                  } else if (char === " " || char === "\t") {
                    if (/---(?:b(?:e(?:g(?:i(?:n)?)?)?)?|e(?:n(?:d)?)?)[a-z]*\n$/i.test(tail)) tail = tail.slice(0, -1);
                  } else if (char >= "!" && char <= "~" && char !== '"') {
                    tail = (tail + char.toLowerCase()).slice(-RAW_READ_ARMOR_TAIL_LENGTH);
                    if (char.toLowerCase() === "p" && (tail.endsWith("---beginpgp") || tail.endsWith("---endpgp"))) return true;
                  }
                }
              }
              return referenceDigits && referenceValue === RAW_READ_HTML_HYPHEN_CODEPOINT;
            }

            // Search before adding this decoder found decodeRawMime* helpers.
            // Reuse QP in bounded chunks (retain incomplete escapes). The atob
            // base64 helper rejects native-tolerated junk/interior padding, so it
            // cannot scan a whole snapshot independently of MIME boundaries.
            // mimeenc.cpp in 128/140/153 instead ignores non-alphabet characters
            // and consumes padding per quartet. Scan all four quartet alignments:
            // an encoded leaf's start need not align with preceding raw headers.
            const RAW_READ_INDICATOR_CHUNK_BYTES = 4096;

            function* rawReadEncodedChunks(raw, encoding, offset = 0) {
              if (encoding === "quoted-printable") {
                for (let start = 0; start < raw.length;) {
                  let end = Math.min(start + RAW_READ_INDICATOR_CHUNK_BYTES, raw.length);
                  if (end < raw.length) {
                    if (raw[end - 2] === "=") end -= 2;
                    else if (raw[end - 1] === "=") end--;
                  }
                  yield rawMimeToByteString(decodeRawMimeQuotedPrintableToBytes(raw.slice(start, end)));
                  start = end;
                }
                return;
              }
              const alphabet = "ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789+/=";
              let token = [];
              let chunk = "";
              // Terminal padding also exposes an incomplete final native token.
              for (let i = 0; i < raw.length + 3; i++) {
                const value = alphabet.indexOf(i < raw.length ? raw[i] : "=");
                if (value < 0) continue;
                if (offset > 0) { offset--; continue; }
                token.push(value);
                if (token.length < 4) continue;
                let bits = 0;
                let padding = 0;
                for (const digit of token) {
                  bits = (bits << 6) | (digit & 63);
                  if (digit === 64) padding++;
                }
                chunk += String.fromCharCode((bits >> 16) & 255);
                if (padding < 2) chunk += String.fromCharCode((bits >> 8) & 255);
                if (padding === 0) chunk += String.fromCharCode(bits & 255);
                token = [];
                if (chunk.length >= RAW_READ_INDICATOR_CHUNK_BYTES) { yield chunk; chunk = ""; }
              }
              if (chunk) yield chunk;
            }

            function hasRawMessageReadIndicators(raw) {
              // The caller supplies the COMPLETE stored snapshot, never a prefix
              // or a displayed/truncated body. Control bytes and lone CR create
              // alternative line/header interpretations (mimehdrs.cpp).
              if (!raw || /[\x00-\x08\x0B\x0C\x0E-\x1F\x7F]|\r(?!\n)/.test(raw)) return true;
              const lf = raw.replace(/\r\n/g, "\n");
              if (!lf.startsWith("\n") && !lf.includes("\n\n")) return true; // No complete outer headers.
              const lines = lf.replace(/([^\n])\n[ \t]+/g, "$1 ").split("\n");

              // Inline OpenPGP is also protected. Scan the whole snapshot,
              // including preambles, epilogues, quoted prose and content beyond
              // presentation limits; do not rely on the strict parser's leaves.
              if (hasRawReadPgpArmor([lf])) return true;
              // mimeunty.cpp creates parts from uuencode/yEnc filenames and
              // BinHex (whose filename is opaque). Reuse that existing signal.
              if (hasRawMimeEncodedProtectedFile(raw)) return true;

              let embedded = false;
              let nonIdentity = false;
              const encodings = new Set();
              const charsets = new Set();
              let outerHeaders = true;
              const seenHeaders = new Set();
              const typeHead = new RegExp(`^${STRICT_MIME_TOKEN}[ \\t]*/[ \\t]*${STRICT_MIME_TOKEN}[ \\t]*`);
              const dispositionHead = new RegExp(`^${STRICT_MIME_TOKEN}[ \\t]*`);
              for (const line of lines) {
                // This is a flat scan of header-looking text ANYWHERE, not a
                // walk of MIME parts. A different boundary interpretation must
                // not hide a header, even in an apparent body or epilogue.
                if (!line) outerHeaders = false;
                if (outerHeaders && !/^[!-9;-~]+:/.test(line)) return true;
                if (!/^[!-9;-~]+:/.test(line)) seenHeaders.clear();
                const encodedName = /^begin [0-7]{3,4} (.+)$/.exec(line)?.[1] ?? /^=ybegin .*\bname=(.*)$/.exec(line)?.[1];
                const field = encodedName === undefined
                  ? /(?:^|[ \t])((?:content[ \t]*-[ \t]*(?:type|disposition|transfer[ \t]*-[ \t]*encoding|name)|x[ \t]*-[ \t]*sun[ \t]*-[ \t]*(?:data[ \t]*-[ \t]*name|charset)))[ \t]*:(.*)$/i.exec(line) : null;
                // A sentence mentioning a field is ordinary body text. Folding
                // can join a real field to a delimiter, so retain that case.
                if (field && line.slice(0, field.index).trim() && !line.startsWith("--")) continue;
                // uuencode/yEnc names go through the same native filetype lookup
                // as MimeHeaders_get_name, including signature/certificate names.
                if (!field && encodedName === undefined) continue;
                const name = field ? field[1].toLowerCase() : "content-name";
                if (field && (/[ \t]/.test(name) || seenHeaders.has(name))) return true;
                if (field) seenHeaders.add(name);
                const original = field ? field[2] : encodedName;
                const value = normalizeRawReadMimeValue(original);
                if (value === null || !value) return true;
                // Also check the unquoted reading of protocol/name values. A
                // quoted literal may itself contain comment-looking text; that
                // cannot hide an indicator, but ordinary literal punctuation
                // still uses the original value for lexical validation below.
                const unquoted = normalizeRawReadMimeValue(value.replace(/"/g, ""));
                const compact = (unquoted ?? value).replace(/[ \t"]/g, "").toLowerCase();
                if (RAW_MIME_PERCENT_ESCAPE_RE.test(compact)) return true;
                // mime_find_class and external PGP handlers use case-insensitive
                // types/protocols. Erase quotes/CFWS before looking for *any*
                // S/MIME or PGP spelling, including signature/keys and x- aliases.
                if (RAW_MIME_CRYPTO_TYPE_RE.test(compact) || RAW_MIME_CRYPTO_TYPE_RE.test(value.replace(/[ \t"]/g, ""))) return true;
                if (name === "x-sun-charset") {
                  if (compact.includes(RAW_MIME_ENCODED_WORD_MARKER)) return true;
                  charsets.add(value.replace(/"/g, ""));
                  continue;
                }
                if (name === "content-transfer-encoding") {
                  if (!/^(?:7bit|8bit|binary|base64|quoted-printable)$/.test(compact)) return true;
                  if (!/^(?:7bit|8bit|binary)$/.test(compact)) {
                    nonIdentity = true;
                    encodings.add(compact);
                  }
                  continue;
                }
                if (name === "content-name" || name === "x-sun-data-name") {
                  if (compact.includes(RAW_MIME_ENCODED_WORD_MARKER)) {
                    if (!field || value !== original.trim() || isAmbiguousRawMimeNameHeader(value, false) ||
                        !isSafeRawMimeEncodedName(unquoteRawMimeParameter(value))) return true;
                  }
                  if (RAW_MIME_CRYPTO_NAME_RE.test(compact)) return true;
                  if (RAW_MIME_PROTECTED_NAME_RE.test(compact)) embedded = true;
                  continue;
                }
                const head = (name === "content-type" ? typeHead : dispositionHead).exec(value);
                if (!head) return true;
                const mediaType = head[0].replace(/[ \t]/g, "").toLowerCase();
                if (name === "content-type" && /^(?:message\/|multipart\/digest$)/.test(mediaType)) embedded = true;
                let index = head[0].length;
                const seenParams = new Set();
                for (;;) {
                  // Reuse the existing ASCII parameter lexer, not its MIME
                  // parser or tree validator. Comments have already been read;
                  // quoted boundary punctuation/spaces are intentionally allowed.
                  STRICT_MIME_PARAMETER_RE.lastIndex = index;
                  const param = STRICT_MIME_PARAMETER_RE.exec(value);
                  if (!param) break;
                  const key = param[1].toLowerCase();
                  if (key.includes("*") || key === "smime-type" || seenParams.has(key) ||
                      !isStrictRawMimeParameterValue(key, param[2])) return true;
                  seenParams.add(key);
                  const literal = unquoteRawMimeParameter(param[2]);
                  const normalized = normalizeRawReadMimeValue(literal);
                  const parameter = (normalized ?? literal).replace(/[ \t]/g, "");
                  // Inspect each parameter independently: literal punctuation
                  // in a boundary must not suppress normalization of protocol.
                  if (RAW_MIME_PERCENT_ESCAPE_RE.test(parameter) || RAW_MIME_CRYPTO_TYPE_RE.test(parameter)) return true;
                  const isName = isRawMimeNameParameter(key);
                  if ((literal.includes(RAW_MIME_ENCODED_WORD_MARKER) || parameter.includes(RAW_MIME_ENCODED_WORD_MARKER)) &&
                      (!isName || !isSafeRawMimeEncodedName(literal))) return true;
                  if (key === "protocol" && normalized === null) return true;
                  if (key === "charset") charsets.add(literal);
                  // file_type_fn is platform-dependent. Inspect every name, even
                  // if another name/type would normally take precedence.
                  if (isName) {
                    if (RAW_MIME_CRYPTO_NAME_RE.test(parameter)) return true;
                    if (RAW_MIME_PROTECTED_NAME_RE.test(parameter)) embedded = true;
                  }
                  index = STRICT_MIME_PARAMETER_RE.lastIndex;
                }
                STRICT_MIME_TAIL_RE.lastIndex = index;
                if (!STRICT_MIME_TAIL_RE.test(value)) return true;
              }
              // mimetext.cpp (128/140/153) converts declared charsets, including
              // X-Sun-Charset, before HTML/OpenPGP sees the text. Stateful,
              // legacy multibyte and non-ASCII-compatible encodings need more
              // than a byte indicator scan. Unknown/empty labels likewise cannot
              // establish safety.
              // Reuse TextDecoder's label canonicalization, never its fallback.
              for (const charset of charsets) {
                try {
                  if (!charset.trim() || !RAW_READ_BYTE_SCAN_CHARSETS.has(new TextDecoder(charset).encoding)) return true;
                } catch {
                  return true;
                }
              }
              // mimemdig.cpp defaults children to message/rfc822. mimei.cpp also
              // selects message classes by type or filename. In 128/140,
              // mimemsg.cpp does not decode embedded CTE; 153's parse_begin and
              // parse_buffer decode base64/QP before parsing inner headers.
              // Without a shared tree interpretation, ANY non-identity CTE
              // ANYWHERE can conceal that inner routing, including a sibling's.
              if (embedded && nonIdentity) return true;
              // mimeleaf.cpp/mimeenc.cpp decode ordinary text leaves too. Armor
              // hidden by their transfer encoding is still an indicator. These
              // whole-snapshot scans use no part boundaries or decoded MIME tree.
              for (const encoding of encodings) {
                for (let offset = 0; offset < (encoding === "base64" ? 4 : 1); offset++) {
                  if (hasRawReadPgpArmor(rawReadEncodedChunks(raw, encoding, offset))) return true;
                }
              }
              return false;
            }

            function classifyRawMessageReadSafety(raw) {
              // S4 direct-send preflight must keep using the strict classifier.
              // Only reads may recover an ordinary unusual message, and only
              // after strict UNKNOWN: neither clear nor encrypted is downgraded.
              const strict = classifyRawMessageEncryption(raw, 0, { signedRaw: true });
              if (strict !== "unknown") return strict;
              try {
                return hasRawMessageReadIndicators(rawMimeToByteString(raw)) ? "unknown" : "clear";
              } catch {
                return "unknown";
              }
            }

            // The same signal from Gloda's root headers, before any raw read.
            function isMimeTopLevelMultipartSigned(aMimeMsg) {
              return [].concat(aMimeMsg?.headers?.["content-type"] || [])
                .some(value => parseRawMimeHeaderValue(value).value === "multipart/signed");
            }

            // Reads the stored message of a top-level signed message and applies
            // the signed-message checks. Returns { raw } when it is "clear",
            // otherwise { state } ("encrypted" or "unknown"; read failures are
            // "unknown"). Direct preflight supplies its bounded raw snapshot
            // and deadline so quoting never rereads the original.
            function checkSignedRawMessage(msgHdr, { raw, deadline } = {}) {
              try {
                if (raw === undefined) raw = readBoundedRawMessage(msgHdr, deadline);
              } catch (e) {
                console.error("gzx-mail-mcp: signed message raw read failed:", e);
                return { state: "unknown" };
              }
              if (deadline !== undefined && Date.now() >= deadline) return { state: "unknown" };
              const state = classifyRawMessageEncryption(raw, 0, { signedRaw: true });
              if (deadline !== undefined && Date.now() >= deadline) return { state: "unknown" };
              return state === "clear" ? { raw } : { state };
            }

            // Plain-text body for direct reply/forward quoting while the encrypted
            // message preference applies. Returns null when the message must be
            // withheld, otherwise { body } plus { raw } when the body came from the
            // stored message because Gloda withheld a clear-signed container.
            function getDirectQuoteContent(msgHdr, aMimeMsg, allowEncrypted, rawSnapshot) {
              if (allowEncrypted) return { body: extractPlainTextBody(aMimeMsg) };
              if (!aMimeMsg) return null;
              const state = classifyMimeMessageEncryption(aMimeMsg);
              if (state === "encrypted") return null;
              if (state === "clear") {
                // A signed message Gloda shows with its children still gets the
                // same raw checks as one Gloda withholds.
                if (isMimeTopLevelMultipartSigned(aMimeMsg) && !checkSignedRawMessage(msgHdr, rawSnapshot).raw) return null;
                const body = extractPlainTextBody(aMimeMsg);
                return hasInlinePgpBodyArmor(aMimeMsg, body) ? null : { body };
              }
              const { raw } = checkSignedRawMessage(msgHdr, rawSnapshot);
              if (!raw) return null;
              const part = extractBodyPartFromRawMime(raw, "text");
              const body = !part ? "" : part.isHtml ? stripHtml(part.text) : stripInvisibleCharacters(part.text);
              return hasInlinePgpArmor(body) ? null : { body, raw };
            }

            // BEGIN PROTECTED SUBJECT HELPERS
            // OpenPGP status bits (EnigmailConstants) Thunderbird records in the
            // "enigmail" header property after processing a message: NO_SECKEY,
            // DECRYPTION_INCOMPLETE, DECRYPTION_FAILED, DECRYPTION_OKAY and
            // PGP_MIME_ENCRYPTED.
            const OPENPGP_ENCRYPTION_STATUS_MASK = 0x00000100 | 0x00008000 | 0x00010000 | 0x00020000 | 0x00200000;
            const OUTER_HEADER_MAX_BYTES = 16 * 1024;
            const WITHHELD_SUBJECT = "[Encrypted message]";
            const ENCRYPTED_DISPLAY_ERROR = "Encrypted messages cannot be displayed while encrypted message access is off. Enable \"Allow MCP clients to read encrypted messages\" in the extension options to allow it.";

            /** RFC 2047-decodes a display header, falling back to the raw text. */
            function decodeMimeHeaderValue(value) {
              if (!value) return "";
              try {
                return MailServices.mimeConverter.decodeMimeHeader(value, null, false, true) ?? value;
              } catch {
                return value;
              }
            }

            // Cheap header-level signal: no message content is read.
            function hasRecordedEncryption(msgHdr) {
              try {
                if (typeof msgHdr?.getUint32Property !== "function") return false;
                return (msgHdr.getUint32Property("enigmail") & OPENPGP_ENCRYPTION_STATUS_MASK) !== 0;
              } catch {
                return true;
              }
            }

            // Parses the top-level header block from at most OUTER_HEADER_MAX_BYTES
            // of the stored message. Returns null when it cannot be read in full.
            function readOuterHeaders(msgHdr) {
              let stream = null;
              try {
                const { folder, flags } = msgHdr;
                const { Offline, Partial } = Ci.nsMsgMessageFlags;
                if (folder.server?.type && !isLocalMessageStore(folder) &&
                    (!(flags & Offline) || (flags & Partial))) return null;
                const { offlineMessageSize, messageSize } = msgHdr;
                const storedSize = offlineMessageSize > 0 ? offlineMessageSize : messageSize;
                const readLimit = storedSize > 0 ? Math.min(storedSize, OUTER_HEADER_MAX_BYTES) : OUTER_HEADER_MAX_BYTES;
                stream = openStoredMessageStream(msgHdr);
                let raw = "";
                let split;
                while (raw.length < readLimit && !split) {
                  let available;
                  try {
                    available = stream.available();
                  } catch {
                    break; // Closed at end of stream.
                  }
                  if (available <= 0) break;
                  const chunk = NetUtil.readInputStreamToString(stream, Math.min(available, readLimit - raw.length));
                  if (!chunk) break;
                  raw += chunk;
                  const message = raw.replace(MBOX_ENVELOPE_LINE_RE, "");
                  split = findRawMimeHeaderBodySplit(message);
                  // The legacy stream can extend into a later mbox record.
                  const header = split?.header ?? message;
                  if (/[\r\n]From /.test(header) || (message !== raw && header.startsWith("From "))) return null;
                }
                return split ? parseRawMimeHeaders(split.header) : null;
              } catch {
                return null;
              } finally {
                if (stream) try { stream.close(); } catch { /* ignore */ }
              }
            }

            // The Subject header as transmitted, never the cached database subject.
            function readOuterSubject(msgHdr) {
              const headers = readOuterHeaders(msgHdr);
              if (!headers || (headers.subject || []).length > 1) return null;
              return decodeMimeHeaderValue(getRawMimeHeader(headers, "subject"));
            }

            function withholdProtectedSubject(row, msgHdr) {
              row.subject = readOuterSubject(msgHdr) ?? WITHHELD_SUBJECT;
              delete row.preview;
              row.encryptedContentWithheld = true;
              return row;
            }

            // END PROTECTED SUBJECT HELPERS

            function encryptedMessagePlaceholder(msgHdr, unknown = false) {
              return {
                id: msgHdr.messageId,
                // Cached protected headers may already have been decrypted by Thunderbird.
                subject: WITHHELD_SUBJECT,
                author: "",
                recipients: "",
                ccList: "",
                date: msgHdr.date ? new Date(msgHdr.date / 1000).toISOString() : null,
                tags: getUserTags(msgHdr),
                body: unknown
                  ? "[Message content withheld: encryption status could not be determined. Enable encrypted-message access or open it in Thunderbird.]"
                  : "[Encrypted message content withheld. Enable \"Allow MCP clients to read encrypted messages\" in the extension options to allow access.]",
                bodyIsHtml: false,
                attachments: [],
                encryptedContentWithheld: true,
              };
            }
            // END ENCRYPTED MESSAGE GUARD

            // BEGIN MESSAGE READ TOOLS
            function getMessageReadPrivacyResult({ msgHdr, rawSafety, structuredProtected }) {
              if (isPrivacyOptInEnabled(PREF_ALLOW_ENCRYPTED_MESSAGES)) return null;
              if (msgHdr && hasRecordedEncryption(msgHdr)) return encryptedMessagePlaceholder(msgHdr);
              if (rawSafety !== undefined && rawSafety !== "clear") {
                return encryptedMessagePlaceholder(msgHdr, rawSafety === "unknown");
              }
              return structuredProtected ? encryptedMessagePlaceholder(msgHdr) : null;
            }
