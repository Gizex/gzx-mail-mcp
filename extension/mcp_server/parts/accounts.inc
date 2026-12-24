            function listAccounts() {
              const accounts = [];
              for (const account of getAccessibleAccounts()) {
                const server = account.incomingServer;
                const identities = [];
                for (const identity of account.identities) {
                  identities.push({
                    id: identity.key,
                    email: identity.email,
                    name: identity.fullName,
                    isDefault: identity === account.defaultIdentity
                  });
                }
                accounts.push({
                  id: account.key,
                  name: server.prettyName,
                  type: server.type,
                  identities
                });
              }
              return accounts;
            }

            /**
             * Get the current account access control list.
             */
            function getAccountAccess() {
              const allowed = getAllowedAccountIds();
              // Only return accessible accounts — restricted accounts are hidden
              const accessibleAccounts = [];
              for (const account of MailServices.accounts.accounts) {
                if (!isAccountAllowed(account.key)) continue;
                const server = account.incomingServer;
                accessibleAccounts.push({
                  id: account.key,
                  name: server.prettyName,
                  type: server.type,
                });
              }
              return {
                mode: allowed.length === 0 ? "all" : "restricted",
                accounts: accessibleAccounts,
              };
            }

            /**
             * Lists all folders (optionally limited to a single account).
             * Depth is 0 for root children, increasing for subfolders.
             */
            function listFolders(accountId, folderPath, format, favoritesOnly) {
              const results = [];
              const outputFormat = format == null ? "objects" : format;
              const folderKeys = ["name", "path", "type", "accountId", "totalMessages", "unreadMessages", "depth", "isFavorite"];

              if (outputFormat !== "objects" && outputFormat !== "table") {
                return { error: `Invalid format: "${outputFormat}". Must be one of: objects, table` };
              }

              function formatFolderResults() {
                // Favorites are filtered after the walk so that a favorited
                // subfolder is still reached through its non-favorited parents.
                const selected = favoritesOnly ? results.filter(folder => folder.isFavorite) : results;
                return outputFormat === "table" ? toColumnarTable(selected, folderKeys) : selected;
              }

              // nsMsgFolderFlags.Favorite. Note 0x00100000 is ImapPublic, not Favorite.
              function isFavoriteFolder(flags) {
                return Boolean(flags & 0x80000000);
              }

              function folderType(flags) {
                if (flags & 0x00001000) return "inbox";
                if (flags & 0x00000200) return "sent";
                if (flags & 0x00000400) return "drafts";
                if (flags & 0x00000100) return "trash";
                if (flags & 0x00400000) return "templates";
                if (flags & OUTBOX_FOLDER_FLAG) return "queue";
                if (flags & 0x40000000) return "junk";
                if (flags & 0x00004000) return "archive";
                return "folder";
              }

              function walkFolder(folder, accountKey, depth) {
                try {
                  // Skip virtual/search folders to avoid duplicates
                  if (isVirtualFolder(folder)) return;

                  const prettyName = folder.prettyName;
                  results.push({
                    name: prettyName || folder.name || "(unnamed)",
                    path: folder.URI,
                    type: folderType(folder.flags),
                    accountId: accountKey,
                    totalMessages: folder.getTotalMessages(false),
                    unreadMessages: folder.getNumUnread(false),
                    offline: Services.io.offline,
                    depth,
                    isFavorite: isFavoriteFolder(folder.flags)
                  });
                } catch (e) {
                  console.warn("gzx-mail-mcp: listFolders skipped inaccessible folder", folder?.URI || folder?.name, e);
                }

                try {
                  if (folder.hasSubFolders) {
                    for (const subfolder of folder.subFolders) {
                      walkFolder(subfolder, accountKey, depth + 1);
                    }
                  }
                } catch (e) {
                  console.warn("gzx-mail-mcp: listFolders subfolder traversal failed for folder", folder?.URI || folder?.name, e);
                }
              }

              // folderPath filter: list that folder and its subtree
              if (folderPath) {
                const result = getAccessibleFolder(folderPath);
                if (result.error) return result;
                const folder = result.folder;
                const accountKey = folder.server
                  ? (MailServices.accounts.findAccountForServer(folder.server)?.key || "unknown")
                  : "unknown";
                walkFolder(folder, accountKey, 0);
                return formatFolderResults();
              }

              if (accountId) {
                if (!isAccountAllowed(accountId)) {
                  return { error: `Account not accessible: "${accountId}". Call listAccounts to see which account IDs are available.` };
                }
                let target = null;
                for (const account of MailServices.accounts.accounts) {
                  if (account.key === accountId) {
                    target = account;
                    break;
                  }
                }
                if (!target) {
                  return { error: `Account not found: "${accountId}". Account IDs come from listAccounts (internal keys like "account1"), not email addresses. Omit accountId to list folders across all accounts.` };
                }
                try {
                  const root = target.incomingServer.rootFolder;
                  if (root && root.hasSubFolders) {
                    for (const subfolder of root.subFolders) {
                      walkFolder(subfolder, target.key, 0);
                    }
                  }
                } catch (e) {
                  console.warn("gzx-mail-mcp: listFolders failed to enumerate account root", target.key || accountId, e);
                }
                return formatFolderResults();
              }

              for (const account of getAccessibleAccounts()) {
                try {
                  const root = account.incomingServer.rootFolder;
                  if (!root) continue;
                  if (root.hasSubFolders) {
                    for (const subfolder of root.subFolders) {
                      walkFolder(subfolder, account.key, 0);
                    }
                  }
                } catch (e) {
                  console.warn("gzx-mail-mcp: listFolders failed to enumerate account", account?.key, e);
                }
              }

              return formatFolderResults();
            }

            /**
             * Searches the given accounts for an identity matching emailOrId
             * (by key or case-insensitive email).
             * Returns the identity object, or null if not found.
             */
            function findIdentityIn(accounts, emailOrId) {
              if (!emailOrId) return null;
              const lowerInput = emailOrId.toLowerCase();
              for (const account of accounts) {
                for (const identity of account.identities) {
                  if (identity.key === emailOrId || (identity.email || "").toLowerCase() === lowerInput) {
                    return identity;
                  }
                }
              }
              return null;
            }

            /**
             * Finds an identity by email address or identity ID
             * among accessible accounts only.  Returns null if not found.
             */
            function findIdentity(emailOrId) {
              return findIdentityIn(getAccessibleAccounts(), emailOrId);
            }

            /** Creates an nsIFile instance for the given path. */
            function createLocalFile(path) {
              const file = Cc["@mozilla.org/file/local;1"].createInstance(Ci.nsIFile);
              file.initWithPath(path);
              return file;
            }

            /** Returns user-visible tag keywords from a message header, filtering out internal IMAP flags. */
            function getUserTags(msgHdr) {
              return (msgHdr.getStringProperty("keywords") || "").split(/\s+/).filter(k => k && !INTERNAL_KEYWORDS.has(k.toLowerCase()));
            }

            /**
             * Returns the direct parent Message-ID, without angle brackets (the
             * form of msgHdr.messageId), or "". Thunderbird keeps no separate
             * In-Reply-To property: its mailbox parser stores the References header,
             * or the In-Reply-To value when References is absent, in "references".
             * The last entry is the direct parent in both cases.
             */
            function getParentMessageId(references) {
              const ids = references.match(/<[^<>\s]+>/g) || references.split(/\s+/).filter(Boolean);
              return (ids[ids.length - 1] || "").replace(/^<|>$/g, "");
            }

            /**
             * Direct parent Message-ID for a header: Thunderbird's own parsed
             * references (numReferences / getStringReference, bracket-free) when
             * available, otherwise the last entry of the raw references string.
             */
            function getHeaderParentId(msgHdr, references) {
              try {
                const count = msgHdr.numReferences;
                // Zero is authoritative: Thunderbird drops self-references.
                if (count === 0) return "";
                if (typeof count === "number" && count > 0 && typeof msgHdr.getStringReference === "function") {
                  return String(msgHdr.getStringReference(count - 1) || "").trim().replace(/^<|>$/g, "");
                }
              } catch {
                // Fall back to parsing the stored string.
              }
              return getParentMessageId(references);
            }

            /**
             * Single shared header-shape extractor used by getMessageHeaders and
             * batchGetMessageHeaders so the two tools return field-identical
             * objects. Field names and types match the other read tools
             * (searchMessages, getRecentMessages). Reads nsIMsgDBHdr fields and,
             * for withheld subjects, bounded stored outer headers -- no body/MIME parse.
             *
             * Field notes:
             *   - id is the RFC Message-ID (msgHdr.messageId), exposed under `id`.
             *   - threadId is msgHdr.threadId (numeric, folder-local), as elsewhere.
             *   - subject/author/recipients prefer the RFC2047-decoded mime2Decoded*
             *     variants, then raw, then "". ccList has no decoded accessor on
             *     nsIMsgDBHdr, so it is decoded here.
             *   - date is microseconds-since-epoch / 1000 -> ms -> ISO-8601, or null.
             *   - read/flagged are the booleans used by every other read tool.
             *   - tags excludes internal IMAP/system keywords; always an array.
             *   - references is the raw stored string; inReplyTo is the last parsed
             *     reference (raw fallback only when parsed references are unavailable).
             *   - size is msgHdr.messageSize only when it is a number, else null.
             *   - subjects of recorded-encrypted messages are withheld exactly as
             *     searchMessages does unless encrypted message access is enabled.
             */
            function msgHdrToHeaderObject(msgHdr, allowEncrypted = isPrivacyOptInEnabled(PREF_ALLOW_ENCRYPTED_MESSAGES)) {
              const references = msgHdr.getStringProperty("references") || "";
              const header = {
                id: msgHdr.messageId,
                threadId: msgHdr.threadId,
                subject: msgHdr.mime2DecodedSubject || msgHdr.subject || "",
                author: msgHdr.mime2DecodedAuthor || msgHdr.author || "",
                recipients: msgHdr.mime2DecodedRecipients || msgHdr.recipients || "",
                ccList: decodeMimeHeaderValue(msgHdr.ccList),
                date: msgHdr.date ? new Date(msgHdr.date / 1000).toISOString() : null,
                read: msgHdr.isRead,
                flagged: msgHdr.isFlagged,
                tags: getUserTags(msgHdr),
                references,
                inReplyTo: getHeaderParentId(msgHdr, references),
                size: typeof msgHdr.messageSize === "number" ? msgHdr.messageSize : null,
              };
              if (!allowEncrypted && hasRecordedEncryption(msgHdr)) {
                withholdProtectedSubject(header, msgHdr);
              }
              return header;
            }

            /**
             * Inspect paths, inline shape, count and aggregate bytes without
             * decoding, writing, or creating native attachments. The execution
             * wrapper below materializes only a completely accepted inspection.
             */
            // BEGIN MIME CONTENT TYPE HELPER
