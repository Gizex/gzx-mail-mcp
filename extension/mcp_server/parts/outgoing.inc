            function getDirectSendIdentityError(identity, reviewInstruction = DIRECT_SEND_REVIEW_INSTRUCTION) {
              try {
                const key = identity?.key;
                if (typeof key !== "string" || !key.trim()) throw new Error("Missing identity key");
                let configured = false;
                for (const [name, type] of [
                  ["encryptionpolicy", Ci.nsIPrefBranch.PREF_INT],
                  ["openpgp_key_id", Ci.nsIPrefBranch.PREF_STRING],
                  ["encryption_cert_name", Ci.nsIPrefBranch.PREF_STRING],
                ]) {
                  let pref = `mail.identity.${key}.${name}`;
                  if (Services.prefs.getPrefType(pref) === Ci.nsIPrefBranch.PREF_INVALID) {
                    pref = `mail.identity.default.${name}`;
                  }
                  if (Services.prefs.getPrefType(pref) !== type) throw new Error("Invalid identity preference type");
                  if (type === Ci.nsIPrefBranch.PREF_INT) {
                    const policy = Services.prefs.getIntPref(pref);
                    if (!Number.isInteger(policy) || policy < 0) throw new Error("Invalid encryption policy");
                    if (policy > 0) {
                      return `Unreviewed sending is blocked because the identity requires encryption. ${reviewInstruction}`;
                    }
                  } else {
                    const value = Services.prefs.getStringPref(pref);
                    if (typeof value !== "string") throw new Error("Invalid encryption configuration");
                    configured ||= value.length > 0;
                  }
                }
                // A keyless identity cannot auto-encrypt, even if this global
                // preference is enabled or cannot be read.
                if (configured) {
                  if (Services.prefs.getPrefType(AUTO_ENABLE_ENCRYPTION_PREF) !== Ci.nsIPrefBranch.PREF_BOOL) {
                    throw new Error("Invalid automatic encryption preference");
                  }
                  const autoEnable = Services.prefs.getBoolPref(AUTO_ENABLE_ENCRYPTION_PREF);
                  if (typeof autoEnable !== "boolean") throw new Error("Invalid automatic encryption setting");
                  if (autoEnable) {
                    return `Unreviewed sending is blocked because automatic encryption is enabled for this identity. ${reviewInstruction}`;
                  }
                }
                return null;
              } catch {
                return `Unreviewed sending is blocked because the identity's encryption settings could not be read. ${reviewInstruction}`;
              }
            }
            // END DIRECT SEND ENCRYPTION GUARD

            // BEGIN DIRECT SEND ORIGINAL GUARD
            const DIRECT_SEND_ORIGINAL_ERROR = `Direct reply/forward of encrypted messages is blocked, including protected or unknown MIME content. ${DIRECT_SEND_REVIEW_INSTRUCTION}`;
            const DIRECT_SEND_RAW_ERROR = `${DIRECT_SEND_ORIGINAL_ERROR} The complete original could not be retrieved within the direct-send limits. You can also make the folder available offline and retry.`;
            const DRAFT_REVIEW_OPTION = "use saveAsDraft: false and skipReview: false to review in Thunderbird";
            const DRAFT_ORIGINAL_ERROR = `Automatic drafting of encrypted messages is blocked, including protected or unknown MIME content. Drafts are saved unencrypted. Please ${DRAFT_REVIEW_OPTION}.`;
            const DRAFT_RAW_ERROR = `Automatic drafting needs the complete original message, which could not be read within the drafting limits (for example too large, too slow to download, or unreadable in the local store). Retry, or ${DRAFT_REVIEW_OPTION}.`;
            // Leaves room for the 120s sender within the bridge's 150s mail timeout.
            const DIRECT_SEND_PREFLIGHT_TIMEOUT_MS = 15000;

            // Searched for MIME byte budgets: truncateHtmlForParsing already
            // counts UTF-8 without allocating encoded copies. Reuse that count
            // across the tree and refuse anything our HTML parsing would trim.
            function isDirectSendMimeComplete(mime, deadline) {
              const pending = [mime];
              const seen = new Set();
              let remaining = RAW_MESSAGE_MAX_BYTES;
              let htmlRemaining = MAX_HTML_PARSE_BYTES;
              while (pending.length) {
                if (Date.now() >= deadline) return false;
                const part = pending.pop();
                if (!part || typeof part !== "object" || seen.has(part) ||
                    part.truncated || part.isTruncated || part.bodyTruncated) return false;
                seen.add(part);
                if (part.body !== undefined) {
                  if (typeof part.body !== "string") return false;
                  const isHtml = getMimePartContentTypes(part).some(
                    value => parseRawMimeHeaderValue(value).value === "text/html"
                  );
                  const measured = truncateHtmlForParsing(part.body, isHtml ? Math.min(remaining, htmlRemaining) : remaining);
                  if (measured.truncated) return false;
                  remaining -= measured.bytes;
                  if (isHtml) htmlRemaining -= measured.bytes;
                }
                if (part.parts !== undefined) {
                  if (!Array.isArray(part.parts)) return false;
                  for (const child of part.parts) pending.push(child);
                }
              }
              return Date.now() < deadline;
            }

            // Gloda can decrypt S/MIME before hiding its parts, even with
            // examineEncryptedParts disabled. Prove the stored MIME is clear
            // before invoking it. Reuse the strict raw checks to reject names
            // and syntax that libmime could interpret as protected content.
            function getDirectSendOriginal(msgHdr, checkAccess = () => {}, saveAsDraft = false) {
              const originalError = saveAsDraft ? DRAFT_ORIGINAL_ERROR : DIRECT_SEND_ORIGINAL_ERROR;
              if (hasRecordedEncryption(msgHdr)) return Promise.resolve({ error: originalError });
              return new Promise(resolve => {
                const deadline = Date.now() + DIRECT_SEND_PREFLIGHT_TIMEOUT_MS;
                let settled = false;
                let timer = null;
                const pending = new Set();
                let failure = saveAsDraft ? DRAFT_RAW_ERROR : DIRECT_SEND_RAW_ERROR;
                // Reuse the send helper's settle-once timer pattern. Gloda has
                // no public cancellation handle, so ignore every late callback.
                const settle = result => {
                  if (settled) return;
                  settled = true;
                  try { timer?.cancel(); } catch {}
                  timer = null;
                  for (const cancel of pending) { try { cancel(); } catch {} }
                  pending.clear();
                  try { checkAccess(); } catch (error) { result = { error: error.message }; }
                  resolve(Date.now() >= deadline ? { error: failure } : result);
                };
                const canContinue = () => {
                  if (settled) return false;
                  try {
                    checkAccess();
                    if (Date.now() >= deadline) throw new Error(failure);
                    return true;
                  } catch (error) {
                    settle({ error: error.message });
                    return false;
                  }
                };
                // Both local reads and raw-only server retrieval feed the same
                // existing classification and structured checks.
                const inspectRaw = raw => {
                  if (!canContinue()) return;
                  failure = originalError;
                  try {
                    if (settled || Date.now() >= deadline ||
                        classifyRawMessageEncryption(raw, 0, { signedRaw: true, rejectTruncatedHtml: true }) !== "clear" ||
                        Date.now() >= deadline) {
                      settle({ error: originalError });
                      return;
                    }
                    const { MsgHdrToMimeMessage } = ChromeUtils.importESModule(
                      "resource:///modules/gloda/MimeMessage.sys.mjs"
                    );
                    if (!canContinue()) {
                      settle({ error: originalError });
                      return;
                    }
                    // An uncached original may still need downloading for Gloda.
                    // Its raw bytes have already passed the non-decrypting guard.
                    MsgHdrToMimeMessage(msgHdr, null, (_msgHdr, mime) => {
                      if (!canContinue()) return;
                      try {
                        if (!isDirectSendMimeComplete(mime, deadline)) {
                          settle({ error: originalError });
                          return;
                        }
                        const quoted = getDirectQuoteContent(msgHdr, mime, false, { raw, deadline });
                        if (!quoted || typeof quoted.body !== "string" ||
                            !isDirectSendMimeComplete({ body: quoted.body }, deadline)) {
                          settle({ error: originalError });
                          return;
                        }
                        if (hasRecordedEncryption(msgHdr)) return settle({ error: originalError });
                        const headers = parseRawMimeHeaders(findRawMimeHeaderBodySplit(raw).header);
                        const hash = Cc["@mozilla.org/security/hash;1"].createInstance(Ci.nsICryptoHash);
                        hash.init(hash.SHA256);
                        hash.update(rawMimeBytesFromByteString(raw), raw.length);
                        const sha256 = Array.from(hash.finish(false), c => c.charCodeAt(0).toString(16).padStart(2, "0")).join("");
                        settle({ mime, quoted, deadline, rawBytes: raw.length, headers, sha256 });
                      } catch {
                        settle({ error: originalError });
                      }
                    }, true, { examineEncryptedParts: false, saneBodySize: false });
                  } catch {
                    settle({ error: failure });
                  }
                };
                try {
                  timer = Cc["@mozilla.org/timer;1"].createInstance(Ci.nsITimer);
                  timer.initWithCallback({
                    notify() { settle({ error: failure }); },
                  }, DIRECT_SEND_PREFLIGHT_TIMEOUT_MS, Ci.nsITimer.TYPE_ONE_SHOT);
                  if (!canContinue()) return;
                  readCompleteRawMessage(msgHdr, { deadline, checkAccess, pending })
                    .then(inspectRaw)
                    .catch(error => {
                      if (error?.isBodyUnavailable) {
                        const action = saveAsDraft ? "Automatic drafting" : "Direct reply/forward";
                        const review = saveAsDraft
                          ? `Retry when Thunderbird can reach the server, or ${DRAFT_REVIEW_OPTION}.`
                          : DIRECT_SEND_REVIEW_INSTRUCTION;
                        settle({ error: `${action} needs the complete original message. ${error.message}. ${review}` });
                      } else {
                        settle({ error: failure });
                      }
                    });
                } catch {
                  settle({ error: failure });
                }
              });
            }
            // END DIRECT SEND ORIGINAL GUARD

            // BEGIN MESSAGE HEADER READ TOOLS
            /**
             * Cooperative header scan over one folder. Policy shared with
             * searchMessages: a listAllKeys snapshot, the database reacquired for
             * every chunk, no database, header or enumerator retained across a
             * yield, a yield every SEARCH_YIELD_EVERY rows, and the budget in `scan`
             * ({ deadline, ... }, see searchTimeExpired). `visit(msgHdr, key)` runs on
             * live, non-expunged headers and returns true to stop the scan early.
             * Pass keys to scan a preselected snapshot (such as one thread).
             * With newestFirst the key snapshot is walked from the end. Native
             * key order is not guaranteed to follow message dates or arrival order.
             *
             * Resolves { complete, stopped, scanned }. complete is false when the
             * scan hit the time budget, lost folder access, could not read the
             * database, or met unreadable rows or a throwing visitor, so a missing
             * match proves nothing; stopped means visit ended the scan; scanned
             * counts the live headers passed to visit.
             */
            async function scanFolderCooperatively(folder, scan, visit, { newestFirst = false, keys } = {}) {
              const outcome = { complete: true, stopped: false, scanned: 0 };
              if (searchTimeExpired(scan) || !isFolderAccessible(folder)) {
                outcome.complete = false;
                return outcome;
              }
              try {
                keys ??= folder.msgDatabase.listAllKeys();
              } catch {
                keys = null;
              }
              if (!keys || typeof keys.length !== "number") {
                outcome.complete = false;
                return outcome;
              }
              const keyAt = position => keys[newestFirst ? keys.length - 1 - position : position];
              // Native handles must live only in a synchronous frame: block
              // scope in the async loop can retain its last database/header at
              // await even when neither handle is used after the yield.
              function scanChunk(index) {
                let scanDb;
                try {
                  // The database can be closed, rebuilt or deleted across a yield.
                  scanDb = folder.msgDatabase;
                } catch {
                  scanDb = null;
                }
                if (!scanDb) { outcome.complete = false; return null; }
                const end = Math.min(index + SEARCH_YIELD_EVERY, keys.length);
                for (; index < end && !outcome.stopped; index++) {
                  if (searchTimeExpired(scan)) {
                    outcome.complete = false;
                    return null;
                  }
                  try {
                    const key = keyAt(index);
                    const msgHdr = getSearchHeader(scanDb, key);
                    if (!msgHdr) { outcome.complete = false; continue; }
                    if (msgHdr.flags & Ci.nsMsgMessageFlags.Expunged) continue;
                    outcome.scanned++;
                    if (visit(msgHdr, key) === true) outcome.stopped = true;
                  } catch {
                    outcome.complete = false;
                  }
                }
                return index;
              }
              for (let index = 0; index < keys.length && !outcome.stopped;) {
                if (searchTimeExpired(scan)) { outcome.complete = false; break; }
                if (!isFolderAccessible(folder)) { outcome.complete = false; break; }
                const next = scanChunk(index);
                if (next === null) break;
                index = next;
                if (index < keys.length && !outcome.stopped) {
                  await new Promise(resolve => Services.tm.dispatchToMainThread(resolve));
                }
              }
              return outcome;
            }

            /**
             * Resolves headers for message IDs in one folder. Direct lookups run
             * first (synchronous and indexed). Remaining ids share ONE cooperative
             * scan of a key snapshot, using the same primitives as searchMessages:
             * the database is reacquired after every yield; no database, header or
             * enumerator is retained across a yield, and the search time budget applies.
             *
             * Returns { headers: Map(id -> header object), notFound: [ids],
             * notScanned: [ids], timedOut } or { error }. notFound ids were
             * covered by a complete scan; notScanned ids are unknown because the
             * scan hit the time budget, lost access, or met unreadable rows.
             */
            async function readMessageHeaders(messageIds, folderPath) {
              // Look up by normalised id; report by the caller's original ids.
              const originalsByKey = new Map();
              for (const id of messageIds) {
                const key = normalizeHeaderMessageId(id);
                if (!originalsByKey.has(key)) originalsByKey.set(key, []);
                originalsByKey.get(key).push(id);
              }
              const resolved = new Map();
              // Keep primitive locators for every subject not already withheld:
              // encryption may be recorded during a yield even with the opt-in off.
              // Already-withheld snapshots need no further native-header reads.
              const headersToRecheck = new Map();
              function readHeader(msgHdr) {
                try {
                  const allowEncrypted = isPrivacyOptInEnabled(PREF_ALLOW_ENCRYPTED_MESSAGES);
                  const header = msgHdrToHeaderObject(msgHdr, allowEncrypted);
                  if (!header.encryptedContentWithheld) {
                    headersToRecheck.set(header, {
                      key: msgHdr.messageKey, id: msgHdr.messageId, encrypted: hasRecordedEncryption(msgHdr),
                    });
                  }
                  return header;
                } catch {
                  return { error: "Could not read message header" };
                }
              }

              // An id that normalises to nothing can match no message; looking it
              // up would only match headers that have no Message-ID.
              const lookupKeys = [...originalsByKey.keys()].filter(Boolean);

              // Do not let openFolder's result, its database, or a direct-hit
              // header enter the async frame that waits for the fallback scan.
              function lookupDirectHeaders() {
                const opened = openFolder(folderPath);
                if (opened.error) return opened;
                const { folder, db } = opened;
                for (const key of lookupKeys) {
                  try {
                    const msgHdr = lookupHeaderInDatabase(db, key);
                    if (msgHdr) resolved.set(key, readHeader(msgHdr));
                  } catch { /* The folder scan will check IDs the index could not resolve. */ }
                }
                return { folder };
              }
              const opened = lookupDirectHeaders();
              if (opened.error) return opened;
              const { folder } = opened;

              const missing = new Set(lookupKeys.filter(key => !resolved.has(key)));
              const scan = { deadline: Date.now() + SEARCH_TIME_BUDGET_MS, truncated: false };
              let complete = true;
              if (missing.size > 0) {
                const outcome = await scanFolderCooperatively(folder, scan, msgHdr => {
                  const key = normalizeHeaderMessageId(msgHdr.messageId);
                  if (missing.has(key)) {
                    resolved.set(key, readHeader(msgHdr));
                    missing.delete(key);
                  }
                  return missing.size === 0;
                });
                complete = outcome.complete;

                // Access can be revoked while the scan yields; do not return rows
                // read before the revocation.
                if (!isFolderAccessible(folder)) {
                  return { error: `Account not accessible for folder: ${folderPath}` };
                }
              }

              // While another ID's scan yields, the opt-in can be revoked or
              // encryption recorded for a previously clear row. Reuse search result
              // hydration's key/ID check and the shared withholding helper; an
              // unavailable or reused key gets the safe placeholder.
              if (!isPrivacyOptInEnabled(PREF_ALLOW_ENCRYPTED_MESSAGES)) {
                for (const [header, location] of headersToRecheck) {
                  let msgHdr = null;
                  try {
                    const current = getSearchHeader(folder.msgDatabase, location.key);
                    if (current && current.messageId === location.id && !(current.flags & Ci.nsMsgMessageFlags.Expunged)) {
                      msgHdr = current;
                    }
                  } catch { /* Withhold even when the database became unavailable. */ }
                  if (!msgHdr || location.encrypted || hasRecordedEncryption(msgHdr)) {
                    withholdProtectedSubject(header, msgHdr);
                  }
                }
              }

              const headers = new Map();
              const notFound = new Set();
              const notScanned = new Set();
              for (const [key, originals] of originalsByKey) {
                for (const id of originals) {
                  if (resolved.has(key)) headers.set(id, resolved.get(key));
                  else if (missing.has(key) && !complete) notScanned.add(id);
                  else notFound.add(id);
                }
              }
              return { headers, notFound: [...notFound], notScanned: [...notScanned], timedOut: !!scan.timedOut };
            }

            /**
             * Resolve IDs to primitive locators within one folder and one budget.
             * The indexed hits and every miss share a single key snapshot scan.
             */
            async function lookupMessageLocations(messageIds, folderPath, scan, { refresh = true } = {}) {
              const ids = messageIds.map(normalizeHeaderMessageId);
              const missing = new Set(ids.filter(Boolean));
              const locations = new Map();

              function remember(hdr) {
                const id = normalizeHeaderMessageId(hdr.messageId);
                if (missing.delete(id)) {
                  locations.set(id, { folderPath, key: hdr.messageKey, id: hdr.messageId });
                }
              }
              function lookupDirect() {
                const opened = openFolder(folderPath, { refresh });
                if (opened.error) return opened;
                for (const id of missing) {
                  if (searchTimeExpired(scan)) break;
                  try {
                    const hdr = lookupHeaderInDatabase(opened.db, id);
                    if (hdr) remember(hdr);
                  } catch { /* The folder scan will check IDs the index could not resolve. */ }
                }
                return { folder: opened.folder };
              }
              const opened = lookupDirect();
              if (opened.error) return opened;
              if (missing.size) {
                const outcome = await scanFolderCooperatively(opened.folder, scan, hdr => {
                  remember(hdr);
                  return missing.size === 0;
                });
                if (!isFolderAccessible(opened.folder)) {
                  return { error: `Account not accessible for folder: ${folderPath}` };
                }
                if (!outcome.complete && missing.size) {
                  return { error: describeIncompleteHeaderScan(missing.size, !!scan.timedOut), notScanned: true };
                }
              }
              return { locations: ids.map(id => locations.get(id)) };
            }

            function readLocatedMessage(location) {
              try {
                const { folder, error } = getAccessibleFolder(location.folderPath);
                if (error) return { error };
                const db = folder.msgDatabase;
                const msgHdr = getLiveMessageHeader(db, location.key, location.id);
                if (msgHdr) return { folder, db, msgHdr, location };
              } catch { /* The folder or key changed after lookup. */ }
              return { error: `Message not found: ${location.id}` };
            }

            async function findMessage(messageId, folderPath, { deadline = Infinity, refresh = true } = {}) {
              const scan = { deadline: Math.min(deadline, Date.now() + SEARCH_TIME_BUDGET_MS), truncated: false };
              const result = await lookupMessageLocations([messageId], folderPath, scan, { refresh });
              if (result.error) return result;
              const [location] = result.locations;
              return location ? readLocatedMessage(location) : { error: `Message not found: ${messageId}` };
            }

            async function findMessagesForMutation(toolName, messageIds, folderPath) {
              const scan = { deadline: Date.now() + SEARCH_TIME_BUDGET_MS, truncated: false };
              const result = await lookupMessageLocations(messageIds, folderPath, scan);
              if (result.error) return result;
              const accessError = getMessageReadAccessError(toolName);
              if (accessError) return { error: accessError };
              const opened = getAccessibleFolder(folderPath);
              if (opened.error) return opened;
              const { folder } = opened;
              const db = folder.msgDatabase;
              const headers = [];
              const notFound = [];
              for (const [index, location] of result.locations.entries()) {
                const hdr = location && getLiveMessageHeader(db, location.key, location.id);
                if (hdr) headers.push(hdr);
                else notFound.push(messageIds[index]);
              }
              return headers.length ? { folder, headers, notFound } : { error: "No matching messages found" };
            }

            function describeIncompleteHeaderScan(count, timedOut) {
              const reason = timedOut
                ? `the folder scan reached its ${SEARCH_TIME_BUDGET_MS / 1000}-second time budget`
                : "the folder became unavailable or had unreadable entries during the scan";
              if (count === null) return `The thread could not be fully checked because ${reason}.`;
              return `${count} message id(s) were not found by direct lookup and could not be checked because ${reason}. Their absence is not established. Verify folderPath before retrying; an id may belong to another folder.`;
            }

            /**
             * Reads only the header fields of a single message and returns the
             * shared msgHdrToHeaderObject shape, or { error }. No body/MIME parse.
             * A message that misses the direct lookup is searched for by the same
             * cooperative scan as batchGetMessageHeaders; { error, notScanned: true }
             * means the scan could not finish, not that the message is absent.
             */
            async function getMessageHeaders(messageId, folderPath) {
              try {
                if (typeof messageId !== "string" || !messageId) {
                  return { error: "messageId must be a non-empty string" };
                }
                const result = await readMessageHeaders([messageId], folderPath);
                if (result.error) return { error: result.error };
                if (result.headers.has(messageId)) return result.headers.get(messageId);
                if (result.notScanned.length > 0) {
                  return { error: `Message not found: ${messageId}. ${describeIncompleteHeaderScan(1, result.timedOut)}`, notScanned: true };
                }
                return { error: `Message not found: ${messageId}` };
              } catch (e) {
                return { error: e.toString() };
              }
            }

            /**
             * Reads header fields for many messages that share one folder.
             * Returns { headers, total, failed } where `headers` is a null-prototype
             * map keyed by the input messageId; each value is the shared
             * msgHdrToHeaderObject shape (resolved), { error: "not found in this
             * folder" } (definitively absent) or { error, notScanned: true }
             * (unknown: the fallback scan could not finish). `total` is the
             * requested id count (includes duplicates), `failed` the number of
             * error entries after de-duplication. When any id is unscanned the
             * response also carries notScanned (ids), truncated:true and message.
             */
            async function batchGetMessageHeaders(messageIds, folderPath) {
              try {
                if (!Array.isArray(messageIds)) {
                  return { error: "messageIds must be an array" };
                }
                // Empty input short-circuits without opening the folder.
                if (messageIds.length === 0) {
                  return { headers: {}, total: 0, failed: 0 };
                }
                // The schema's maxItems rejects over-cap input before the handler;
                // keep the guard for direct callers.
                if (messageIds.length > MAX_HEADER_BATCH_IDS) {
                  return { error: `Too many ids: ${messageIds.length}. Hard cap is ${MAX_HEADER_BATCH_IDS}; call multiple times if needed.` };
                }
                if (messageIds.some(id => typeof id !== "string" || !id)) {
                  return { error: "messageIds must contain only non-empty strings" };
                }

                const result = await readMessageHeaders(messageIds, folderPath);
                if (result.error) return { error: result.error };

                const notScanned = new Set(result.notScanned);
                const headers = Object.create(null);
                for (const id of messageIds) {
                  if (result.headers.has(id)) {
                    headers[id] = result.headers.get(id);
                  } else if (notScanned.has(id)) {
                    headers[id] = { error: "not scanned: direct lookup missed and the folder scan could not finish", notScanned: true };
                  } else {
                    headers[id] = { error: "not found in this folder" };
                  }
                }

                // Counted over the de-duplicated keys (duplicate ids collapse to one
                // entry), while total reflects the raw requested count.
                let failed = 0;
                for (const key of Object.keys(headers)) {
                  if (headers[key] && headers[key].error) failed++;
                }

                const response = { headers, total: messageIds.length, failed };
                if (notScanned.size > 0) {
                  response.notScanned = [...notScanned];
                  response.truncated = true;
                  response.message = describeIncompleteHeaderScan(notScanned.size, result.timedOut);
                }
                return response;
              } catch (e) {
                return { error: e.toString() };
              }
            }

            // Snapshot primitives only. Neither the anchor nor its native
            // thread or database can survive into the cooperative scan.
            function snapshotThread(location, scan) {
              const found = readLocatedMessage(location);
              if (found.error) return found;
              const { folder, db, msgHdr } = found;
              const threadId = msgHdr.threadId;
              const date = msgHdr.date || 0;
              if (threadId == null || threadId === NSMSGKEY_NONE) return { folder, threadId: null, date };
              try {
                const thread = db.getThreadContainingMsgHdr?.(msgHdr);
                if (thread) {
                  const keys = [];
                  for (let i = 0, count = thread.numChildren; i < count; i++) {
                    if (searchTimeExpired(scan)) break;
                    keys.push(thread.getChildKeyAt(i));
                  }
                  return { folder, threadId, date, keys };
                }
              } catch { /* Fall back to the key scan if the thread object is unavailable. */ }
              return { folder, threadId, date };
            }

            function readThreadPage(folderPath, page, anchor, threadId) {
              const opened = getAccessibleFolder(folderPath);
              if (opened.error) return opened;
              const db = opened.folder.msgDatabase;
              const allowEncrypted = isPrivacyOptInEnabled(PREF_ALLOW_ENCRYPTED_MESSAGES);
              const thread = [];
              for (const row of page) {
                try {
                  const hdr = getLiveMessageHeader(db, row.key, row.id);
                  const currentThread = hdr?.threadId;
                  if (hdr && (threadId === null
                    ? currentThread == null || currentThread === NSMSGKEY_NONE
                    : currentThread === threadId)) {
                    thread.push(msgHdrToHeaderObject(hdr, allowEncrypted));
                    continue;
                  }
                } catch { /* A member or key disappeared while the folder scan yielded. */ }
                if (row.key === anchor.key) return { error: "The thread anchor changed while reading the thread." };
              }
              return { thread };
            }

            async function searchByThread(messageId, folderPath, maxResults) {
              try {
                const scan = { deadline: Date.now() + SEARCH_TIME_BUDGET_MS, truncated: false };
                const accessError = getMessageReadAccessError("searchByThread");
                if (accessError) return { error: accessError };
                const located = await lookupMessageLocations([messageId], folderPath, scan);
                if (located.error) return located;
                const [anchor] = located.locations;
                if (!anchor) return { error: `Message not found: ${messageId}` };
                const snapshot = snapshotThread(anchor, scan);
                if (snapshot.error) return snapshot;
                const { folder, threadId, date, keys } = snapshot;
                const members = new Map([[anchor.key, { ...anchor, date }]]);
                let outcome = { scanned: 1, complete: true };
                if (threadId !== null) {
                  outcome = await scanFolderCooperatively(folder, scan, hdr => {
                    if (hdr.messageKey === anchor.key && hdr.messageId !== anchor.id) {
                      scan.truncated = true;
                    } else if (hdr.threadId === threadId) {
                      members.set(hdr.messageKey, { key: hdr.messageKey, id: hdr.messageId, date: hdr.date || 0 });
                    } else if (keys) {
                      scan.truncated = true;
                    }
                  }, { keys });
                }
                const error = getMessageReadAccessError("searchByThread");
                if (error) return { error };
                const requested = Number(maxResults);
                const cap = Number.isFinite(requested) && requested >= 1
                  ? Math.min(Math.floor(requested), MAX_THREAD_RESULTS) : DEFAULT_THREAD_RESULTS;
                const page = [...members.values()].sort((a, b) => b.date - a.date).slice(0, cap);
                if (!page.some(row => row.key === anchor.key)) page[page.length - 1] = { ...anchor, date };
                const read = readThreadPage(folderPath, page, anchor, threadId);
                if (read.error) return read;
                const incomplete = scan.truncated || !outcome.complete || read.thread.length < page.length;
                return {
                  threadId, anchorId: anchor.id, thread: read.thread,
                  ...(threadId === null && { anchored: true }),
                  total: members.size, scanned: outcome.scanned,
                  truncated: incomplete || members.size > page.length,
                  ...(incomplete && { notScanned: true, message: describeIncompleteHeaderScan(null, !!scan.timedOut) }),
                };
              } catch (e) {
                return { error: e.toString() };
              }
            }
            // END MESSAGE HEADER READ TOOLS

            // BEGIN UNSUBSCRIBE HEADER PARSER
            const UNSUBSCRIBE_MAX_HEADER_CHARS = 8192;
            const UNSUBSCRIBE_MAX_URI_CHARS = 2048;
            const UNSUBSCRIBE_MAX_ENTRIES = 10;
            const UNSUBSCRIBE_CONTROL_RE = /[\u0000-\u0020\u007f-\u009f\u200b-\u200f\u2028-\u202e\u2066-\u2069\ufeff]/;
            const UNSUBSCRIBE_MAILBOX_RE = /^[^\s,;<>()[\]"\\@]+@[^\s,;<>()[\]"\\@]+$/;
            // Decoded mailto fields: no control or bidirectional/invisible characters
            // (tab, CR and LF pass this check; CR and LF are rejected outside the body where the fields are decoded).
            const UNSUBSCRIBE_BAD_FIELD_RE = /[\u0000-\u0008\u000b\u000c\u000e-\u001f\u007f-\u009f\u200b-\u200f\u2028-\u202e\u2066-\u2069\ufeff]/;
            const UNSUBSCRIBE_MAILTO_RECIPIENT_FIELDS = new Set(["to", "cc", "bcc", "from", "reply-to"]);
            const UNSUBSCRIBE_MAX_SUBJECT_CHARS = 200;
            const UNSUBSCRIBE_MAX_BODY_CHARS = 1000;
            // A hostname this tool is willing to contact: DNS labels ending in an
            // alphabetic or punycode (xn--) top-level label, so no IP spelling matches.
            const UNSUBSCRIBE_HOSTNAME_RE = /^(?=.{1,253}$)(?:[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?\.)+(?:[a-z]{2,63}|xn--[a-z0-9-]{1,59})$/;
            const UNSUBSCRIBE_BLOCKED_SUFFIXES = [
              ".localhost", ".local", ".internal", ".lan", ".home", ".home.arpa", ".corp", ".intranet",
              ".private", ".test", ".invalid", ".example", ".onion", ".arpa",
            ];

            // Returns { host } for an https URL that is acceptable as an unsubscribe
            // target (default port, public DNS name, no credentials), else { reason }.
            function checkUnsubscribeUrl(uri) {
              const match = /^https:\/\/([^/?#]+)(?:[/?#].*)?$/i.exec(String(uri));
              if (!match) return { reason: "not-https-url" };
              const authority = match[1].toLowerCase();
              if (authority.includes("@") || authority.includes("[")) return { reason: "credentials-or-ip-literal" };
              const colon = authority.indexOf(":");
              const host = colon === -1 ? authority : authority.slice(0, colon);
              if (colon !== -1 && authority.slice(colon + 1) !== "443") return { reason: "port-not-allowed" };
              if (!UNSUBSCRIBE_HOSTNAME_RE.test(host)) return { reason: "not-a-public-dns-name" };
              if (UNSUBSCRIBE_BLOCKED_SUFFIXES.some(suffix => host.endsWith(suffix))) return { reason: "reserved-name-space" };
              return { host };
            }

            function safeDecodeURIComponent(text) {
              try { return decodeURIComponent(text); } catch { return null; }
            }

            function describeRejectedUnsubscribeTarget(uri, reason) {
              return { uri: uri.length > 200 ? uri.slice(0, 200) + "..." : uri, reason };
            }

            // Pure and side-effect free: sender-controlled text in, plain data out.
            function parseListUnsubscribe(values, postValues) {
              const result = { mailto: null, https: [], rejected: [], oneClick: false, warnings: [] };
              const headerValues = Array.isArray(values) ? values : [];
              if (headerValues.length === 0) return result;
              if (headerValues.length > 1) {
                result.warnings.push("Multiple List-Unsubscribe headers; only the first is used.");
              }
              let text = String(headerValues[0]);
              if (text.length > UNSUBSCRIBE_MAX_HEADER_CHARS) {
                result.warnings.push("List-Unsubscribe is longer than " + UNSUBSCRIBE_MAX_HEADER_CHARS + " characters; the excess was ignored.");
                text = text.slice(0, UNSUBSCRIBE_MAX_HEADER_CHARS);
              }

              // RFC 2369: a comma-separated list of <URI>, with optional comments.
              const entries = [];
              let malformed = false;
              for (let i = 0; i < text.length;) {
                const ch = text[i];
                if (ch === "<") {
                  const end = text.indexOf(">", i + 1);
                  if (end === -1) { malformed = true; break; }
                  entries.push(text.slice(i + 1, end));
                  i = end + 1;
                } else if (ch === "(") {
                  let depth = 1;
                  for (i++; i < text.length && depth; i++) {
                    if (text[i] === "\\") i++;
                    else if (text[i] === "(") depth++;
                    else if (text[i] === ")") depth--;
                  }
                  if (depth) { malformed = true; break; }
                } else {
                  if (!/[\s,]/.test(ch)) malformed = true;
                  i++;
                }
              }
              if (malformed) result.warnings.push("List-Unsubscribe contains text outside <URI> entries; it was ignored.");
              if (entries.length > UNSUBSCRIBE_MAX_ENTRIES) {
                result.warnings.push("More than " + UNSUBSCRIBE_MAX_ENTRIES + " entries; the rest were ignored.");
                entries.length = UNSUBSCRIBE_MAX_ENTRIES;
              }

              for (const uri of entries) {
                if (uri.length > UNSUBSCRIBE_MAX_URI_CHARS) {
                  result.rejected.push(describeRejectedUnsubscribeTarget(uri, "too-long"));
                  continue;
                }
                if (UNSUBSCRIBE_CONTROL_RE.test(uri)) {
                  result.rejected.push(describeRejectedUnsubscribeTarget(uri, "control-or-space-characters"));
                  continue;
                }
                const scheme = /^([A-Za-z][A-Za-z0-9+.-]*):/.exec(uri);
                const name = scheme ? scheme[1].toLowerCase() : "";
                if (name === "https") {
                  const checked = checkUnsubscribeUrl(uri);
                  if (checked.reason) {
                    result.rejected.push(describeRejectedUnsubscribeTarget(uri, checked.reason));
                  } else {
                    result.https.push({ uri, host: checked.host });
                  }
                } else if (name === "mailto") {
                  if (result.mailto) {
                    result.rejected.push(describeRejectedUnsubscribeTarget(uri, "additional-mailto"));
                    continue;
                  }
                  const rest = uri.slice(7);
                  const query = rest.indexOf("?");
                  const address = safeDecodeURIComponent(query === -1 ? rest : rest.slice(0, query));
                  if (address === null || !UNSUBSCRIBE_MAILBOX_RE.test(address)) {
                    result.rejected.push(describeRejectedUnsubscribeTarget(uri, "not-a-single-address"));
                    continue;
                  }
                  const target = { address, subject: null, body: null, ignoredFields: [] };
                  let bad = UNSUBSCRIBE_BAD_FIELD_RE.test(address);
                  for (const pair of bad ? [] : (query === -1 ? "" : rest.slice(query + 1)).split("&")) {
                    if (!pair) continue;
                    const eq = pair.indexOf("=");
                    const key = safeDecodeURIComponent(eq === -1 ? pair : pair.slice(0, eq))?.toLowerCase();
                    const value = safeDecodeURIComponent(eq === -1 ? "" : pair.slice(eq + 1));
                    if (!key || UNSUBSCRIBE_MAILTO_RECIPIENT_FIELDS.has(key) ||
                        value === null || UNSUBSCRIBE_BAD_FIELD_RE.test(value) ||
                        (key !== "body" && /[\r\n]/.test(value)) ||
                        (key === "subject" && value.length > UNSUBSCRIBE_MAX_SUBJECT_CHARS) ||
                        (key === "body" && value.length > UNSUBSCRIBE_MAX_BODY_CHARS)) { bad = true; break; }
                    if (key === "subject" || key === "body") target[key] = value;
                    else if (/^[a-z0-9-]{1,20}$/.test(key) && target.ignoredFields.length < 5) target.ignoredFields.push(key);
                  }
                  if (bad) result.rejected.push(describeRejectedUnsubscribeTarget(uri, "invalid-mailto-fields"));
                  else {
                    const fields = ["subject", "body"].filter(key => target[key] !== null)
                      .map(key => `${key}=${encodeURIComponent(target[key])}`);
                    target.uri = `mailto:${encodeURIComponent(address).replace("%40", "@")}${fields.length ? "?" + fields.join("&") : ""}`;
                    result.mailto = target;
                  }
                } else if (name === "http") {
                  result.rejected.push(describeRejectedUnsubscribeTarget(uri, "insecure-scheme"));
                } else {
                  result.rejected.push(describeRejectedUnsubscribeTarget(uri, "unsupported-scheme"));
                }
              }

              const posts = Array.isArray(postValues) ? postValues : [];
              if (posts.length > 0) {
                const exact = posts.length === 1 && /^\s*List-Unsubscribe\s*=\s*One-Click\s*$/i.test(String(posts[0]));
                if (!exact) result.warnings.push("List-Unsubscribe-Post is present but is not exactly 'List-Unsubscribe=One-Click'; one-click is not advertised.");
                else if (result.https.length === 0) result.warnings.push("List-Unsubscribe-Post requires an https List-Unsubscribe target, which is absent; one-click is not advertised.");
                else {
                  result.oneClick = true;
                  result.warnings.push("One-click unsubscribe is sender-advertised. This tool does not verify the DKIM signature required by RFC 8058.");
                }
              }
              return result;
            }
            // END UNSUBSCRIBE HEADER PARSER

            // BEGIN UNSUBSCRIBE INFO TOOL
            async function getUnsubscribeInfo(messageId, folderPath) {
              try {
                if (typeof messageId !== "string" || !messageId) {
                  return { error: "messageId must be a non-empty string" };
                }
                if (typeof folderPath !== "string" || !folderPath) {
                  return { error: "folderPath must be a non-empty string" };
                }
                const found = await findMessage(messageId, folderPath, { refresh: false });
                if (found.error) return found;
                const accessError = getMessageReadAccessError("getUnsubscribeInfo", found.location);
                if (accessError) return { error: accessError };
                const { msgHdr } = found;
                if (!isPrivacyOptInEnabled(PREF_ALLOW_ENCRYPTED_MESSAGES) && hasRecordedEncryption(msgHdr)) {
                  return {
                    id: msgHdr.messageId,
                    encryptedContentWithheld: true,
                    message: "Encrypted message content withheld. Enable \"Allow MCP clients to read encrypted messages\" in the extension options to allow access.",
                  };
                }
                const headers = readOuterHeaders(msgHdr);
                if (!headers) {
                  return { error: "Could not read the full header block from the first 16 KiB of the stored message. An uncached message must be made available offline in Thunderbird." };
                }
                const parsed = parseListUnsubscribe(headers["list-unsubscribe"], headers["list-unsubscribe-post"]);
                return {
                  id: msgHdr.messageId,
                  hasUnsubscribe: parsed.mailto !== null || parsed.https.length > 0,
                  ...parsed,
                };
              } catch (e) {
                return { error: e.toString() };
              }
            }
            // END UNSUBSCRIBE INFO TOOL

            /**
             * Composes a new email. Opens a compose window for review, or sends
             * directly when skipReview is true.
             *
             * HTML body handling quirks:
             * 1. Strip newlines from HTML - Thunderbird adds <br> for each \n
             * 2. Encode non-ASCII as HTML entities - compose window has charset issues
             *    with emojis/unicode even with <meta charset="UTF-8">
             */
            // BEGIN OUTBOUND MAIL TOOLS
            // BEGIN CUSTOM HEADER HELPERS
            const RESERVED_CUSTOM_HEADER = /^X-(?:Mozilla-|Send-Later|Enigmail|OpenPGP|Identity-Key$|Account-Key$|Draft-Info$)/i;
            const MAX_CUSTOM_HEADER_LINE_LENGTH = 998;
            const UPDATE_DRAFT_CUSTOM_HEADER_ERROR = "The draft has custom X- headers that updateDraft cannot preserve. Edit it in Thunderbird.";

            function resolveCustomHeaders(headers) {
              if (headers == null) return [];
              if (!Array.isArray(headers)) throw new Error("headers must be an array of { name, value } objects");
              if (headers.length > MAX_CUSTOM_HEADERS) throw new Error(`headers accepts at most ${MAX_CUSTOM_HEADERS} entries`);
              const seen = new Set();
              return headers.map(header => {
                if (!header || Object.keys(header).some(key => key !== "name" && key !== "value")) {
                  throw new Error("Each header must contain only name and value");
                }
                const { name, value } = header;
                if (typeof name !== "string" || !/^X-[A-Za-z0-9][A-Za-z0-9-]*$/i.test(name)) {
                  throw new Error("Header names must start with X- followed by letters, digits or hyphens");
                }
                if (RESERVED_CUSTOM_HEADER.test(name)) {
                  throw new Error(`Header ${name} is reserved for Thunderbird or its mail extensions`);
                }
                const normalizedName = name.toLowerCase();
                if (seen.has(normalizedName)) throw new Error(`Header ${name} is given more than once`);
                seen.add(normalizedName);
                if (typeof value !== "string" || !value.trim() || /[^\x20-\x7e]/.test(value)) {
                  throw new Error(`Header ${name} needs a non-empty value of printable ASCII characters on one line`);
                }
                if (name.length + 2 + value.length > MAX_CUSTOM_HEADER_LINE_LENGTH) {
                  throw new Error(`Header ${name} exceeds the ${MAX_CUSTOM_HEADER_LINE_LENGTH}-character line limit`);
                }
                return { name, value };
              });
            }

            function applyCustomHeaders(composeFields, headers) {
              for (const { name, value } of headers) composeFields.setHeader(name, value);
            }

            function customHeaderLines(headers) {
              return headers.map(({ name, value }) => `${name}: ${value}`);
            }
            // END CUSTOM HEADER HELPERS

            // BEGIN COMPOSE PREPARATION
            const SKIP_REVIEW_BLOCK_ERROR = "User preference blocks skipReview. Retry with skipReview: false (or omitted) to open the review window instead.";

            // Searched splitAddressHeader and scheduling's parseDecodedHeader:
            // the native parser flattens groups; mirror nsMsgCompose's per-field
            // automatic Cc/Bcc merge instead of counting comma-separated strings.
            function getComposeRecipients({ to, cc, bcc }, identity) {
              const headers = { to: to || "", cc: cc || "", bcc: bcc || "" };
              for (const [field, enabled, listProperty] of [
                ["cc", identity.doCc, "doCcList"],
                ["bcc", identity.doBcc, "doBccList"],
              ]) {
                if (enabled) {
                  const list = identity[listProperty] || "";
                  const remaining = MailServices.headerParser.removeDuplicateAddresses(headers[field], list);
                  headers[field] = [list, remaining].filter(Boolean).join(", ");
                }
              }
              const counts = Object.fromEntries(Object.entries(headers).map(([field, header]) => [
                field, header ? MailServices.headerParser.parseDecodedHeader(header, false)
                  .filter(mailbox => mailbox.email?.trim()).length : 0,
              ]));
              return { headers, counts };
            }

            function quotedSizePlan(args, identity, useHtml, msgHdr, original, forward, added, customHeaders,
                                    inherited = [], inheritedRawBytes = 0) {
              return {
                identity, useHtml,
                body: buildDirectQuotedBody({ body: args.body, isHtml: args.isHtml, useHtml, identity,
                  includeSignature: args.includeSignature, forward, msgHdr, originalBody: original.quoted.body }),
                headers: [args.to || "", args.cc || "", args.bcc || "", msgHdr.messageId || "",
                  msgHdr.subject || "", msgHdr.mime2DecodedSubject || "", msgHdr.author || "",
                  msgHdr.mime2DecodedAuthor || "", msgHdr.recipients || "", msgHdr.mime2DecodedRecipients || "",
                  msgHdr.ccList || "", ...customHeaderLines(customHeaders)],
                attachments: [...added, ...inherited], inheritedRawBytes,
              };
            }

            function checkAutomaticCopies(identity) {
              if ((identity.doCc && identity.doCcList?.trim()) || (identity.doBcc && identity.doBccList?.trim()))
                throw new Error("Automatic copies require review before direct sending");
            }

            function prepareCompose(args, quote) {
              const { body, isHtml, from, attachments, inlineImages, skipReview, includeSignature = true } = args;
              validateInlineImageMode(inlineImages, isHtml, skipReview);
              if (skipReview && isSkipReviewBlocked()) return { error: SKIP_REVIEW_BLOCK_ERROR };
              const customHeaders = resolveCustomHeaders(args.headers);
              const selected = {};
              const identityResult = setComposeIdentity(selected, from, null);
              if (identityResult?.error) return identityResult;
              const identity = selected.identity;
              if (skipReview) {
                checkAutomaticCopies(identity);
                const error = getDirectSendIdentityError(identity);
                if (error) return { error };
              }
              const accountKey = getComposeAccountKey(identity);
              const recipients = getComposeRecipients(args, identity);
              if (skipReview && Object.values(recipients.counts).every(count => count === 0)) {
                return { error: "A direct send needs at least one recipient (to, cc or bcc), including enabled identity automatic Cc/Bcc. Use skipReview: false to open an empty review window." };
              }
              const { useHtml, format } = resolveComposeFormat(identity, isHtml, Ci.nsIMsgCompType.New);
              // The window inserts its own signature. The direct path must build it here.
              const preparedBody = buildBodyWithSignature(body, identity, useHtml, isHtml,
                skipReview ? includeSignature : false);
              const { descs, images } = inspectOutboundParts(attachments, inlineImages, preparedBody, { rewriteBody: true });
              const reviewSignature = { attachments: [], excluded: false };
              const size = assessComposeSize(quote ? quotedSizePlan(args, identity, useHtml, quote.msgHdr,
                quote.original, quote.forward, descs, customHeaders, quote.descs, quote.inheritedRawBytes) : {
                identity, useHtml,
                body: skipReview ? preparedBody : buildBodyWithSignature(body, identity, useHtml, isHtml, true, reviewSignature),
                headers: [...Object.values(recipients.headers), args.subject || "", ...customHeaderLines(customHeaders)],
                attachments: [...descs, ...images, ...reviewSignature.attachments],
              });
              if (reviewSignature.excluded) {
                size.estimatedEncodedBytes = null;
                size.warning = "The encoded size estimate excludes the identity signature because it could not be safely bounded read-only. Check the signature and message size in Thunderbird's review window.";
              }
              return { identity, accountKey, recipients, useHtml, format, descs, images, body: preparedBody, size, customHeaders,
                ...(skipReview && size.warning ? { error: size.warning } : {}) };
            }
            // END COMPOSE PREPARATION

            function composeMail(args, { dryRun = false, validationErrors = [], quote } = {}) {
              const report = {
                wouldSucceed: false, blockers: [], warnings: [],
                mode: args.skipReview ? "direct-send" : "review-window",
                resolvedIdentity: null, isHtml: null,
                inputBodyLength: typeof args.body === "string" ? args.body.length : 0,
                recipients: null, attachments: [],
                estimatedEncodedBytes: null, warningThresholdBytes: null,
              };
              const refuse = error => dryRun ? { ...report, blockers: [error] } : { error };
              if (validationErrors.length) return { ...report, blockers: validationErrors };
              try {
                const plan = prepareCompose(args, quote);
                const { identity, accountKey, recipients, useHtml, format, descs, images, body, size, customHeaders } = plan;
                if (identity) Object.assign(report, {
                  resolvedIdentity: { id: identity.key, email: identity.email, name: identity.fullName || null },
                  isHtml: useHtml, recipients: recipients.counts,
                  attachments: [...descs, ...images].map(({ name, size, contentType }) => ({ name, size, ...(contentType ? { contentType } : {}) })),
                  estimatedEncodedBytes: size.estimatedEncodedBytes, warningThresholdBytes: size.warningThresholdBytes,
                  warnings: !args.skipReview && size.warning ? [size.warning] : [],
                });
                if (plan.error) return refuse(plan.error);
                if (dryRun) return { ...report, wouldSucceed: true };
                const preparedBody = rewriteInlineImageUrls(body, images);
                const fileDescs = materializeAttachmentDescs(descs);
                const msgComposeParams = Cc["@mozilla.org/messengercompose/composeparams;1"]
                  .createInstance(Ci.nsIMsgComposeParams);
                const composeFields = Cc["@mozilla.org/messengercompose/composefields;1"]
                  .createInstance(Ci.nsIMsgCompFields);
                Object.assign(composeFields, {
                  to: args.to || "", cc: args.cc || "", bcc: args.bcc || "",
                  subject: args.subject || "", body: preparedBody,
                });
                applyCustomHeaders(composeFields, customHeaders);
                msgComposeParams.identity = identity;
                msgComposeParams.type = Ci.nsIMsgCompType.New;
                msgComposeParams.composeFields = composeFields;
                msgComposeParams.format = format;
                if (args.skipReview) {
                  return sendThroughCompose(msgComposeParams, fileDescs, useHtml, accountKey).then(result => {
                    if (result.success) result.message = "Message sent";
                    return result;
                  });
                }
                // Bind attachments to this exact window, avoiding the focused-window race.
                for (const att of descsToMsgAttachments(fileDescs)) composeFields.addAttachment(att);
                Cc["@mozilla.org/messengercompose;1"].getService(Ci.nsIMsgComposeService)
                  .OpenComposeWindowWithParams(null, msgComposeParams);
                return { success: true, message: "Compose window opened" };
              } catch (e) {
                return refuse(e.message || String(e));
              }
            }

            function dryRunCompose(args, validationErrors) {
              if (!validationErrors?.length && (args.originalAction || args.originalFolderPath || args.originalMessageId)) {
                return previewOriginal(args);
              }
              return composeMail(args, { dryRun: true, validationErrors });
            }

            // Parse only the outer envelope of the fully classified original.
            // Never use Bcc, MIME descendants, or quoted text as recipients.
            function replyEnvelope(headers, all) {
              function addresses(field, required = false) {
                const rows = headers[field];
                if (!rows && !required) return [];
                if (rows?.length !== 1 || !rows[0].trim()) throw new Error("Ambiguous " + field);
                const parsed = MailServices.headerParser.parseEncodedHeaderW(rows[0]);
                if (!parsed.length || parsed.some(item => !item.email)) throw new Error("Invalid " + field);
                return parsed.map(item => item.email);
              }
              const from = addresses("from", true);
              const replyTo = addresses("reply-to");
              if (from.length !== 1 || replyTo.length > 1) throw new Error("Expected a single reply destination");
              const to = replyTo[0] || from[0];
              const cc = [];
              if (all) {
                const seen = new Set([from[0].toLowerCase(), to.toLowerCase()]);
                for (const account of getAccessibleAccounts()) {
                  for (const identity of account.identities) seen.add(identity.email.toLowerCase());
                }
                for (const email of [...addresses("to"), ...addresses("cc")]) {
                  if (!seen.has(email.toLowerCase())) cc.push(email);
                  seen.add(email.toLowerCase());
                }
              }
              return { author: from[0], to, cc };
            }

            async function previewOriginal(args) {
              const { originalAction, originalMessageId, originalFolderPath } = args;
              const fail = reason => ({ wouldSucceed: false, blockers: [reason] });
              if (!["reply", "replyAll", "forward"].includes(originalAction) ||
                  !originalMessageId || !originalFolderPath || !args.skipReview) return fail("Invalid original");
              const forward = originalAction === "forward";
              const tool = forward ? "forwardMessage" : "replyToMessage";
              try {
                const found = await findMessage(originalMessageId, originalFolderPath);
                if (found.error || found.msgHdr.messageId !== originalMessageId) return fail("Original unavailable");
                const check = () => {
                  for (const name of [tool, "getMessage", "dryRunCompose"]) {
                    const error = getMessageReadAccessError(name, found.location);
                    if (error) throw new Error(error);
                  }
                };
                check();
                const original = await getDirectSendOriginal(found.msgHdr, check);
                if (original.error) return fail(original.error);
                check();
                const details = { action: originalAction, sha256: original.sha256, attachments: [] };
                const quote = { msgHdr: found.msgHdr, original, forward };
                if (forward) {
                  if (original.quoted.raw && rawMessageHasForwardableParts(original.quoted.raw)) return fail("Signed parts unavailable");
                  Object.assign(quote, getForwardAttachmentDescs(original));
                  details.attachments = quote.descs.map(({ name, size }) => ({ name, size: size ?? null }));
                } else {
                  Object.assign(details, replyEnvelope(original.headers, originalAction === "replyAll"));
                  args = { ...args, to: details.to, cc: details.cc.join(", ") };
                }
                const report = composeMail(args, { dryRun: true, quote });
                return report.wouldSucceed ? { ...report, original: details } : report;
              } catch {
                return fail("Cannot verify original, recipients or attachments");
              }
            }

            // BEGIN DRAFT HELPERS
            function getIdentityFolderURI(identity, ...properties) {
              for (const prop of properties) {
                try {
                  const value = identity?.[prop];
                  const uri = typeof value === "string" ? value : value?.URI;
                  if (typeof uri === "string" && /^[a-z]+:\/\//i.test(uri)) return uri;
                } catch {
                  // A missing property may be undefined or throw on older versions.
                }
              }
              return null;
            }

            function getIdentityDraftFolderURI(identity) {
              return getIdentityFolderURI(identity, "draftsFolderURI", "draftFolder");
            }

            function isValidMessageIdList(value, maxCount) {
              // Reject rather than trim, bracket, or unfold caller-supplied headers.
              if (typeof value !== "string" || !value || value.length > 16384 || /[\x00-\x1f\x7f-\x9f]/.test(value)) return false;
              const ids = value.split(" ");
              return ids.length <= maxCount && ids.every(id => id.length <= 998 && /^<[^<>\s@]+@[^<>\s@]+>$/.test(id));
            }
            function isLiveDraftHeader(hdr, folder) {
              return hdr?.folder?.URI === folder.URI &&
                !(hdr.flags & (Ci.nsMsgMessageFlags.Expunged | Ci.nsMsgMessageFlags.IMAPDeleted));
            }

            async function findStoredDraft(messageId, folderPath, deadline) {
              const found = await findMessage(messageId, folderPath, { deadline });
              if (found.error) return found;
              if (!isLiveDraftHeader(found.msgHdr, found.folder)) {
                return { error: "The draft is no longer live in the requested Drafts folder" };
              }
              let isDrafts = false;
              try { isDrafts = found.msgHdr.folder.getFlag(Ci.nsMsgFolderFlags.Drafts); } catch { /* Fail closed. */ }
              return isDrafts ? found : { error: "The draft must be in an accessible folder with the Drafts flag" };
            }

            function isDraftOpenInCompose(msgHdr) {
              const getDraftId = (source, fields) => fields?.draftId ||
                (source?.type === Ci.nsIMsgCompType.Draft && source.originalMsgURI);
              for (const win of Services.wm.getEnumerator("msgcompose")) {
                if (win.closed) continue;
                try {
                  const compose = win.gMsgCompose;
                  const args = compose ? null : win.arguments?.[0];
                  let draftId = getDraftId(compose || args, compose?.compFields || args?.composeFields);
                  if (!draftId && args?.QueryInterface) {
                    const params = args.QueryInterface(Ci.nsIMsgComposeParams);
                    draftId = getDraftId(params, params.composeFields);
                  }
                  if (!draftId) continue;
                  const uri = draftId.replace(/\?.*$/, "");
                  if (uri === msgHdr.folder.getUriForMsg(msgHdr)) return true;
                  const hdr = MailServices.messageServiceFromURI(uri).messageURIToMsgHdr(uri);
                  if (isSameStoredMessage(hdr, msgHdr)) return true;
                } catch { /* The compose window can be initializing or closing. */ }
              }
              return false;
            }

            function hasSendLaterDraftHeaders(headers) {
              return Object.keys(headers).some(name => name.startsWith("x-send-later-"));
            }

            // END DRAFT HELPERS

            // BEGIN SAVE DRAFT TOOL
            // BEGIN SEND LATER SCHEDULING
            const SEND_LATER_MAX_DAYS = 366;
            const SEND_LATER_INFO_MAX_AGE_MS = 3 * 60 * 1000;
            const SEND_LATER_PAST_TOLERANCE_MS = 60 * 1000;
            const SEND_LATER_DAY_MS = 24 * 60 * 60 * 1000;
            const SEND_LATER_REVIEW_INSTRUCTION = "Omit sendAt to save a plain draft, or use sendMail with skipReview: false to send through Thunderbird's review window.";

            /**
             * Formats a date as an RFC 5322 date-time in local time, the format
             * Send Later itself writes into X-Send-Later-At.
             */
            function formatRfc5322Local(date) {
              const days = ["Sun", "Mon", "Tue", "Wed", "Thu", "Fri", "Sat"];
              const months = ["Jan", "Feb", "Mar", "Apr", "May", "Jun", "Jul", "Aug", "Sep", "Oct", "Nov", "Dec"];
              const offset = -date.getTimezoneOffset();
              const sign = offset >= 0 ? "+" : "-";
              const abs = Math.abs(offset);
              return `${days[date.getDay()]}, ${date.getDate()} ${months[date.getMonth()]} ${date.getFullYear()} ` +
                `${pad2(date.getHours())}:${pad2(date.getMinutes())}:${pad2(date.getSeconds())} ` +
                `${sign}${pad2(Math.floor(abs / 60))}${pad2(abs % 60)}`;
            }

            /**
             * Validates sendAt and returns the Send Later headers to set, or
             * { error }. Scheduling sends without review, so it is gated by the
             * same preference as skipReview.
             */
            function resolveSendLaterSchedule(sendAt) {
              const match = typeof sendAt === "string" && /^(\d{4})-(\d{2})-(\d{2})T(\d{2}):(\d{2})(?::(\d{2})(?:\.(\d{1,3}))?)?(Z|[+-]\d{2}:\d{2})?$/.exec(sendAt.trim());
              if (!match) {
                return { error: "sendAt must be an ISO 8601 date-time such as 2026-10-17T10:00 (local time) or 2026-10-17T10:00:00+02:00" };
              }
              if (isSkipReviewBlocked()) {
                return { error: "User preference blocks skipReview, and a scheduled draft is sent without review. Omit sendAt to save a plain draft." };
              }
              if (!isToolEnabled("sendMail")) {
                return { error: "sendAt requires the sendMail tool to be enabled; a scheduled draft is sent without review. Omit sendAt to save a plain draft." };
              }
              const now = Date.now();
              const info = globalThis.__tbMcpSendLaterInfo;
              if (!info || !Number.isFinite(info.checkedAt) || info.checkedAt > now ||
                  now - info.checkedAt > SEND_LATER_INFO_MAX_AGE_MS) {
                return { error: "Send Later add-on (sendlater3@kamens.us) is not installed, disabled, or its information is unavailable or older than 3 minutes; the draft was not saved." };
              }
              // A scheduled draft that Send Later will never scan would look
              // scheduled to the caller and silently stay in Drafts.
              if (info.sendDrafts !== true) {
                return { error: "Send Later is installed but does not send scheduled drafts (its \"send scheduled drafts\" option is off or unreadable); the draft was not saved." };
              }
              if (info.sendUnsentMsgs !== true) {
                return { error: "Send Later's \"send unsent messages\" option is off or unreadable; the draft was not saved." };
              }
              if (!(Number.isFinite(info.checkTimePref) && info.checkTimePref > 0)) {
                return { error: "Send Later is installed but its check interval is 0 or unreadable, so it never sends; the draft was not saved." };
              }
              const [year, month, day, hour, minute, second] = match.slice(1, 7).map(value => Number(value || 0));
              const calendarDay = new Date(0);
              calendarDay.setUTCFullYear(year, month - 1, day);
              if (calendarDay.getUTCFullYear() !== year || calendarDay.getUTCMonth() !== month - 1 ||
                  calendarDay.getUTCDate() !== day || hour > 23 || minute > 59 || second > 59) {
                return { error: "sendAt is not a valid calendar date-time" };
              }
              const date = new Date(sendAt.trim());
              if (Number.isNaN(date.getTime())) return { error: "sendAt is not a valid date" };
              // A local time in a DST gap must not silently move to a later hour.
              if (!match[8] && (date.getFullYear() !== year || date.getMonth() !== month - 1 ||
                  date.getDate() !== day || date.getHours() !== hour || date.getMinutes() !== minute)) {
                return { error: "sendAt is not a valid local date-time" };
              }
              // RFC 5322 headers have second precision. Report the stored instant.
              date.setUTCMilliseconds(0);
              if (date.getTime() < now - SEND_LATER_PAST_TOLERANCE_MS) return { error: "sendAt is in the past" };
              if (date.getTime() > now + SEND_LATER_MAX_DAYS * SEND_LATER_DAY_MS) return { error: `sendAt is more than ${SEND_LATER_MAX_DAYS} days ahead` };
              return { uuid: info.uuid, date, header: formatRfc5322Local(date) };
            }
            // END SEND LATER SCHEDULING

            const DRAFT_QUEUE_MAX_WAIT_MS = 30000;
            // Keep the entire write, including queue and raw read, under the
            // bridge's 150-second mail-operation timeout.
            const DRAFT_WRITE_BUDGET_MS = 145000;
            const DRAFT_VERIFICATION_TIMEOUT_MS = 15000;
            const DRAFT_REFRESH_ATTEMPT_MS = 3000;
            const DRAFT_POLL_INTERVAL_MS = 250;
            const DRAFT_QUEUE_BUSY_ERROR = "Draft writes are busy; the request timed out in the queue before it started. Try again.";
            let draftWriteQueue = Promise.resolve();

            function enqueueDraftWrite(task) {
              const queuedAt = Date.now();
              let timedOut = false;
              let timer;
              const expiry = new Promise(resolve => {
                timer = refreshTimer(DRAFT_QUEUE_MAX_WAIT_MS, () => {
                  timedOut = true;
                  resolve({ error: DRAFT_QUEUE_BUSY_ERROR });
                });
              });
              const next = draftWriteQueue.then(async () => {
                timer.cancel();
                if (timedOut || Date.now() >= queuedAt + DRAFT_QUEUE_MAX_WAIT_MS) return { error: DRAFT_QUEUE_BUSY_ERROR };
                return task(queuedAt + DRAFT_WRITE_BUDGET_MS);
              }).catch(error => ({ error: error?.message || String(error) }));
              draftWriteQueue = next.then(() => {}, () => {});
              return Promise.race([next, expiry]);
            }

            function saveDraft(to, subject, body, cc, bcc, isHtml, from, attachments, inReplyTo, references, replaceMessageId, replaceFolderPath, includeSignature, sendAt, headers, inlineImages) {
              return enqueueDraftWrite(deadline => saveDraftInternal({
                to, subject, body, cc, bcc, isHtml, from, attachments, inReplyTo, references,
                replaceMessageId, replaceFolderPath, includeSignature, sendAt, headers, inlineImages,
              }, { deadline }));
            }

            function checkDraftWriteAccess(toolName, location) {
              const error = getMessageReadAccessError("saveDraft", location) ||
                (toolName !== "saveDraft" && getMessageReadAccessError(toolName));
              if (error) throw new Error(error);
            }

            // Probe the folder database while remote refreshes run. A copy can
            // become visible before its refresh finishes, or the folder can
            // ignore an update request while it is still busy with the APPEND.
            async function waitForDraftFolderState(folder, deadline, probe, { waitForLocal = true } = {}) {
              const remote = !!folder.server?.type && !isLocalMessageStore(folder);
              let refresh = null;
              let nextRefreshAt = 0;
              for (;;) {
                if (!isFolderAccessible(folder)) return false;
                if (probe()) return true;
                const now = Date.now();
                const remaining = deadline - now;
                if (remaining <= 0 || (!remote && !waitForLocal)) return false;
                if (remote && !refresh && now >= nextRefreshAt) {
                  nextRefreshAt = now + DRAFT_REFRESH_ATTEMPT_MS;
                  refresh = waitForFolderRefresh(folder, Math.min(remaining, DRAFT_REFRESH_ATTEMPT_MS),
                    { requireFreshUpdate: true, retryIdleRemote: true })
                    .catch(() => {}).finally(() => { refresh = null; });
                }
                await new Promise(resolve => refreshTimer(Math.min(remaining, DRAFT_POLL_INTERVAL_MS), resolve));
              }
            }

            function snapshotDraftKeys(folder) {
              try {
                const keys = folder?.msgDatabase?.listAllKeys();
                // new Set(null) or new Set(undefined) also constructs an empty set.
                if (keys == null) return null;
                const snapshot = new Set(keys);
                for (const key of snapshot) {
                  if (!Number.isInteger(key) || key < 0 || key >= NSMSGKEY_NONE) return null;
                }
                return snapshot;
              } catch {
                return null;
              }
            }

            function hasDistinctStoredDraft(folder, { messageId, copiedKey, preSaveKeys, predecessor }) {
              if (!preSaveKeys || !messageId || messageId === predecessor?.id) return false;
              try {
                const db = folder.msgDatabase;
                const hdr = lookupHeaderInDatabase(db, messageId);
                if (!hdr) return false;
                const key = hdr.messageKey;
                if (key === predecessor?.key || preSaveKeys.has(key) || (copiedKey !== undefined && key !== copiedKey)) return false;
                return isLiveDraftHeader(getLiveMessageHeader(db, key, messageId), folder);
              } catch {
                return false;
              }
            }

            async function waitForNewDraft(folder, deadline, proof) {
              // Thunderbird 161 can call onStopCopy(0) after abandoning or
              // redirecting a copy. Check for a new key in the intended folder.
              if (!proof.preSaveKeys || !proof.messageId || proof.messageId === proof.predecessor?.id) return false;
              try {
                return await waitForDraftFolderState(folder, deadline, () => hasDistinctStoredDraft(folder, proof), { waitForLocal: false });
              } catch {
                return false;
              }
            }

            function isPredecessorRemoved(folder, { key, id }) {
              try {
                const db = folder.msgDatabase;
                // Check both indexes: the old ID can have moved to another key,
                // or the ID index can miss the row currently held at its key.
                return !isLiveDraftHeader(getLiveMessageHeader(db, key, id), folder) &&
                  !isLiveDraftHeader(lookupHeaderInDatabase(db, id), folder);
              } catch {
                return false;
              }
            }

            async function verifyDraftReplacement(result, draft, proof, toolName, deadline) {
              const { folder, location } = draft;
              const unverifiedSuccessor = "Could not verify a distinct new draft in the intended Drafts folder. The previous draft was preserved.";
              result.replaceVerified = false;
              try {
                if (!proof.preSaveKeys) {
                  return "Could not snapshot the intended Drafts folder before saving. The previous draft was preserved.";
                }
                if (!await waitForNewDraft(folder, deadline, proof)) return unverifiedSuccessor;

                const readPredecessor = () => {
                  checkDraftWriteAccess(toolName);
                  const current = readLocatedMessage(location);
                  if (current.error) throw new Error(current.error);
                  if (!isLiveDraftHeader(current.msgHdr, folder)) throw new Error("The previous draft is no longer live at its original key");
                  if (toolName === UPDATE_DRAFT_TOOL && isDraftOpenInCompose(current.msgHdr)) {
                    throw new Error(UPDATE_DRAFT_OPEN_ERROR);
                  }
                  return current.msgHdr;
                };

                const predecessor = readPredecessor();
                const views = await closeViewsShowingMessages([predecessor], Math.min(deadline, Date.now() + VIEW_READBACK_TIMEOUT_MS));
                reportClosedMessageViews(result, views);
                const livePredecessor = readPredecessor();
                if (!hasDistinctStoredDraft(folder, proof)) return unverifiedSuccessor;
                if (Date.now() >= deadline) return "The replacement verification deadline expired. The previous draft was preserved.";

                // Same storage deletion as Thunderbird's RemoveCurrentDraftMessage.
                await folder.deleteMessages([livePredecessor], null, true, false, null, false);
                if (!await waitForDraftFolderState(folder, deadline, () => isPredecessorRemoved(folder, location))) {
                  return "Could not confirm removal of the previous draft. Check Drafts before retrying.";
                }
                result.replaceVerified = true;
                return null;
              } catch (error) {
                return `Could not complete verified draft replacement: ${error.message || error}. Check Drafts before retrying.`;
              }
            }

            // The caller holds the draft queue throughout this operation.
            async function saveDraftInternal({
              to, subject, body, cc, bcc, isHtml, from, attachments, inReplyTo, references,
              replaceMessageId, replaceFolderPath, includeSignature, sendAt, keepHtmlBody, headers, inlineImages,
            }, { deadline, storedDraft, toolName = "saveDraft" }) {
              try {
                const customHeaders = resolveCustomHeaders(headers);
                validateInlineImageMode(inlineImages, isHtml);
                if (inReplyTo !== undefined && !isValidMessageIdList(inReplyTo, 1)) {
                  return { error: "inReplyTo must be one bracketed Message-ID (<id@example.com>), at most 998 characters, without whitespace or control characters" };
                }
                if (references !== undefined && !isValidMessageIdList(references, 100)) {
                  return { error: "references must be up to 100 bracketed Message-IDs separated by single spaces, at most 998 characters per ID and 16384 total, without control characters" };
                }
                if (replaceMessageId !== undefined && (typeof replaceMessageId !== "string" || !replaceMessageId.trim())) {
                  return { error: "replaceMessageId must be a non-empty message ID" };
                }
                // Resolve the predecessor before composing so a missing
                // draft cannot turn a replacement into a plain append.
                let draft = storedDraft;
                if (replaceMessageId && !draft) {
                  if (!replaceFolderPath) {
                    return { error: "replaceMessageId requires replaceFolderPath (the folder URI from searchMessages)" };
                  }
                  draft = await findStoredDraft(replaceMessageId, replaceFolderPath, deadline);
                  if (draft.error) return draft;
                }
                checkDraftWriteAccess(toolName, draft?.location);
                const replaceFolder = draft?.folder;

                // The replacement lookup can yield to changes in Send Safety or Tool Access.
                // Omitted or null sendAt keeps the plain draft behavior unchanged.
                let scheduled = null;
                if (sendAt !== undefined && sendAt !== null) {
                  scheduled = resolveSendLaterSchedule(sendAt);
                  if (scheduled.error) return { error: scheduled.error };
                  // splitAddressHeader/extractAddressEmail do not flatten empty
                  // groups. Reuse Thunderbird's parser without changing headers.
                  if (![to, cc, bcc].some(value => typeof value === "string" && value.trim() &&
                      MailServices.headerParser.parseDecodedHeader(value, false)
                        .some(address => typeof address.email === "string" && address.email.trim()))) {
                    return { error: "sendAt requires at least one recipient in To, Cc or Bcc. Omit sendAt to save a plain draft." };
                  }
                }

                const msgComposeParams = Cc["@mozilla.org/messengercompose/composeparams;1"]
                  .createInstance(Ci.nsIMsgComposeParams);

                const composeFields = Cc["@mozilla.org/messengercompose/composefields;1"]
                  .createInstance(Ci.nsIMsgCompFields);

                composeFields.to = to || "";
                composeFields.cc = cc || "";
                composeFields.bcc = bcc || "";
                composeFields.subject = subject || "";

                // Direct draft saves have no originalMsgURI to derive threading.
                if (inReplyTo !== undefined) {
                  composeFields.setHeader("In-Reply-To", inReplyTo);
                  composeFields.references = inReplyTo;
                }
                if (references !== undefined) composeFields.references = references;
                applyCustomHeaders(composeFields, customHeaders);
                if (storedDraft) {
                  for (const { name, value } of customHeaders) {
                    // Thunderbird can normalize valid ASCII values, including
                    // repeated spaces. Keep the old draft if a value would change.
                    try {
                      if (composeFields.getRawHeader(name) === value) continue;
                    } catch { /* Treat an unreadable round-trip value as unpreservable. */ }
                    return { error: `${UPDATE_DRAFT_CUSTOM_HEADER_ERROR} Thunderbird could not round-trip ${name}.` };
                  }
                }
                if (scheduled) {
                  composeFields.setHeader("X-Send-Later-Uuid", scheduled.uuid);
                  composeFields.setHeader("X-Send-Later-At", scheduled.header);
                }

                msgComposeParams.type = replaceMessageId
                  ? Ci.nsIMsgCompType.Draft
                  : Ci.nsIMsgCompType.New;
                msgComposeParams.composeFields = composeFields;

                const identityResult = setComposeIdentity(msgComposeParams, from, null);
                if (identityResult && identityResult.error) return identityResult;

                if (scheduled) {
                  const error = getDirectSendIdentityError(msgComposeParams.identity, SEND_LATER_REVIEW_INSTRUCTION);
                  if (error) return { error };
                }

                const draftURI = getIdentityDraftFolderURI(msgComposeParams.identity);
                let destination;
                try {
                  const opened = draftURI && getAccessibleFolder(draftURI);
                  if (opened && !opened.error) destination = opened.folder;
                } catch { /* An unresolved destination cannot be verified. */ }
                if (draft) {
                  if (!draftURI) return { error: "Cannot replace draft: the selected identity has no configured Drafts folder" };
                  if (!destination) return { error: "Cannot replace draft: the selected identity's Drafts folder is not accessible" };
                  if (destination.URI !== replaceFolder.URI) {
                    return { error: "Cannot replace draft outside the selected identity's configured Drafts folder; select the matching from identity" };
                  }
                }
                const intendedDrafts = replaceFolder || destination;

                const { useHtml, format } = resolveComposeFormat(msgComposeParams.identity, isHtml, msgComposeParams.type);
                msgComposeParams.format = format;
                // saveDraft always builds the message directly, so Thunderbird's
                // compose window never runs and never inserts the signature --
                // we have to append it ourselves. A fetched draft normally has
                // its signature already, so replacements default to preserving it.
                composeFields.body = keepHtmlBody && useHtml
                  ? body
                  : buildBodyWithSignature(body, msgComposeParams.identity, useHtml, isHtml, includeSignature ?? !draft);

                const { descs, images } = inspectOutboundParts(attachments, inlineImages, composeFields.body);
                const materialized = materializeAttachmentDescs([...descs, ...images]);
                const fileDescs = materialized.slice(0, descs.length);
                const embeddedImages = materialized.slice(descs.length);

                let scheduleWarning;
                if (scheduled && draft) {
                  scheduleWarning = "Both the old and new scheduled drafts may remain eligible to send.";
                } else if (draft && !storedDraft) {
                  // If a remote draft has no complete offline copy, its
                  // scheduling state is unknown without downloading the body.
                  const headers = readOuterHeaders(draft.msgHdr);
                  if (!headers) {
                    scheduleWarning = "Could not check the previous draft's scheduling headers. If it was scheduled, it may remain eligible to send.";
                  } else if (hasSendLaterDraftHeaders(headers)) {
                    scheduleWarning = "The previous scheduled draft may remain eligible to send.";
                  }
                }
                const preSaveKeys = intendedDrafts && (draft || scheduled || !isLocalMessageStore(intendedDrafts))
                  ? snapshotDraftKeys(intendedDrafts) : null;
                const { copiedKey, ...result } = await sendMessageDirectly(
                  composeFields,
                  msgComposeParams.identity,
                  fileDescs,
                  null,
                  msgComposeParams.type,
                  Ci.nsIMsgCompDeliverMode.SaveAsDraft,
                  useHtml ? "text/html" : "text/plain",
                  deadline, embeddedImages
                );
                if (!result.success) {
                  if (scheduleWarning && (!scheduled || result.saveOutcome === "uncertain")) result.warning = scheduleWarning;
                  if (scheduled && !draft) result.saveVerified = false;
                  return result;
                }

                // Thunderbird can create Drafts and populate this preference during the save.
                const folderPath = getIdentityDraftFolderURI(msgComposeParams.identity);
                let postSaveDrafts;
                try {
                  const opened = folderPath && getAccessibleFolder(folderPath);
                  if (opened && !opened.error) postSaveDrafts = opened.folder;
                } catch { /* Best-effort destination lookup. */ }

                const messageId = normalizeHeaderMessageId(composeFields.messageId);
                if (messageId) result.messageId = messageId;
                const proof = { messageId, preSaveKeys, copiedKey, predecessor: draft?.location };
                const verificationDeadline = Math.min(deadline, Date.now() + DRAFT_VERIFICATION_TIMEOUT_MS);
                if (draft) {
                  const warning = await verifyDraftReplacement(result, draft, proof, toolName, verificationDeadline);
                  if (warning) result.warning = scheduleWarning ? `${warning} ${scheduleWarning}` : warning;
                } else if (scheduled) {
                  result.saveVerified = Boolean(await waitForNewDraft(intendedDrafts, verificationDeadline, proof));
                  if (!result.saveVerified) {
                    result.warning = "Could not verify the new scheduled draft in the intended Drafts folder. Check Drafts and Send Later before retrying.";
                  }
                } else if (messageId) {
                  const visibilityFolder = intendedDrafts || postSaveDrafts;
                  try {
                    if (typeof visibilityFolder?.updateFolder === "function" &&
                        !isLocalMessageStore(visibilityFolder) && !Services.io.offline) {
                      // The first IMAP save can finish before Drafts has a usable database.
                      const probe = () => {
                        if (preSaveKeys) return hasDistinctStoredDraft(visibilityFolder, proof);
                        try {
                          return isLiveDraftHeader(lookupHeaderInDatabase(visibilityFolder.msgDatabase, messageId), visibilityFolder);
                        } catch { return false; }
                      };
                      await waitForDraftFolderState(visibilityFolder,
                        Math.min(verificationDeadline, Date.now() + DRAFT_REFRESH_ATTEMPT_MS * 2), probe, { waitForLocal: false });
                    }
                  } catch { /* The copy already succeeded. */ }
                }

                result.message = result.replaceVerified ? "Draft replaced"
                  : result.warning ? "Draft save reported" : "Draft saved";
                if (scheduled) {
                  if (result.replaceVerified || result.saveVerified) result.message += `, scheduled by Send Later for ${scheduled.header}`;
                  result.sendAt = scheduled.date.toISOString();
                }

                // Account access can change while waiting for the folder index.
                try {
                  if (postSaveDrafts && isFolderAccessible(postSaveDrafts)) result.folderPath = folderPath;
                } catch { /* Best-effort destination reporting. */ }
                return result;
              } catch (e) {
                return { error: e.toString() };
              }
            }
            // END SAVE DRAFT TOOL

            // BEGIN UPDATE DRAFT TOOL
            const UPDATE_DRAFT_PROTECTED_ERROR = "Cannot update a protected or unverifiable draft. Edit it in Thunderbird.";
            const UPDATE_DRAFT_OPEN_ERROR = "The draft is open in a Thunderbird compose window. Close it before updating the draft.";
            const UPDATE_DRAFT_TOOL = "updateDraft";

            const UPDATE_DRAFT_MIME_ERROR = "Could not extract a supported body and every part of the stored draft. Edit it in Thunderbird.";
            const UPDATE_DRAFT_INLINE_ERROR = "The draft has inline images that updateDraft cannot preserve. Edit it in Thunderbird.";
            const DRAFT_RECIPIENT_HEADERS = ["to", "cc", "bcc"];

            function hasUnsupportedDraftInfo(value) {
              const unsetFormat = Ci.nsIMsgCompSendFormat?.Unset;
              return value.split(";").some((part, index) => {
                const token = part.trim().toLowerCase();
                if (!token || (index === 0 && token === "internal/draft")) return false;
                const setting = /^([a-z][a-z0-9-]*)\s*=\s*(.*)$/.exec(token);
                if (!setting) return true;
                const [, key, state] = setting;
                if (!state || state === "0") return false;
                // Thunderbird writes its Unset enum as a nonzero number.
                return key !== "deliveryformat" || unsetFormat === undefined || state !== String(unsetFormat);
              });
            }

            // Match attachments by their position in this exact tree. Walk the
            // remaining parts as one body, with an optional plain/HTML pair.
            function readUpdatableDraftMime(root) {
              const parts = parseAttachmentPartsFromRawMime(null, {
                root, includeAttachedMessages: true, includeInlineImages: true, strictBase64: true,
              });
              const byPart = new Map(parts.map(part => [part.partName, part]));
              const attachments = [];

              function readBody(entity) {
                const names = getRawMimeNames(entity.headers);
                if (byPart.has(entity.partName) || names.undecodable || names.names.length ||
                    (entity.contentDisposition.value && entity.contentDisposition.value !== "inline")) {
                  throw new Error(UPDATE_DRAFT_MIME_ERROR);
                }
                let body;
                try { body = decodeRawMimeTextPart(entity, { fatal: true }); } catch { /* Report the MIME refusal below. */ }
                if (!body) throw new Error(UPDATE_DRAFT_MIME_ERROR);
                if (body.isHtml && getInlineImageContentIdReferences(body.text).length) throw new Error(UPDATE_DRAFT_INLINE_ERROR);
                return body;
              }

              function walk(entity) {
                const type = entity.contentType.value;
                if (type === "multipart/signed") throw new Error(UPDATE_DRAFT_PROTECTED_ERROR);
                if (type === "multipart/related") throw new Error(UPDATE_DRAFT_INLINE_ERROR);
                if (type.startsWith("multipart/")) {
                  if (!entity.parts.length || entity.depthLimitReached || entity.contentDisposition.value) {
                    throw new Error(UPDATE_DRAFT_MIME_ERROR);
                  }
                  if (type === "multipart/alternative") {
                    let plain;
                    let html;
                    for (const child of entity.parts) {
                      if (child.contentType.value === "multipart/signed") throw new Error(UPDATE_DRAFT_PROTECTED_ERROR);
                      const candidate = readBody(child);
                      if (candidate.isHtml && !html) html = candidate;
                      else if (!candidate.isHtml && !plain) plain = candidate;
                      else throw new Error(UPDATE_DRAFT_MIME_ERROR);
                    }
                    return html || plain;
                  }
                  if (type !== "multipart/mixed") throw new Error(UPDATE_DRAFT_MIME_ERROR);
                  let body;
                  for (const child of entity.parts) {
                    const candidate = walk(child);
                    if (!candidate) continue;
                    if (body) throw new Error(UPDATE_DRAFT_MIME_ERROR);
                    body = candidate;
                  }
                  return body;
                }

                const part = byPart.get(entity.partName);
                if (!part) return readBody(entity);
                if (part.isInline && part.contentId) throw new Error(UPDATE_DRAFT_INLINE_ERROR);
                if (!part.isAttachment || (isRawMimeEmbeddedMessage(entity) && !part.filename) ||
                    Object.hasOwn(entity.headers, "x-mozilla-external-attachment-url")) {
                  throw new Error(UPDATE_DRAFT_MIME_ERROR);
                }
                attachments.push({
                  name: part.filename || "attachment",
                  contentType: part.contentType,
                  base64: encodeByteStringToBase64(rawMimeToByteString(part.bytes)),
                });
                return null;
              }

              const body = walk(root);
              if (!body) throw new Error(UPDATE_DRAFT_MIME_ERROR);
              return { body, attachments };
            }

            function decodeDraftAddressHeader(value) {
              if (!/[^\x00-\x7f]/.test(value)) return value;
              try {
                return new TextDecoder("utf-8", { fatal: true }).decode(rawMimeBytesFromByteString(value));
              } catch {
                // Older drafts can contain literal Latin-1 bytes.
                return value;
              }
            }

            function readUpdatableDraftCustomHeaders(raw) {
              const { header } = findRawMimeHeaderBodySplit(raw);
              const customHeaders = [];
              let previousCustomHeader;
              // Work from physical lines: the normalized MIME header map loses
              // spelling, whitespace and whether a value was folded.
              for (const line of header.split(/\r\n|\r|\n/)) {
                if (/^[ \t]/.test(line)) {
                  if (previousCustomHeader) throw new Error(`Header ${previousCustomHeader} spans multiple lines`);
                  continue;
                }
                previousCustomHeader = undefined;
                if (!/^X-/i.test(line)) continue;
                const colon = line.indexOf(":");
                const name = colon < 0 ? line : line.slice(0, colon);
                if (RESERVED_CUSTOM_HEADER.test(name.trim())) continue;
                if (colon < 0) throw new Error("A custom X- header is missing its colon");
                previousCustomHeader = name;
                const value = line.slice(colon + 1).replace(/^ /, "");
                customHeaders.push({ name, value });
              }
              return resolveCustomHeaders(customHeaders);
            }

            function updateDraft(messageId, folderPath, fields = {}) {
              return enqueueDraftWrite(async deadline => {
                if (typeof messageId !== "string" || !messageId.trim()) return { error: "messageId must be a non-empty message ID" };
                if (!folderPath) return { error: "folderPath is required (the Drafts folder URI from searchMessages)" };

                const checkAccess = location => checkDraftWriteAccess(UPDATE_DRAFT_TOOL, location);
                checkAccess();
                const draft = await findStoredDraft(messageId, folderPath, deadline);
                if (draft.error) return draft;
                const { msgHdr, location } = draft;
                const checkDraftAccess = () => checkAccess(location);
                checkDraftAccess();
                if (isDraftOpenInCompose(msgHdr)) return { error: UPDATE_DRAFT_OPEN_ERROR };
                if (hasRecordedEncryption(msgHdr)) return { error: UPDATE_DRAFT_PROTECTED_ERROR };

                let raw;
                try {
                  raw = await readCompleteRawMessage(msgHdr, {
                    deadline: Math.min(deadline, Date.now() + MESSAGE_READ_TIMEOUT_MS),
                    checkAccess: checkDraftAccess,
                  });
                } catch (error) {
                  checkDraftAccess();
                  return { error: getMessageReadFailure(error, "Failed to read the draft") };
                }
                checkDraftAccess();
                if (isDraftOpenInCompose(msgHdr)) return { error: UPDATE_DRAFT_OPEN_ERROR };
                if (hasRecordedEncryption(msgHdr) || classifyRawMessageReadSafety(raw) !== "clear") {
                  return { error: UPDATE_DRAFT_PROTECTED_ERROR };
                }

                const root = parseRawMimeEntity(raw, { maxDepth: 10, requireComplete: true });
                if (!root) return { error: UPDATE_DRAFT_MIME_ERROR };
                const { headers } = root;
                const header = name => getRawMimeHeader(headers, name);
                if (hasSendLaterDraftHeaders(headers)) {
                  return { error: "The draft has Send Later scheduling headers. Edit it in Thunderbird or use saveDraft with replaceMessageId and sendAt." };
                }
                if (Object.keys(headers).some(name => /^x-(?:enigmail|openpgp)-/.test(name))) {
                  return { error: UPDATE_DRAFT_PROTECTED_ERROR };
                }

                const unsupportedHeader = ["reply-to", "disposition-notification-to", "return-receipt-to"]
                  .find(name => Object.hasOwn(headers, name));
                const unpreservable = unsupportedHeader ||
                  (headers["x-mozilla-draft-info"]?.some(hasUnsupportedDraftInfo) && "X-Mozilla-Draft-Info");
                if (unpreservable) {
                  return { error: `The draft has ${unpreservable} settings that updateDraft cannot preserve. Edit it in Thunderbird.` };
                }

                let customHeaders;
                try {
                  customHeaders = readUpdatableDraftCustomHeaders(raw);
                } catch (error) {
                  return { error: `${UPDATE_DRAFT_CUSTOM_HEADER_ERROR} ${error.message}` };
                }

                const { body, isHtml, from } = fields;
                const parseAddresses = value => MailServices.headerParser.parseEncodedHeaderW(value);
                const old = {};
                for (const name of DRAFT_RECIPIENT_HEADERS) {
                  const value = decodeDraftAddressHeader(header(name));
                  const hasGroups = value && MailServices.headerParser.parseDecodedHeader(value, true)
                    .some(address => Array.isArray(address.group));
                  if (hasGroups || headers[name]?.length > 1) {
                    if (fields[name] == null) {
                      return { error: `The draft has ${hasGroups ? "an address group" : "multiple headers"} in ${name}. Supply a new ${name} value or edit it in Thunderbird.` };
                    }
                    // Compare to the original syntax when explicitly replacing it.
                    old[name] = value;
                  } else {
                    old[name] = value ? MailServices.headerParser.makeMimeHeader(parseAddresses(value)) : "";
                  }
                }
                old.subject = decodeMimeHeaderValue(header("subject"));
                const next = Object.fromEntries(Object.keys(old).map(name => [name, fields[name] ?? old[name]]));
                const changed = Object.keys(old).filter(key => next[key] !== old[key]);

                const senders = parseAddresses(decodeDraftAddressHeader(header("from")));
                const oldEmail = senders[0]?.email;
                const oldIdentity = findIdentity(header("x-identity-key")) || findIdentity(oldEmail);
                const preservesSender = senders.length === 1 && headers.from?.length === 1 &&
                  oldEmail && oldIdentity?.email?.toLowerCase() === oldEmail.toLowerCase();
                if (from != null) {
                  const identity = findIdentity(from);
                  if (!identity) return { error: "The requested sender must be an accessible Thunderbird identity" };
                  if (!preservesSender || identity.key !== oldIdentity.key) changed.push("from");
                } else if (!oldIdentity) {
                  return { error: "The stored sender could not be resolved to an accessible identity. Supply from or edit the draft in Thunderbird." };
                } else if (!preservesSender) {
                  return { error: "The stored From address differs from the identity's address. Supply from explicitly or edit the draft in Thunderbird." };
                }

                // Thunderbird stores the default Sent-folder URI in Fcc.
                // Compare against the stored sender's identity so an explicit
                // From change cannot hide a prior custom Fcc.
                const fcc = header("fcc");
                const defaultFcc = oldIdentity?.doFcc ? getIdentityFolderURI(oldIdentity, "fccFolderURI", "fccFolder") : "";
                if (headers.fcc?.length > 1 || (fcc && (fcc.startsWith("nocopy://") || fcc !== defaultFcc))) {
                  return { error: "The draft has custom or multiple Fcc settings that updateDraft cannot preserve. Edit it in Thunderbird." };
                }

                const { body: oldBody, attachments: existing } = readUpdatableDraftMime(root);
                if (!root.parts.length && !/base64/i.test(header("content-transfer-encoding"))) {
                  // The single-part extractor includes the final MIME line break.
                  oldBody.text = oldBody.text.replace(/\r?\n$/, "");
                }
                const useHtml = isHtml ?? oldBody.isHtml;
                let newBody = body ?? oldBody.text;
                if (body == null && useHtml !== oldBody.isHtml) {
                  if (!useHtml && truncateHtmlForParsing(oldBody.text).truncated) {
                    return { error: "The HTML body is too large to convert to plain text without truncating it. Supply a new body or edit it in Thunderbird." };
                  }
                  newBody = useHtml ? formatBodyHtml(oldBody.text, false) : stripHtml(oldBody.text);
                }
                if (body != null && body !== oldBody.text) changed.push("body");
                if (useHtml !== oldBody.isHtml) changed.push("isHtml");
                const addAttachments = fields.addAttachments ?? [];
                const removeAttachments = fields.removeAttachments ?? [];
                const missing = removeAttachments.filter(name => !existing.some(att => att.name === name));
                if (missing.length) {
                  return { error: `The draft has no attachment named ${missing.map(name => JSON.stringify(name)).join(", ")}` };
                }
                const addedNames = filePathsToAttachDescs(addAttachments, { dryRun: true }).descs.map(desc => desc.name);
                const dropped = new Set([...removeAttachments, ...addedNames]);
                const kept = existing.filter(att => !dropped.has(att.name));

                if (addAttachments.length || removeAttachments.length) changed.push("attachments");
                if (!changed.length) return { error: "Nothing to change: every given field equals the draft's current value" };

                // Stored threading headers may be folded; saveDraft expects single spaces.
                const ids = name => header(name).split(/\s+/).filter(Boolean).join(" ") || undefined;
                checkDraftAccess();
                const result = await saveDraftInternal({
                  ...next, body: newBody, isHtml: useHtml, from: from ?? oldIdentity.key,
                  attachments: [...kept, ...addAttachments], inReplyTo: ids("in-reply-to"), references: ids("references"),
                  replaceMessageId: messageId, replaceFolderPath: folderPath, includeSignature: false, headers: customHeaders,
                  // Keep preformatted HTML and the signature already in it.
                  keepHtmlBody: body == null && oldBody.isHtml && useHtml,
                }, { deadline, storedDraft: draft, toolName: UPDATE_DRAFT_TOOL });
                // The predecessor can be gone now. Recheck the folder and
                // tool permissions before disclosing any stored metadata.
                checkAccess();
                const opened = getAccessibleFolder(folderPath);
                if (opened.error) return { error: opened.error };
                if (!result.success) return result;
                return { ...result, changed, attachments: [...kept.map(att => att.name), ...addedNames] };
              });
            }
            // END UPDATE DRAFT TOOL

            /**
             * Replies to a message with quoted original. Opens a compose window
             * for review, or sends directly when skipReview is true.
             *
             * Review path uses Thunderbird's native reply compose flow so it can
             * build the quoted original, place the identity signature according
             * to user preferences, and set threading headers/disposition flags.
             * skipReview sends through a windowless nsIMsgCompose, so it keeps a
             * manual quoted body. Thunderbird marks the original as replied.
             *
             * saveAsDraft runs the same native review flow, then saves the reply
             * to Drafts and closes the window instead of leaving it open.
             */
	            // BEGIN REPLY TOOL
	            async function replyToMessage(messageId, folderPath, body, replyAll, isHtml, to, cc, bcc, from, attachments, skipReview, saveAsDraft, includeSignature, headers, inlineImages, expectedOriginalSha256) {
	              try {
	                const hasInlineImages = validateInlineImageMode(inlineImages, isHtml, skipReview);
	                if (skipReview && saveAsDraft) {
	                  return { error: "saveAsDraft cannot be combined with skipReview" };
	                }
	                if (saveAsDraft && !isToolEnabled("saveDraft")) {
	                  return { error: "saveAsDraft requires the saveDraft tool to be enabled" };
	                }
	                if (skipReview && isSkipReviewBlocked()) {
	                  return { error: "User preference blocks skipReview. Retry with skipReview: false (or omitted) to open the review window instead." };
	                }
	                const customHeaders = resolveCustomHeaders(headers);
	                const found = await findMessage(messageId, folderPath);
	                if (found.error) {
	                  return found;
	                }
	                const { msgHdr, folder } = found;
	                const selectedIdentity = {};
	                const identityResult = setComposeIdentity(selectedIdentity, from, folder.server);
	                if (identityResult && identityResult.error) {
	                  return identityResult;
	                }
	                if (skipReview) {
	                  const error = getDirectSendIdentityError(selectedIdentity.identity);
	                  if (error) {
	                    return { error };
	                  }
	                }
	                const msgURI = folder.getUriForMsg(msgHdr);
	                const compType = replyAll ? Ci.nsIMsgCompType.ReplyAll : Ci.nsIMsgCompType.Reply;

	                const checkOriginalAccess = () => {
                      const error = getMessageReadAccessError("replyToMessage", found.location);
                      if (error) throw new Error(error);
                      if (skipReview && !isToolEnabled("getMessage")) throw new Error("Message reads disabled");
                      if (skipReview) checkAutomaticCopies(selectedIdentity.identity);
                      if (saveAsDraft && !isToolEnabled("saveDraft")) throw new Error("saveAsDraft requires the saveDraft tool to be enabled");
                      if (skipReview) {
                        if (isSkipReviewBlocked()) throw new Error("User preference blocks skipReview. Retry with skipReview: false.");
                        const identityError = getDirectSendIdentityError(selectedIdentity.identity);
                        if (identityError) throw new Error(identityError);
                      }
                    };
                    checkOriginalAccess();
	                const directOriginal = skipReview || saveAsDraft ? await getDirectSendOriginal(msgHdr, checkOriginalAccess, saveAsDraft) : null;
	                if (directOriginal?.error) return directOriginal;
                if (expectedOriginalSha256 !== undefined && expectedOriginalSha256 !== directOriginal?.sha256)
                  return { error: "Original message changed after preview" };
                    if (directOriginal) checkOriginalAccess();
	                if (skipReview) {
	                  // MIME reading can yield to preference changes. Recheck before allocation.
	                  const error = getDirectSendIdentityError(selectedIdentity.identity);
	                  if (error) return { error };
	                }
	                if (directOriginal && Date.now() >= directOriginal.deadline) {
                      return { error: saveAsDraft ? DRAFT_ORIGINAL_ERROR : DIRECT_SEND_ORIGINAL_ERROR };
                    }
	                const fragment = hasInlineImages
	                  ? formatBodyFragmentHtml(body, isHtml, true) : body;
	                const { descs: inspectedDescs, images } = inspectOutboundParts(attachments, inlineImages, fragment, { rewriteBody: true });
	                const bodyFragment = images.length ? rewriteInlineImageUrls(fragment, images) : undefined;
	                const identity = selectedIdentity.identity;
	                const { useHtml, format } = resolveComposeFormat(identity, isHtml, compType);
	                let preparedAccountKey;
	                let sizePlan;
	                if (skipReview) {
	                  preparedAccountKey = getComposeAccountKey(selectedIdentity.identity);
	                  sizePlan = quotedSizePlan({ body, isHtml, includeSignature, to, cc, bcc },
                    identity, useHtml, msgHdr, directOriginal, false, inspectedDescs, customHeaders);
                  const size = assessComposeSize(sizePlan);
	                  if (size.warning) return { error: size.warning };
	                }
	                const fileDescs = skipReview ? inspectedDescs : materializeAttachmentDescs(inspectedDescs);
	                return await new Promise((resolve) => {
	                  const msgComposeParams = Cc["@mozilla.org/messengercompose/composeparams;1"]
	                    .createInstance(Ci.nsIMsgComposeParams);
	                  msgComposeParams.identity = selectedIdentity.identity;

	                  const composeFields = Cc["@mozilla.org/messengercompose/composefields;1"]
	                    .createInstance(Ci.nsIMsgCompFields);

	                  msgComposeParams.type = compType;
	                  msgComposeParams.originalMsgURI = msgURI;
	                  msgComposeParams.composeFields = composeFields;

	                  try {
	                    msgComposeParams.origMsgHdr = msgHdr;
	                  } catch {}

	                  msgComposeParams.format = format;

	                  // Pass through only the fields the caller explicitly provided.
	                  // Any field left undefined is filled in by Thunderbird's native
	                  // reply/reply-all machinery (including proper Reply-To,
	                  // Mail-Followup-To, mailing-list handling, and self-filtering
	                  // against the selected identity). Our old custom
	                  // getReplyAllCcRecipients path bypassed all of that.
	                  const reviewTo = to;
	                  const reviewCc = cc;

	                  if (skipReview) {
	                    applyCustomHeaders(composeFields, customHeaders);
	                    if (replyAll) {
	                      composeFields.to = to || msgHdr.author;
	                      if (cc) {
	                        composeFields.cc = cc;
	                      } else {
	                        const replyAllCc = getReplyAllCcRecipients(msgHdr, folder);
	                        if (replyAllCc) composeFields.cc = replyAllCc;
	                      }
	                    } else {
	                      composeFields.to = to || msgHdr.author;
	                      if (cc) composeFields.cc = cc;
	                    }

	                    composeFields.bcc = bcc || "";

	                    // nsIMsgCompose.initialize sets the "Re:" subject from msgHdr.
	                    const parentId = `<${msgHdr.messageId}>`;
	                    composeFields.references = parentId;
	                    composeFields.setHeader("In-Reply-To", parentId);

	                    composeFields.body = sizePlan.body;
	                    const materialized = materializeAttachmentDescs(fileDescs);
	                    const size = assessMaterializedComposeSize(sizePlan, materialized);
	                    if (size.warning) {
	                      resolve({ error: size.warning });
	                      return;
	                    }
	                    // On success Thunderbird marks the original replied.
	                    sendThroughCompose(msgComposeParams, materialized, useHtml, preparedAccountKey).then(result => {
	                      if (result.success) {
	                        let msg = "Reply sent";
	                        result.message = msg;
	                      }
	                      resolve(result);
	                    }).catch(e => {
	                      // The promise helpers above resolve rather than reject today, but
	                      // nothing in their signature guarantees it and this promise has no
	                      // timeout of its own -- an unhandled rejection would hang the request
	                      // forever instead of failing it.
	                      resolve({ error: e.toString() });
	                    });
	                    return;
	                  }

	                  openReplyWindow();

	                  function openReplyWindow() {
                        if (saveAsDraft) checkOriginalAccess();
	                    openComposeWindowWithCustomizations(
	                      msgComposeParams,
	                      msgURI,
	                      compType,
	                      msgComposeParams.identity,
	                      body,
	                      isHtml,
	                      reviewTo,
	                      reviewCc,
	                      bcc,
	                      fileDescs,
                          {
                            afterInsert: saveAsDraft ? (composeWin) => {
                              try { checkOriginalAccess(); } catch (error) { return { error: error.message }; }
                              return saveComposeWindowAsDraft(composeWin, checkOriginalAccess);
                            } : undefined,
                            checkAccess: saveAsDraft ? checkOriginalAccess : undefined,
                            customHeaders, bodyFragment,
                            checkWarning: saveAsDraft ? undefined : (composeWin) => {
                              const doc = composeWin.getBrowser?.()?.contentDocument;
                              if (doc?.querySelector?.("div.moz-cite-prefix") && !doc.querySelector('blockquote[type="cite"]')) {
                                return "Thunderbird added a reply attribution but omitted the original message quote. Check the reply in Thunderbird before sending.";
                              }
                            },
                          }
	                    ).then(result => {
	                      if (saveAsDraft) {
                            try { checkOriginalAccess(); } catch (error) {
                              resolve({ error: error.message, saveOutcome: "uncertain" });
                              return;
                            }
                          }
	                      if (result.success) {
	                        let msg = saveAsDraft ? "Reply saved as draft" : "Reply window opened";
	                        result.message = msg;
	                      }
	                      resolve(result);
	                    }).catch(e => {
	                      // The promise helpers above resolve rather than reject today, but
	                      // nothing in their signature guarantees it and this promise has no
	                      // timeout of its own -- an unhandled rejection would hang the request
	                      // forever instead of failing it.
	                      resolve({ error: e.toString() });
	                    });
	                  }

	                });
	              } catch (e) {
	                return { error: e.toString() };
	              }
            }
            // END REPLY TOOL

            /**
             * Forwards a message with original content and attachments.
             *
             * Review path uses Thunderbird's native ForwardInline compose flow so
             * TB builds the forward body with a proper <blockquote type="cite">
             * quote, auto-attaches the original message's attachments, places the
             * identity signature per user preferences, and sets the $Forwarded
             * disposition on the original after a successful send. The caller's
             * intro body is injected via NotifyComposeBodyReady, mirroring how
             * replyToMessage handles intro injection.
             *
             * skipReview sends through a windowless nsIMsgCompose, so it keeps a
             * manual forward block and attaches originals from MsgHdrToMimeMessage.
             * Thunderbird sets the subject, References and $Forwarded disposition.
             */
            // BEGIN FORWARD TOOL
            function getForwardAttachmentDescs({ mime, rawBytes }) {
              const descs = [];
              const attachments = mime?.allUserAttachments;
              let inheritedRawBytes = 0;
              for (const att of attachments || []) {
                if (!att) {
                  inheritedRawBytes = rawBytes;
                  continue;
                }
                if (isExternalAttachment(att)) {
                  throw new Error("Direct forward cannot include an external attachment link, because its content is not stored in the message. Use skipReview: false to review in Thunderbird.");
                }
                const url = att.url;
                const fetchRefusal = getSystemPrincipalFetchRefusal(url);
                if (fetchRefusal) {
                  throw new Error(`Direct forward cannot include this attachment: ${fetchRefusal}. Use skipReview: false to review in Thunderbird.`);
                }
                const desc = { url, name: att.name, contentType: att.contentType };
                let size;
                // Gloda counts embedded message children without their headers or boundaries.
                if (!normalizeAttachmentContentType(desc.contentType).startsWith("message/")) {
                  try { size = att.size; } catch { /* Use the raw snapshot for unreadable sizes. */ }
                }
                if (Number.isSafeInteger(size) && size >= 0) desc.size = size;
                else inheritedRawBytes = rawBytes;
                descs.push(desc);
              }
              return { descs, inheritedRawBytes };
            }

            async function forwardMessage(messageId, folderPath, to, body, isHtml, cc, bcc, from, attachments, skipReview, includeSignature, headers, expectedOriginalAttachments, expectedOriginalSha256) {
              try {
                if (skipReview && isSkipReviewBlocked()) {
                  return { error: "User preference blocks skipReview. Retry with skipReview: false (or omitted) to open the review window instead." };
                }
                const customHeaders = resolveCustomHeaders(headers);
                const found = await findMessage(messageId, folderPath);
                if (found.error) return found;
                const { msgHdr, folder } = found;
                const selectedIdentity = {};
                const identityResult = setComposeIdentity(selectedIdentity, from, folder.server);
                if (identityResult && identityResult.error) {
                  return identityResult;
                }
                if (skipReview) {
                  const error = getDirectSendIdentityError(selectedIdentity.identity);
                  if (error) {
                    return { error };
                  }
                }
                const msgURI = folder.getUriForMsg(msgHdr);
                const compType = Ci.nsIMsgCompType.ForwardInline;

                const checkOriginalAccess = () => {
                  const error = getMessageReadAccessError("forwardMessage", found.location);
                  if (error) throw new Error(error);
                  if (skipReview && !isToolEnabled("getMessage")) throw new Error("Message reads disabled");
                  if (skipReview) checkAutomaticCopies(selectedIdentity.identity);
                  if (skipReview) {
                    if (isSkipReviewBlocked()) throw new Error("User preference blocks skipReview. Retry with skipReview: false.");
                    const identityError = getDirectSendIdentityError(selectedIdentity.identity);
                    if (identityError) throw new Error(identityError);
                  }
                };
                checkOriginalAccess();
                const directOriginal = skipReview ? await getDirectSendOriginal(msgHdr, checkOriginalAccess) : null;
                if (directOriginal?.error) return directOriginal;
                if (expectedOriginalSha256 !== undefined && expectedOriginalSha256 !== directOriginal?.sha256)
                  return { error: "Original message changed after preview" };
                if (directOriginal) checkOriginalAccess();
                // Withheld clear-signed parts have no safe message-part URLs.
                if (directOriginal?.quoted.raw && rawMessageHasForwardableParts(directOriginal.quoted.raw)) {
                  return { error: `Direct forward of this signed message cannot include its attachments without review. ${DIRECT_SEND_REVIEW_INSTRUCTION}` };
                }
                if (skipReview) {
                  // MIME reading can yield to preference changes. Recheck before allocation.
                  const error = getDirectSendIdentityError(selectedIdentity.identity);
                  if (error) return { error };
                }
                if (directOriginal && Date.now() >= directOriginal.deadline) return { error: DIRECT_SEND_ORIGINAL_ERROR };
                const { descs: fileDescs } = filePathsToAttachDescs(attachments, { dryRun: skipReview });
                const identity = selectedIdentity.identity;
                const { useHtml, format } = resolveComposeFormat(identity, isHtml, compType);
                let originalDescs = [];
                let inheritedRawBytes = 0;
                let preparedAccountKey;
                let sizePlan;
                if (skipReview) {
                  preparedAccountKey = getComposeAccountKey(selectedIdentity.identity);
                  ({ descs: originalDescs, inheritedRawBytes } = getForwardAttachmentDescs(directOriginal));
                  if (expectedOriginalAttachments !== undefined &&
                      JSON.stringify(expectedOriginalAttachments) !== JSON.stringify(originalDescs.map(d => d.name))) {
                    return { error: "Original attachments changed after preview" };
                  }
                  sizePlan = quotedSizePlan({ body, isHtml, includeSignature, to, cc, bcc },
                    identity, useHtml, msgHdr, directOriginal, true, fileDescs, customHeaders, originalDescs, inheritedRawBytes);
                  const size = assessComposeSize(sizePlan);
                  if (size.warning) return { error: size.warning };
                }
                return await new Promise((resolve) => {
                  const msgComposeParams = Cc["@mozilla.org/messengercompose/composeparams;1"]
                    .createInstance(Ci.nsIMsgComposeParams);
                  msgComposeParams.identity = selectedIdentity.identity;

                  const composeFields = Cc["@mozilla.org/messengercompose/composefields;1"]
                    .createInstance(Ci.nsIMsgCompFields);

                  msgComposeParams.type = compType;
                  msgComposeParams.originalMsgURI = msgURI;
                  msgComposeParams.composeFields = composeFields;

                  try {
                    msgComposeParams.origMsgHdr = msgHdr;
                  } catch {}

                  msgComposeParams.format = format;

                  if (skipReview) {
                    applyCustomHeaders(composeFields, customHeaders);
                    composeFields.to = to;
                    composeFields.cc = cc || "";
                    composeFields.bcc = bcc || "";

                    // nsIMsgCompose.initialize sets the "Fwd:" subject and References from msgHdr.
                    composeFields.body = sizePlan.body;
                    const materialized = materializeAttachmentDescs(fileDescs);
                    const size = assessMaterializedComposeSize(sizePlan, materialized);
                    if (size.warning) {
                      resolve({ error: size.warning });
                      return;
                    }
                    const allDescs = [...originalDescs, ...materialized];
                    // On success Thunderbird marks the original forwarded.
                    sendThroughCompose(msgComposeParams, allDescs, useHtml, preparedAccountKey).then(result => {
                      if (result.success) {
                        let msg = `Forward sent with ${allDescs.length} attachment(s)`;
                        result.message = msg;
                      }
                      resolve(result);
                    }).catch(e => {
                      // The promise helpers above resolve rather than reject today, but
                      // nothing in their signature guarantees it and this promise has no
                      // timeout of its own -- an unhandled rejection would hang the request
                      // forever instead of failing it.
                      resolve({ error: e.toString() });
                    });
                    return;
                  }

                  // Review path: TB builds the forward body and auto-attaches the
                  // original's attachments via ForwardInline. The intro body and
                  // user-specified extra attachments are injected once the compose
                  // window's editor signals NotifyComposeBodyReady. Subject is set
                  // by TB from origMsgHdr.
                  openComposeWindowWithCustomizations(
                    msgComposeParams,
                    msgURI,
                    compType,
                    msgComposeParams.identity,
                    body,
                    isHtml,
                    to,
                    cc,
                    bcc,
                    fileDescs, { customHeaders }
                  ).then(result => {
                    if (result.success) {
                      let msg = "Forward window opened";
                      result.message = msg;
                    }
                    resolve(result);
                  }).catch(e => {
                    // The promise helpers above resolve rather than reject today, but
                    // nothing in their signature guarantees it and this promise has no
                    // timeout of its own -- an unhandled rejection would hang the request
                    // forever instead of failing it.
                    resolve({ error: e.toString() });
                  });
                });
              } catch (e) {
                return { error: e.toString() };
              }
            }

            // END OUTBOUND MAIL TOOLS
            // END FORWARD TOOL
