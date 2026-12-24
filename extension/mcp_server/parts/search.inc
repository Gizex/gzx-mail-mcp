            function findTrashFolder(folder) {
              let account;
              try {
                account = MailServices.accounts.findAccountForServer(folder.server);
              } catch {
                return null;
              }
              const root = account?.incomingServer?.rootFolder;
              if (!root) return null;

              let fallback = null;
              const TRASH_NAMES = ["trash", "deleted items"];
              const stack = [root];
              while (stack.length > 0) {
                const current = stack.pop();
                try {
                  if (current && typeof current.getFlag === "function" && current.getFlag(Ci.nsMsgFolderFlags.Trash)) {
                    return current;
                  }
                } catch {}
                if (!fallback && current?.prettyName && TRASH_NAMES.includes(current.prettyName.toLowerCase())) {
                  fallback = current;
                }
                try {
                  if (current?.hasSubFolders) {
                    for (const sf of current.subFolders) stack.push(sf);
                  }
                } catch {}
              }
              return fallback;
            }

            // BEGIN MESSAGE SEARCH
            /**
             * Full-text body search using Thunderbird's Gloda index via
             * GlodaMsgSearcher. Searches subject, body, and attachment
             * names. Returns a Promise resolving to the same format as
             * searchMessages. IMAP accounts need offline sync for body
             * indexing; without it only headers are searched.
             */
            function glodaBodySearch(query, folderPath, startDate, endDate, maxResults, offset, sortOrder, unreadOnly, flaggedOnly, tag, countOnly, dedupByMessageId, fullRecipients) {
              // Gloda limits ranked candidates before excluding deleted/stale rows;
              // even a collection below that limit cannot prove completeness.
              const scan = { deadline: Date.now() + SEARCH_TIME_BUDGET_MS, truncated: true, glodaLimited: true };
              const requestedLimit = Number(maxResults);
              const effectiveLimit = Math.min(
                Number.isFinite(requestedLimit) && requestedLimit > 0 ? Math.floor(requestedLimit) : DEFAULT_MAX_RESULTS,
                MAX_SEARCH_RESULTS_CAP
              );
              const normalizedSortOrder = sortOrder === "asc" ? "asc" : "desc";
              const parsedStartDate = startDate ? new Date(startDate).getTime() : null;
              const parsedEndDate = endDate ? new Date(endDate).getTime() : null;
              if (parsedStartDate !== null && isNaN(parsedStartDate)) return { error: `Invalid startDate: ${startDate}` };
              if (parsedEndDate !== null && isNaN(parsedEndDate)) return { error: `Invalid endDate: ${endDate}` };
              // Match the regular search path: expand date-only endDate to end of day
              const isDateOnly = endDate && /^\d{4}-\d{2}-\d{2}$/.test(endDate.trim());
              const endDateOffset = isDateOnly ? 86400000 : 0;
              const endDateTs = parsedEndDate !== null ? (parsedEndDate + endDateOffset) * 1000 : null;
              const startDateTs = parsedStartDate !== null ? parsedStartDate * 1000 : null;

              // Resolve folder filter upfront -- match by URI prefix for subfolder inclusion
              let folderFilterURI = null;
              if (folderPath) {
                const result = getAccessibleFolder(folderPath);
                if (result.error) return result;
                folderFilterURI = result.folder.URI;
                if (OWL_FOLDER_TYPES.has(result.folder.server?.type)) {
                  scan.folderRefresh = { status: "cache", ...folderFreshness(result.folder, {}),
                    warning: "Full-text search uses the local index. Exchange freshness is unknown." };
                }
              }

              return new Promise((resolve) => {
                const results = [];
                let searcher = null;
                let timer = null;
                let finished = false;
                async function finish() {
                  if (finished) return;
                  finished = true;
                  if (timer) timer.cancel();
                  if (searcher) searcher.listener = null;
                  try {
                    resolve(await finishSearchResults(results, offset, effectiveLimit, normalizedSortOrder, countOnly, dedupByMessageId, scan, fullRecipients));
                  } catch (e) {
                    resolve({ error: e.toString() });
                  }
                }
                try {
                  timer = Cc["@mozilla.org/timer;1"].createInstance(Ci.nsITimer);
                  timer.initWithCallback(() => {
                    scan.truncated = true;
                    scan.timedOut = true;
                    finish();
                  }, SEARCH_TIME_BUDGET_MS, Ci.nsITimer.TYPE_ONE_SHOT);
                  const listener = {
                    onItemsAdded() {},
                    onItemsModified() {},
                    onItemsRemoved() {},
                    async onQueryCompleted(collection) {
                      try {
                        const items = Array.from(collection.items);
                        for (let index = 0; index < items.length; index++) {
                          if (index > 0 && index % SEARCH_YIELD_EVERY === 0) {
                            await new Promise(resolve => Services.tm.dispatchToMainThread(resolve));
                          }
                          if (finished || searchTimeExpired(scan)) break;
                          // Get the underlying msgHdr
                          let msgHdr;
                          try {
                            msgHdr = items[index].folderMessage;
                          } catch { scan.truncated = true; continue; }
                          if (!msgHdr) { scan.truncated = true; continue; }
                          if (msgHdr.flags & Ci.nsMsgMessageFlags.Expunged) continue;
                          // The full-text index includes cached subjects of encrypted mail.
                          const encrypted = hasRecordedEncryption(msgHdr);
                          if (!isPrivacyOptInEnabled(PREF_ALLOW_ENCRYPTED_MESSAGES) && encrypted) continue;

                          // Account access control
                          const folder = msgHdr.folder;
                          if (!folder) continue;
                          if (!isFolderAccessible(folder)) continue;

                          // Folder filter (URI prefix match includes subfolders)
                          if (folderFilterURI && !folder.URI.startsWith(folderFilterURI)) continue;

                          // Date filters (timestamps in microseconds)
                          const msgDateTs = msgHdr.date || 0;
                          if (startDateTs !== null && msgDateTs < startDateTs) continue;
                          if (endDateTs !== null && msgDateTs > endDateTs) continue;

                          // Boolean filters
                          if (unreadOnly && msgHdr.isRead) continue;
                          if (flaggedOnly && !msgHdr.isFlagged) continue;
                          if (tag) {
                            const keywords = (msgHdr.getStringProperty("keywords") || "").split(/\s+/);
                            if (!keywords.includes(tag)) continue;
                          }

                          results.push({
                            id: msgHdr.messageId,
                            folderPath: folder.URI,
                            _messageKey: msgHdr.messageKey,
                            _dateTs: msgDateTs,
                            _requiresEncryptedAccess: encrypted,
                          });
                        }
                      } catch {
                        scan.truncated = true;
                      }
                      finish();
                    }
                  };
                  searcher = new GlodaMsgSearcher(listener, query);
                  searcher.getCollection();
                } catch (e) {
                  if (timer) timer.cancel();
                  if (searcher) searcher.listener = null;
                  finished = true;
                  resolve({ error: e.toString() });
                }
              });
            }

	            function messageIdFolderPriority(folder) {
              const { Inbox, AllMail } = Ci.nsMsgFolderFlags;
              if (folder.flags & Inbox) return 0;
              for (let current = folder; current; current = current.parent) {
                if (current.flags & AllMail) return 2;
              }
              return 1;
            }

            async function searchMessages(query, folderPath, startDate, endDate, maxResults, offset, sortOrder, unreadOnly, flaggedOnly, tag, includeSubfolders, countOnly, searchBody, dedupByMessageId, fullRecipients) {
	              const idOperator = /^(?:mid|messageid):/i.exec(query);
              let indexedId;
              if (idOperator) {
                if (searchBody) return { error: "mid:/messageid: cannot be combined with searchBody:true" };
                const normalized = normalizeRfcMessageId(query.slice(idOperator[0].length));
                if (normalized.error) return normalized;
                indexedId = normalized.messageId;
              }
              // Gloda full-body search path (async)
	              if (searchBody) {
	                if (!GlodaMsgSearcher) return { error: "Gloda full-text index is not available" };
	                if (!query) return { error: "searchBody requires a non-empty query" };
	                return glodaBodySearch(query, folderPath, startDate, endDate, maxResults, offset, sortOrder, unreadOnly, flaggedOnly, tag, countOnly, dedupByMessageId, fullRecipients);
	              }
	              const scan = { deadline: Date.now() + SEARCH_TIME_BUDGET_MS, truncated: false };
	              const results = [];
	              const lowerQuery = indexedId ? "" : (query || "").toLowerCase();
	              const hasQuery = !!lowerQuery;
	              // Parse optional field-operator prefix and split into AND tokens.
	              // Supports: from:Name, subject:Text, to:Email, cc:Email
	              // Without an operator, every token must appear somewhere across all fields.
	              const OPERATOR_RE = /^(from|subject|to|cc):\s*/;
	              let fieldTarget = null;
                let exactAddress = null;
	              let queryTokens = [];
	              if (hasQuery) {
	                const opMatch = lowerQuery.match(OPERATOR_RE);
	                if (opMatch) {
	                  const opMap = { from: 'author', subject: 'subject', to: 'recipients', cc: 'ccList' };
	                  fieldTarget = opMap[opMatch[1]];
                  const operand = query.slice(opMatch[0].length).trim();
                  const mailbox = operand.replace(/^mailto:/i, "");
                  if (fieldTarget !== "subject") {
                    if (MAILBOX_ADDRESS_PATTERN.test(mailbox)) {
                      exactAddress = mailbox.toLowerCase();
                    } else if (QUOTED_MAILBOX_ADDRESS_PATTERN.test(mailbox)) {
                      // Thunderbird canonicalizes quoted pairs and removes
                      // redundant quotes. Compare that same mailbox spelling.
                      const [address] = MailServices.headerParser.parseDecodedHeader(mailbox, false);
                      if (!address?.email) return { error: "Could not parse the quoted mailbox address" };
                      exactAddress = address.email.toLowerCase();
                    }
                  }
	                  queryTokens = operand.toLowerCase().split(/\s+/).filter(Boolean);
	                } else {
	                  queryTokens = lowerQuery.split(/\s+/).filter(Boolean);
	                }
	              }
	              // Treat whitespace-only queries and bare field operators (e.g. "from:"
	              // with nothing after) as failed queries that match nothing, rather
	              // than silently matching every message. The documented way to match
	              // all messages is to pass an empty string, which keeps hasQuery=false.
	              const failedQuery = hasQuery && queryTokens.length === 0;
	              const parsedStartDate = startDate ? new Date(startDate).getTime() : NaN;
              const parsedEndDate = endDate ? new Date(endDate).getTime() : NaN;
              const startDateTs = Number.isFinite(parsedStartDate) ? parsedStartDate * 1000 : null;
              // Add 24h only for date-only strings (e.g. "2024-01-15") to include the full day.
              // Use regex to detect ISO date-only format rather than checking for "T" which
              // would match arbitrary strings like "Totally invalid".
              const isDateOnly = endDate && /^\d{4}-\d{2}-\d{2}$/.test(endDate.trim());
              const endDateOffset = isDateOnly ? 86400000 : 0;
              const endDateTs = Number.isFinite(parsedEndDate) ? (parsedEndDate + endDateOffset) * 1000 : null;
              const requestedLimit = Number(maxResults);
              const effectiveLimit = Math.min(
                Number.isFinite(requestedLimit) && requestedLimit > 0 ? Math.floor(requestedLimit) : DEFAULT_MAX_RESULTS,
                MAX_SEARCH_RESULTS_CAP
              );
              const normalizedSortOrder = sortOrder === "asc" ? "asc" : "desc";

              function collectHeader(msgHdr, folder, key) {
                // listAllKeys includes rows that enumerateMessages skips.
                if (msgHdr.flags & Ci.nsMsgMessageFlags.Expunged) return;
                // Check cheap numeric/boolean filters before string work.
                const msgDateTs = msgHdr.date || 0;
                if (startDateTs !== null && msgDateTs < startDateTs) return;
                if (endDateTs !== null && msgDateTs > endDateTs) return;
                if (unreadOnly && msgHdr.isRead) return;
                if (flaggedOnly && !msgHdr.isFlagged) return;
                if (tag) {
                  const keywords = (msgHdr.getStringProperty("keywords") || "").split(/\s+/);
                  if (!keywords.includes(tag)) return;
                }
                if (failedQuery) return;
                let requiresEncryptedAccess = false;
                if (exactAddress) {
                  // Parse encoded headers directly: RFC 2047 decoding of a display
                  // name can introduce punctuation that is not address syntax.
                  const addresses = MailServices.headerParser.parseEncodedHeaderW(msgHdr[fieldTarget] || "");
                  if (!addresses.some(address => address.email?.toLowerCase() === exactAddress)) return;
                } else if (hasQuery) {
                  // Search decoded headers, preserving field operators and AND tokens.
                  // Cached subjects and previews of encrypted mail are not matched.
                  const encrypted = hasRecordedEncryption(msgHdr);
                  const protectedText = !isPrivacyOptInEnabled(PREF_ALLOW_ENCRYPTED_MESSAGES) && encrypted;
                  const subject = protectedText ? "" : (msgHdr.mime2DecodedSubject || msgHdr.subject || "").toLowerCase();
                  const author = (msgHdr.mime2DecodedAuthor || msgHdr.author || "").toLowerCase();
                  const recipients = (msgHdr.mime2DecodedRecipients || msgHdr.recipients || "").toLowerCase();
                  const ccList = (msgHdr.ccList || "").toLowerCase();
                  const preview = protectedText ? "" : (msgHdr.getStringProperty("preview") || "").toLowerCase();
                  const fieldValues = { subject, author, recipients, ccList };
                  const matches = fieldTarget
                    ? queryTokens.every(t => (fieldValues[fieldTarget] || "").includes(t))
                    : queryTokens.every(t => subject.includes(t) || author.includes(t) ||
                        recipients.includes(t) || ccList.includes(t) || preview.includes(t));
                  if (!matches) return;
                  // Remember only whether this match depended on protected text,
                  // so a later opt-out can remove it without retaining content.
                  requiresEncryptedAccess = encrypted && (fieldTarget === "subject" ||
                    (!fieldTarget && !queryTokens.every(t => author.includes(t) || recipients.includes(t) || ccList.includes(t))));
                }
                // Keep only sortable identifiers during the scan; hydrate one page.
                results.push({ id: msgHdr.messageId, folderPath: folder.URI, _messageKey: key,
                  _dateTs: msgDateTs, _requiresEncryptedAccess: requiresEncryptedAccess,
                  ...(indexedId && { _folderPriority: messageIdFolderPriority(folder) }) });
              }

              let visitedFolders = 0;
              let syncedFolder = null;
              async function searchFolder(folder) {
                if (visitedFolders++ > 0) {
                  await new Promise(resolve => Services.tm.dispatchToMainThread(resolve));
                }
                if (searchTimeExpired(scan)) return;
                if (!isFolderAccessible(folder)) { scan.truncated = true; return; }

                try {
                  if (indexedId) {
                    if (!folder.isServer && !(folder.flags & Ci.nsMsgFolderFlags.Virtual)) {
                      const hdr = lookupHeaderInDatabase(folder.msgDatabase, indexedId);
                      if (!searchTimeExpired(scan) && hdr) collectHeader(hdr, folder, hdr.messageKey);
                    }
                  } else {
                    if (folder !== syncedFolder) refreshImapFolderSync(folder);
                    if (!folder.isServer) {
                      const outcome = await scanFolderCooperatively(folder, scan, (hdr, key) => {
                        collectHeader(hdr, folder, key);
                      });
                      if (!outcome.complete) scan.truncated = true;
                    }
                  }
                } catch {
                  scan.truncated = true;
                }

                try {
                  const recurse = includeSubfolders !== false; // default true
                  if (recurse && folder.hasSubFolders) {
                    // Do not retain a native folder iterator across recursive awaits.
                    for (const subfolder of Array.from(folder.subFolders)) {
                      if (searchTimeExpired(scan)) return;
                      await searchFolder(subfolder);
                    }
                  }
                } catch {
                  scan.truncated = true;
                }
              }

              if (folderPath) {
                const result = getAccessibleFolder(folderPath);
                if (result.error) return result;
                // Only the named selectable folder waits. Subsequent Owl pages
                // use the same local store, without issuing another update.
                const folder = result.folder;
                const owl = OWL_FOLDER_TYPES.has(folder.server?.type);
                const imap = folder.server?.type === "imap";
                if (owl) {
                  scan.folderRefresh = { status: "cache", ...folderFreshness(folder, {}),
                    warning: "Local folder data. Exchange freshness is unknown." };
                }
                if (!indexedId && !searchTimeExpired(scan) && !folder.isServer &&
                    (imap || (owl && !(offset > 0) && isToolEnabled("refreshFolder"))) &&
                    !(folder.flags & (Ci.nsMsgFolderFlags.Virtual | Ci.nsMsgFolderFlags.ImapNoselect))) {
                  const remaining = scan.deadline - Date.now();
                  if (remaining > 0) {
                    const outcome = await waitForFolderRefresh(folder, Math.min(owl ? 2000 : SEARCH_SYNC_TIMEOUT_MS, remaining),
                      { requireFreshUpdate: imap });
                    scan.folderRefresh = owl
                      ? { status: outcome.status, ...folderFreshness(folder, outcome),
                          warning: "Owl does not confirm server freshness. Results use the local folder." }
                      : { ...outcome, ...folderFreshness(folder, outcome) };
                    if (scan.folderRefresh.updateConfirmed === true) syncedFolder = folder;
                  }
                }
                await searchFolder(result.folder);
              } else {
                for (const account of getAccessibleAccounts()) {
                  if (searchTimeExpired(scan)) break;
                  await searchFolder(account.incomingServer.rootFolder);
                }
              }

              if (indexedId) results.sort((a, b) => a._folderPriority - b._folderPriority);
              return finishSearchResults(results, offset, effectiveLimit, normalizedSortOrder, countOnly, dedupByMessageId, scan, fullRecipients);
            }
            // END MESSAGE SEARCH

            // BEGIN CONTACT SEARCH
