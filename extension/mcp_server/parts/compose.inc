            function sendMessageDirectly(composeFields, identity, attachDescs, originalMsgURI, compType, deliverMode, bodyType, deadline = Infinity, embeddedImages = []) {
              if (!identity) {
                return Promise.resolve({ error: "No identity available for direct send" });
              }

              const mode = deliverMode ?? Ci.nsIMsgCompDeliverMode.Now;
              const bodyMimeType = bodyType || "text/html";
              const timeoutMs = Math.min(120000, deadline - Date.now());
              if (timeoutMs <= 0) return Promise.resolve({ error: "The draft write deadline expired before saving" });
              const isDraft = mode === Ci.nsIMsgCompDeliverMode.SaveAsDraft;

              return new Promise((resolve) => {
                let settled = false;
                let creationFulfilled = false;
                let copiedKey;
                let gatheredEmbeddedImages = !embeddedImages.length;
                const missingEmbeddedImages = () => ({
                  error: "Thunderbird did not collect inlineImages while saving. Check Drafts before retrying.",
                  saveOutcome: "uncertain",
                });
                const settle = (result) => {
                  if (!settled) {
                    settled = true;
                    resolve(result);
                  }
                };

                const copySuccess = result => settle(copiedKey === undefined ? result : { ...result, copiedKey });

                // Safety timeout -- if neither listener callback nor error fires
                const timer = Cc["@mozilla.org/timer;1"].createInstance(Ci.nsITimer);
                timer.initWithCallback({
                  notify() {
                    if (!gatheredEmbeddedImages) {
                      settle(missingEmbeddedImages());
                      return;
                    }
                    if (isDraft) {
                      settle({
                        error: creationFulfilled
                          ? "Save timed out waiting for folder copy confirmation; the outcome is uncertain. Check Drafts before retrying."
                          : `Save timed out after ${timeoutMs / 1000}s. The outcome is uncertain; check Drafts before retrying.`,
                        saveOutcome: "uncertain",
                      });
                      return;
                    }
                    settle({ error: mode === Ci.nsIMsgCompDeliverMode.Now
                      ? "Send timed out after 120s. The outcome is unknown; check Sent and the Outbox before retrying."
                      : "Save timed out after 120s. The outcome is unknown; check Drafts and the Outbox before retrying." });
                  }
                }, timeoutMs, Ci.nsITimer.TYPE_ONE_SHOT);

                try {
                  let msgSend;
                  if (embeddedImages.length) {
                    const { MessageSend } = ChromeUtils.importESModule("resource:///modules/MessageSend.sys.mjs");
                    msgSend = new MessageSend();
                    if (typeof msgSend._gatherEmbeddedAttachments !== "function") {
                      throw new Error("This Thunderbird version cannot save windowless drafts with inlineImages (requires Thunderbird 128+).");
                    }
                    const embeddedAttachments = descsToMsgAttachments(embeddedImages);
                    msgSend._gatherEmbeddedAttachments = () => {
                      gatheredEmbeddedImages = true;
                      return { embeddedAttachments, embeddedObjects: [] };
                    };
                  } else {
                    msgSend = Cc["@mozilla.org/messengercompose/send;1"].createInstance(Ci.nsIMsgSend);
                  }

                  // Populate sender fields from identity (normally done by compose window)
                  if (identity.email) {
                    const name = identity.fullName || "";
                    composeFields.from = name
                      ? `"${name}" <${identity.email}>`
                      : identity.email;
                  }
                  if (identity.organization) {
                    composeFields.organization = identity.organization;
                  }

                  // Add attachments to composeFields (works in all TB versions)
                  for (const att of descsToMsgAttachments(attachDescs)) {
                    composeFields.addAttachment(att);
                  }

                  // Extract body -- createAndSendMessage takes it as a separate param
                  const body = composeFields.body || "";

                  // Resolve account key from identity
                  let accountKey = "";
                  try {
                    for (const account of MailServices.accounts.accounts) {
                      for (let i = 0; i < account.identities.length; i++) {
                        if (account.identities[i].key === identity.key) {
                          accountKey = account.key;
                          break;
                        }
                      }
                      if (accountKey) break;
                    }
                  } catch {}

                  // SaveAsDraft mode routes through _mimeDoFcc() which does not
                  // call onStopSending. Completion is signaled via the copy
                  // service's onStopCopy, so the listener also QIs
                  // nsIMsgCopyServiceListener. Replacement additionally checks
                  // the intended folder because _doFcc2 can mask copy failure.
                  const listener = {
                    QueryInterface: ChromeUtils.generateQI(["nsIMsgSendListener", "nsIMsgCopyServiceListener"]),
                    // nsIMsgSendListener -- fires for SMTP send paths
                    onStartSending() {},
                    onProgress() {},
                    onSendProgress() {},
                    onStatus() {},
                    onStopSending(msgID, status) {
                      const success = Components.isSuccessCode(status);
                      if (isDraft && success) return;
                      timer.cancel();
                      if (success) {
                        settle({ success: true, message: "Message sent" });
                      } else {
                        settle({ error: `Send failed (status: 0x${status.toString(16)})` });
                      }
                    },
                    onGetDraftFolderURI() {},
                    onSendNotPerformed(msgID, status) {
                      timer.cancel();
                      settle({ error: "Send was not performed" });
                    },
                    onTransportSecurityError(msgID, status, secInfo, location) {
                      timer.cancel();
                      settle({ error: `Transport security error${location ? ": " + location : ""}` });
                    },
                    // nsIMsgCopyServiceListener -- fires for SaveAsDraft / Sent-folder copy
                    onStartCopy() {},
                    setMessageKey(key) {
                      if (Number.isInteger(key) && key > 0 && key < NSMSGKEY_NONE) copiedKey = key;
                    },
                    onStopCopy(status) {
                      // A Sent-folder copy says nothing about SMTP delivery and
                      // must not cancel the delivery timeout, even on failure.
                      if (mode === Ci.nsIMsgCompDeliverMode.Now) return;
                      timer.cancel();
                      if (Components.isSuccessCode(status)) {
                        if (gatheredEmbeddedImages) copySuccess({ success: true, message: "Saved" });
                        else settle(missingEmbeddedImages());
                      } else {
                        settle({ error: `Save failed (status: 0x${status.toString(16)})` });
                      }
                    },
                  };

                  if (embeddedImages.length) {
                    // A JS-created MessageSend holds a plain JS listener, so
                    // its XPConnect interface checks miss the copy callback.
                    // Relay the native copy result while preserving recovery
                    // and cleanup on the MessageSend instance.
                    const notifyCopy = msgSend.notifyListenerOnStopCopy;
                    if (typeof notifyCopy !== "function") {
                      throw new Error("Thunderbird cannot confirm a windowless draft copy with inlineImages.");
                    }
                    msgSend.notifyListenerOnStopCopy = status => {
                      notifyCopy.call(msgSend, status);
                      if (Components.isSuccessCode(status)) {
                        listener.setMessageKey(msgSend.messageKey);
                        listener.onStopCopy(status);
                      }
                    };
                  }

                  // Common args shared by both signatures (positions 1-10)
                  const commonArgs = [
                    null,                           // editor
                    identity,                       // identity
                    accountKey,                     // account key
                    composeFields,                  // fields
                    false,                          // isDigest
                    false,                          // dontDeliver
                    mode,                           // deliver mode
                    null,                           // msgToReplace
                    bodyMimeType,                   // body type
                    body,                           // body
                  ];

                  // Tail args shared by both (parentWindow..compType)
                  const tailArgs = [
                    null,                           // parent window
                    null,                           // progress
                    listener,                       // listener
                    "",                             // password
                    originalMsgURI || "",           // original msg URI
                    compType,                       // compose type
                  ];

                  // Try modern 16-arg signature first (TB 128+).
                  // On TB 102-127, XPCOM throws NS_ERROR_XPC_NOT_ENOUGH_ARGS
                  // (0x80570001), so we fall back to legacy 18-arg with null
                  // attachment params (attachments already on composeFields).
                  // Modern TB may return a Promise -- catch async rejections.
                  let sendResult;
                  try {
                    sendResult = msgSend.createAndSendMessage(...commonArgs, ...tailArgs);
                  } catch (e) {
                    const isArgError = (e && e.result === 0x80570001) ||
                      String(e).includes("Not enough arguments");
                    if (isArgError) {
                      sendResult = msgSend.createAndSendMessage(...commonArgs, null, null, ...tailArgs);
                    } else {
                      throw e;
                    }
                  }
                  // Modern TB (128+) returns a Promise from createAndSendMessage.
                  // For immediate sends this fulfills when delivery starts, so
                  // only onStopSending may report success. Saves wait for
                  // onStopCopy. Send Later retains the Promise fallback.
                  if (sendResult && typeof sendResult.then === "function") {
                    sendResult.then(
                      () => {
                        creationFulfilled = true;
                        if (!gatheredEmbeddedImages) {
                          timer.cancel();
                          settle(missingEmbeddedImages());
                        } else if (mode === Ci.nsIMsgCompDeliverMode.Later) {
                          timer.cancel();
                          copySuccess({ success: true });
                        }
                      },
                      e => {
                        timer.cancel();
                        settle({ error: e.toString() });
                      }
                    );
                  }
                } catch (e) {
                  timer.cancel();
                  settle({ error: e.toString() });
                }
              });
            }

            // END DIRECT SEND HELPER

            /**
             * Sends a message without opening a compose window, through the same
             * windowless nsIMsgCompose lifecycle the compose window uses. Used by
             * sendMail, replyToMessage and forwardMessage when skipReview=true.
             *
             * Going through nsIMsgCompose rather than a bare nsIMsgSend matters for
             * accounts whose provider replaces the sender: nsMsgCompose::SendMsgToServer
             * notifies "mail-set-sender" before it creates the default nsIMsgSend, and
             * Exchange providers such as Owl supply their own sender there. A bare
             * nsIMsgSend skips that, so mail from such an identity went out through
             * the default SMTP server of another account. nsIMsgCompose also builds
             * From with MakeMimeAddress, applies the identity's Organization, Reply-To
             * and auto Cc/Bcc, and marks the original replied/forwarded on success
             * (ProcessReplyFlags).
             *
             * sendMsg dropped its nsIMsgWindow argument after TB 140. Passing null for
             * both trailing arguments fits the old five-argument and the new
             * four-argument signature.
             *
             * Based on #229 by Kieran Hannigan.
             */
            // BEGIN COMPOSE SEND HELPER
            // BEGIN COMPOSE ACCOUNT KEY
            function getComposeAccountKey(identity) {
              const key = MailServices.accounts.accounts.find(account =>
                account.identities.some(id => id.key === identity?.key)
              )?.key;
              if (typeof key !== "string" || !key.trim()) {
                throw new Error("Cannot send: the identity's owning account key could not be resolved");
              }
              return key;
            }
            // END COMPOSE ACCOUNT KEY
            // BEGIN COMPOSE SIZE GUARD
            const COMPOSE_SIZE_WARNING_PREF = "mailnews.message_warning_size";
            const COMPOSE_SIZE_REVIEW = "Use skipReview: false to review the message in Thunderbird.";
            const COMPOSE_SIZE_FIXED_BYTES = 16 * 1024;
            const COMPOSE_SIZE_PART_BYTES = 1024;
            const COMPOSE_SIZE_HEADER_BYTES = 256;
            const COMPOSE_SIZE_MARGIN = 1.25;
            const COMPOSE_BASE64_COLUMNS = 72;

            // Searched getBase64EncodedSize/truncateHtmlForParsing: reuse their
            // base64 quantum and UTF-8 accounting. MimeEncoder on ESR128/140/153
            // adds a CRLF even on an exact 72-column boundary (and for empty data).
            function getComposeBase64Size(bytes) {
              const encoded = getBase64EncodedSize(bytes);
              return encoded + 2 * (Math.floor(encoded / COMPOSE_BASE64_COLUMNS) + 1);
            }

            function getComposeTextSize(bytes) {
              // QP may encode every byte, with soft breaks. Base64 can instead
              // encode text after LF -> CRLF normalization; bound both choices.
              const qp = 3 * bytes;
              return Math.max(qp + 3 * (Math.floor(qp / COMPOSE_BASE64_COLUMNS) + 1) + 2,
                getComposeBase64Size(2 * bytes));
            }

            const BASE64_APPLICATION_TYPES = new Set([
              "application/octet-stream", "application/pdf", "application/zip", "application/gzip",
              "application/x-gzip", "application/x-7z-compressed", "application/x-rar-compressed",
              "application/vnd.rar", "application/x-tar", "application/x-bzip2", "application/x-xz",
              "application/msword", "application/vnd.ms-excel", "application/vnd.ms-powerpoint",
              "application/vnd.openxmlformats-officedocument.wordprocessingml.document",
              "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet",
              "application/vnd.openxmlformats-officedocument.presentationml.presentation",
              "application/vnd.oasis.opendocument.text", "application/vnd.oasis.opendocument.spreadsheet",
              "application/vnd.oasis.opendocument.presentation", "application/font-woff",
            ]);
            // MimeEncoder also treats these image formats as potentially textual.
            const TEXTUAL_IMAGE_TYPE = /^image\/(?:svg\+xml|(?:x-)?xbm|x-(?:bitmap|p[bgp]m|portable-[a-z]+|xbitmap|xpixmap|xpm))$/;
            function usesBase64Attachment(contentType) {
              // MimeEncoder lowercases the type without removing whitespace or parameters.
              if (typeof contentType !== "string" || /[\s;]/.test(contentType)) return false;
              const type = contentType.toLowerCase();
              return /^(?:audio|video)\//.test(type) ||
                (type.startsWith("image/") && !TEXTUAL_IMAGE_TYPE.test(type)) ||
                BASE64_APPLICATION_TYPES.has(type);
            }

            function estimateComposeSize(plan) {
              const { identity, body, headers = [], attachments = [], useHtml = false } = plan;
              const inheritedRawBytes = Object.hasOwn(plan, "inheritedRawBytes") ? plan.inheritedRawBytes : 0;
              const textBytes = value => {
                if (typeof value !== "string") throw new Error("Unbounded compose text");
                return truncateHtmlForParsing(value, Number.MAX_SAFE_INTEGER).bytes;
              };
              const validSize = value => {
                if (!Number.isSafeInteger(value) || value < 0) throw new Error("Unbounded compose size");
                return value;
              };
              // Reuse S4's typed identity-pref fallback. Missing custom attributes
              // are empty; failed reads or wrong types must not become empty data.
              const optionalPref = name => {
                const type = Services.prefs.getPrefType(name);
                if (type === Ci.nsIPrefBranch.PREF_INVALID) return "";
                if (type !== Ci.nsIPrefBranch.PREF_STRING) throw new Error("Unreadable header preference");
                const value = Services.prefs.getStringPref(name);
                textBytes(value);
                return value;
              };
              const identityPref = name => {
                const pref = `mail.identity.${identity.key}.${name}`;
                return optionalPref(Services.prefs.getPrefType(pref) === Ci.nsIPrefBranch.PREF_INVALID
                  ? `mail.identity.default.${name}` : pref);
              };
              const headerValues = [...headers];
              for (const key of ["email", "fullName", "organization", "replyTo"]) {
                headerValues.push(identity[key] ?? "");
              }
              headerValues.push(identity.doCc ? identity.doCcList : "", identity.doBcc ? identity.doBccList : "");
              headerValues.push(identityPref("FQDN"), optionalPref("general.useragent.override"));
              for (const name of identityPref("headers").split(",")) {
                // Thunderbird even reads header.<empty> for an empty list.
                headerValues.push(identityPref(`header.${name}`));
              }
              // From/receipt/Reply-To and mailing-list headers can repeat values.
              // RFC 2047 and RFC 2231 folding/encoding is covered by the text
              // bound plus per-header overhead, with a growth-dependent margin.
              const headerBytes = headerValues.reduce((sum, value) => sum + textBytes(value) + COMPOSE_SIZE_HEADER_BYTES, 0);
              let bytes = COMPOSE_SIZE_FIXED_BYTES + 4 * getComposeTextSize(headerBytes);
              // Reserve an HTML part and its possible generated plain alternative.
              bytes += getComposeTextSize(textBytes(body) * (useHtml ? 3 : 1));
              // Only used when a forward has an attachment with an unknown decoded size.
              bytes += getComposeTextSize(validSize(inheritedRawBytes));
              for (const attachment of attachments) {
                const size = validSize(attachment.size ?? (inheritedRawBytes ? 0 : undefined));
                bytes += COMPOSE_SIZE_PART_BYTES;
                bytes += 2 * getComposeTextSize(textBytes(attachment.name) + textBytes(attachment.contentType ?? "")
                  + textBytes(attachment.url ?? ""));
                // Only a known binary type guarantees base64. Path/type inference
                // and textual attachments need the QP worst case instead.
                bytes += usesBase64Attachment(attachment.contentType)
                  ? getComposeBase64Size(size) : getComposeTextSize(size);
              }
              if (identity.attachVCard) {
                // Percent-unescaping cannot exceed the escaped input's byte count.
                bytes += COMPOSE_SIZE_PART_BYTES + getComposeTextSize(textBytes(identity.escapedVCard));
              }
              return validSize(Math.ceil(bytes * COMPOSE_SIZE_MARGIN));
            }

            function assessMaterializedComposeSize(plan, materialized) {
              const attachments = plan.attachments.map((desc, index) => index < materialized.length
                ? { ...desc, size: materialized[index].size } : desc);
              return assessComposeSize({ ...plan, attachments });
            }

            function assessComposeSize(plan) {
              let estimatedEncodedBytes = null;
              let warningThresholdBytes;
              try { estimatedEncodedBytes = estimateComposeSize(plan); } catch { /* fail closed below */ }
              try {
                if (Services.prefs.getPrefType(COMPOSE_SIZE_WARNING_PREF) !== Ci.nsIPrefBranch.PREF_INT) {
                  throw new Error("Unreadable size threshold");
                }
                warningThresholdBytes = Services.prefs.getIntPref(COMPOSE_SIZE_WARNING_PREF);
                if (!Number.isSafeInteger(warningThresholdBytes)) throw new Error("Invalid size threshold");
              } catch { warningThresholdBytes = null; }
              let warning = null;
              if (warningThresholdBytes === null) {
                warning = `Unreviewed sending is blocked because Thunderbird's large-message threshold could not be read. ${COMPOSE_SIZE_REVIEW}`;
              } else if (warningThresholdBytes > 0) {
                if (estimatedEncodedBytes === null) {
                  warning = `Unreviewed sending is blocked because the encoded message size could not be safely bounded. ${COMPOSE_SIZE_REVIEW}`;
                } else if (estimatedEncodedBytes > warningThresholdBytes) {
                  warning = `Unreviewed sending is blocked because the conservative encoded size estimate (${estimatedEncodedBytes} bytes) exceeds Thunderbird's large-message threshold (${warningThresholdBytes} bytes). ${COMPOSE_SIZE_REVIEW}`;
                }
              }
              return { estimatedEncodedBytes, warningThresholdBytes, warning };
            }
            // END COMPOSE SIZE GUARD
            function sendThroughCompose(msgComposeParams, attachDescs, useHtml, preparedAccountKey) {
              const identity = msgComposeParams.identity;
              if (!identity) {
                return Promise.resolve({ error: "No identity available for direct send" });
              }

              const SEND_TIMEOUT_MS = 120000; // 2 min safety timeout

              return new Promise((resolve) => {
                let msgCompose = null;
                let sendListener = null;
                let stateListener = null;
                let settled = false;
                let timer = null;
                const settle = (result) => {
                  if (settled) return;
                  settled = true;
                  try { timer?.cancel(); } catch {}
                  if (msgCompose && stateListener) {
                    try { msgCompose.UnregisterStateListener(stateListener); } catch {}
                  }
                  if (msgCompose && sendListener) {
                    try { msgCompose.removeMsgSendListener(sendListener); } catch {}
                  }
                  // nsIMsgCompose retains send listeners strongly and is not
                  // cycle-collected. Break both registrations and the closure's
                  // ownership, including when a late callback is still queued.
                  stateListener = null;
                  sendListener = null;
                  msgCompose = null;
                  timer = null;
                  resolve(result);
                };

                try {
                  // Before Thunderbird 153, this armed timer's closure (through
                  // settle) is the only strong owner of msgCompose after delivery
                  // starts. Keep it alive until the send outcome settles.
                  timer = Cc["@mozilla.org/timer;1"].createInstance(Ci.nsITimer);
                  timer.initWithCallback({
                    notify() {
                      settle({ error: "Send timed out after 120s. The outcome is unknown; check Sent and the Outbox before retrying." });
                    }
                  }, SEND_TIMEOUT_MS, Ci.nsITimer.TYPE_ONE_SHOT);

                  for (const att of descsToMsgAttachments(attachDescs)) {
                    msgComposeParams.composeFields.addAttachment(att);
                  }

                  const accountKey = preparedAccountKey ?? getComposeAccountKey(identity);

                  // Initialize accepts explicit formats even for ForwardInline.
                  // Use the same decision that shaped the body, rather than
                  // re-reading identity defaults when choosing the MIME type.
                  msgComposeParams.format = useHtml ? Ci.nsIMsgCompFormat.HTML : Ci.nsIMsgCompFormat.PlainText;
                  msgCompose = Cc["@mozilla.org/messengercompose/compose;1"]
                    .createInstance(Ci.nsIMsgCompose);
                  msgCompose.initialize(msgComposeParams, null, null);

                  // A send is done once the message is delivered. The Sent copy
                  // runs afterwards and can stall on a recovery prompt or fail, and
                  // reporting that as a failed send would invite a retry that
                  // delivers the message twice.
                  let generatedId;
                  sendListener = {
                    QueryInterface: ChromeUtils.generateQI(["nsIMsgSendListener"]),
                    onStartSending(id) { generatedId = id; },
                    onSendProgress() {},
                    onStatus() {},
                    onGetDraftFolderURI() {},
                    onStopSending(msgID, status) {
                      if (Components.isSuccessCode(status)) {
                        settle({ success: true, message: "Message sent", messageId: msgID || generatedId });
                      } else {
                        settle({ error: `Send failed (status: 0x${(status >>> 0).toString(16)})` });
                      }
                    },
                    onSendNotPerformed() {
                      settle({ error: "Send was not performed" });
                    },
                    onTransportSecurityError(msgID, status, secInfo, location) {
                      settle({ error: `Transport security error${location ? ": " + location : ""}` });
                    },
                  };
                  msgCompose.addMsgSendListener(sendListener);

                  // ComposeProcessDone is the final notification for every outcome.
                  // It reports failures the send listener did not see; a success
                  // here only follows delivery.
                  stateListener = {
                    QueryInterface: ChromeUtils.generateQI(["nsIMsgComposeStateListener"]),
                    NotifyComposeFieldsReady() {},
                    NotifyComposeBodyReady() {},
                    SaveInFolderDone() {},
                    ComposeProcessDone(result) {
                      if (Components.isSuccessCode(result)) {
                        settle({ success: true, message: "Message sent", messageId: generatedId });
                      } else {
                        settle({ error: `Send failed (status: 0x${(result >>> 0).toString(16)})` });
                      }
                    },
                  };
                  msgCompose.RegisterStateListener(stateListener);

                  const sendPromise = msgCompose.sendMsg(Ci.nsIMsgCompDeliverMode.Now, identity, accountKey, null, null);
                  if (sendPromise && typeof sendPromise.then === "function") {
                    sendPromise.catch(e => settle({ error: e.toString() }));
                  }
                } catch (e) {
                  settle({ error: e.toString() });
                }
              });
            }
            // END COMPOSE SEND HELPER

            function escapeHtml(s) {
              return s.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;').replace(/'/g, '&#39;');
            }

            // BEGIN MESSAGE TEXT CONVERSION
            const MAX_HTML_PARSE_BYTES = 2 * 1024 * 1024;

            const HTML_TRUNCATION_NOTE = "[Message body truncated at 2 MiB]";

            function truncateHtmlForParsing(html, maxBytes = MAX_HTML_PARSE_BYTES) {
              // Cap UTF-8 input without allocating encoded copies or splitting
              // a UTF-16 surrogate pair. The optional budget also measures direct
              // send bodies; only Gecko interprets the markup.
              let bytes = 0;
              let end = 0;
              for (const char of html) {
                const cp = char.codePointAt(0);
                bytes += cp < 0x80 ? 1 : cp < 0x800 ? 2 : cp < 0x10000 ? 3 : 4;
                if (bytes > maxBytes) return { html: html.slice(0, end), truncated: true, bytes };
                end += char.length;
              }
              return { html, truncated: false, bytes };
            }

            function escapeMarkdownText(text) {
              // Text/alt attributes must not become Markdown links, images or
              // raw HTML after the client renders them.
              return stripInvisibleCharacters(text).replace(/\r\n?/g, "\n").replace(/[\\`[\]<>]|!(?=\[)/g, "\\$&");
            }

            function markdownCode(text, block = false) {
              text = stripInvisibleCharacters(text).replace(/\r\n?/g, "\n");
              if (!block) text = text.replace(/[\r\n]+/g, " ");
              let width = block ? 3 : 1;
              for (const match of text.matchAll(/`+/g)) width = Math.max(width, match[0].length + 1);
              const fence = "`".repeat(width);
              // Outside spaces prevent adjacent code elements from merging
              // their closing/opening backtick runs into an unmatched fence.
              return block ? `\n\n${fence}\n${text.trim()}\n${fence}\n\n` : ` ${fence} ${text} ${fence} `;
            }

            function parseVisibleHtml(html) {
              const input = truncateHtmlForParsing(html);
              const doc = new DOMParser().parseFromString(input.html, "text/html");
              for (const node of doc.querySelectorAll("*")) {
                const tag = node.tagName.toLowerCase();
                const style = node.style;
                if (["script", "style", "head", "template"].includes(tag) || node.hasAttribute("hidden") ||
                    (style && ((style.display || "").toLowerCase() === "none" || (style.visibility || "").toLowerCase() === "hidden" ||
                      parseFloat(style.fontSize) === 0 || parseFloat(style.opacity) === 0))) {
                  node.remove();
                }
              }
              return { doc, truncated: input.truncated };
            }

            function stripHtml(html, failOnParseError = false) {
              if (!html) return "";
              let text;
              let truncated;
              try {
                const parsed = parseVisibleHtml(html);
                const doc = parsed.doc;
                truncated = parsed.truncated;
                function walk(node) {
                  if (node.nodeType === 3) return node.textContent;
                  if (node.nodeType !== 1) return "";
                  const tag = node.tagName.toLowerCase();
                  if (tag === "template") return "";
                  if (tag === "br") return "\n";
                  const inner = Array.from(node.childNodes).map(walk).join("");
                  if (tag === "td" || tag === "th") return inner + " ";
                  if (tag === "tr") return inner + "\n";
                  return /^(p|div|li|h[1-6]|blockquote|pre|section|article)$/.test(tag)
                    ? "\n" + inner + "\n" : inner;
                }
                // DOM text nodes are already entity-decoded. Serializing markup and
                // stripping tags would expose comments and inert template contents.
                text = doc.body ? walk(doc.body) : "";
              } catch (e) {
                if (failOnParseError) throw e;
                return "[HTML content withheld: safe HTML parser unavailable.]";
              }

              // Normalize newlines/spaces
              text = text.replace(/\r\n/g, "\n").replace(/\r/g, "\n");
              text = text.replace(/\n{3,}/g, "\n\n");
              text = text.replace(/[ \t\f\v]+/g, " ");
              text = text.replace(/ *\n */g, "\n");
              text = text.trim();
              return stripInvisibleCharacters(text) + (truncated ? (text ? "\n\n" : "") + HTML_TRUNCATION_NOTE : "");
            }

            /**
             * Converts HTML to markdown using DOMParser for structure-preserving
             * body extraction. Handles headings, links, bold/italic, lists,
             * blockquotes, code blocks, image alt text, and horizontal rules. Email
             * tables (usually layout, not data) are flattened to text.
             * Falls back to stripHtml if DOMParser is unavailable.
             */
            function htmlToMarkdown(html) {
              if (!html) return "";
              try {
                const { doc, truncated } = parseVisibleHtml(html);

                function walkChildren(node) {
                  const parts = [];
                  let trailingSlashes = 0;
                  let unescapedBang = false;
                  for (const child of node.childNodes) {
                    const part = walk(child);
                    if (!part) continue;
                    // Comments and transparent wrappers can separate a literal
                    // bang from a generated link in the DOM, but not in Markdown.
                    if (part.startsWith("[") && unescapedBang) {
                      const last = parts.length - 1;
                      parts[last] = parts[last].slice(0, -1) + "\\!";
                    }
                    parts.push(part);
                    // Track escape parity across fragments without rescanning
                    // the accumulated output for every child.
                    const bang = part.endsWith("!");
                    const end = part.length - (bang ? 1 : 0);
                    let start = end;
                    while (start > 0 && part[start - 1] === "\\") start--;
                    const slashes = end - start + (start === 0 ? trailingSlashes : 0);
                    unescapedBang = bang && slashes % 2 === 0;
                    trailingSlashes = bang ? 0 : slashes;
                  }
                  return parts.join("");
                }

                function walk(node) {
                  if (node.nodeType === 3) { // Text
                    return escapeMarkdownText(node.textContent.replace(/[ \t]+/g, " "));
                  }
                  if (node.nodeType !== 1) return "";
                  const tag = node.tagName.toLowerCase();
                  const inner = () => walkChildren(node);

                  switch (tag) {
                    case "script": case "style": case "head": case "template": return "";
                    case "br": return "\n";
                    case "hr": return "\n\n---\n\n";
                    case "p": case "div": case "section": case "article":
                      return "\n\n" + inner().trim() + "\n\n";
                    case "h1": return "\n\n# " + inner().trim() + "\n\n";
                    case "h2": return "\n\n## " + inner().trim() + "\n\n";
                    case "h3": return "\n\n### " + inner().trim() + "\n\n";
                    case "h4": return "\n\n#### " + inner().trim() + "\n\n";
                    case "h5": return "\n\n##### " + inner().trim() + "\n\n";
                    case "h6": return "\n\n###### " + inner().trim() + "\n\n";
                    case "strong": case "b": {
                      const t = inner().trim();
                      return t ? "**" + t + "**" : "";
                    }
                    case "em": case "i": {
                      const t = inner().trim();
                      return t ? "*" + t + "*" : "";
                    }
                    case "a": {
                      const href = (node.getAttribute("href") || "")
                        .replace(/[\t\r\n]/g, "").replace(/^[\s\u0000-\u0020\u007f-\u009f]+/, "");
                      const text = inner().trim();
                      if (!/^(https?:|mailto:)/i.test(href)) return text;
                      // Prevent a destination from breaking out of Markdown's
                      // link syntax (including into a tracking image).
                      const destination = href.replace(/[\u0000-\u0020\u007f<>()[\]\\]/g,
                        char => "%" + char.charCodeAt(0).toString(16).padStart(2, "0"));
                      return text ? `[${text}](${destination})` : escapeMarkdownText(href);
                    }
                    case "img": return escapeMarkdownText(node.getAttribute("alt") || "");
                    case "code": return markdownCode(node.textContent);
                    case "pre": {
                      // Inline wrappers and table cells trim/concatenate their
                      // contents, so a fenced block cannot stand alone there.
                      for (let parent = node.parentElement; parent; parent = parent.parentElement) {
                        if (/^(a|b|strong|em|i|h[1-6]|td|th|code)$/i.test(parent.tagName)) {
                          return escapeMarkdownText(node.textContent);
                        }
                      }
                      return markdownCode(node.textContent, true);
                    }
                    case "blockquote": {
                      const text = inner().trim();
                      return "\n\n" + text.split("\n").map(l => "> " + l).join("\n") + "\n\n";
                    }
                    case "ul": case "ol": return "\n" + inner() + "\n";
                    case "li": {
                      const parent = node.parentElement;
                      const isOl = parent && parent.tagName.toLowerCase() === "ol";
                      const marker = isOl ? "1. " : "- ";
                      return marker + inner().trim().replace(/\n/g, "\n" + " ".repeat(marker.length)) + "\n";
                    }
                    // Tables: extract text with spacing (email tables are usually layout)
                    case "table": return "\n\n" + inner().trim() + "\n\n";
                    case "tr": return inner().trim() + "\n";
                    case "td": case "th": return inner().trim() + " ";
                    case "thead": case "tbody": case "tfoot": return inner();
                    default: return inner();
                  }
                }

                const body = doc.body || doc.documentElement;
                let result = body ? walk(body) : "";
                // Collapse excessive newlines, trim
                result = result.replace(/\n{3,}/g, "\n\n").trim();
                return stripInvisibleCharacters(result) + (truncated ? (result ? "\n\n" : "") + HTML_TRUNCATION_NOTE : "");
              } catch {
                // DOMParser unavailable or parse failure -- fall back to stripHtml
                return stripHtml(html);
              }
            }

            /**
             * Walks the MIME tree to find the raw body content.
             * Returns { text, isHtml } without any format conversion.
             * Does NOT use coerceBodyToPlaintext -- callers that want
             * the raw HTML (for markdown/html output) need this.
             * multipart/alternative selects the requested representation;
             * other containers keep the first body's representation and join
             * later fragments of that type, including after inline attachments.
             */
            function extractBodyContent(aMimeMsg, preferHtml = false) {
              if (!aMimeMsg) return { text: "", isHtml: false };
              try {
                // Reuse Gloda's attachment classification and stable MIME part
                // names so attached text files cannot become body fragments.
                const attachedParts = new Set();
                try {
                  for (const attachment of aMimeMsg.allUserAttachments || []) {
                    if (attachment?.partName) attachedParts.add(attachment.partName);
                  }
                } catch {
                  // An unavailable or partially readable attachment list must
                  // not prevent body extraction or leave a partial exclusion.
                  attachedParts.clear();
                }
                function findBody(part, isRoot = false) {
                  if (!part || attachedParts.has(part.partName)) return null;
                  const ct = ((part.contentType || "").split(";")[0] || "").trim().toLowerCase();
                  if (ct === "message/rfc822" && !isRoot) return null;
                  if (ct !== "message/rfc822") {
                    if (ct === "text/plain" && part.body) return { text: part.body, isHtml: false };
                    if (ct === "text/html" && part.body) return { text: part.body, isHtml: true };
                  }
                  if (part.parts) {
                    if (ct === "multipart/alternative") {
                      let fallback = null;
                      for (const sub of part.parts) {
                        const candidate = findBody(sub);
                        if (!candidate) continue;
                        if (candidate.isHtml === preferHtml) return candidate;
                        if (!fallback) fallback = candidate;
                      }
                      return fallback;
                    }
                    const fragments = [];
                    for (const sub of part.parts) {
                      const candidate = findBody(sub);
                      if (candidate) fragments.push(candidate);
                    }
                    if (fragments.length) {
                      // A different-format footer is not an alternative to the
                      // primary body. Keep the first body and its continuation.
                      const selected = fragments.filter(fragment => fragment.isHtml === fragments[0].isHtml);
                      return { text: selected.map(fragment => fragment.text).join(""), isHtml: selected[0].isHtml };
                    }
                  }
                  return null;
                }
                const found = findBody(aMimeMsg, true);
                if (found) return found;
              } catch { /* give up */ }
              return { text: "", isHtml: false };
            }

            /**
             * Extracts plain text body from a MIME message.
             * Converts HTML only after removing hidden subtrees.
             * Used by reply/forward quoting where plain text is appropriate.
             */
            function extractPlainTextBody(aMimeMsg) {
              if (!aMimeMsg) return "";
              const { text, isHtml } = extractBodyContent(aMimeMsg);
              if (text) return isHtml ? stripHtml(text) : stripInvisibleCharacters(text);
              try {
                const fallback = aMimeMsg.coerceBodyToPlaintext();
                if (fallback) return stripInvisibleCharacters(fallback);
              } catch { /* fall through */ }
              return "";
            }

            function formatPlainTextBody(text, bodyFormat) {
              const body = stripInvisibleCharacters(text);
              // Keep plain text intact except for image openers in Markdown.
              // Consume existing escape pairs so an already escaped image does
              // not become active by accidentally doubling its backslash.
              return bodyFormat === "markdown"
                ? body.replace(/\\[\s\S]|!\[/g, match => match === "![" ? "\\![" : match)
                : body;
            }

            /**
             * Extracts body from a MIME message in the requested format.
             * For "text": removes hidden HTML before converting to plain text.
             * For "markdown"/"html": walks MIME tree to find raw HTML content.
             */
            function extractFormattedBody(aMimeMsg, bodyFormat = "markdown") {
              if (bodyFormat === "text") {
                return { body: extractPlainTextBody(aMimeMsg), bodyIsHtml: false };
              }
              // For markdown/html: need raw MIME content, not coerced text
              const { text, isHtml } = extractBodyContent(aMimeMsg, true);
              if (!text) {
                // MIME tree empty -- try coerce as last resort
                const fallback = extractPlainTextBody(aMimeMsg);
                return { body: formatPlainTextBody(fallback, bodyFormat), bodyIsHtml: false };
              }
              if (!isHtml) return { body: formatPlainTextBody(text, bodyFormat), bodyIsHtml: false };
              if (bodyFormat === "html") return { body: text, bodyIsHtml: true };
              // Default: markdown
              return { body: htmlToMarkdown(text), bodyIsHtml: false };
            }
            // END MESSAGE TEXT CONVERSION

            /**
             * Converts body text to HTML for compose fields.
             * Handles both HTML input (entity-encodes non-ASCII) and plain text.
             */
            // BEGIN COMPOSE SIGNATURE HELPERS
            function formatBodyHtml(body, isHtml) {
              if (isHtml) {
                let text = (body || "").replace(/\n/g, '');
                text = [...text].map(c => c.codePointAt(0) > 127 ? `&#${c.codePointAt(0)};` : c).join('');
                return text;
              }
              return escapeHtml(body || "").replace(/\n/g, '<br>');
            }

            /**
             * Reads the identity's signature: either the sig_file on disk
             * (attach_signature=true) or the inline htmlSigText.
             *
             * Returns { content, isHtmlSig } or null when the identity has none.
             */
            function readSignatureFileText(file) {
              const MAX_SIGNATURE_FILE_BYTES = 1024 * 1024;
              const size = file.fileSize;
              if (!Number.isSafeInteger(size) || size < 0 || size > MAX_SIGNATURE_FILE_BYTES) {
                throw new Error("Signature file exceeds the 1 MiB limit or has an invalid size");
              }
              const fstream = Cc["@mozilla.org/network/file-input-stream;1"]
                .createInstance(Ci.nsIFileInputStream);
              try {
                fstream.init(file, -1, 0, 0);
                // Bound actual bytes too, in case the file grows after stat.
                const raw = readMessageStreamFully(fstream, MAX_SIGNATURE_FILE_BYTES);
                return new TextDecoder("utf-8").decode(Uint8Array.from(raw, c => c.charCodeAt(0)));
              } finally {
                try { fstream.close(); } catch (e) { /* already closed */ }
              }
            }

            // Optional review metadata records resources the direct path omits.
            function getIdentitySignature(identity, reviewSignature) {
              if (!identity) return null;
              try {
                if (identity.attachSignature) {
                  const file = identity.signature;
                  if (file && file.exists() && file.isFile()) {
                    let contentType = "";
                    try {
                      contentType = Cc["@mozilla.org/mime;1"].getService(Ci.nsIMIMEService).getTypeFromFile(file);
                    } catch { /* Unknown types fall back to the filename. */ }
                    const isImage = contentType
                      ? contentType.startsWith("image/")
                      : /\.(?:avif|bmp|gif|ico|jpe?g|png|svg|tiff?|webp)$/i.test(file.leafName);
                    if (isImage) {
                      if (reviewSignature) {
                        const size = file.fileSize;
                        if (!Number.isSafeInteger(size) || size < 0) throw new Error("Invalid signature image size");
                        // Estimate only: reuse the attachment estimator's binary
                        // base64 bound without opening or attaching this file.
                        reviewSignature.attachments.push({ name: file.leafName, size, contentType: "application/octet-stream" });
                        return null;
                      }
                      console.warn("gzx-mail-mcp: image signature files are omitted from direct sends and saved drafts");
                      return null;
                    }
                    const content = readSignatureFileText(file);
                    if (content && content.trim()) {
                      return { content, isHtmlSig: contentType ? contentType === "text/html" : /\.html?$/i.test(file.leafName) };
                    }
                    return null;
                  }
                  // Thunderbird ignores inline signature text when a file is selected.
                  if (reviewSignature) reviewSignature.excluded = true;
                  return null;
                }
                const inline = identity.htmlSigText;
                if (inline && inline.trim()) {
                  return { content: inline, isHtmlSig: identity.htmlSigFormat === true };
                }
              } catch (error) {
                if (reviewSignature) reviewSignature.excluded = true;
                console.warn("gzx-mail-mcp: could not read identity signature", error);
              }
              return null;
            }

            /**
             * Signatures are often stored as a whole document (htmlSigText from
             * a signature generator keeps <!DOCTYPE><html><head>...). Embedding
             * that inside our <body> would nest documents, so keep the body's
             * inner HTML only -- which is what Thunderbird's compose editor
             * effectively does when it inserts the signature.
             */
            function unwrapHtmlDocument(html) {
              if (!/<(?:html|body|head)\b/i.test(html)) return html;

              // NOTE: DOMParser is NOT reliably available in this ExtensionAPI
              // scope (see the globals comment at the top of this file, and the
              // stripHtml fallback in htmlToMarkdown). Guard on typeof -- a bare
              // `new DOMParser()` throws ReferenceError, and swallowing it in a
              // catch would silently return the document unwrapped.
              try {
                if (typeof DOMParser !== "undefined") {
                  const doc = new DOMParser().parseFromString(html, "text/html");
                  if (doc && doc.body) return doc.body.innerHTML;
                }
              } catch (error) {
                console.warn("gzx-mail-mcp: DOMParser unwrap failed, stripping envelope textually", error);
              }

              const body = /<body\b[^>]*>([\s\S]*)<\/body>/i.exec(html);
              if (body) return body[1];
              return html
                .replace(/<!DOCTYPE[^>]*>/gi, "")
                .replace(/<head\b[^>]*>[\s\S]*?<\/head>/gi, "")
                .replace(/<\/?(?:html|body)\b[^>]*>/gi, "");
            }

            function htmlSignatureToPlainText(html, formatted = true) {
              try {
                const parserUtils = Cc["@mozilla.org/parserutils;1"].getService(Ci.nsIParserUtils);
                const { OutputFormatted, OutputLFLineBreak } = Ci.nsIDocumentEncoder;
                const flags = formatted ? OutputFormatted | OutputLFLineBreak : OutputLFLineBreak;
                return parserUtils.convertToPlainText(html, flags, 0).trimEnd();
              } catch (error) {
                console.warn("gzx-mail-mcp: parserUtils unavailable, stripping tags", error);
                return html.replace(/<br\s*\/?>/gi, "\n").replace(/<[^>]*>/g, "").trim();
              }
            }

            /**
             * Builds the signature for a windowless compose body. A signature
             * above a quote cannot contain the delimiter that marks everything
             * below it as signature text for the recipient's mail client.
             */
            function buildSignatureFragment(identity, useHtml, { reviewSignature, aboveQuote = false, hasBody = true } = {}) {
              const sig = getIdentitySignature(identity, reviewSignature);
              if (!sig) return "";
              // Do not follow resources in HTML signatures. Their contents (and
              // CSS references) cannot be bounded by the signature text alone.
              if (reviewSignature && useHtml && sig.isHtmlSig &&
                  /<\s*(?:img|style|link|svg|object|embed|iframe|video|audio)\b|\b(?:src|srcset|style|background|poster)\s*=/i.test(sig.content)) {
                reviewSignature.excluded = true;
              }

              // Formatted plain text adds markers such as *bold*. Use the
              // unformatted rendition to find delimiters in HTML signatures.
              const plainSignature = sig.isHtmlSig ? htmlSignatureToPlainText(sig.content, !aboveQuote || !useHtml) : sig.content;
              const asText = aboveQuote ? plainSignature.replace(/^[^\S\r\n]*--[^\S\r\n]*(?:\r?\n|$)/gm, "") : plainSignature;
              // Honor the identity's suppress_signature_separator preference.
              // Check every rendered-text line with our existing whitespace
              // leniency; Thunderbird checks raw source for HTML signatures.
              const omitSeparator = aboveQuote || identity.suppressSigSep === true || /^\s*--\s*$/m.test(asText);

              if (useHtml) {
                let sigHtml = sig.isHtmlSig
                  ? formatBodyHtml(unwrapHtmlDocument(sig.content), true)
                  : formatBodyHtml(asText, false);
                if (sig.isHtmlSig && asText !== plainSignature) {
                  const cleaned = sigHtml.replace(/(^|>)([^<>]+)(?:<br\s*\/?\s*>|(?=<\/|$))/gi, (match, start, text) =>
                    (text.includes("&") ? htmlSignatureToPlainText(text, false) : text).trim() === "--" ? start : match);
                  // A delimiter can span nested tags. Keep the markup when
                  // removing a text-only line preserves the rendered content.
                  sigHtml = htmlSignatureToPlainText(cleaned, false).trim() === asText.trim()
                    ? cleaned : formatBodyHtml(asText, false);
                }
                const separator = omitSeparator ? "" : "-- <br>";
                return `${hasBody ? "<br>" : ""}<div class="moz-signature">${separator}${sigHtml}</div>`;
              }

              const separator = omitSeparator ? "" : "-- \n";
              return `${hasBody ? "\n\n" : ""}${separator}${asText}`;
            }

            /**
             * Shapes composeFields.body for the direct-send paths, appending the
             * identity signature. Mirrors the plain/HTML envelope rules used by
             * the compose-window paths.
             */
            function buildBodyWithSignature(body, identity, useHtml, isHtml, includeSignature = true, reviewSignature) {
              const sigFragment = includeSignature ? buildSignatureFragment(identity, useHtml, { reviewSignature }) : "";

              if (!useHtml) {
                return (body || "") + sigFragment;
              }

              const formatted = formatBodyHtml(body, isHtml);
              if (isHtml && formatted.includes('<html')) {
                if (!sigFragment) return formatted;
                return /<\/body>/i.test(formatted)
                  ? formatted.replace(/<\/body>/i, () => `${sigFragment}</body>`)
                  : formatted + sigFragment;
              }
              return `<html><head><meta charset="UTF-8"></head><body>${formatted}${sigFragment}</body></html>`;
            }
            function readIdentitySignatureSetting(identity, property, legacyProperty, fallback) {
              try {
                const value = identity[property];
                if (typeof value === typeof fallback) return value;
                const legacy = identity[legacyProperty];
                if (typeof legacy === typeof fallback) return legacy;
              } catch { /* Older APIs may throw when a property is missing. */ }
              return fallback;
            }

            function buildDirectQuotedBody({ body, isHtml, useHtml, identity, includeSignature, forward, msgHdr, originalBody }) {
              const readSetting = (property, legacy, fallback) => readIdentitySignatureSetting(identity, property, legacy, fallback);
              const sign = includeSignature ?? (forward
                ? readSetting("sigOnForward", "sig_on_fwd", false)
                : readSetting("sigOnReply", "sig_on_reply", true));
              const aboveQuote = sign && readSetting("replyOnTop", "reply_on_top", 0) === 1 &&
                !readSetting("sigBottom", "sig_bottom", true);
              const date = msgHdr.date ? new Date(msgHdr.date / 1000).toLocaleString() : "";
              const author = msgHdr.mime2DecodedAuthor || msgHdr.author || "";
              const subject = msgHdr.mime2DecodedSubject || msgHdr.subject || "";
              const recipients = msgHdr.mime2DecodedRecipients || msgHdr.recipients || "";
              const intro = useHtml ? formatBodyHtml(isHtml ? unwrapHtmlDocument(body || "") : body, isHtml) : body || "";
              const lineBreak = useHtml ? "<br>" : "\n";
              const quoteAuthor = useHtml ? escapeHtml(author) : author;
              const cite = useHtml && isHtml;
              let quotedText = originalBody;
              if (cite) {
                quotedText = formatBodyHtml(originalBody, false);
              } else if (!forward || useHtml) {
                quotedText = originalBody.split("\n")
                  .map(line => useHtml ? `&gt; ${escapeHtml(line)}` : `> ${line}`).join(lineBreak);
              }
              let quote;
              if (forward) {
                const header = ["-------- Forwarded Message --------",
                  `Subject: ${useHtml ? escapeHtml(subject) : subject}`, `Date: ${date}`,
                  `From: ${quoteAuthor}`, `To: ${useHtml ? escapeHtml(recipients) : recipients}`, "", ""].join(lineBreak);
                quote = header + quotedText;
                if (cite) quote = `<blockquote type="cite">${quote}</blockquote>`;
              } else {
                const attribution = `On ${date}, ${quoteAuthor} wrote:`;
                quote = attribution + (cite ? `<blockquote type="cite">${quotedText}</blockquote>` : lineBreak + quotedText);
              }
              let signatureIntro = intro;
              if (useHtml && aboveQuote) {
                let end = intro.length;
                for (let start = intro.lastIndexOf("<"); start >= 0; start = intro.lastIndexOf("<", end - 1)) {
                  if (!/^<br\s*\/?>[ \t\r]*$/i.test(intro.slice(start, end))) break;
                  end = start;
                  if (!end) break;
                }
                signatureIntro = intro.slice(0, end);
              }
              const sig = sign ? buildSignatureFragment(identity, useHtml, {
                aboveQuote, hasBody: !aboveQuote || Boolean(signatureIntro),
              }) : "";
              const lead = aboveQuote && sig ? signatureIntro + sig : intro;
              const leadBeforeQuote = useHtml ? lead.replace(/(?:<br\s*\/?>){1,2}$/i, "") : lead;
              const prepared = (leadBeforeQuote ? leadBeforeQuote + lineBreak.repeat(2) : "") + quote + (aboveQuote ? "" : sig);
              return useHtml ? `<html><head><meta charset="UTF-8"></head><body>${prepared}</body></html>` : prepared;
            }
            // END COMPOSE SIGNATURE HELPERS

            /**
             * Decides whether a compose operation will (or should) run in HTML
             * mode, and returns the matching msgComposeParams.format value.
             *
             * The caller's explicit isHtml wins (true/false). When isHtml is
             * omitted or null, the identity's compose-format preference is consulted.
             *
             * ForwardInline is a special case: Thunderbird's compose service
             * only passes format through when it's Default or OppositeOfDefault
             * for that compType, so when the caller's explicit isHtml conflicts
             * with the identity pref on a forward, we have to ask for
             * OppositeOfDefault instead of HTML/PlainText.
             *
             * Identity must be resolved (setComposeIdentity) before calling this.
             */
            // BEGIN COMPOSE FORMAT HELPER
            function resolveComposeFormat(identity, isHtml, compType) {
              const identityUsesHtml = identity?.composeHtml !== false;
              const useHtml = isHtml === true || (isHtml !== false && identityUsesHtml);
              const isForward = compType === Ci.nsIMsgCompType.ForwardInline
                             || compType === Ci.nsIMsgCompType.ForwardAsAttachment;

              let format;
              if (isHtml === undefined || isHtml === null) {
                format = Ci.nsIMsgCompFormat.Default;
              } else if (isForward) {
                const explicitMatchesPref = (isHtml === true) === identityUsesHtml;
                format = explicitMatchesPref
                  ? Ci.nsIMsgCompFormat.Default
                  : Ci.nsIMsgCompFormat.OppositeOfDefault;
              } else {
                format = isHtml === true ? Ci.nsIMsgCompFormat.HTML : Ci.nsIMsgCompFormat.PlainText;
              }
              return { useHtml, format };
            }
            // END COMPOSE FORMAT HELPER

            /**
             * Sets compose identity from `from` param or falls back to default.
             * Returns "" on success, or { error } if `from` was explicitly
             * provided but not found / restricted.  Fallback to default only
             * applies when `from` is omitted.
             */
            // BEGIN COMPOSE IDENTITY HELPER
            function setComposeIdentity(msgComposeParams, from, fallbackServer) {
              if (from) {
                // Explicit `from` -- must resolve or fail, never silently substitute
                const identity = findIdentity(from);
                if (identity) {
                  // findIdentity searches accessible accounts, so this is safe
                  msgComposeParams.identity = identity;
                  return "";
                }
                // Not found in accessible accounts -- check ALL accounts to
                // distinguish "restricted" from "genuinely unknown"
                if (findIdentityIn(MailServices.accounts.accounts, from)) {
                  return { error: `identity ${from} belongs to a restricted account` };
                }
                return { error: `unknown identity: ${from} -- no matching account configured in Thunderbird` };
              }
              // No explicit `from` -- fall back to contextual default
              if (fallbackServer) {
                const account = MailServices.accounts.findAccountForServer(fallbackServer);
                if (account && isAccountAllowed(account.key)) {
                  msgComposeParams.identity = account.defaultIdentity;
                }
              } else {
                const defaultAccount = MailServices.accounts.defaultAccount;
                if (defaultAccount && isAccountAllowed(defaultAccount.key)) {
                  msgComposeParams.identity = defaultAccount.defaultIdentity;
                }
              }
              // If no identity was set (all fallbacks restricted), explicitly set
              // the first accessible identity. Without this, Thunderbird's
              // OpenComposeWindowWithParams fills identity from defaultAccount
              // internally, bypassing account restrictions.
              if (!msgComposeParams.identity) {
                for (const account of getAccessibleAccounts()) {
                  if (account.defaultIdentity) {
                    msgComposeParams.identity = account.defaultIdentity;
                    break;
                  }
                }
                if (!msgComposeParams.identity) {
                  return { error: "No accessible identity found -- all accounts are restricted" };
                }
              }
              return "";
            }
            // END COMPOSE IDENTITY HELPER

	            /**
	             * Opens a folder and its message database.
	             * Best-effort refresh for IMAP folders (db may be stale).
	             * Returns { folder, db } or { error }.
	             */
	            function openFolder(folderPath, { refresh = true } = {}) {
	              try {
	                const result = getAccessibleFolder(folderPath);
	                if (result.error) return result;
	                const folder = result.folder;

	                if (refresh) refreshImapFolderSync(folder);

	                const db = folder.msgDatabase;
	                if (!db) {
	                  return { error: "Could not access folder database" };
	                }

	                return { folder, db };
	              } catch (e) {
	                return { error: e.toString() };
	              }
	            }
