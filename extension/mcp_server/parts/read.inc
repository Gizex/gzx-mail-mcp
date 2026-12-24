            function thunderbirdMessageLink(id) {
              if (typeof id !== "string" || id.length > 998 || id.startsWith("//") ||
                  !/^[^<>@:\s\x00-\x1f\x7f]+@[^<>@:\s\x00-\x1f\x7f]+$/u.test(id)) return;
              try {
                const { MailUtils } = ChromeUtils.importESModule("resource:///modules/MailUtils.sys.mjs");
                return MailUtils.constructMidUriSpec(id)
                  .replace(/[!'()*]/g, c => "%" + c.charCodeAt(0).toString(16).toUpperCase());
              } catch { return undefined; }
            }

            function getMessage(messageId, folderPath, saveAttachments, bodyFormat, rawSource, includeInlineImages, readRequest = {}) {
                  const deadline = readRequest.deadline ?? Date.now() + MESSAGE_READ_TIMEOUT_MS;
                  const toolName = readRequest.toolName || "getMessage";
	              return new Promise((_resolve) => {
                  let settled = false;
                  let timer = null;
                  const pending = new Set();
                  const createdFiles = new Set();
                  const privacy = {};
                  const checkAccess = () => {
                    const error = getMessageReadAccessError(toolName, privacy.location);
                    if (error) throw new Error(error);
                  };
                  const refusal = () => {
                    try {
                      const error = getMessageReadAccessError(toolName, privacy.location);
                      if (error) return { error };
                    } catch (error) {
                      console.error("gzx-mail-mcp: message access check failed:", error);
                      return { error: "Failed to get message" };
                    }
                    if (Date.now() >= deadline) return { error: MESSAGE_STREAM_DEADLINE_ERROR };
                    return getMessageReadPrivacyResult(privacy);
                  };
                  const resolve = (result, checked = false) => {
                    if (settled) return;
                    if (!checked) result = refusal() || result;
                    if (!result.error && !rawSource &&
                        truncateHtmlForParsing(JSON.stringify(result), Math.max(0,
                          MESSAGE_READ_OUTPUT_MAX_BYTES - (result.inlineImageContent?.totalBase64Bytes || 0))).truncated) {
                      result = { error: "Message structured output exceeds the 50 MiB output budget" };
                    }
                    // Serializing/measuring can consume the remaining deadline.
                    if (!result.error && !result.encryptedContentWithheld) result = refusal() || result;
                    settled = true;
                    try { timer?.cancel(); } catch {}
                    for (const cancel of pending) { try { cancel(); } catch {} }
                    pending.clear();
                    if (result.error || result.encryptedContentWithheld) {
                      for (const file of createdFiles) { try { file.remove(false); } catch {} }
                    }
                    if (readRequest.privacy) Object.assign(readRequest.privacy, privacy);
                    readRequest.files = Array.from(createdFiles);
                    _resolve(result);
                  };
                  const canContinue = () => {
                    if (settled) return false;
                    const result = refusal();
                    if (result) { resolve(result, true); return false; }
                    return true;
                  };
                  const begin = async () => {
                    if (!canContinue()) return;
                      let found;
                      try {
                        found = await findMessage(messageId, folderPath, { deadline });
                      } catch (error) {
                        resolve({ error: getMessageReadFailure(error, "Failed to get message") });
                        return;
                      }
	                  if (found.error) {
	                    resolve(found);
	                    return;
	                  }
	                  const { msgHdr, location } = found;
                      Object.assign(privacy, { msgHdr, location });
                      timer = Cc["@mozilla.org/timer;1"].createInstance(Ci.nsITimer);
                      timer.initWithCallback({ notify() { resolve({ error: MESSAGE_STREAM_DEADLINE_ERROR }); } },
                        Math.max(1, deadline - Date.now()), Ci.nsITimer.TYPE_ONE_SHOT);
                      if (!canContinue()) return;
                      const rawSnapshot = await readCompleteRawMessage(msgHdr, { deadline, checkAccess, pending });
                      if (!canContinue()) return;
                      privacy.rawSafety = classifyRawMessageReadSafety(rawSnapshot);
                      if (!canContinue()) return;

                      // Source mode never enters Gloda or opens a part channel.
                      if (rawSource) {
                        resolve({ id: msgHdr.messageId, subject: msgHdr.mime2DecodedSubject || msgHdr.subject, rawSource: rawSnapshot });
                        return;
                      }

	                  const { MsgHdrToMimeMessage } = ChromeUtils.importESModule(
	                    "resource:///modules/gloda/MimeMessage.sys.mjs"
	                  );

                  if (!canContinue()) return;
                  const examineEncryptedParts = isPrivacyOptInEnabled(PREF_ALLOW_ENCRYPTED_MESSAGES);
                  let mimeReceived = false;
                  MsgHdrToMimeMessage(msgHdr, null, (aMsgHdr, aMimeMsg) => {
                    if (mimeReceived || !canContinue()) return;
                    mimeReceived = true;
                    try {
                    const allowEncrypted = isPrivacyOptInEnabled(PREF_ALLOW_ENCRYPTED_MESSAGES);
                    if (!aMimeMsg) {
                      resolve({ error: "Could not parse message" });
                      return;
                    }

                    const encryptionState = classifyMimeMessageEncryption(aMimeMsg);
                    privacy.structuredProtected = encryptionState === "encrypted";
                    if (!canContinue()) return;
                    if (!isPrivacyOptInEnabled(PREF_ALLOW_ENCRYPTED_MESSAGES) && encryptionState === "encrypted") {
                      resolve(encryptedMessagePlaceholder(msgHdr));
                      return;
                    }
                    // Gloda withheld a clear-signed container's children. Content
                    // then comes only from the complete snapshot that passed
                    // the read-safety gate above.
                    const useRawContent = !isPrivacyOptInEnabled(PREF_ALLOW_ENCRYPTED_MESSAGES) && encryptionState === "raw";
                    const requestedBodyFormat = bodyFormat || "markdown";
                    const fmt = useRawContent
                      ? { body: "", bodyIsHtml: false }
                      : extractFormattedBody(aMimeMsg, requestedBodyFormat);
                    let body = fmt.body;
                    let bodyIsHtml = fmt.bodyIsHtml;
                    let bodyNote = "";
                    privacy.structuredProtected ||= hasInlinePgpBodyArmor(aMimeMsg, body, requestedBodyFormat !== "text");
                    if (!canContinue()) return;

                    // Bound all synchronous raw-MIME work with the existing
                    // attachment-recovery ceiling.
                    const MAX_ATTACHMENT_BYTES = RAW_MESSAGE_MAX_BYTES;
                    const rawMimeContent = rawSnapshot;
                    let rawMimeAttachmentParts = null;
                    let rawMimePartsWithInlineImages = null;
                    let rawMimeAttachmentError = null;

                    // If structured MIME extraction failed, reuse the snapshot,
                    // including local mbox messages whose structured parts are empty.
                    // A withheld clear-signed container always takes this path.
                    if (!body) {
                      const fallbackContext = `gzx-mail-mcp: raw MIME body fallback (${msgHdr.messageId})`;
                      try {
                        if (!rawMimeContent || rawMimeContent.length === 0) {
                          bodyNote = "raw MIME body extraction could not read message stream";
                          console.error(`${fallbackContext}: message stream has zero size`);
                        } else {
                          const bodyDiagnostic = {};
                          const extracted = extractBodyPartFromRawMime(
                            rawMimeContent,
                            requestedBodyFormat,
                            bodyDiagnostic
                          );
                          if (!extracted) {
                            bodyNote = bodyDiagnostic.bodyNote ||
                              "raw MIME body extraction found no suitable text part";
                            console.error(`${fallbackContext}: ${bodyNote}`);
                          } else if (!allowEncrypted && hasInlinePgpBodyArmor(
                            { contentType: extracted.isHtml ? "text/html" : "text/plain", body: extracted.text },
                            extracted.text,
                            requestedBodyFormat !== "text"
                          )) {
                            // The raw classifier and the structured-body check must
                            // agree before fallback content is returned.
                            resolve(encryptedMessagePlaceholder(msgHdr));
                            return;
                          } else {
                            if (extracted.charsetFallback) {
                              console.error(
                                `${fallbackContext}: unknown charset "${extracted.charset}", retrying with utf-8`
                              );
                            }
                            if (extracted.isHtml) {
                              if (requestedBodyFormat === "html") {
                                body = extracted.text;
                                bodyIsHtml = true;
                              } else if (requestedBodyFormat === "markdown") {
                                body = htmlToMarkdown(extracted.text);
                                bodyIsHtml = false;
                              } else {
                                body = stripHtml(extracted.text);
                                bodyIsHtml = false;
                              }
                            } else {
                              body = formatPlainTextBody(extracted.text, requestedBodyFormat);
                              bodyIsHtml = false;
                            }
                          }
                        }
                      } catch (e) {
                        bodyNote = e?.isStreamSizeLimit === true
                          ? "raw MIME body extraction hit 50 MiB size cap"
                          : "raw MIME body extraction failed";
                        console.error(`${fallbackContext}: failed`, e);
                        if (!allowEncrypted) {
                          resolve(encryptedMessagePlaceholder(msgHdr, true));
                          return;
                        }
                      }
                    }

                    function getRawMimeAttachmentParts(includeInlineParts = false) {
                      const cached = includeInlineParts ? rawMimePartsWithInlineImages : rawMimeAttachmentParts;
                      if (cached) return { parts: cached };
                      if (rawMimeAttachmentError) return { error: rawMimeAttachmentError };
                      try {
                        const parts = parseAttachmentPartsFromRawMime(rawMimeContent, {
                          includeInlineImages: includeInlineParts,
                        });
                        if (includeInlineParts) rawMimePartsWithInlineImages = parts;
                        else rawMimeAttachmentParts = parts;
                        return { parts };
                      } catch (e) {
                        rawMimeAttachmentError = e;
                        return { error: e };
                      }
                    }

                    // Always collect attachment metadata
                    const attachments = [];
                    const attachmentSources = [];
                    const inlineImageSources = [];
                    const knownAttachmentRecords = [];

                    function getGlodaInlineContentId(part) {
                      const rawContentId = part?.contentId || part?.contentID || part?.cid ||
                        part?.headers?.["content-id"]?.[0] || "";
                      return String(rawContentId).trim().replace(/^<+|>+$/g, "").trim();
                    }

                    if (useRawContent) {
                      // Gloda saw none of the signed content, so list attachments
                      // from the stored message, which already classified "clear".
                      // Bytes come from that message; no message-part URL is
                      // fetched through libmime.
                      let rawParts = [];
                      try {
                        rawParts = parseAttachmentPartsFromRawMime(rawMimeContent, {
                          includeInlineImages,
                          skipDetachedSignatures: true,
                          includeAttachedMessages: true,
                          includeRelatedImages: !includeInlineImages,
                        });
                      } catch (e) {
                        console.error("gzx-mail-mcp: signed message attachment parse failed:", e);
                        bodyNote = bodyNote || "attachments could not be parsed from the signed message";
                      }
                      for (const part of rawParts) {
                        // Without the opt-in, the Gloda path marks images inside
                        // multipart/related as inline; keep that rule here.
                        const isInline = includeInlineImages
                          ? part.isInline
                          : part.contentType.startsWith("image/") && part.insideRelated;
                        const info = {
                          name: part.filename || (isInline ? `inline_${part.partName}` : ""),
                          contentType: part.contentType,
                          size: part.bytes.length,
                          isInline,
                        };
                        if (isInline) info.partName = part.partName;
                        if (isInline && includeInlineImages) info.contentId = part.contentId || null;
                        attachments.push(info);
                        attachmentSources.push({ info, url: "", size: info.size, bytes: part.bytes });
                        if (isInline && includeInlineImages) {
                          inlineImageSources.push({
                            info, url: "", size: info.size, partName: part.partName, bytes: part.bytes,
                          });
                        }
                      }
                    }

                    if (!useRawContent && aMimeMsg && aMimeMsg.allUserAttachments) {
                      for (const att of aMimeMsg.allUserAttachments) {
                        const info = {
                          name: att?.name || "",
                          contentType: att?.contentType || "",
                          size: typeof att?.size === "number" ? att.size : null,
                          isInline: false,
                        };
                        // An external attachment's URL is controlled by the message
                        // (http, https or file), so drop it here; saving and inline
                        // reads report EXTERNAL_ATTACHMENT_ERROR instead.
                        const external = isExternalAttachment(att);
                        const source = {
                          info,
                          url: external ? "" : (att?.url || ""),
                          size: typeof att?.size === "number" ? att.size : null,
                          external
                        };
                        attachments.push(info);
                        attachmentSources.push(source);
                        if (includeInlineImages) {
                          knownAttachmentRecords.push({
                            info,
                            source,
                            contentId: getGlodaInlineContentId(att),
                            partName: att?.partName || "",
                          });
                        }
                      }
                    }

                    // Find inline CID images not included in allUserAttachments.
                    // Gloda's MimeMessage commonly strips content-id headers, so the
                    // primary signal is an image/* part inside multipart/related. An
                    // explicit inline disposition or surviving Content-ID also counts;
                    // an explicit attachment disposition never does. URLs are resolved
                    // through the message service because imap-message:// is not
                    // directly fetchable by NetUtil.
                    if (!useRawContent && aMimeMsg) {
                      // For the opt-in path this set only deduplicates the MIME-tree
                      // walk. allUserAttachments is reconciled after collection so a
                      // named inline image remains eligible for an image block.
                      const existingPartNames = includeInlineImages
                        ? new Set()
                        : new Set(attachments.map(a => a.partName).filter(Boolean));
                      function collectInlineImages(part, insideRelated, results) {
                        const ct = ((part.contentType || "").split(";")[0] || "").trim().toLowerCase();
                        // Skip nested messages -- their inline images are not ours. The
                        // Gloda root is also message/rfc822 with an empty partName; walk
                        // that wrapper for the opt-in path while preserving legacy output
                        // when includeInlineImages is omitted.
                        if (ct === "message/rfc822" && (part.partName || !includeInlineImages)) return;
                        if (ct === "multipart/related") insideRelated = true;
                        const dispositionHeader = includeInlineImages
                          ? part.headers?.["content-disposition"]?.[0] || ""
                          : "";
                        const disposition = includeInlineImages
                          ? (dispositionHeader.split(";")[0] || "").trim().toLowerCase()
                          : "";
                        const rawContentId = includeInlineImages ? getGlodaInlineContentId(part) : "";
                        const contentId = includeInlineImages
                          ? String(rawContentId).trim().replace(/^<+|>+$/g, "").trim()
                          : "";
                        const isInline = includeInlineImages
                          ? disposition !== "attachment" &&
                            (insideRelated || disposition === "inline" || !!contentId)
                          : insideRelated;
                        if (isInline && ct.startsWith("image/") && part.partName) {
                          // Deduplicate by partName (stable ID), not filename (can collide)
                          if (existingPartNames.has(part.partName)) return;
                          existingPartNames.add(part.partName);
                          // Extract filename from headers (contentType field lacks params)
                          const ctHeader = part.headers?.["content-type"]?.[0] || "";
                          const nameMatch = includeInlineImages
                            ? `${dispositionHeader};${ctHeader}`.match(/(?:filename|name)\s*=\s*"?([^";]+)"?/i)
                            : ctHeader.match(/name\s*=\s*"?([^";]+)"?/i);
                          const name = nameMatch ? nameMatch[1] : `inline_${part.partName}`;
                          results.push({
                            part,
                            name,
                            ct,
                            contentId,
                            partName: part.partName,
                          });
                        }
                        if (part.parts) {
                          for (const sub of part.parts) collectInlineImages(sub, insideRelated, results);
                        }
                      }
                      const inlineImages = [];
                      collectInlineImages(aMimeMsg, false, inlineImages);
                      if (inlineImages.length > 0) {
                        const msgUri = msgHdr.folder.getUriForMsg(msgHdr);
                        const correlations = includeInlineImages
                          ? correlateInlineImageRecords(knownAttachmentRecords, inlineImages)
                          : {
                              inlineImageEntries: inlineImages.map(inlineImage => ({
                                inlineImage,
                                matchedKnownAttachment: false,
                              })),
                            };
                        for (const correlation of correlations.inlineImageEntries) {
                          const { part, name, ct, contentId } = correlation.inlineImage;
                          // Resolve to a fetchable URL via the message service
                          let partUrl;
                          try {
                            const svc = MailServices.messageServiceFromURI(msgUri);
                            const baseUri = svc.getUrlForUri(msgUri);
                            // Append part parameter to the resolved fetchable URL
                            const sep = baseUri.spec.includes("?") ? "&" : "?";
                            partUrl = `${baseUri.spec}${sep}part=${part.partName}`;
                          } catch {
                            partUrl = "";
                          }
                          const partSize = typeof part.size === "number" && part.size > 0
                            ? part.size
                            : null;
                          let info;
                          let fallbackUrl = "";
                          let fallbackExternal = false;
                          if (includeInlineImages && correlation.matchedKnownAttachment) {
                            const knownRecord = correlation.metadataRecord;
                            info = knownRecord.info;
                            info.name = info.name || name;
                            info.contentType = ct || info.contentType;
                            if (!(typeof info.size === "number" && info.size > 0)) {
                              info.size = partSize;
                            }
                            info.partName = part.partName;
                            info.isInline = true;
                            info.contentId = contentId || knownRecord.contentId || null;
                            fallbackUrl = knownRecord.source?.url || "";
                            fallbackExternal = knownRecord.source?.external === true;
                          } else {
                            info = {
                              name,
                              contentType: ct,
                              size: partSize,
                              partName: part.partName,
                              isInline: true,
                            };
                            if (includeInlineImages) info.contentId = contentId || null;
                            attachments.push(info);
                            if (partUrl) {
                              attachmentSources.push({ info, url: partUrl, size: info.size });
                            }
                          }
                          // partUrl comes from the message service, not from message
                          // content, so it needs no guard; only the fallback taken from
                          // an attachment record can carry a message-controlled URL.
                          inlineImageSources.push({
                            info,
                            url: partUrl || fallbackUrl,
                            size: info.size,
                            partName: part.partName,
                            external: !partUrl && fallbackExternal,
                          });
                        }
                      }
                    }

                    // Recover Content-ID from the raw MIME tree for attribution. This
                    // only runs for the opt-in path; default getMessage output and I/O
                    // remain unchanged.
                    if (!useRawContent && includeInlineImages && inlineImageSources.length > 0) {
                      const parsed = getRawMimeAttachmentParts(true);
                      if (!parsed.error) {
                        const rawInlineParts = (parsed.parts || []).filter(part => part.isInline);
                        const sourceRecords = inlineImageSources.map(source => ({
                          contentId: source.info.contentId,
                          partName: source.partName,
                          source,
                        }));
                        const rawPartRecords = rawInlineParts.map(rawPart => ({
                          contentId: rawPart.contentId,
                          partName: rawPart.partName,
                          rawPart,
                        }));
                        const rawCorrelations = correlateInlineImageRecords(
                          sourceRecords,
                          rawPartRecords
                        );
                        for (const correlation of rawCorrelations.inlineImageEntries) {
                          if (!correlation.matchedKnownAttachment) continue;
                          const source = correlation.metadataRecord.source;
                          const rawPart = correlation.inlineImage.rawPart;
                          if (rawPart.contentId) source.info.contentId = rawPart.contentId;
                          if (rawPart.filename && source.info.name.startsWith("inline_")) {
                            source.info.name = rawPart.filename;
                          }
                        }
                      }
                    }

                    const msgTags = getUserTags(msgHdr);
                    const baseResponse = {
                      id: msgHdr.messageId,
                      messageLink: thunderbirdMessageLink(msgHdr.messageId),
                      subject: msgHdr.mime2DecodedSubject || msgHdr.subject,
                      author: msgHdr.mime2DecodedAuthor || msgHdr.author,
                      recipients: msgHdr.mime2DecodedRecipients || msgHdr.recipients,
                      ccList: msgHdr.ccList,
                      date: msgHdr.date ? new Date(msgHdr.date / 1000).toISOString() : null,
                      tags: msgTags,
                      body,
                      bodyIsHtml,
                      attachments
                    };
                    if (bodyNote) baseResponse.bodyNote = bodyNote;

                    function fetchInlineImageBase64(source) {
                      return new Promise((resolve) => {
                        if (!canContinue()) { resolve({ error: MESSAGE_READ_STOPPED_ERROR }); return; }
                        // Largest decoded payload whose base64 representation fits
                        // exactly inside the per-image encoded budget.
                        const maxRawBytes = Math.floor(MAX_INLINE_IMAGE_BASE64_BYTES / 4) * 3;
                        if (source.bytes) {
                          resolve(source.bytes.length > maxRawBytes
                            ? { error: `Image exceeds per-image base64 limit (${MAX_INLINE_IMAGE_BASE64_BYTES} bytes)` }
                            : { data: encodeByteStringToBase64(rawMimeToByteString(source.bytes)) });
                          return;
                        }
                        if (source.external) {
                          resolve({ error: EXTERNAL_ATTACHMENT_ERROR });
                          return;
                        }
                        if (!source.url) {
                          resolve({ error: "Inline image has no fetchable message-part URL" });
                          return;
                        }
                        const fetchRefusal = getSystemPrincipalFetchRefusal(source.url);
                        if (fetchRefusal) {
                          resolve({ error: fetchRefusal });
                          return;
                        }
                        try {
                          const channel = NetUtil.newChannel({
                            uri: source.url,
                            loadUsingSystemPrincipal: true,
                          });
                          const cancel = () => {
                            try { channel.cancel(Cr.NS_BINDING_ABORTED); } catch {}
                            resolve({ error: MESSAGE_READ_STOPPED_ERROR });
                          };
                          pending.add(cancel);
                          let fetched = false;
                          NetUtil.asyncFetch(channel, (inputStream, status) => {
                            try {
                              if (fetched) return;
                              fetched = true;
                              if (!canContinue()) return;
                              if (status && status !== 0) {
                                resolve({ error: `Inline image fetch failed: ${status}` });
                                return;
                              }
                              if (!inputStream) {
                                resolve({ error: "Inline image fetch returned no data" });
                                return;
                              }
                              // Message-part channels can report the parent message's
                              // contentLength, so enforce the limit on bytes read below.
                              let byteString;
                              try {
                                byteString = readMessageStreamFully(inputStream, maxRawBytes, deadline);
                              } catch (e) {
                                if (e?.isStreamSizeLimit === true) {
                                  resolve({
                                    error: `Image exceeds per-image base64 limit (${MAX_INLINE_IMAGE_BASE64_BYTES} bytes)`,
                                  });
                                } else {
                                  console.error("gzx-mail-mcp: inline image stream read failed:", e);
                                  resolve({ error: "Inline image read failed" });
                                }
                                return;
                              }
                              if (!canContinue()) return;
                              resolve({ data: encodeByteStringToBase64(byteString) });
                            } catch (e) {
                              console.error("gzx-mail-mcp: inline image fetch callback failed:", e);
                              resolve({ error: "Inline image fetch failed" });
                            } finally {
                              pending.delete(cancel);
                              try { inputStream?.close(); } catch {}
                            }
                          });
                        } catch (e) {
                          console.error("gzx-mail-mcp: inline image fetch setup failed:", e);
                          resolve({ error: "Inline image fetch failed" });
                        }
                      });
                    }

                    async function appendInlineImageContent() {
                      const blocks = [];
                      let totalBase64Bytes = 0;
                      const orderedInlineImageSources = orderInlineImageRecordsForBody(
                        inlineImageSources,
                        body
                      );

                      for (const source of orderedInlineImageSources) {
                        if (!canContinue()) return;
                        const mimeType = normalizeInlineImageMimeType(source.info.contentType);
                        let skipReason = "";

                        if (!SUPPORTED_INLINE_IMAGE_MIME_TYPES.has(mimeType)) {
                          skipReason = getInlineImageSkipReason(mimeType, 1, totalBase64Bytes);
                        } else if (totalBase64Bytes >= MAX_INLINE_IMAGES_TOTAL_BASE64_BYTES) {
                          skipReason = `Total base64 limit reached (${MAX_INLINE_IMAGES_TOTAL_BASE64_BYTES} bytes)`;
                        } else if (typeof source.size === "number" && source.size >= 0) {
                          skipReason = getInlineImageSkipReason(
                            mimeType,
                            getBase64EncodedSize(source.size),
                            totalBase64Bytes
                          );
                        }

                        if (skipReason) {
                          source.info.mcpImage = { status: "skipped", reason: skipReason };
                          continue;
                        }

                        const fetched = await fetchInlineImageBase64(source);
                        if (!canContinue()) return;
                        if (fetched.error) {
                          source.info.mcpImage = { status: "skipped", reason: fetched.error };
                          continue;
                        }

                        skipReason = getInlineImageSkipReason(
                          mimeType,
                          fetched.data.length,
                          totalBase64Bytes
                        );
                        if (skipReason) {
                          source.info.mcpImage = { status: "skipped", reason: skipReason };
                          continue;
                        }

                        const contentBlockIndex = blocks.length + 1; // text block is index 0
                        blocks.push({ type: "image", data: fetched.data, mimeType });
                        totalBase64Bytes += fetched.data.length;
                        source.info.mcpImage = {
                          status: "included",
                          contentBlockIndex,
                          base64Bytes: fetched.data.length,
                        };
                      }

                      if (!canContinue()) return;
                      baseResponse.inlineImageContent = {
                        included: blocks.length,
                        skipped: inlineImageSources.length - blocks.length,
                        totalBase64Bytes,
                        limits: {
                          perImageBase64Bytes: MAX_INLINE_IMAGE_BASE64_BYTES,
                          totalBase64Bytes: MAX_INLINE_IMAGES_TOTAL_BASE64_BYTES,
                        },
                      };
                      setExtraMcpContentBlocks(baseResponse, blocks);
                    }

                    function resolveBaseResponse() {
                      if (!canContinue()) return;
                      if (!includeInlineImages) {
                        resolve(baseResponse);
                        return;
                      }
                      appendInlineImageContent()
                        .then(() => resolve(baseResponse))
                        .catch((e) => {
                          if (!canContinue()) return;
                          console.error("gzx-mail-mcp: inline image content assembly failed:", e);
                          baseResponse.inlineImageContent = {
                            included: 0,
                            skipped: inlineImageSources.length,
                            error: "Failed to include inline images",
                            limits: {
                              perImageBase64Bytes: MAX_INLINE_IMAGE_BASE64_BYTES,
                              totalBase64Bytes: MAX_INLINE_IMAGES_TOTAL_BASE64_BYTES,
                            },
                          };
                          resolve(baseResponse);
                        });
                    }

                    if (!saveAttachments || attachmentSources.length === 0) {
                      resolveBaseResponse();
                      return;
                    }

                    function sanitizePathSegment(s) {
                      const sanitized = String(s || "").replace(/[^a-zA-Z0-9]/g, "_");
                      return sanitized || "message";
                    }

                    function sanitizeFilename(s) {
                      let name = String(s || "").trim();
                      if (!name) name = "attachment";
                      name = name.replace(/[^a-zA-Z0-9._-]/g, "_");
                      name = name.replace(/^_+/, "").replace(/_+$/, "");
                      return name || "attachment";
                    }

                    // BEGIN ATTACHMENT EXPORT DIRECTORY
                    function ensureAttachmentDir(sanitizedId) {
                      const root = Services.dirsvc.get("TmpD", Ci.nsIFile);
                      root.append("gzx-mail-mcp");
                      try {
                        root.create(Ci.nsIFile.DIRECTORY_TYPE, 0o700);
                      } catch (e) {
                        if (!root.exists() || !root.isDirectory()) throw e;
                        // already exists, fine
                      }
                      const dir = root.clone();
                      dir.append(sanitizedId);
                      try {
                        dir.create(Ci.nsIFile.DIRECTORY_TYPE, 0o700);
                      } catch (e) {
                        if (!dir.exists() || !dir.isDirectory()) throw e;
                        // already exists, fine
                      }
                      return dir;
                    }

                    // END ATTACHMENT EXPORT DIRECTORY

                    const sanitizedId = sanitizePathSegment(messageId);
                    let dir;
                    try {
                      if (!canContinue()) return;
                      dir = ensureAttachmentDir(sanitizedId);
                    } catch (e) {
                      for (const { info } of attachmentSources) {
                        info.error = `Failed to create attachment directory: ${e}`;
                      }
                      resolveBaseResponse();
                      return;
                    }

                    const _consumedRawMimeParts = new Set();

                                        function normalizeAttachmentFilename(name) {
                                          return String(name || "").trim().toLowerCase();
                                        }

                                        function normalizeAttachmentContentId(contentId) {
                                          return String(contentId || "").trim().replace(/^<|>$/g, "").toLowerCase();
                                        }

                                        function findRawMimeAttachmentPart(info, expectedSize) {
                                          const parsed = getRawMimeAttachmentParts();
                      if (parsed.error) return { error: parsed.error };
                      const parts = parsed.parts || [];
                      const availableParts = parts.filter(part => !_consumedRawMimeParts.has(part));
                      const expectedName = normalizeAttachmentFilename(info?.name);
                      const expectedType = normalizeAttachmentContentType(info?.contentType);
                      const expectedCid = normalizeAttachmentContentId(info?.contentId || info?.contentID || info?.cid);

                      let candidates = expectedName
                        ? availableParts.filter(part => normalizeAttachmentFilename(part.filename) === expectedName)
                        : [];
                      if (candidates.length === 0 && expectedCid) {
                        candidates = availableParts.filter(part => normalizeAttachmentContentId(part.contentId) === expectedCid);
                      }
                      if (candidates.length === 0 && expectedType) {
                        candidates = availableParts.filter(part => normalizeAttachmentContentType(part.contentType) === expectedType);
                      }
                                          if (candidates.length === 0) return { part: null };

                                          candidates.sort((a, b) => {
                                            const aName = normalizeAttachmentFilename(a.filename) === expectedName ? 1 : 0;
                                            const bName = normalizeAttachmentFilename(b.filename) === expectedName ? 1 : 0;
                                            if (aName !== bName) return bName - aName;
                                            const aType = normalizeAttachmentContentType(a.contentType) === expectedType ? 1 : 0;
                                            const bType = normalizeAttachmentContentType(b.contentType) === expectedType ? 1 : 0;
                                            if (aType !== bType) return bType - aType;
                                            const aCid = normalizeAttachmentContentId(a.contentId) === expectedCid ? 1 : 0;
                                            const bCid = normalizeAttachmentContentId(b.contentId) === expectedCid ? 1 : 0;
                                            if (aCid !== bCid) return bCid - aCid;
                                            if (typeof expectedSize === "number" && expectedSize > 0) {
                                              const aDelta = Math.abs((a.bytes?.length || 0) - expectedSize);
                                              const bDelta = Math.abs((b.bytes?.length || 0) - expectedSize);
                                              if (aDelta !== bDelta) return aDelta - bDelta;
                                            }
                                            const aAttachment = a.disposition === "attachment" ? 1 : 0;
                                            const bAttachment = b.disposition === "attachment" ? 1 : 0;
                                            return bAttachment - aAttachment;
                                          });
                                          return { part: candidates[0] };
                                        }

                                        function writeBytesToFile(file, bytes) {
                                          if (!canContinue()) throw new Error(MESSAGE_READ_STOPPED_ERROR);
                                          const ostream = Cc["@mozilla.org/network/file-output-stream;1"]
                                            .createInstance(Ci.nsIFileOutputStream);
                                          ostream.init(file, 0x02 | 0x08 | 0x20, 0o600, 0);
                                          const bstream = Cc["@mozilla.org/binaryoutputstream;1"]
                                            .createInstance(Ci.nsIBinaryOutputStream);
                                          try {
                                            bstream.setOutputStream(ostream);
                                            bstream.writeByteArray(bytes, bytes.length);
                                          } finally {
                                            try { bstream.close(); } catch {}
                                            try { ostream.close(); } catch {}
                                          }
                                        }

                                        function recoverAttachmentFromRawMime(info, expectedSize, file) {
                                          const found = findRawMimeAttachmentPart(info, expectedSize);
                                          if (found.error) {
                                            return { error: `attachment body not recoverable from raw MIME: ${found.error}` };
                                          }
                                          if (!found.part) {
                                            return { error: "attachment body not recoverable from raw MIME" };
                                          }
                                          const bytes = found.part.bytes;
                                          if (!bytes || bytes.length === 0) {
                                            return { error: "attachment body not recoverable from raw MIME" };
                                          }
                                          if (bytes.length > MAX_ATTACHMENT_BYTES) {
                                            return { error: `Attachment too large (${bytes.length} bytes, limit ${MAX_ATTACHMENT_BYTES})` };
                                          }
                                          try {
                                            writeBytesToFile(file, bytes);
                                          } catch (e) {
                                            return { error: `attachment raw MIME recovery write failed: ${e}` };
                                          }
                                          let recoveredSize;
                                          try {
                                            recoveredSize = file.fileSize;
                                            if (recoveredSize > MAX_ATTACHMENT_BYTES) {
                                              return { error: `Attachment too large (${recoveredSize} bytes, limit ${MAX_ATTACHMENT_BYTES})` };
                                            }
                                          } catch {
                                            return { error: "attachment raw MIME recovery size check failed" };
                                          }
                      if (attachmentSaveLooksWrong(expectedSize, recoveredSize)) {
                        const expectedText = typeof expectedSize === "number" ? `, expected ${expectedSize}` : "";
                        return { error: `attachment body recovered from raw MIME but size mismatch (${recoveredSize} bytes${expectedText})` };
                      }
                      _consumedRawMimeParts.add(found.part);
                      return { size: recoveredSize };
                    }

                                        const saveOne = ({ info, url, size, bytes, external }, index) =>
                                          new Promise((done) => {
                        try {
                          if (!canContinue()) { done(); return; }
                          if (external) {
                            info.error = EXTERNAL_ATTACHMENT_ERROR;
                            done();
                            return;
                          }
                          if (!url && !bytes) {
                            info.error = "Missing attachment URL";
                            done();
                            return;
                          }

                          // Defense in depth: refuse schemes that are never a mail store
                          // before any file is created.
                          const fetchRefusal = bytes ? null : getSystemPrincipalFetchRefusal(url);
                          if (fetchRefusal) {
                            info.error = fetchRefusal;
                            done();
                            return;
                          }

                          const knownSize = typeof size === "number" ? size : null;
                          if (knownSize !== null && knownSize > MAX_ATTACHMENT_BYTES) {
                            info.error = `Attachment too large (${knownSize} bytes, limit ${MAX_ATTACHMENT_BYTES})`;
                            done();
                            return;
                          }

                          const idx = typeof index === "number" && Number.isFinite(index) ? index : 0;
                          let safeName = sanitizeFilename(info.name);
                          if (!safeName || safeName === "." || safeName === "..") {
                            safeName = `attachment_${idx}`;
                          }
                          const file = dir.clone();
                          file.append(safeName);

                          try {
                            if (!canContinue()) { done(); return; }
                            file.createUnique(Ci.nsIFile.NORMAL_FILE_TYPE, 0o600);
                            createdFiles.add(file);
                          } catch (e) {
                            info.error = `Failed to create file: ${e}`;
                            done();
                            return;
                          }

                          if (bytes) {
                            // Already decoded from the classified raw message.
                            try {
                              writeBytesToFile(file, bytes);
                              info.filePath = file.path;
                            } catch (e) {
                              info.error = `Write failed: ${e}`;
                              try { file.remove(false); } catch {}
                            }
                            done();
                            return;
                          }

                          if (!canContinue()) { done(); return; }
                          const channel = NetUtil.newChannel({
                            uri: url,
                            loadUsingSystemPrincipal: true
                          });
                          let copy = null;
                          let copyingInput = null;
                          let copyingOutput = null;
                          let fetched = false;
                          let copied = false;
                          const cancel = () => {
                            try { channel.cancel(Cr.NS_BINDING_ABORTED); } catch {}
                            try { copy?.cancel(Cr.NS_BINDING_ABORTED); } catch {}
                            try { copyingInput?.close(); } catch {}
                            try { copyingOutput?.close(); } catch {}
                            try { file.remove(false); } catch {}
                            done();
                          };
                          pending.add(cancel);
                          const complete = () => { pending.delete(cancel); done(); };

                          NetUtil.asyncFetch(channel, (inputStream, status) => {
                            try {
                              if (fetched) { try { inputStream?.close(); } catch {} return; }
                              fetched = true;
                              if (!canContinue()) { try { inputStream?.close(); } catch {} return; }
                              if (status && status !== 0) {
                                try { inputStream?.close(); } catch {}
                                info.error = `Fetch failed: ${status}`;
                                try { file.remove(false); } catch {}
                                complete();
                                return;
                              }
                              if (!inputStream) {
                                info.error = "Fetch returned no data";
                                try { file.remove(false); } catch {}
                                complete();
                                return;
                              }

                              // Message-part contentLength can describe the parent
                              // message. Enforce the limit on the copied file below.
                              const ostream = Cc["@mozilla.org/network/file-output-stream;1"]
                                .createInstance(Ci.nsIFileOutputStream);
                              copyingInput = inputStream;
                              copyingOutput = ostream;
                              if (!canContinue()) return;
                              ostream.init(file, -1, -1, 0);

                              copy = NetUtil.asyncCopy(inputStream, ostream, (copyStatus) => {
                                try {
                                  if (copied) return;
                                  copied = true;
                                  if (!canContinue()) return;
                                  if (copyStatus && copyStatus !== 0) {
                                    info.error = `Write failed: ${copyStatus}`;
                                    try { file.remove(false); } catch {}
                                    complete();
                                    return;
                                  }

                                  let actualSize = null;
                                  try {
                                    actualSize = file.fileSize;
                                    if (actualSize > MAX_ATTACHMENT_BYTES) {
                                      info.error = `Attachment too large (${actualSize} bytes, limit ${MAX_ATTACHMENT_BYTES})`;
                                      try { file.remove(false); } catch {}
                                      complete();
                                      return;
                                    }
                                  } catch {
                                    actualSize = null;
                                  }

                                  if (attachmentSaveLooksWrong(knownSize, actualSize)) {
                                    const recovered = recoverAttachmentFromRawMime(info, knownSize, file);
                                    if (recovered.error) {
                                      info.error = recovered.error;
                                      delete info.filePath;
                                      try { file.remove(false); } catch {}
                                      complete();
                                      return;
                                    }
                                    actualSize = recovered.size;
                                  }

                                  if (!canContinue()) return;
                                  info.filePath = file.path;
                                  complete();
                                                                } catch (e) {
                                  info.error = `Write failed: ${e}`;
                                  try { file.remove(false); } catch {}
                                  complete();
                                }
                              });
                            } catch (e) {
                              info.error = `Fetch failed: ${e}`;
                              try { file.remove(false); } catch {}
                              complete();
                            }
                          });
                        } catch (e) {
                          info.error = String(e);
                          done();
                        }
                      });

                    (async () => {
                      try {
                        await Promise.all(attachmentSources.map((src, i) => saveOne(src, i)));
                        if (!canContinue()) return;
                      } catch (e) {
                        // Per-attachment errors are handled; this is just a safeguard.
                        for (const { info } of attachmentSources) {
                          if (!info.error) info.error = `Unexpected save error: ${e}`;
                        }
                      }
                      resolveBaseResponse();
                    })();
                    } catch (error) {
                      console.error("gzx-mail-mcp: getMessage failed:", error);
                      resolve({ error: "Failed to get message" });
                    }
                  }, true, { examineEncryptedParts });

                  };
                  begin().catch(error => {
                    resolve({ error: getMessageReadFailure(error, rawSource ? "Failed to read raw source" : "Failed to get message") });
                  });
	              });
	            }

            // BEGIN ATTACHMENT SEARCH TOOL
            // Searched getMessageReadAccessError/finishSearchResults: use their
            // access + key/ID checks, without findMessage's fallback folder scan.
            // The visitor is synchronous so no native handle enters an awaiting
            // frame. Only primitive locators and detached result data may escape.
            function checkAttachmentSearchCandidate(candidate, visit) {
              try {
                if (!isToolEnabled("searchAttachments")) return { failed: true };
                const resolved = getAccessibleFolder(candidate.folderPath);
                if (resolved.error) return { failed: true };
                const hdr = getSearchHeader(resolved.folder.msgDatabase, candidate.key);
                if (!hdr || hdr.messageId !== candidate.id || (hdr.flags & Ci.nsMsgMessageFlags.Expunged)) {
                  return { failed: true };
                }
                if (hasRecordedEncryption(hdr) ||
                    (candidate.signed && !isPrivacyOptInEnabled(PREF_ALLOW_ENCRYPTED_MESSAGES))) {
                  return { withheld: true };
                }
                if (!isLocalMessageStore(resolved.folder) && !(hdr.flags & Ci.nsMsgMessageFlags.Offline)) {
                  return { notOffline: true };
                }
                if (hdr.flags & Ci.nsMsgMessageFlags.Partial) return { failed: true };
                return visit(hdr);
              } catch {
                return { failed: true };
              }
            }

            // Searched the raw classifier's structure walk and multipart helper:
            // bound their work without changing the shared classifier's rules.
            // This linear preflight is only a budget check, never a clear verdict.
            // Entity lengths charge repeated traversal of nested bodies; QP gets
            // three extra body charges for the shared decoder's array allocation.
            function preflightAttachmentSearchSnapshot(raw, scan) {
              if (raw.length > ATTACHMENT_SEARCH_MAX_RAW_BYTES) return { tooLarge: true };
              const lineBreaks = /\r\n|\r|\n/g;
              let lines = 0;
              while (lineBreaks.exec(raw)) {
                if (++lines > ATTACHMENT_SEARCH_MAX_LINES) return { tooComplex: true };
                if (lines % 4096 === 0 && searchTimeExpired(scan)) return { failed: true };
              }
              const pending = [{ raw, depth: 0, defaultType: "text/plain" }];
              let parts = 1;
              let workBytes = 0;
              let headerBytes = 0;
              let signed = false;
              while (pending.length) {
                if (searchTimeExpired(scan)) return { failed: true };
                const part = pending.pop();
                workBytes += part.raw.length;
                if (part.depth > ATTACHMENT_SEARCH_MAX_DEPTH || workBytes > ATTACHMENT_SEARCH_MAX_WORK_BYTES) {
                  return { tooComplex: true };
                }
                // Avoid scanning a large payload three times just to find its
                // header separator. Include room for the separator at the cap.
                const window = part.raw.slice(0, ATTACHMENT_SEARCH_MAX_HEADER_BYTES + 4);
                const split = findRawMimeHeaderBodySplit(window);
                if (!split) return part.raw.length > ATTACHMENT_SEARCH_MAX_HEADER_BYTES
                  ? { tooComplex: true } : { withheld: true };
                headerBytes += split.header.length;
                // Encoded filenames can cost far more than payload scanning.
                // Bound their aggregate input before any header/name decoding.
                if (split.header.length > ATTACHMENT_SEARCH_MAX_HEADER_BYTES ||
                    headerBytes > ATTACHMENT_SEARCH_MAX_TOTAL_HEADER_BYTES) return { tooComplex: true };
                const headers = parseRawMimeHeaders(split.header);
                const type = parseRawMimeHeaderValue(getRawMimeHeader(headers, "content-type") || part.defaultType);
                const body = part.raw.slice(window.length - split.body.length);
                if (part.depth === 0) signed = type.value === "multipart/signed";
                const encoding = getRawMimeHeader(headers, "content-transfer-encoding").trim().toLowerCase();
                if (encoding === "quoted-printable") {
                  workBytes += 3 * body.length;
                  if (workBytes > ATTACHMENT_SEARCH_MAX_WORK_BYTES) return { tooComplex: true };
                }
                if (type.value.startsWith("multipart/")) {
                  const boundary = type.params.boundary;
                  // The strict gate would refuse these; do not compile an
                  // unbounded or ambiguous delimiter in the budget preflight.
                  if (!boundary || !STRICT_MIME_BOUNDARY_RE.test(boundary)) return { withheld: true };
                  const children = splitRawMimeMultipartBody(body, boundary, ATTACHMENT_SEARCH_MAX_PARTS - parts);
                  if (children === null) return { tooComplex: true };
                  parts += children.length;
                  for (let i = children.length - 1; i >= 0; i--) {
                    pending.push({ raw: children[i], depth: part.depth + 1, defaultType: getRawMimeDefaultChildType(type.value) });
                  }
                } else if (RAW_MIME_EMBEDDED_MESSAGE_TYPES.has(type.value)) {
                  // The strict gate forbids encoded attached messages. Their
                  // unencoded bodies still count, even though extraction returns
                  // the wrapper as one attachment rather than flattening it.
                  if (!/^(?:7bit|8bit|binary)?$/.test(encoding)) return { withheld: true };
                  if (++parts > ATTACHMENT_SEARCH_MAX_PARTS) return { tooComplex: true };
                  pending.push({ raw: body, depth: part.depth + 1, defaultType: "text/plain" });
                }
              }
              return { signed };
            }

            // Searched S24's read gate: search uses its complete reader and the
            // STRICT tier only. The read-only recovery tier deliberately accepts
            // some unusual MIME; search requires an unambiguous structure.
            function prepareAttachmentSearchCandidate(candidate, scan) {
              let refusal;
              const checkAccess = () => {
                const checked = checkAttachmentSearchCandidate(candidate, () => true);
                if (checked !== true) {
                  refusal = checked;
                  throw new Error(MESSAGE_READ_STOPPED_ERROR);
                }
              };
              if (searchTimeExpired(scan)) return Promise.resolve({ failed: true });
              const pending = checkAttachmentSearchCandidate(candidate, hdr => readCompleteRawMessage(hdr, {
                deadline: scan.deadline, checkAccess, allowDownload: false, maxBytes: ATTACHMENT_SEARCH_MAX_RAW_BYTES,
              }));
              // Both classification and extraction consume these exact bytes.
              // No URI lookup or second stream may substitute different content.
              return Promise.resolve(pending).then(raw => {
                if (typeof raw !== "string") return raw;
                if (searchTimeExpired(scan)) return { failed: true };
                const preflight = preflightAttachmentSearchSnapshot(raw, scan);
                if (preflight.signed === undefined) return preflight;
                const { signed } = preflight;
                if (signed && !isPrivacyOptInEnabled(PREF_ALLOW_ENCRYPTED_MESSAGES)) return { withheld: true };
                if (searchTimeExpired(scan)) return { failed: true };
                const state = classifyRawMessageEncryption(raw, 0, { signedRaw: true });
                if (searchTimeExpired(scan)) return { failed: true };
                return state === "clear" ? { signed, raw } : { withheld: true };
              }).catch(error => refusal || (error?.isStreamSizeLimit ? { tooLarge: true } : { failed: true }));
            }

            // Searched parseAttachmentPartsFromRawMime: reuse its tree and name
            // helpers, but do not decode payloads or omit named text/singlepart
            // attachments. A search needs metadata from the gated snapshot only.
            async function extractAttachmentSearchMetadata(raw, scan, matcher) {
              const root = parseRawMimeEntity(raw, { maxDepth: ATTACHMENT_SEARCH_MAX_DEPTH });
              if (!root) return { withheld: true };
              const pending = [root];
              const matched = [];
              let visited = 0;
              while (pending.length) {
                if (visited++ % 32 === 31) {
                  await new Promise(resolve => Services.tm.dispatchToMainThread(resolve));
                }
                if (searchTimeExpired(scan)) return { failed: true };
                const part = pending.pop();
                const type = part.contentType.value;
                if (part.depthLimitReached) return { withheld: true };
                if (type.startsWith("multipart/")) {
                  if (!part.parts.length) return { withheld: true };
                  // A detached signature is not a user attachment. Embedded
                  // messages below are whole entries, never flattened contents.
                  let children = part.parts;
                  if (type === "multipart/signed") {
                    const protocol = String(part.contentType.params.protocol || "").toLowerCase();
                    if (children.length !== 2 || !DETACHED_SIGNATURE_PROTOCOLS.includes(protocol) ||
                        children[1].contentType.value !== protocol) return { withheld: true };
                    children = children.slice(0, 1);
                  }
                  for (let i = children.length - 1; i >= 0; i--) pending.push(children[i]);
                  continue;
                }
                const names = getRawMimeNames(part.headers);
                if (names.undecodable) return { withheld: true };
                const name = names.names[0] || "";
                const disposition = part.contentDisposition.value;
                if (!name && disposition !== "attachment" && !isRawMimeEmbeddedMessage(part)) continue;
                if (!matcher(name.toLowerCase(), type.toLowerCase())) continue;

                // The strict gate has already validated the transfer encoding.
                // Count decoded bytes without allocating a second payload. The
                // base64 length formula also serves outbound attachments above.
                const encoding = getRawMimeHeader(part.headers, "content-transfer-encoding").trim().toLowerCase();
                let size = part.body.length;
                if (getRawMimeHeader(part.headers, "x-mozilla-external-attachment-url")) {
                  size = null; // The stored stub says nothing about external size.
                } else if (encoding === "base64") {
                  let length = 0;
                  let tail = "";
                  for (let offset = 0; offset < part.body.length; offset += 65536) {
                    if (offset > 0 && offset % (1024 * 1024) === 0) {
                      await new Promise(resolve => Services.tm.dispatchToMainThread(resolve));
                    }
                    if (searchTimeExpired(scan)) return { failed: true };
                    const chunk = part.body.slice(offset, offset + 65536).replace(/\s/g, "");
                    length += chunk.length;
                    if (chunk) tail = (tail + chunk).slice(-2);
                  }
                  size = Math.floor(length * 3 / 4) - (tail.endsWith("==") ? 2 : tail.endsWith("=") ? 1 : 0);
                } else if (encoding === "quoted-printable") {
                  const escapes = /=(?:\r\n|\r|\n|[0-9a-f]{2})/gi;
                  let escape;
                  let count = 0;
                  while ((escape = escapes.exec(part.body))) {
                    size -= /[\r\n]/.test(escape[0]) ? escape[0].length : 2;
                    if (++count % 4096 === 0) {
                      await new Promise(resolve => Services.tm.dispatchToMainThread(resolve));
                      if (searchTimeExpired(scan)) return { failed: true };
                    }
                  }
                }
                matched.push({ name, contentType: type, size, disposition });
              }
              if (searchTimeExpired(scan)) return { failed: true };
              return matched.length ? { match: matched } : { none: true };
            }

            /**
             * Finds messages carrying an attachment whose filename contains
             * nameContains and/or whose Content-Type starts with contentType.
             *
             * Phase 1 uses scanFolderCooperatively (reverse native key order) and keeps only
             * primitive keys of messages whose Attachment flag is set; the flag is a
             * heuristic, so messages it misses are not found. Remote (any non-local
             * server) messages without an offline copy are counted in notOffline instead:
             * parsing them would need a download this tool never starts. The
             * candidate limit applies per folder during collection, then
             * that many of the collected candidates, sorted by date, are inspected;
             * it takes precedence over scanCap. Phase 2 reads, gates and extracts
             * one immutable raw snapshot per candidate. Unexpected failures return
             * { error }. truncated:true (with a message) means results may be
             * incomplete for any reason, like searchMessages.
             */
            async function searchAttachments(nameContains, contentType, folderPath, maxResults, scanCap) {
              try {
                const wantName = typeof nameContains === "string" ? nameContains.trim().toLowerCase() : "";
                const wantType = typeof contentType === "string" ? contentType.trim().toLowerCase() : "";
                if (!wantName && !wantType) {
                  return { error: "Provide at least one of nameContains or contentType" };
                }
                const cap = Number.isFinite(maxResults) && maxResults > 0
                  ? Math.min(Math.max(1, Math.floor(maxResults)), MAX_SEARCH_RESULTS_CAP) : DEFAULT_MAX_RESULTS;
                const scanLimit = Number.isFinite(scanCap) && scanCap > 0
                  ? Math.min(Math.max(1, Math.floor(scanCap)), MAX_ATTACHMENT_SCAN_CAP) : DEFAULT_ATTACHMENT_SCAN_CAP;
                const candidateLimit = cap * ATTACHMENT_CANDIDATE_MULTIPLIER;
                const matcher = (name, type) =>
                  (!wantName || name.includes(wantName)) && (!wantType || type.startsWith(wantType));
                const scan = { deadline: Date.now() + SEARCH_TIME_BUDGET_MS, truncated: false };

                const folders = [];
                let scanFailures = 0;
                const failedFolders = new Set();
                if (folderPath) {
                  // openFolder also returns a native database, which would
                  // survive this async frame's yields. The scan owns DB access.
                  const opened = getAccessibleFolder(folderPath);
                  if (opened.error) return { error: opened.error };
                  folders.push(opened.folder);
                } else {
                  for (const account of getAccessibleAccounts()) {
                    try {
                      const root = account.incomingServer.rootFolder;
                      const inbox = root && typeof root.getFolderWithFlags === "function"
                        ? root.getFolderWithFlags(Ci.nsMsgFolderFlags.Inbox) : null;
                      if (inbox) folders.push(inbox);
                    } catch {
                      scan.truncated = true;
                      scanFailures++;
                    }
                  }
                }

                // Phase 1: bounded, cooperative candidate collection. Each folder
                // contributes at most candidateLimit candidates (keys, ids and dates
                // only); the newest candidateLimit across all folders are kept.
                const collected = [];
                let totalScanned = 0;
                let scanCapHit = false;
                let candidateLimitHit = false;
                let notOffline = 0;
                for (let f = 0; f < folders.length; f++) {
                  if (f > 0) await new Promise(resolve => Services.tm.dispatchToMainThread(resolve));
                  if (searchTimeExpired(scan)) break;
                  const folder = folders[f];
                  const requiresOfflineCopy = !isLocalMessageStore(folder);
                  let scannedHere = 0;
                  let candidatesHere = 0;
                  const outcome = await scanFolderCooperatively(folder, scan, (hdr) => {
                    if (scannedHere >= scanLimit) { scanCapHit = true; return true; }
                    scannedHere++;
                    if (!(hdr.flags & Ci.nsMsgMessageFlags.Attachment)) return false;
                    if (requiresOfflineCopy && !(hdr.flags & Ci.nsMsgMessageFlags.Offline)) { notOffline++; return false; }
                    if (candidatesHere >= candidateLimit) { candidateLimitHit = true; return true; }
                    collected.push({ folderPath: folder.URI, key: hdr.messageKey, id: hdr.messageId, date: hdr.date || 0 });
                    candidatesHere++;
                    return false;
                  }, { newestFirst: true });
                  totalScanned += scannedHere;
                  if (!outcome.complete) {
                    scan.truncated = true;
                    failedFolders.add(folder.URI);
                  }
                }
                // Array.prototype.sort is stable, so equal dates keep scan order.
                collected.sort((a, b) => b.date - a.date);
                if (collected.length > candidateLimit) candidateLimitHit = true;
                const candidates = collected.slice(0, candidateLimit);

                // Phase 2: inspect the complete local snapshots, one per turn.
                // Retain successful no-match candidates too: a final policy or
                // identity change makes that inspection an omission, not proof
                // that the candidate has no matching attachment.
                const inspected = [];
                let withheld = 0;
                let notParsed = 0;
                let tooLarge = 0;
                let tooComplex = 0;
                for (let index = 0; index < candidates.length; index++) {
                  await new Promise(resolve => Services.tm.dispatchToMainThread(resolve));
                  if (searchTimeExpired(scan)) {
                    notParsed += candidates.length - index;
                    break;
                  }
                  const candidate = candidates[index];
                  let outcome = await prepareAttachmentSearchCandidate(candidate, scan);
                  if (outcome.raw !== undefined) {
                    candidate.signed = outcome.signed;
                    outcome = await extractAttachmentSearchMetadata(outcome.raw, scan, matcher);
                  }
                  if (outcome.match || outcome.none) inspected.push({ candidate, attachments: outcome.match });
                  else if (outcome.withheld) withheld++;
                  else if (outcome.tooLarge) tooLarge++;
                  else if (outcome.tooComplex) tooComplex++;
                  else if (outcome.notOffline) notOffline++;
                  else notParsed++;
                }

                // Raw/extraction frames retain no native handles. Recheck
                // current access, key/ID and privacy using primitive locators,
                // and only now build the shared public headers. No await may
                // separate this check from publishing the result.
                if (!isToolEnabled("searchAttachments")) return { error: "Tool 'searchAttachments' is disabled in extension options" };
                const visible = [];
                for (let index = 0; index < inspected.length; index++) {
                  if (searchTimeExpired(scan)) {
                    notParsed += inspected.length - index;
                    break;
                  }
                  const { candidate, attachments } = inspected[index];
                  const outcome = checkAttachmentSearchCandidate(candidate, hdr => {
                    if (searchTimeExpired(scan)) return { failed: true };
                    if (!attachments) return { none: true };
                    const header = msgHdrToHeaderObject(hdr);
                    header.folderPath = candidate.folderPath;
                    header.matchingAttachments = attachments;
                    return { header, ts: hdr.date || 0 };
                  });
                  if (outcome.withheld) withheld++;
                  else if (outcome.notOffline) notOffline++;
                  else if (outcome.failed) notParsed++;
                  else if (outcome.header) visible.push(outcome);
                }
                for (const folder of folders) {
                  if (searchTimeExpired(scan)) break;
                  try {
                    if (getAccessibleFolder(folder.URI).error) failedFolders.add(folder.URI);
                  } catch {
                    failedFolders.add(folder.URI);
                  }
                }
                scanFailures += failedFolders.size;

                visible.sort((a, b) => b.ts - a.ts);
                const overflow = Math.max(0, visible.length - cap);
                searchTimeExpired(scan);
                const truncated = scan.truncated || scanFailures > 0 || scanCapHit || candidateLimitHit || overflow > 0 || withheld > 0 || tooLarge > 0 || tooComplex > 0 || notParsed > 0 || notOffline > 0;
                const response = {
                  messages: visible.slice(0, cap).map(entry => entry.header),
                  totalScanned,
                  candidates: candidates.length,
                  truncated,
                };
                if (withheld > 0) response.protectedWithheld = withheld;
                if (tooLarge > 0) response.tooLarge = tooLarge;
                if (tooComplex > 0) response.tooComplex = tooComplex;
                if (notParsed > 0) response.notParsed = notParsed;
                if (notOffline > 0) response.notOffline = notOffline;
                if (scanFailures > 0) response.scanFailures = scanFailures;
                if (scanCapHit) response.scanCapHit = true;
                if (candidateLimitHit) response.candidateLimitHit = true;
                if (overflow > 0) response.overflow = overflow;
                if (truncated) {
                  const reasons = [];
                  if (withheld > 0) reasons.push(`${withheld} candidate(s) were withheld because they are protected, signed with access off, or could not be verified as clear`);
                  if (tooLarge > 0) reasons.push(`${tooLarge} candidate(s) exceed the ${ATTACHMENT_SEARCH_MAX_RAW_BYTES / (1024 * 1024)} MiB search size limit`);
                  if (tooComplex > 0) reasons.push(`${tooComplex} candidate(s) exceed search work limits (${ATTACHMENT_SEARCH_MAX_PARTS} MIME parts, depth ${ATTACHMENT_SEARCH_MAX_DEPTH}, ${ATTACHMENT_SEARCH_MAX_HEADER_BYTES / 1024} KiB headers per part/${ATTACHMENT_SEARCH_MAX_TOTAL_HEADER_BYTES / 1024} KiB total, ${ATTACHMENT_SEARCH_MAX_LINES} line breaks, or ${ATTACHMENT_SEARCH_MAX_WORK_BYTES / (1024 * 1024)} MiB aggregate traversal/decoding work)`);
                  if (scan.timedOut) reasons.push(`the search reached its ${SEARCH_TIME_BUDGET_MS / 1000}-second time budget`);
                  if (candidateLimitHit) reasons.push(`the candidate limit (maxResults x ${ATTACHMENT_CANDIDATE_MULTIPLIER}, newest collected candidates across folders) was reached before every message was examined`);
                  if (scanCapHit) reasons.push("scanCap was reached before every message was examined");
                  if (scanFailures > 0) reasons.push(`${scanFailures} folder scan(s) failed or became unavailable`);
                  if (overflow) reasons.push("more messages matched than maxResults, only the newest are returned");
                  if (notOffline > 0) reasons.push(`${notOffline} message(s) with attachments have no complete local copy and were not downloaded (enable offline use and sync the folder, then retry; getMessage can separately fetch an individual message, but does not make this local-only search complete)`);
                  if (notParsed > 0) reasons.push(`${notParsed} candidate(s) could not be inspected within the budget or became unavailable`);
                  if (reasons.length === 0) reasons.push("some folders or messages became unavailable");
                  response.message = `Results may be incomplete: ${reasons.join("; ")}. Narrow with folderPath or tighter filters.`;
                }
                return response;
              } catch (e) {
                return { error: e.toString() };
              }
            }
            // END ATTACHMENT SEARCH TOOL

            async function getMessages(messages, saveAttachments, bodyFormat, rawSource) {
              const deadline = Date.now() + MESSAGE_READ_TIMEOUT_MS;
              if (typeof messages === "string") {
                try { messages = JSON.parse(messages); } catch { /* leave as-is */ }
              }
              if (!Array.isArray(messages) || messages.length === 0) {
                return { error: "messages must be a non-empty array of { messageId, folderPath } objects" };
              }
              const getMessagesLimit = getConfiguredGetMessagesLimit();
              if (messages.length > getMessagesLimit) {
                return { error: `getMessages accepts at most ${getMessagesLimit} messages per call` };
              }

              const results = [];
              const privacyChecks = [];
              const exportedFiles = [];
              let remainingBytes = rawSource ? RAW_MESSAGE_MAX_BYTES : MESSAGE_READ_OUTPUT_MAX_BYTES;
              for (let i = 0; i < messages.length; i++) {
                const ref = messages[i];
                if (Date.now() >= deadline || remainingBytes <= 0) {
                  results.push({ index: i, messageId: ref?.messageId, folderPath: ref?.folderPath,
                    notAttempted: true,
                    error: Date.now() >= deadline ? "Not attempted: message read deadline exceeded" : "Not attempted: message output budget exhausted" });
                  continue;
                }
                if (!ref || typeof ref !== "object" || Array.isArray(ref)) {
                  results.push({
                    index: i,
                    error: "Message reference must be an object with messageId and folderPath",
                  });
                  continue;
                }

                const { messageId, folderPath } = ref;
                if (typeof messageId !== "string" || !messageId) {
                  results.push({
                    index: i,
                    folderPath,
                    error: "messageId must be a non-empty string",
                  });
                  continue;
                }
                if (typeof folderPath !== "string" || !folderPath) {
                  results.push({
                    index: i,
                    messageId,
                    error: "folderPath must be a non-empty string",
                  });
                  continue;
                }

                const privacy = {};
                const itemRequest = { deadline, toolName: "getMessages", privacy };
                let result = await getMessage(
                  messageId,
                  folderPath,
                  saveAttachments,
                  bodyFormat,
                  rawSource,
                  false,
                  itemRequest
                );
                privacyChecks[i] = privacy;
                exportedFiles[i] = itemRequest.files || [];
                const accessError = getMessageReadAccessError("getMessages", privacy.location);
                result = accessError ? { error: accessError } : result.error ? result : getMessageReadPrivacyResult(privacy) || result;
                const measured = rawSource
                  ? { bytes: result.rawSource?.length || 0, truncated: (result.rawSource?.length || 0) > remainingBytes }
                  : truncateHtmlForParsing(JSON.stringify(result), remainingBytes);
                if (measured.truncated) {
                  result = { error: `Message exceeds the remaining ${rawSource ? "raw source" : "structured"} output budget (50 MiB per request)` };
                } else {
                  remainingBytes -= measured.bytes;
                }
                if (Date.now() >= deadline && !result.error) result = { error: MESSAGE_STREAM_DEADLINE_ERROR };
                if (result.error || result.encryptedContentWithheld) {
                  for (const file of exportedFiles[i]) { try { file.remove(false); } catch {} }
                }
                results.push({ index: i, messageId, folderPath, ...result });
              }

              // A later item can yield while access to an earlier one is revoked.
              // Retain only its classification, never a second raw snapshot.
              for (const [i, result] of results.entries()) {
                const privacy = privacyChecks[i];
                if (!privacy) continue;
                const error = getMessageReadAccessError("getMessages", privacy.location);
                const withheld = error ? { error } : result.error ? null : getMessageReadPrivacyResult(privacy);
                if (withheld) {
                  results[i] = { index: i, messageId: result.messageId, folderPath: result.folderPath, ...withheld };
                  for (const file of exportedFiles[i]) { try { file.remove(false); } catch {} }
                }
              }

              if (!rawSource) {
                // Include row references, errors/not-attempted entries and the
                // batch envelope. Reserve a small explicit error for every row
                // so even caller-supplied oversized references fit by index.
                const overBudget = results.map((result, index) => ({ index,
                  error: "Message exceeds the structured output budget (50 MiB per request)",
                  ...(result.notAttempted ? { notAttempted: true } : {}),
                }));
                const reserved = { messages: overBudget, requested: messages.length,
                  succeeded: messages.length, failed: messages.length, max: getMessagesLimit };
                let outputRemaining = MESSAGE_READ_OUTPUT_MAX_BYTES -
                  truncateHtmlForParsing(JSON.stringify(reserved), MESSAGE_READ_OUTPUT_MAX_BYTES).bytes;
                for (const [i, result] of results.entries()) {
                  const errorBytes = truncateHtmlForParsing(JSON.stringify(overBudget[i]), MESSAGE_READ_OUTPUT_MAX_BYTES).bytes;
                  const measured = truncateHtmlForParsing(JSON.stringify(result), outputRemaining + errorBytes);
                  if (measured.truncated) {
                    results[i] = overBudget[i];
                    for (const file of exportedFiles[i] || []) { try { file.remove(false); } catch {} }
                  } else {
                    outputRemaining -= measured.bytes - errorBytes;
                  }
                }
              }
              const failed = results.filter(result => result.error).length;
              return {
                messages: results,
                requested: messages.length,
                succeeded: results.length - failed,
                failed,
                max: getMessagesLimit,
              };
            }
            // END MESSAGE READ TOOLS

            // BEGIN DIRECT SEND ENCRYPTION GUARD
            const DIRECT_SEND_REVIEW_INSTRUCTION = "Use skipReview: false to open the review window, where Thunderbird applies its own encryption.";
            const AUTO_ENABLE_ENCRYPTION_PREF = "mail.e2ee.auto_enable";

            // Searched for identity policy readers: readAccessListPref supplies
            // the strict pref-type pattern, but no identity encryption guard exists.
            // nsIMsgIdentity.encryptionPolicy masks failed preference reads as 0.
