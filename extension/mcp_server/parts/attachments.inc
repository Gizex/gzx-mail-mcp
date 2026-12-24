            function normalizeAttachmentContentType(contentType) {
              return String(contentType || "").split(";", 1)[0].trim().toLowerCase();
            }
            // END MIME CONTENT TYPE HELPER

            // BEGIN OUTBOUND ATTACHMENT CONVERSION
            function inspectComposeAttachments(filePaths) {
              const descs = [];
              const failed = [];
              if (filePaths === undefined || filePaths === null) return { descs, failed };
              if (!Array.isArray(filePaths)) throw new Error("Attachments must be an array");
              if (filePaths.length > MAX_ATTACHMENTS_PER_MESSAGE) {
                throw new Error(`Attachment count ${filePaths.length} exceeds the ${MAX_ATTACHMENTS_PER_MESSAGE} attachment limit`);
              }
              let totalAttachmentBytes = 0;
              for (const entry of filePaths) {
                try {
                  if (typeof entry === "string") {
                    // File path attachment.
                    //
                    // SECURITY: reject paths that point at credentials, system
                    // files, or browser/mail profile data BEFORE touching the
                    // filesystem. This is the LLM-confused-deputy defense:
                    // attacker-controlled email content can prompt-inject an
                    // assistant into calling sendMail with attachments=["/path/to/id_rsa"]
                    // and we never want that to succeed regardless of skipReview.
                    let exportRoots;
                    let canonicalExportRoot;
                    let profileRoots;
                    const attachmentPolicy = {
                      windows: Services.appinfo?.OS === "WINNT",
                      // Conservatively cover case-insensitive macOS volumes.
                      profileCaseInsensitive: ["WINNT", "Darwin"].includes(Services.appinfo?.OS),
                      profileRoots: () => (profileRoots ||= getThunderbirdProfileRoots()),
                      // Evaluated only for an otherwise-safe export-shaped path.
                      exportRoots: () => {
                        if (!exportRoots) {
                          const root = Services.dirsvc.get("TmpD", Ci.nsIFile);
                          canonicalExportRoot = root.clone();
                          // Trust TmpD's canonical location, not symlinks below it.
                          canonicalExportRoot.normalize();
                          root.append("gzx-mail-mcp");
                          canonicalExportRoot.append("gzx-mail-mcp");
                          exportRoots = [root.path, canonicalExportRoot.path];
                        }
                        return exportRoots;
                      },
                    };
                    if (isSensitiveFilePath(entry, attachmentPolicy)) {
                      failed.push(`${entry} (sensitive path blocked)`);
                      continue;
                    }
                    const file = createLocalFile(entry);
                    if (!file.exists()) {
                      failed.push(entry);
                      continue;
                    }
                    let isSymlink;
                    try {
                      isSymlink = file.isSymlink();
                    } catch {
                      failed.push(`${entry} (symlink check failed)`);
                      continue;
                    }
                    if (isSymlink) {
                      failed.push(`${entry} (symlinked path blocked)`);
                      continue;
                    }
                    // POSIX normalize resolves parent symlinks. Windows only
                    // normalizes syntax, so inspect resolved ancestors there too.
                    try {
                      file.normalize();
                    } catch {
                      failed.push(`${entry} (path normalization failed)`);
                      continue;
                    }
                    if (isSensitiveFilePath(file.path, attachmentPolicy)) {
                      failed.push(`${entry} (sensitive path blocked)`);
                      continue;
                    }
                    const exportInfo = getAttachmentExportPathInfo(entry, attachmentPolicy.exportRoots, attachmentPolicy.windows);
                    const resolvedExportInfo = getAttachmentExportPathInfo(file.path, attachmentPolicy.exportRoots, attachmentPolicy.windows);
                    if (exportInfo || resolvedExportInfo) {
                      let expectedPath = entry;
                      if (exportInfo) {
                        const expectedFile = canonicalExportRoot.clone();
                        for (const part of exportInfo.parts) expectedFile.append(part);
                        expectedPath = expectedFile.path;
                      }
                      const expected = attachmentPolicy.windows ? expectedPath.replace(/\\/g, "/").toLowerCase() : expectedPath;
                      const resolved = attachmentPolicy.windows ? file.path.replace(/\\/g, "/").toLowerCase() : file.path;
                      if (expected !== resolved) {
                        failed.push(`${entry} (export path is redirected)`);
                        continue;
                      }
                    }
                    if (Services.appinfo?.OS === "WINNT") {
                      // Windows isSymlink() does not identify junctions. On a
                      // fresh nsIFile, isReadable() forces ResolveAndStat, which
                      // resolves a reparse point before target is read. Check
                      // every ancestor: a regular leaf below a junction is not
                      // itself a reparse point. Refuse redirected paths.
                      for (let component = file.clone(); component; component = component.parent) {
                        // Parents already have normalized syntax. Normalizing a
                        // drive root ("C:" in nsIFile) would expand it to its cwd.
                        if (!component.isReadable()) throw new Error("path resolution failed");
                        const target = component.target;
                        if (!target ||
                            target.replace(/\\/g, "/").toLowerCase() !== component.path.replace(/\\/g, "/").toLowerCase()) {
                          throw new Error("symlinked or junction path blocked");
                        }
                      }
                    }
                    let isRegularFile;
                    try {
                      isRegularFile = file.isFile();
                    } catch {
                      failed.push(`${entry} (file type check failed)`);
                      continue;
                    }
                    if (!isRegularFile) {
                      failed.push(`${entry} (not a regular file)`);
                      continue;
                    }
                    // Size cap mirrors the saved-attachment ceiling and avoids
                    // ballooning outgoing messages when a caller points at a huge file.
                    let fileSize;
                    try {
                      fileSize = file.fileSize;
                    } catch {
                      failed.push(`${entry} (file size check failed)`);
                      continue;
                    }
                    if (!Number.isSafeInteger(fileSize) || fileSize < 0) {
                      failed.push(`${entry} (invalid file size)`);
                      continue;
                    }
                    if (fileSize > MAX_FILE_PATH_ATTACHMENT_BYTES) {
                      failed.push(`${entry} (exceeds ${MAX_FILE_PATH_ATTACHMENT_BYTES / 1024 / 1024}MB size limit)`);
                      continue;
                    }
                    if (fileSize > MAX_TOTAL_ATTACHMENT_BYTES - totalAttachmentBytes) {
                      failed.push(`${entry} (exceeds ${MAX_TOTAL_ATTACHMENT_BYTES / 1024 / 1024}MB aggregate attachment limit)`);
                      continue;
                    }
                    const desc = { url: Services.io.newFileURI(file).spec, name: file.leafName, size: fileSize };
                    descs.push(desc);
                    totalAttachmentBytes += fileSize;
                  } else if (entry && typeof entry === "object" && (entry.base64 || entry.content) && entry.name) {
                    // Inspect base64 without decoding or allocating a file.
                    const b64Data = entry.base64 || entry.content;
                    if (!isValidBase64(b64Data)) {
                      failed.push(`${entry.name} (invalid base64 data)`);
                      continue;
                    }
                    if (b64Data.length > MAX_BASE64_SIZE) {
                      failed.push(`${entry.name} (exceeds ${MAX_BASE64_SIZE / 1024 / 1024}MB size limit)`);
                      continue;
                    }
                    const padding = b64Data.endsWith("==") ? 2 : b64Data.endsWith("=") ? 1 : 0;
                    const decodedSize = (b64Data.length / 4) * 3 - padding;
                    if (decodedSize > MAX_TOTAL_ATTACHMENT_BYTES - totalAttachmentBytes) {
                      failed.push(`${entry.name} (exceeds ${MAX_TOTAL_ATTACHMENT_BYTES / 1024 / 1024}MB aggregate attachment limit)`);
                      continue;
                    }
                    descs.push({ name: entry.name, size: decodedSize, inlineBase64: b64Data,
                      ...(entry.contentType ? { contentType: entry.contentType } : {}) });
                    totalAttachmentBytes += decodedSize;
                  } else {
                    failed.push(typeof entry === "object" ? JSON.stringify(entry) : String(entry));
                  }
                } catch (e) {
                  const label = entry && typeof entry === "object" ? (entry.name || JSON.stringify(entry)) : String(entry);
                  failed.push(`${label} (${e.message || e})`);
                }
              }
              if (failed.length) throw new Error(`Attachments refused: ${failed.join(", ")}`);
              return { descs, failed };
            }

            function readInlineImageFile(image) {
              const file = Services.io.newURI(image.url).QueryInterface(Ci.nsIFileURL).file;
              const stream = Cc["@mozilla.org/network/file-input-stream;1"].createInstance(Ci.nsIFileInputStream);
              try {
                if (file.isSymlink() || !file.isFile()) throw new Error("image path is no longer a regular non-symlink file");
                stream.init(file, -1, 0, 0);
                const bytes = readMessageStreamFully(stream, image.size);
                if (bytes.length !== image.size) throw new Error("image size changed after preflight");
                return bytes;
              } catch (error) {
                throw new Error(`Could not read inlineImages cid:${image.cid}: ${error.message || error}`, { cause: error });
              } finally {
                try { stream.close(); } catch { /* The stream may not have opened. */ }
              }
            }

            // Inspection is shared by both entry paths. Only execution calls this
            // materializer; keep the converter wrapper for draft/reply/forward.
            function materializeAttachmentDescs(descs) {
              const createdTempFiles = [];
              const materialized = [];
              try {
                for (const entry of descs) {
                  if (!entry.inlineBase64 && !entry.cid) {
                    materialized.push(entry);
                    continue;
                  }
                  const b64Data = entry.inlineBase64;
                  let bytes;
                  try {
                    const raw = b64Data
                      ? (typeof atob === "function" ? atob(b64Data) : ChromeUtils.base64Decode(b64Data))
                      : readInlineImageFile(entry);
                    bytes = new Uint8Array(raw.length);
                    for (let i = 0; i < raw.length; i++) bytes[i] = raw.charCodeAt(i);
                  } catch (error) {
                    if (!b64Data) throw error;
                    // Fallback: manual base64 decode (atob may not be available in XPCOM context)
                    try {
                      const lookup = new Uint8Array(256);
                      const chars = "ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789+/";
                      for (let i = 0; i < chars.length; i++) lookup[chars.charCodeAt(i)] = i;
                      // Shape was validated above; remove only legal trailing
                      // padding rather than stripping arbitrary invalid bytes.
                      const clean = b64Data.replace(/=+$/, "");
                      const len = clean.length;
                      const outLen = (len * 3) >> 2;
                      bytes = new Uint8Array(outLen);
                      let p = 0;
                      for (let i = 0; i < len; i += 4) {
                        const a = lookup[clean.charCodeAt(i)];
                        const b = lookup[clean.charCodeAt(i + 1)];
                        const c = lookup[clean.charCodeAt(i + 2)];
                        const d = lookup[clean.charCodeAt(i + 3)];
                        bytes[p++] = (a << 2) | (b >> 4);
                        if (i + 2 < len) bytes[p++] = ((b & 15) << 4) | (c >> 2);
                        if (i + 3 < len) bytes[p++] = ((c & 3) << 6) | d;
                      }
                      bytes = bytes.subarray(0, p);
                    } catch {
                      throw new Error(`${entry.name} (invalid base64 data)`);
                    }
                  }
                  const tmpDir = Services.dirsvc.get("TmpD", Ci.nsIFile);
                  tmpDir.append("gzx-mail-mcp");
                  tmpDir.append("attachments");
                  if (!tmpDir.exists()) {
                    tmpDir.create(Ci.nsIFile.DIRECTORY_TYPE, 0o700);
                  }
                  const tmpFile = tmpDir.clone();
                  // Older file channels can resolve shortcut extensions. Keep
                  // inline image names on the MIME part only.
                  let suffix = ".bin";
                  if (!entry.cid) {
                    let safeName = (entry.name || entry.filename || "attachment").replace(/[^a-zA-Z0-9._-]/g, "_");
                    if (!safeName || safeName === "." || safeName === "..") safeName = "attachment";
                    suffix = `_${safeName}`;
                  }
                  tmpFile.append(`${Date.now()}_${++_tempFileCounter}${suffix}`);
                  // Write via XPCOM binary stream
                  const ostream = Cc["@mozilla.org/network/file-output-stream;1"]
                    .createInstance(Ci.nsIFileOutputStream);
                  // Exclusive creation ensures cleanup only removes this call's files.
                  ostream.init(tmpFile, 0x02 | 0x08 | 0x80, 0o600, 0);
                  createdTempFiles.push(tmpFile);
                  _tempAttachFiles.add(tmpFile.path);
                  let bstream;
                  try {
                    bstream = Cc["@mozilla.org/binaryoutputstream;1"]
                      .createInstance(Ci.nsIBinaryOutputStream);
                    bstream.setOutputStream(ostream);
                    bstream.writeByteArray(bytes, bytes.length);
                  } finally {
                    try { if (bstream) bstream.close(); } finally { ostream.close(); }
                  }
                  const desc = { url: Services.io.newFileURI(tmpFile).spec, name: entry.name || entry.filename, size: tmpFile.fileSize };
                  if (entry.contentType) desc.contentType = entry.contentType;
                  if (entry.cid) desc.cid = entry.cid;
                  materialized.push(desc);
                }
                descsToMsgAttachments(materialized);
                return materialized;
              } catch (error) {
                for (const tmpFile of createdTempFiles) {
                  try {
                    tmpFile.remove(false);
                    _tempAttachFiles.delete(tmpFile.path);
                  } catch (e) {
                    console.warn("gzx-mail-mcp: temporary attachment cleanup failed:", e);
                  }
                }
                throw new Error(`Attachments refused: ${error.message || error}`, { cause: error });
              }
            }

            function filePathsToAttachDescs(filePaths, { dryRun = false } = {}) {
              const inspected = inspectComposeAttachments(filePaths);
              return dryRun ? inspected : { descs: materializeAttachmentDescs(inspected.descs), failed: [] };
            }
            // END OUTBOUND ATTACHMENT CONVERSION

            // BEGIN OUTBOUND INLINE IMAGE HELPERS
            const OUTBOUND_IMAGE_TYPES = {
              png: "image/png", jpg: "image/jpeg", jpeg: "image/jpeg", gif: "image/gif",
              webp: "image/webp", svg: "image/svg+xml", bmp: "image/bmp", ico: "image/x-icon",
              tif: "image/tiff", tiff: "image/tiff", avif: "image/avif", heic: "image/heic",
            };
            const INLINE_IMAGE_REWRITE_ERROR = "inlineImages references exceed the 50 MiB base64-equivalent budget for expanded HTML. Reduce the image sizes or repeated references.";

            // Match actual URL attributes, including unquoted values. Skip
            // comments, raw-text elements and lookalikes inside other attributes.
            const COMPOSE_HTML_TAG = /<!--[\s\S]*?(?:-->|$)|<(script|style|textarea|title)\b(?:[^"'<>]|"[^"]*"|'[^']*')*>[\s\S]*?(?:<\/\1\s*>|$)|<([a-z][a-z0-9:-]*)(?=[\s/>])((?:[^"'<>]|"[^"]*"|'[^']*')*)>/gi;
            const COMPOSE_HTML_ATTRIBUTE = /([^\s"'<>/=]+)(\s*=\s*(?:"([^"]*)"|'([^']*)'|([^\s"'=<>`]+)))?/g;
            const EMBEDDED_ATTRIBUTE = new Map([["img", "src"], ["a", "href"], ["body", "background"]]);

            function mapInlineImageReferences(body, getUrl) {
              return body.replace(COMPOSE_HTML_TAG, (tag, _rawText, tagName, attributes) => {
                const expected = EMBEDDED_ATTRIBUTE.get(tagName?.toLowerCase());
                if (!expected) return tag;
                const updated = attributes.replace(COMPOSE_HTML_ATTRIBUTE, (attribute, name, assignment, doubleQuoted, singleQuoted, unquoted) => {
                  if (name.toLowerCase() !== expected || !assignment) return attribute;
                  const cid = /^cid:([A-Za-z0-9._@-]+)$/i.exec(doubleQuoted ?? singleQuoted ?? unquoted)?.[1];
                  const url = cid && getUrl(cid);
                  return url ? `${name}="${url}"` : attribute;
                });
                return updated === attributes ? tag : `<${tagName}${updated}>`;
              });
            }

            function validateInlineImageMode(inlineImages, isHtml, skipReview) {
              if (inlineImages === undefined) return false;
              if (!Array.isArray(inlineImages)) throw new Error("inlineImages must be an array");
              if (!inlineImages.length) return false;
              if (skipReview) throw new Error("inlineImages cannot be used with skipReview: true. Open a review window or save a draft.");
              if (isHtml !== true) throw new Error("inlineImages require isHtml: true");
              return true;
            }

            function inspectOutboundParts(attachments, inlineImages, body, { rewriteBody = false } = {}) {
              if (!inlineImages?.length) {
                return { descs: filePathsToAttachDescs(attachments, { dryRun: true }).descs, images: [] };
              }
              const entries = Array.isArray(attachments) ? attachments : attachments == null ? [] : null;
              if (!entries) throw new Error("attachments must be an array");
              if (entries.length + inlineImages.length > MAX_ATTACHMENTS_PER_MESSAGE) {
                throw new Error(`attachments and inlineImages share a ${MAX_ATTACHMENTS_PER_MESSAGE}-part limit`);
              }
              const seen = new Set();
              const plans = inlineImages.map(image => {
                if (!image || typeof image !== "object" || Array.isArray(image) ||
                    Object.keys(image).some(key => !["cid", "name", "contentType", "path", "base64"].includes(key))) {
                  throw new Error("Invalid inlineImages entry. Supply cid and either path or base64.");
                }
                const { cid, name, contentType, path, base64 } = image;
                if (typeof cid !== "string" || !/^[A-Za-z0-9][A-Za-z0-9._@-]{0,199}$/.test(cid)) {
                  throw new Error("inlineImages entry has an invalid cid");
                }
                if (seen.has(cid)) throw new Error(`Duplicate inlineImages cid: ${cid}`);
                seen.add(cid);
                const validString = value => typeof value === "string" && value.trim();
                if ((path === undefined) === (base64 === undefined) ||
                    (path !== undefined && !validString(path)) || (base64 !== undefined && !validString(base64))) {
                  throw new Error(`inlineImages cid:${cid} needs exactly one path or base64 value`);
                }
                if (name !== undefined && (typeof name !== "string" || !name.trim() || /\p{Cc}/u.test(name))) {
                  throw new Error(`inlineImages cid:${cid} has an invalid name`);
                }
                const basename = path?.split(/[\\/]/).pop();
                const imageName = name ?? (basename || cid);
                const guess = filename => OUTBOUND_IMAGE_TYPES[filename?.match(/\.([a-z0-9]+)$/i)?.[1]?.toLowerCase()];
                const type = contentType === undefined ? (guess(imageName) || guess(basename)) : normalizeAttachmentContentType(contentType);
                if (!/^image\/[a-z0-9][a-z0-9.+-]*$/.test(type || "")) {
                  throw new Error(`inlineImages cid:${cid} requires an image/* contentType or a recognizable image extension`);
                }
                return { cid, name: imageName, contentType: type, input: path ?? { name: imageName, contentType: type, base64 } };
              });
              const references = new Map();
              mapInlineImageReferences(body || "", cid => {
                if (seen.has(cid)) references.set(cid, (references.get(cid) || 0) + 1);
              });
              for (const cid of seen) {
                if (!references.has(cid)) throw new Error(`inlineImages cid:${cid} must be referenced in the HTML body`);
              }
              // Inspect all parts together before decoding, reading image data or writing temp files.
              const { descs } = filePathsToAttachDescs([...entries, ...plans.map(image => image.input)], { dryRun: true });
              let expandedBytes = 0;
              const images = descs.slice(entries.length).map((desc, index) => {
                const { cid, name, contentType } = plans[index];
                const imageDesc = { ...desc, cid, name, contentType };
                if (rewriteBody) {
                  const filename = encodeURIComponent(name).replace(/['()*]/g, char => `%${char.charCodeAt(0).toString(16).toUpperCase()}`);
                  imageDesc.dataPrefix = `data:${contentType};filename=${filename};base64,`;
                  expandedBytes += references.get(cid) * (imageDesc.dataPrefix.length + getBase64EncodedSize(desc.size));
                  if (expandedBytes > getBase64EncodedSize(MAX_TOTAL_ATTACHMENT_BYTES)) throw new Error(INLINE_IMAGE_REWRITE_ERROR);
                }
                return imageDesc;
              });
              return { descs: descs.slice(0, entries.length), images };
            }

            function rewriteInlineImageUrls(body, images) {
              if (!images.length) return body;
              const urls = new Map();
              for (const image of images) {
                const base64 = image.inlineBase64 ?? encodeByteStringToBase64(readInlineImageFile(image));
                urls.set(image.cid, image.dataPrefix + base64);
              }
              return mapInlineImageReferences(body, cid => urls.get(cid));
            }
            // END OUTBOUND INLINE IMAGE HELPERS

            /**
             * Converts attachment descriptors to nsIMsgAttachment objects.
             * Shared by the new-compose path (composeFields.addAttachment),
             * the reply/forward observer path (addAttachmentsToComposeWindow),
             * sendThroughCompose (windowless send) and sendMessageDirectly (drafts).
             */
            // BEGIN NATIVE ATTACHMENT CONVERSION
            function descsToMsgAttachments(attachDescs) {
              const result = [];
              for (const desc of attachDescs) {
                if (desc.msgAttachment) {
                  result.push(desc.msgAttachment);
                  continue;
                }
                try {
                  const att = Cc["@mozilla.org/messengercompose/attachment;1"]
                    .createInstance(Ci.nsIMsgAttachment);
                  att.url = desc.url;
                  att.name = desc.name;
                  if (desc.size != null) att.size = desc.size;
                  if (desc.contentType) att.contentType = desc.contentType;
                  if (desc.cid) att.contentId = desc.cid;
                  desc.msgAttachment = att;
                  result.push(att);
                } catch (e) {
                  throw new Error(`Attachment refused: ${desc.url || desc.name} (${e.message || e})`, { cause: e });
                }
              }
              return result;
            }

            function addAttachmentsToComposeWindow(composeWin, attachDescs) {
              if (!attachDescs.length) return;
              if (!composeWin || typeof composeWin.AddAttachments !== "function") {
                throw new Error("Cannot add attachments to the compose window");
              }
              const attachList = descsToMsgAttachments(attachDescs);
              if (attachList.length > 0) {
                // Caller's try/catch (or fire-and-forget caller) is responsible for
                // surfacing failures — do not swallow here.
                composeWin.AddAttachments(attachList);
              }
            }

            // END NATIVE ATTACHMENT CONVERSION

            function splitAddressHeader(header) {
              return (header || "").match(/(?:[^,"]|"[^"]*")+/g) || [];
            }

            function extractAddressEmail(address) {
              return (address.match(/<([^>]+)>/)?.[1] || address.trim()).toLowerCase();
            }

            function mergeAddressHeaders(...headers) {
              const seen = new Set();
              const merged = [];
              for (const header of headers) {
                for (const raw of splitAddressHeader(header)) {
                  const address = raw.trim();
                  if (!address) continue;
                  const email = extractAddressEmail(address);
                  if (seen.has(email)) continue;
                  seen.add(email);
                  merged.push(address);
                }
              }
              return merged.join(", ");
            }

            function getReplyAllCcRecipients(msgHdr, folder) {
              const ownAccount = MailServices.accounts.findAccountForServer(folder.server);
              const ownEmails = new Set();
              if (ownAccount) {
                for (const identity of ownAccount.identities) {
                  if (identity.email) ownEmails.add(identity.email.toLowerCase());
                }
              }

              const allRecipients = [
                ...splitAddressHeader(msgHdr.recipients),
                ...splitAddressHeader(msgHdr.ccList)
              ]
                .map(r => r.trim())
                .filter(r => r && (ownEmails.size === 0 || !ownEmails.has(extractAddressEmail(r))));

              const seen = new Set();
              const uniqueRecipients = allRecipients.filter(r => {
                const email = extractAddressEmail(r);
                if (seen.has(email)) return false;
                seen.add(email);
                return true;
              });

              return uniqueRecipients.join(", ");
            }

            function getIdentityAutoRecipientHeader(identity, kind) {
              if (!identity) return "";
              try {
                if (kind === "cc") {
                  return identity.doCc ? (identity.doCcList || "") : "";
                }
                if (kind === "bcc") {
                  return identity.doBcc ? (identity.doBccList || "") : "";
                }
              } catch {}
              return "";
            }

            function applyComposeRecipientOverrides(composeWin, identity, to, cc, bcc) {
              if (!composeWin) return;
              const overrides = { identityKey: null };
              if (to) overrides.to = to;
              if (cc) overrides.cc = mergeAddressHeaders(getIdentityAutoRecipientHeader(identity, "cc"), cc);
              if (bcc) overrides.bcc = mergeAddressHeaders(getIdentityAutoRecipientHeader(identity, "bcc"), bcc);
              if (Object.keys(overrides).length === 1) return;

              if (typeof composeWin.SetComposeDetails === "function") {
                composeWin.SetComposeDetails(overrides);
                return;
              }

              const fields = composeWin.gMsgCompose?.compFields;
              if (!fields) return;
              if (Object.prototype.hasOwnProperty.call(overrides, "to")) fields.to = overrides.to;
              if (Object.prototype.hasOwnProperty.call(overrides, "cc")) fields.cc = overrides.cc;
              if (Object.prototype.hasOwnProperty.call(overrides, "bcc")) fields.bcc = overrides.bcc;
              if (typeof composeWin.CompFields2Recipients === "function") {
                composeWin.CompFields2Recipients(fields);
              }
            }

            // BEGIN COMPOSE HTML FRAGMENT
            function formatBodyFragmentHtml(body, isHtml, hasInlineImages = false) {
              const formatted = formatBodyHtml(body, isHtml);
              if (!isHtml) return formatted;
              if (!formatted) return "";
              if (!hasInlineImages && truncateHtmlForParsing(formatted).truncated) return escapeHtml(stripHtml(formatted)).replace(/\n/g, "<br>");

              const needsParsing = /<(?:html|body|head)\b/i.test(formatted) || /\bmoz-signature\b/i.test(formatted);
              if (!needsParsing) return formatted;

              try {
                const doc = new DOMParser().parseFromString(formatted, "text/html");
                for (const node of doc.querySelectorAll("div.moz-signature, pre.moz-signature")) {
                  node.remove();
                }
                return doc.body ? doc.body.innerHTML : formatted;
              } catch {
                return formatted;
              }
            }
            // END COMPOSE HTML FRAGMENT

            function moveComposeSelectionToBodyStartIfRange(composeWin) {
              const browser = typeof composeWin?.getBrowser === "function" ? composeWin.getBrowser() : null;
              const editorDoc = browser?.contentDocument;
              const root = editorDoc?.body;
              const selection = typeof editorDoc?.getSelection === "function" ? editorDoc.getSelection() : null;
              let shouldMove = false;
              let moveError = null;

              if (selection) {
                if (selection.isCollapsed) return true;
                shouldMove = true;
              }

              if (shouldMove && root && typeof editorDoc.createRange === "function") {
                try {
                  const range = editorDoc.createRange();
                  range.setStart(root, 0);
                  range.collapse(true);
                  selection.removeAllRanges();
                  selection.addRange(range);
                  return true;
                } catch (e) {
                  moveError = e;
                }
              }

              const editor = typeof composeWin?.GetCurrentEditor === "function" ? composeWin.GetCurrentEditor() : null;
              let editorSelection = null;
              if (!selection && editor) {
                try {
                  editorSelection = editor.selection || null;
                } catch (e) {
                  moveError = e;
                }
              }

              if (!selection && editorSelection) {
                try {
                  if (editorSelection.isCollapsed) return true;
                  shouldMove = true;
                } catch (e) {
                  moveError = e;
                }
              }

              if (!selection && !editorSelection) {
                // Legacy editor-only path does not expose a reliable DOM
                // selection, so anchor defensively before insertHTML.
                shouldMove = true;
              }

              if (shouldMove && editor && typeof editor.beginningOfDocument === "function") {
                try {
                  editor.beginningOfDocument();
                  return true;
                } catch (e) {
                  moveError = e;
                }
              }

              if (shouldMove) {
                console.warn("gzx-mail-mcp: could not anchor compose body insertion; insertHTML may replace selected quote", moveError);
              }
              return !shouldMove;
            }

            function insertReplyBodyIntoComposeWindow(composeWin, body, isHtml, bodyFragment) {
              if (!composeWin || !body) return;
              const fragment = bodyFragment ?? formatBodyFragmentHtml(body, isHtml);
              if (!fragment) return;

              const browser = typeof composeWin.getBrowser === "function" ? composeWin.getBrowser() : null;
              const editorDoc = browser?.contentDocument;
              if (editorDoc && typeof editorDoc.execCommand === "function") {
                // Body-ready can leave the original quote selected. insertHTML
                // replaces active ranges, so anchor only when TB selected text.
                moveComposeSelectionToBodyStartIfRange(composeWin);
                editorDoc.execCommand("insertHTML", false, fragment);
              } else {
                const editor = typeof composeWin.GetCurrentEditor === "function" ? composeWin.GetCurrentEditor() : null;
                if (editor && typeof editor.insertHTML === "function") {
                  moveComposeSelectionToBodyStartIfRange(composeWin);
                  editor.insertHTML(fragment);
                }
              }

              if (composeWin.gMsgCompose) {
                composeWin.gMsgCompose.bodyModified = true;
              }
              if ("gContentChanged" in composeWin) {
                composeWin.gContentChanged = true;
              }
            }

            // BEGIN COMPOSE OPEN DISPATCH
            function shouldUseDirectComposeOpen(compType) {
              return compType === Ci.nsIMsgCompType.ForwardInline;
            }
            // END COMPOSE OPEN DISPATCH

            /**
             * Saves an open compose window to the identity's Drafts folder via
             * Thunderbird's own SaveAsDraft command, then lets TB close the
             * window (gCloseWindowAfterSave -- the same path as "Save" in the
             * close prompt). Going through the compose window keeps the native
             * reply quote, identity signature and References/In-Reply-To.
             *
             * The "message saved to Drafts" alert is suppressed by overriding
             * DisplaySaveFolderDlg on this compose window instance only --
             * never the identity's showSaveMsgDlg pref, which is shared across
             * all windows/identities and would otherwise leak a stuck `false`
             * into unrelated saves (including concurrent ones on the same
             * identity).
             */
            // BEGIN COMPOSE WINDOW DRAFT HELPER
            function saveComposeWindowAsDraft(composeWin, checkAccess = () => {}) {
              return new Promise((resolve) => {
                const SAVE_TIMEOUT_MS = 60000;
                let settled = false;
                let originalWindowState = null;
                let draftURI = null;
                let saveStarted = false;

                const compose = composeWin.gMsgCompose;
                const timer = Cc["@mozilla.org/timer;1"].createInstance(Ci.nsITimer);
                const checkDestination = () => {
                  // Reuse getAccessibleFolder, including its account policy, at
                  // native completion as well as before starting the save.
                  let destinationAllowed = false;
                  try {
                    if (draftURI) {
                      const destination = getAccessibleFolder(draftURI);
                      destinationAllowed = !destination.error &&
                        typeof destination.folder?.getFlag === "function" &&
                        destination.folder.getFlag(Ci.nsMsgFolderFlags.Drafts);
                    }
                  } catch { /* missing/unreadable folder fails closed */ }
                  if (!destinationAllowed) throw new Error("Cannot save reply draft: the compose identity must have an accessible Drafts-flagged destination");
                };

                const stateListener = {
                  QueryInterface: ChromeUtils.generateQI(["nsIMsgComposeStateListener"]),
                  NotifyComposeFieldsReady() {},
                  NotifyComposeBodyReady() {},
                  SaveInFolderDone() {},
                  ComposeProcessDone(aResult) {
                    if (Components.isSuccessCode(aResult)) {
                      settle({ success: true });
                    } else {
                      settle({ error: `Saving reply draft failed (status 0x${(aResult >>> 0).toString(16)})` });
                    }
                  },
                };

                const settle = (result) => {
                  if (settled) return;
                  settled = true;
                  try { timer.cancel(); } catch {}
                  try { compose?.UnregisterStateListener(stateListener); } catch {}
                  try {
                    checkAccess();
                    if (saveStarted) checkDestination();
                  } catch (error) {
                    result = { error: error.message, ...(saveStarted ? { saveOutcome: "uncertain" } : {}) };
                  }
                  if (result.error && originalWindowState) {
                    // A timed-out save can still complete later. Remove our
                    // close/dialog overrides before returning control to the user.
                    try {
                      if (originalWindowState.hasCloseFlag) composeWin.gCloseWindowAfterSave = originalWindowState.closeFlag;
                      else delete composeWin.gCloseWindowAfterSave;
                    } catch {}
                    try {
                      if (originalWindowState.hasDialog) composeWin.DisplaySaveFolderDlg = originalWindowState.dialog;
                      else delete composeWin.DisplaySaveFolderDlg;
                    } catch {}
                  }
                  resolve(result);
                };

                timer.initWithCallback({
                  notify() {
                    settle({ error: "Timed out saving reply draft; the save outcome is uncertain and may still complete. Check Drafts before retrying.", saveOutcome: "uncertain" });
                  }
                }, SAVE_TIMEOUT_MS, Ci.nsITimer.TYPE_ONE_SHOT);

                try {
                  checkAccess();
                  if (!compose || typeof composeWin.SaveAsDraft !== "function") {
                    settle({ error: "Compose window does not support SaveAsDraft" });
                    return;
                  }
                  // Native SaveAsDraft uses the window's current identity, which
                  // may differ from the identity originally requested by the caller.
                  try {
                    draftURI = getIdentityDraftFolderURI(composeWin.gCurrentIdentity || compose.identity);
                  } catch { /* missing/unreadable identity fails closed */ }
                  checkDestination();
                  originalWindowState = {
                    closeFlag: composeWin.gCloseWindowAfterSave,
                    hasCloseFlag: Object.prototype.hasOwnProperty.call(composeWin, "gCloseWindowAfterSave"),
                    dialog: composeWin.DisplaySaveFolderDlg,
                    hasDialog: Object.prototype.hasOwnProperty.call(composeWin, "DisplaySaveFolderDlg"),
                  };
                  // Window-local override: only suppresses the "saved to
                  // Drafts" dialog for this save, leaving identity.showSaveMsgDlg
                  // (and any other in-flight save on the same identity) alone.
                  composeWin.DisplaySaveFolderDlg = () => {};
                  compose.RegisterStateListener(stateListener);
                  composeWin.gCloseWindowAfterSave = true;
                  checkAccess();
                  saveStarted = true;
                  Promise.resolve(composeWin.SaveAsDraft()).catch((e) => {
                    settle({ error: e.toString() });
                  });
                } catch (e) {
                  settle({ error: e.toString() });
                }
              });
            }

            // END COMPOSE WINDOW DRAFT HELPER

            // BEGIN COMPOSE WINDOW OPEN HELPER
            function createComposeWindowHeader(originalHeader) {
              // libmime preserves origMsgHdr in the new window's compose params.
              // A distinct JS implementation supplies a per-opening token without
              // changing the message URI, identity, or any header data. Keep our
              // own QI: returning the native header would discard that identity.
              const header = new Proxy({ QueryInterface: ChromeUtils.generateQI(["nsIMsgDBHdr"]) }, {
                get(target, property) {
                  if (property === "QueryInterface") return target.QueryInterface;
                  if (property === "wrappedJSObject") return header;
                  const value = originalHeader[property];
                  return typeof value === "function" ? value.bind(originalHeader) : value;
                },
                set(_target, property, value) {
                  originalHeader[property] = value;
                  return true;
                },
              });
              return header;
            }

            async function openComposeWindowWithCustomizations(msgComposeParams, originalMsgURI, compType, identity, body, isHtml, to, cc, bcc, attachDescs, {
              afterInsert, checkAccess, customHeaders = [], bodyFragment, checkWarning,
            } = {}) {
              const nativeOpen = shouldUseDirectComposeOpen(compType);
              let releaseOpen = null;
              let nativeOpenStarted = false;
              let recovering = false;
              try {
                if (nativeOpen) {
                  const previousOpen = _composeWindowOpenClaims.get(compType);
                  let resolveOpen;
                  const pendingOpen = new Promise(resolve => { resolveOpen = resolve; });
                  _composeWindowOpenClaims.set(compType, pendingOpen);
                  releaseOpen = () => {
                    resolveOpen();
                    if (_composeWindowOpenClaims.get(compType) === pendingOpen) {
                      _composeWindowOpenClaims.delete(compType);
                    }
                    releaseOpen = null;
                  };
                  if (previousOpen) await previousOpen;
                }
                checkAccess?.();
                return await new Promise((resolve) => {
                  const OPEN_TIMEOUT_MS = nativeOpen ? 60000 : 15000;
                  const RECOVERY_TIMEOUT_MS = 15000;
                  const COMPOSE_INIT_EVENT = "compose-window-init";
                  let settled = false;
                  let matchedWindow = null;
                  let pendingStateListener = null;
                  let pendingStateCompose = null;
                  let recoveryTimer = null;
                  const openingHeader = nativeOpen ? createComposeWindowHeader(msgComposeParams.origMsgHdr) : null;
                  const initListeners = new Map();

                  const ownsNativeWindow = win => {
                    const header = win?.arguments?.[0]?.origMsgHdr;
                    return (header?.wrappedJSObject || header) === openingHeader;
                  };

                  const stopObserving = () => {
                    try { Services.ww.unregisterNotification(windowObserver); } catch {}
                    for (const [win, listener] of initListeners) {
                      try { win.removeEventListener(COMPOSE_INIT_EVENT, listener, true); } catch {}
                    }
                    initListeners.clear();
                  };

                  const completeOpening = () => {
                    stopObserving();
                    try { recoveryTimer?.cancel(); } catch {}
                    recoveryTimer = null;
                    recovering = false;
                    if (releaseOpen) releaseOpen();
                  };

                  const finish = (result) => {
                    if (settled) return;
                    settled = true;
                    try { timeout.cancel(); } catch {}
                    // Unregister any dangling state listener so a late
                    // NotifyComposeBodyReady cannot mutate the compose window
                    // after we have already resolved (e.g. after a timeout).
                    if (pendingStateListener && pendingStateCompose) {
                      try { pendingStateCompose.UnregisterStateListener(pendingStateListener); } catch {}
                    }
                    pendingStateListener = null;
                    pendingStateCompose = null;
                    if (nativeOpenStarted && !matchedWindow) {
                      // The opener may still produce a window. Drain its init or
                      // close notification before opening the next review, but
                      // never block the queue indefinitely. Its unique header
                      // keeps it ineligible even after this recovery period.
                      recovering = true;
                      try {
                        recoveryTimer = Cc["@mozilla.org/timer;1"].createInstance(Ci.nsITimer);
                        recoveryTimer.initWithCallback({ notify: completeOpening }, RECOVERY_TIMEOUT_MS, Ci.nsITimer.TYPE_ONE_SHOT);
                      } catch {
                        completeOpening();
                      }
                    } else {
                      completeOpening();
                    }
                    resolve(result);
                  };

                  const timeout = Cc["@mozilla.org/timer;1"].createInstance(Ci.nsITimer);
                  timeout.initWithCallback({
                    notify() {
                      finish({ error: "Timed out waiting for compose window" });
                    }
                  }, OPEN_TIMEOUT_MS, Ci.nsITimer.TYPE_ONE_SHOT);

                  const maybeCustomizeWindow = (composeWin) => {
                    try {
                      if ((settled && !recovering) || matchedWindow || !composeWin) return;
                      if (composeWin.document?.documentElement?.getAttribute("windowtype") !== "msgcompose") return;
                      if (!composeWin.gMsgCompose) return;
                      if (composeWin.gMsgCompose.originalMsgURI !== originalMsgURI) return;
                      if (composeWin.gComposeType !== compType) return;
                      // Replies retain our exact fields object. URI and type alone
                      // cannot distinguish concurrent replies to the same message.
                      // Native forwards preserve our per-opening header wrapper.
                      if (!nativeOpen && composeWin.gMsgCompose.compFields !== msgComposeParams.composeFields) return;
                      if (nativeOpen && !ownsNativeWindow(composeWin)) return;
                      // When two callers reply to the same message concurrently,
                      // both observers see both compose windows. Skip any window
                      // that has already been claimed by a prior observer so each
                      // call binds to exactly one compose window.
                      if (_claimedComposeWindows.has(composeWin)) return;
                      _claimedComposeWindows.add(composeWin);

                      matchedWindow = composeWin;
                      // Ownership is now fixed; the next native forward may open
                      // while this window is still waiting for its body/editor.
                      completeOpening();
                      // A late abandoned window is left untouched for the user.
                      // It is claimed permanently, but receives no customization.
                      if (settled) return;
                      checkAccess?.();

                      const stateListener = {
                        QueryInterface: ChromeUtils.generateQI(["nsIMsgComposeStateListener"]),
                        NotifyComposeFieldsReady() {},
                        ComposeProcessDone() {},
                        SaveInFolderDone() {},
                        NotifyComposeBodyReady() {
                          // Guard against a late body-ready firing after the
                          // caller already timed out -- don't mutate the compose
                          // window once the promise is settled.
                          if (settled) {
                            try { composeWin.gMsgCompose.UnregisterStateListener(stateListener); } catch {}
                            return;
                          }

                          try {
                            composeWin.gMsgCompose.UnregisterStateListener(stateListener);
                          } catch {}
                          pendingStateListener = null;
                          pendingStateCompose = null;

                          try {
                            checkAccess?.();
                            const warning = checkWarning?.(composeWin);
                            // Native forward windows create their own compose fields.
                            if (customHeaders.length) applyCustomHeaders(composeWin.gMsgCompose.compFields, customHeaders);
                            applyComposeRecipientOverrides(composeWin, identity, to, cc, bcc);
                            insertReplyBodyIntoComposeWindow(composeWin, body, isHtml, bodyFragment);
                            addAttachmentsToComposeWindow(composeWin, attachDescs);
                            if (typeof afterInsert === "function") {
                              // The follow-up step owns its own timeout; stop the
                              // open timeout so it cannot fire mid-step.
                              try { timeout.cancel(); } catch {}
                              Promise.resolve(afterInsert(composeWin))
                                .then(finish)
                                .catch((e) => finish({ error: e.toString() }));
                            } else {
                              finish(warning ? { success: true, warning } : { success: true });
                            }
                          } catch (e) {
                            finish({ error: e.toString() });
                          }
                        },
                      };

                      pendingStateListener = stateListener;
                      pendingStateCompose = composeWin.gMsgCompose;
                      composeWin.gMsgCompose.RegisterStateListener(stateListener);
                    } catch (e) {
                      finish({ error: e.toString() });
                    }
                  };

                  const windowObserver = {
                    observe(subject, topic) {
                      if ((settled && !recovering) || matchedWindow) return;
                      const composeWin = subject;
                      if (nativeOpen && topic === "domwindowclosed") {
                        try {
                          if (ownsNativeWindow(composeWin)) {
                            _claimedComposeWindows.add(composeWin);
                            matchedWindow = composeWin;
                            completeOpening();
                            finish({ error: "Compose window closed before initialization" });
                          }
                        } catch {}
                        return;
                      }
                      if (topic !== "domwindowopened") return;
                      if (!composeWin || typeof composeWin.addEventListener !== "function") return;

                      // Thunderbird dispatches a non-bubbling compose-window-init event
                      // from MsgComposeCommands.js after gMsgCompose is initialized and
                      // the built-in state listener is registered, but before editor
                      // creation begins. Capturing it on the window lets us register our
                      // own ComposeBodyReady listener for the specific reply window
                      // without relying on getMostRecentWindow("msgcompose").
                      const onInit = () => {
                        initListeners.delete(composeWin);
                        maybeCustomizeWindow(composeWin);
                      };
                      initListeners.set(composeWin, onInit);
                      composeWin.addEventListener(COMPOSE_INIT_EVENT, onInit, { once: true, capture: true });
                    },
                  };

                  try {
                    Services.ww.registerNotification(windowObserver);
                    const msgComposeService = MailServices.compose || Cc["@mozilla.org/messengercompose;1"]
                      .getService(Ci.nsIMsgComposeService);
                    if (nativeOpen) {
                      // Native inline-forward body/attachment population only runs through OpenComposeWindow.
                      nativeOpenStarted = true;
                      msgComposeService.OpenComposeWindow(
                        null,
                        openingHeader,
                        originalMsgURI,
                        compType,
                        msgComposeParams.format,
                        identity,
                        identity?.email || "",
                        null
                      );
                    } else {
                      msgComposeService.OpenComposeWindowWithParams(null, msgComposeParams);
                    }
                  } catch (e) {
                    finish({ error: e.toString() });
                  }
                });
              } finally {
                // Abandoned native openings release their queue slot when the
                // late window resolves or the bounded recovery timer expires.
                if (releaseOpen && !recovering) releaseOpen();
              }
            }
            // END COMPOSE WINDOW OPEN HELPER

            /**
             * Saves a message directly via nsIMsgSend without opening a compose window.
             * Used by saveDraft. Sending goes through sendThroughCompose instead.
             *
             * Always pass null for msgToReplace, as Thunderbird's compose window
             * does. Local folders can copy the old draft's metadata onto the new
             * index row when given the old header, and leave the old row in place.
             *
             * Handles two createAndSendMessage signatures:
             * - TB 102-127 (C++): 18 args, includes aAttachments + aPreloadedAttachments
             * - TB 128+   (JS):  16 args, attachments via composeFields only
             * Attachments are always added to composeFields (works in both).
             * We try the modern 16-arg call first; if TB throws
             * NS_ERROR_XPC_NOT_ENOUGH_ARGS, fall back to the legacy 18-arg call.
             */
            // BEGIN DIRECT SEND HELPER
