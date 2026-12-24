            async function displayMessage(messageId, folderPath, displayMode) {
              const VALID_DISPLAY_MODES = ["3pane", "tab", "window"];
              const mode = displayMode || "3pane";
              if (!VALID_DISPLAY_MODES.includes(mode)) {
                return { error: `Invalid displayMode: "${mode}". Must be one of: ${VALID_DISPLAY_MODES.join(", ")}` };
              }
              try {
                const found = await findMessage(messageId, folderPath);
                if (found.error) return found;
                const { msgHdr } = found;
                const checkAccess = () => {
                  const error = getMessageReadAccessError("displayMessage", found.location);
                  if (error) throw new Error(error);
                };
                checkAccess();
                const deadline = Date.now() + MESSAGE_READ_TIMEOUT_MS;
                let raw;
                try {
                  raw = await readCompleteRawMessage(msgHdr, { deadline, checkAccess });
                } catch (error) {
                  checkAccess();
                  return { error: getMessageReadFailure(error, "Failed to read message for display") };
                }
                checkAccess();
                const safety = classifyRawMessageReadSafety(raw);
                const checkDisplay = () => {
                  checkAccess();
                  if (Date.now() >= deadline) throw new Error(MESSAGE_STREAM_DEADLINE_ERROR);
                  if (!isPrivacyOptInEnabled(PREF_ALLOW_ENCRYPTED_MESSAGES) &&
                      (safety !== "clear" || hasRecordedEncryption(msgHdr))) throw new Error(ENCRYPTED_DISPLAY_ERROR);
                };
                checkDisplay();
                const { MailUtils } = ChromeUtils.importESModule(
                  "resource:///modules/MailUtils.sys.mjs"
                );
                checkDisplay();
                let readDisplayed;
                switch (mode) {
                  case "tab": {
                    const win = Services.wm.getMostRecentWindow("mail:3pane");
                    if (!win) return { error: "No Thunderbird mail window found (required for tab mode)" };
                    const msgUri = msgHdr.folder.getUriForMsg(msgHdr);
                    const tabmail = getTabmail(win);
                    if (!tabmail) return { error: "Could not access tabmail interface" };
                    checkDisplay();
                    const tab = tabmail.openTab("mailMessageTab", { messageURI: msgUri, msgHdr }) || tabmail.currentTabInfo;
                    readDisplayed = () => !win.closed && tab?.mode?.name === "mailMessageTab" &&
                      tabmail.tabInfo.includes(tab) ? tab.message : null;
                    break;
                  }
                  case "window": {
                    const win = MailUtils.openMessageInNewWindow(msgHdr);
                    readDisplayed = () => getMessageWindowHeader(win);
                    break;
                  }
                  case "3pane": {
                    const win = Services.wm.getMostRecentWindow("mail:3pane");
                    MailUtils.displayMessageInFolderTab(msgHdr);
                    readDisplayed = () => getFolderTabDisplayedHeader(getTabmail(
                      win || Services.wm.getMostRecentWindow("mail:3pane")
                    ));
                    break;
                  }
                }
                let current;
                const shown = await waitForViewReadback(() => {
                  current = readDisplayed();
                  return isSameStoredMessage(current, msgHdr) && current;
                }, Date.now() + VIEW_READBACK_TIMEOUT_MS);
                checkAccess();
                if (!isPrivacyOptInEnabled(PREF_ALLOW_ENCRYPTED_MESSAGES) &&
                    (safety !== "clear" || hasRecordedEncryption(shown || msgHdr))) throw new Error(ENCRYPTED_DISPLAY_ERROR);
                if (!shown) {
                  const error = current ? `The ${mode} view shows a different message`
                    : `The ${mode} view did not show the requested message within ${VIEW_READBACK_TIMEOUT_MS / 1000}s`;
                  return { error, displayMode: mode };
                }
                return { success: true, displayMode: mode, subject: shown.mime2DecodedSubject || shown.subject || "", displayedMessageId: shown.messageId };
              } catch (e) {
                return { error: `Failed to display message: ${e.message || e}` };
              }
            }

            // BEGIN MESSAGE VIEW HELPERS
            const VIEW_READBACK_TIMEOUT_MS = 5000;
            const VIEW_READBACK_INTERVAL_MS = 100;

            async function waitForViewReadback(read, deadline) {
              for (;;) {
                try {
                  const value = read();
                  if (value) return value;
                } catch { /* The view may still be loading or closing. */ }
                const remaining = deadline - Date.now();
                if (remaining <= 0) return null;
                await new Promise(resolve => refreshTimer(Math.min(remaining, VIEW_READBACK_INTERVAL_MS), resolve));
              }
            }

            // XPCOM may return different wrappers for the same stored message.
            function isSameStoredMessage(a, b) {
              return !!a?.folder?.URI && a.folder.URI === b?.folder?.URI &&
                a.messageKey === b.messageKey && a.messageId === b.messageId;
            }

            function getTabmail(win) {
              return win?.closed ? null : win?.document?.getElementById("tabmail");
            }

            function getMessageWindowHeader(win) {
              return win?.closed ? null : win?.document?.getElementById("messageBrowser")?.contentWindow?.gMessage;
            }

            function getFolderTabDisplayedHeader(tabmail) {
              const pane = tabmail?.tabInfo?.[0]?.chromeBrowser?.contentWindow;
              const browser = pane?.messageBrowser;
              return pane?.paneLayout?.messagePaneSplitter?.isCollapsed || browser?.hidden
                ? null : browser?.contentWindow?.gMessage;
            }

            // Take a snapshot before closing anything. A close can change
            // selection or close another view, so recheck each target in turn.
            async function closeViewsShowingMessages(targets, deadline = Date.now() + VIEW_READBACK_TIMEOUT_MS) {
              const views = [];
              let index = 0;
              const windowId = win => win.windowUtils?.outerWindowID || `n${++index}`;
              for (const win of Services.wm.getEnumerator("mail:3pane")) {
                const tabmail = getTabmail(win);
                if (!tabmail) continue;
                const id = windowId(win);
                for (const tab of tabmail.tabInfo || []) {
                  if (tab.mode?.name !== "mailMessageTab") continue;
                  views.push({
                    id: `tab:${id}:${tab.tabId}`,
                    isOpen: () => !win.closed && tabmail.tabInfo.includes(tab),
                    read: () => tab.message,
                    close: () => tabmail.closeTab(tab),
                  });
                }
              }
              for (const win of Services.wm.getEnumerator("mail:messageWindow")) {
                views.push({
                  id: `window:${windowId(win)}`,
                  isOpen: () => !win.closed,
                  read: () => getMessageWindowHeader(win),
                  close: () => win.close(),
                });
              }

              const attempted = [];
              for (const view of views) {
                try {
                  if (!view.isOpen() || !targets.some(hdr => isSameStoredMessage(view.read(), hdr))) continue;
                  attempted.push(view);
                  view.close();
                } catch { /* The read-back reports any attempted view still open. */ }
              }
              const attemptedIds = attempted.map(view => view.id);
              const readClosure = () => {
                const closed = [];
                const stillOpen = [];
                for (const view of attempted) {
                  let open = true;
                  try { open = view.isOpen(); } catch { /* Closure is unconfirmed. */ }
                  (open ? stillOpen : closed).push(view.id);
                }
                return { attempted: attemptedIds, closed, stillOpen };
              };
              const closure = await waitForViewReadback(() => {
                const result = readClosure();
                return result.stillOpen.length === 0 && result;
              }, deadline);
              return closure || readClosure();
            }

            function reportClosedMessageViews(result, views) {
              if (views.attempted.length) result.closedViews = views.closed;
              if (views.stillOpen.length) result.stillOpenViews = views.stillOpen;
            }
            // END MESSAGE VIEW HELPERS

            function getRecentMessages(folderPath, daysBack, maxResults, offset, unreadOnly, flaggedOnly, includeSubfolders, fullRecipients) {
              const results = [];
              const allowEncrypted = isPrivacyOptInEnabled(PREF_ALLOW_ENCRYPTED_MESSAGES);
              const days = Number.isFinite(Number(daysBack)) && Number(daysBack) > 0 ? Math.floor(Number(daysBack)) : 7;
              const cutoffTs = (Date.now() - days * 86400000) * 1000; // Thunderbird uses microseconds
              const requestedLimit = Number(maxResults);
              const effectiveLimit = Math.min(
                Number.isFinite(requestedLimit) && requestedLimit > 0 ? Math.floor(requestedLimit) : DEFAULT_MAX_RESULTS,
                MAX_SEARCH_RESULTS_CAP
              );

              function collectFromFolder(folder) {
                if (results.length >= SEARCH_COLLECTION_CAP) return;

                try {
                  const db = folder.msgDatabase;
                  if (!db) return;

                  for (const msgHdr of db.enumerateMessages()) {
                    if (results.length >= SEARCH_COLLECTION_CAP) break;

                    const msgDateTs = msgHdr.date || 0;
                    if (msgDateTs < cutoffTs) continue;
                    if (unreadOnly && msgHdr.isRead) continue;
                    if (flaggedOnly && !msgHdr.isFlagged) continue;

                    const msgTags = getUserTags(msgHdr);
                    const preview = msgHdr.getStringProperty("preview") || "";
                    const result = {
                      id: msgHdr.messageId,
                      threadId: msgHdr.threadId, // folder-local, use with folderPath for grouping
                      subject: msgHdr.mime2DecodedSubject || msgHdr.subject,
                      author: msgHdr.mime2DecodedAuthor || msgHdr.author,
                      recipients: msgHdr.mime2DecodedRecipients || msgHdr.recipients,
                      ccList: msgHdr.ccList,
                      date: msgHdr.date ? new Date(msgHdr.date / 1000).toISOString() : null,
                      folder: folder.prettyName,
                      folderPath: folder.URI,
                      read: msgHdr.isRead,
                      flagged: msgHdr.isFlagged,
                      tags: msgTags,
                      _dateTs: msgDateTs
                    };
                    if (fullRecipients !== true) {
                      try {
                        // Retain only the original string, not another native
                        // header handle. Formatting waits for the returned page.
                        Object.defineProperty(result, "_rawRecipients", { value: msgHdr.recipients, configurable: true });
                      } catch { /* Keep the full display value if the raw header is unavailable. */ }
                    }
                    if (!allowEncrypted && hasRecordedEncryption(msgHdr)) {
                      result.subject = WITHHELD_SUBJECT;
                      result.encryptedContentWithheld = true;
                      // Outer subjects are read only for the returned page.
                      Object.defineProperty(result, "_protectedHdr", { value: msgHdr, configurable: true });
                    } else if (preview) {
                      result.preview = preview;
                    }
                    results.push(result);
                  }
                } catch {
                  // Skip inaccessible folders
                }

                const recurse = includeSubfolders !== false; // default true
                if (recurse && folder.hasSubFolders) {
                  for (const subfolder of folder.subFolders) {
                    if (results.length >= SEARCH_COLLECTION_CAP) break;
                    collectFromFolder(subfolder);
                  }
                }
              }

              if (folderPath) {
                // Specific folder
                const opened = openFolder(folderPath);
                if (opened.error) return { error: opened.error };
                collectFromFolder(opened.folder);
              } else {
                // All folders across accessible accounts
                for (const account of getAccessibleAccounts()) {
                  if (results.length >= SEARCH_COLLECTION_CAP) break;
                  try {
                    const root = account.incomingServer.rootFolder;
                    collectFromFolder(root);
                  } catch {
                    // Skip inaccessible accounts
                  }
                }
              }

              results.sort((a, b) => b._dateTs - a._dateTs);

              const response = paginate(results, offset, effectiveLimit);
              for (const row of Array.isArray(response) ? response : response.messages) {
                row.recipients = capAddressList(row._rawRecipients, row.recipients, fullRecipients);
                row.ccList = capAddressList(row.ccList, row.ccList, fullRecipients);
                delete row._rawRecipients;
                if (!row._protectedHdr) continue;
                withholdProtectedSubject(row, row._protectedHdr);
                delete row._protectedHdr;
              }
              return response;
            }

            function isTrashOrDescendant(folder) {
              try {
                return folder.isSpecialFolder(Ci.nsMsgFolderFlags.Trash, true);
              } catch {
                return false;
              }
            }

            async function deleteMessages(messageIds, folderPath) {
              const viewResult = {};
              try {
                // MCP clients may send arrays as JSON strings
                if (typeof messageIds === "string") {
                  try { messageIds = JSON.parse(messageIds); } catch { /* leave as-is */ }
                }
                if (!Array.isArray(messageIds) || messageIds.length === 0) {
                  return { error: "messageIds must be a non-empty array of strings" };
                }
                if (typeof folderPath !== "string" || !folderPath) {
                  return { error: "folderPath must be a non-empty string" };
                }

                const resolved = await findMessagesForMutation("deleteMessages", messageIds, folderPath);
                if (resolved.error) return resolved;
                const { folder, headers: found, notFound } = resolved;

                // Drafts get moved to Trash instead of hard-deleted
                const isDrafts = typeof folder.getFlag === "function" && folder.getFlag(Ci.nsMsgFolderFlags.Drafts);
                let trashFolder = null;

                if (isDrafts) {
                  trashFolder = findTrashFolder(folder);
                } else {
                  // Thunderbird permanently deletes from Trash (including its
                  // descendants) and for non-move IMAP delete models.
                  const server = folder.server;
                  const deletionMovesToTrash = !isTrashOrDescendant(folder) &&
                    (server?.type !== "imap" ||
                      server.QueryInterface(Ci.nsIImapIncomingServer).deleteModel ===
                        Ci.nsMsgImapDeleteModels.MoveToTrash);
                  if (deletionMovesToTrash && !findTrashFolder(folder)) {
                    return { error: "Trash folder not found" };
                  }
                }

                const views = await closeViewsShowingMessages(found);
                reportClosedMessageViews(viewResult, views);
                const accessError = getMessageReadAccessError("deleteMessages");
                if (accessError) return { error: accessError, ...viewResult };
                const opened = getAccessibleFolder(folderPath);
                if (opened.error) return { ...opened, ...viewResult };
                const db = opened.folder.msgDatabase;
                const live = found.map(hdr => getLiveMessageHeader(db, hdr.messageKey, hdr.messageId));
                if (live.some(hdr => !hdr)) return { error: "Messages changed before deletion; retry the request", ...viewResult };

                if (trashFolder) {
                  MailServices.copy.copyMessages(opened.folder, live, trashFolder, true, null, null, false);
                } else {
                  opened.folder.deleteMessages(live, null, false, true, null, false);
                }
                const result = { success: true, deleted: live.length, ...viewResult };
                if (isDrafts && trashFolder) result.movedToTrash = true;
                if (notFound.length > 0) result.notFound = notFound;
                return result;
              } catch (e) {
                return { error: e.toString(), ...viewResult };
              }
            }

            // BEGIN UPDATE MESSAGE TOOL
            async function updateMessage(messageId, messageIds, folderPath, read, flagged, addTags, removeTags, moveTo, trash, copyTo) {
              try {
                // Normalize to an array of IDs
                if (typeof messageIds === "string") {
                  try { messageIds = JSON.parse(messageIds); } catch { /* leave as-is */ }
                }
                if (messageId && messageIds) {
                  return { error: "Specify messageId or messageIds, not both" };
                }
                if (messageId) {
                  messageIds = [messageId];
                }
                if (!Array.isArray(messageIds) || messageIds.length === 0) {
                  return { error: "messageId or messageIds is required" };
                }
                if (typeof folderPath !== "string" || !folderPath) {
                  return { error: "folderPath must be a non-empty string" };
                }

                // Coerce boolean params (MCP clients may send strings)
                if (read !== undefined) read = read === true || read === "true";
                if (flagged !== undefined) flagged = flagged === true || flagged === "true";
                if (trash !== undefined) trash = trash === true || trash === "true";
                if (moveTo !== undefined && (typeof moveTo !== "string" || !moveTo)) {
                  return { error: "moveTo must be a non-empty string" };
                }
                if (copyTo !== undefined && (typeof copyTo !== "string" || !copyTo)) {
                  return { error: "copyTo must be a non-empty string" };
                }
                // Coerce tag arrays (MCP clients may send JSON strings)
                if (typeof addTags === "string") {
                  try { addTags = JSON.parse(addTags); } catch { /* leave as-is */ }
                }
                if (typeof removeTags === "string") {
                  try { removeTags = JSON.parse(removeTags); } catch { /* leave as-is */ }
                }
                if (addTags !== undefined && !Array.isArray(addTags)) {
                  return { error: "addTags must be an array of tag keyword strings" };
                }
                if (removeTags !== undefined && !Array.isArray(removeTags)) {
                  return { error: "removeTags must be an array of tag keyword strings" };
                }

                // RFC 3501 atoms, with Thunderbird's additional exclusions from
                // nsIImapService.storeCustomKeywords (including [ } < > ;).
                // Validate before flags/tags are changed; never silently drop keys.
                const VALID_TAG = /^[^\x00-\x20\x7f-\uffff()[\]{}%*"\\<>;]+$/;
                for (const [name, tags] of [["addTags", addTags], ["removeTags", removeTags]]) {
                  const rejected = (tags || []).filter(tag => typeof tag !== "string" || !VALID_TAG.test(tag));
                  if (rejected.length) {
                    return { error: `${name} contains invalid Thunderbird tag keys: ${JSON.stringify(rejected)}` };
                  }
                }

                if ([Boolean(moveTo), Boolean(copyTo), trash === true].filter(Boolean).length > 1) {
                  return { error: "Cannot combine moveTo, copyTo, or trash" };
                }

                const resolved = await findMessagesForMutation("updateMessage", messageIds, folderPath);
                if (resolved.error) return resolved;
                const { folder, headers: foundHdrs, notFound } = resolved;

                let targetFolder = null;
                if (trash === true) {
                  targetFolder = findTrashFolder(folder);
                  if (!targetFolder) return { error: "Trash folder not found" };
                } else if (moveTo || copyTo) {
                  const targetResult = getAccessibleFolder(moveTo || copyTo);
                  if (targetResult.error) return targetResult;
                  targetFolder = targetResult.folder;
                  if (isOutboxFolder(targetFolder)) return { error: OUTBOX_DESTINATION_ERROR };
                  if (isVirtualFolder(targetFolder)) return { error: VIRTUAL_DESTINATION_ERROR };
                }

                const actions = [];

                if (read !== undefined) {
                  // Use folder-level API for proper IMAP sync (hdr.markRead
                  // only updates the local DB, doesn't queue IMAP commands)
                  folder.markMessagesRead(foundHdrs, read);
                  actions.push({ type: "read", value: read });
                }

                if (flagged !== undefined) {
                  folder.markMessagesFlagged(foundHdrs, flagged);
                  actions.push({ type: "flagged", value: flagged });
                }

                if (addTags || removeTags) {
                  const tagsToAdd = addTags || [];
                  const tagsToRemove = removeTags || [];
                  // Use folder-level keyword APIs for proper IMAP sync
                  if (tagsToAdd.length > 0) {
                    folder.addKeywordsToMessages(foundHdrs, tagsToAdd.join(" "));
                    actions.push({ type: "addTags", value: tagsToAdd });
                  }
                  if (tagsToRemove.length > 0) {
                    folder.removeKeywordsFromMessages(foundHdrs, tagsToRemove.join(" "));
                    actions.push({ type: "removeTags", value: tagsToRemove });
                  }
                }

                if (targetFolder) {
                  // Note: on IMAP, tags/flags set above may not transfer to the
                  // destination copy. Thunderbird handles same/cross-account copies.
                  MailServices.copy.copyMessages(folder, foundHdrs, targetFolder, !copyTo, null, null, false);
                  actions.push({ type: copyTo ? "copy" : "move", to: targetFolder.URI });
                }

                const result = { success: true, updated: foundHdrs.length, actions };
                if (targetFolder && (addTags || removeTags)) {
                  result.warning = "Tags were applied before copy/move; on IMAP accounts, tags may not transfer to the destination copy. Consider separate calls if tags are missing.";
                }
                if (notFound.length > 0) result.notFound = notFound;
                return result;
              } catch (e) {
                return { error: e.toString() };
              }
            }
            // END UPDATE MESSAGE TOOL
