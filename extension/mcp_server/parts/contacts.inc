            function searchContacts(query, maxResults) {
              const results = [];
              const lowerQuery = (query || "").toLowerCase();
              const hasQuery = !!lowerQuery;
              let queryTokens = [];
              // Tokenize so CardDAV "Lastname, Firstname" names match natural-order searches.
              if (hasQuery) {
                queryTokens = lowerQuery.split(/[,\s]+/).filter(Boolean);
              }
              const failedQuery = hasQuery && queryTokens.length === 0;
              if (failedQuery) return results;
              const requestedLimit = Number(maxResults);
              const limit = Number.isFinite(requestedLimit) && requestedLimit > 0
                ? Math.min(Math.floor(requestedLimit), MAX_SEARCH_RESULTS_CAP)
                : DEFAULT_MAX_RESULTS;
              let truncated = false;

              for (const book of MailServices.ab.directories) {
                for (const card of book.childCards) {
                  if (card.isMailList) continue;

                  if (hasQuery) {
                    // Access the property bag before any lazy vCard getter.
                    const fields = CONTACT_SEARCH_PROPERTIES.map(name =>
                      getContactCardProperty(card, name).toLowerCase()
                    );
                    const unmatched = queryTokens.filter(token =>
                      !fields.some(field => field.includes(token))
                    );
                    if (unmatched.length) {
                      // Like Thunderbird's address lookup, avoid parsing cards
                      // whose raw vCard cannot contain the remaining tokens.
                      const raw = getContactCardProperty(card, CONTACT_VCARD_PROPERTY)
                        .replace(/\r?\n[ \t]/g, "").toLowerCase();
                      // Quoted/escaped EMAIL lines can have additional Google
                      // decoding after ICAL parsing. Admit them conservatively
                      // instead of trying to duplicate Thunderbird's decoder.
                      if (!unmatched.every(token => raw.includes(token)) &&
                          !CONTACT_ESCAPED_EMAIL_LINE.test(raw)) continue;
                      const emails = getContactEmailAddresses(card)
                        .map(address => address.toLowerCase());
                      if (!unmatched.every(token => emails.some(address => address.includes(token)))) continue;
                    }
                  }
                  results.push(formatContact(card, book));

                  if (results.length >= limit) { truncated = true; break; }
                }
                if (truncated) break;
              }

              if (truncated) {
                return { contacts: results, hasMore: true, message: `Results limited to ${limit}. Refine your query to see more.` };
              }
              return results;
            }

            // END CONTACT SEARCH

            // BEGIN CONTACT TOOL HANDLERS
            /**
             * Find a contact card by UID across all address books.
             * Returns { card, book } or { error }.
             */
            function findContactByUID(contactId) {
              for (const book of MailServices.ab.directories) {
                for (const card of book.childCards) {
                  if (card.isMailList) continue;
                  if (card.UID === contactId) {
                    return { card, book };
                  }
                }
              }
              return { error: `Contact not found: ${contactId}` };
            }

            function getContact(contactId) {
              try {
                if (typeof contactId !== "string" || !contactId) {
                  return { error: "contactId must be a non-empty string" };
                }
                const found = findContactByUID(contactId);
                if (found.error) return found;
                return formatContact(found.card, found.book);
              } catch (e) {
                return { error: e.toString() };
              }
            }

            function createContact(
              email,
              emails,
              displayName,
              firstName,
              lastName,
              phones,
              addresses,
              organization,
              title,
              note,
              birthday,
              addressBookId
            ) {
              try {
                const contactWriteBlocked = getContactWriteBlockedResult("createContact");
                if (contactWriteBlocked) return contactWriteBlocked;
                const fields = {
                  email,
                  emails,
                  displayName,
                  firstName,
                  lastName,
                  phones,
                  addresses,
                  organization,
                  title,
                  note,
                  birthday,
                };
                const validationError = validateContactFields(fields, true);
                if (validationError) return { error: validationError };

                // Find the target address book
                let targetBook = null;
                if (addressBookId) {
                  for (const book of MailServices.ab.directories) {
                    if (book.dirPrefId === addressBookId || book.UID === addressBookId || book.URI === addressBookId) {
                      targetBook = book;
                      break;
                    }
                  }
                  if (!targetBook) {
                    return { error: `Address book not found: ${addressBookId}` };
                  }
                } else {
                  // Use the first writable address book
                  for (const book of MailServices.ab.directories) {
                    if (!book.readOnly) {
                      targetBook = book;
                      break;
                    }
                  }
                  if (!targetBook) {
                    return { error: "No writable address book found" };
                  }
                }

                const usesVCard = targetBook.dirType === Ci.nsIAbManager.JS_DIRECTORY_TYPE ||
                  targetBook.dirType === Ci.nsIAbManager.CARDDAV_DIRECTORY_TYPE;
                const card = usesVCard
                  ? new AddrBookCard()
                  : Cc["@mozilla.org/addressbook/cardproperty;1"].createInstance(Ci.nsIAbCard);
                const applyError = applyContactFields(card, fields, VCardPropertyEntry);
                if (applyError) return applyError;
                if (shouldSynthesizePhoneDisplayName(fields) && !card.displayName) {
                  card.displayName = phones[0].number.trim();
                }

                const newCard = targetBook.addCard(card);
                return {
                  success: true,
                  id: newCard.UID,
                  email: newCard.primaryEmail,
                  displayName: newCard.displayName,
                  addressBook: targetBook.dirName,
                };
              } catch (e) {
                return { error: e.toString() };
              }
            }

            function updateContact(
              contactId,
              email,
              emails,
              displayName,
              firstName,
              lastName,
              phones,
              addresses,
              organization,
              title,
              note,
              birthday
            ) {
              try {
                const contactWriteBlocked = getContactWriteBlockedResult("updateContact");
                if (contactWriteBlocked) return contactWriteBlocked;
                if (typeof contactId !== "string" || !contactId) {
                  return { error: "contactId must be a non-empty string" };
                }
                const fields = {
                  email,
                  emails,
                  displayName,
                  firstName,
                  lastName,
                  phones,
                  addresses,
                  organization,
                  title,
                  note,
                  birthday,
                };
                const validationError = validateContactFields(fields);
                if (validationError) return { error: validationError };

                const found = findContactByUID(contactId);
                if (found.error) return found;
                const { card, book } = found;

                const applyError = applyContactFields(card, fields, VCardPropertyEntry);
                if (applyError) return applyError;

                book.modifyCard(card);
                return {
                  success: true,
                  id: card.UID,
                  email: card.primaryEmail,
                  displayName: card.displayName,
                  firstName: card.firstName,
                  lastName: card.lastName,
                };
              } catch (e) {
                return { error: e.toString() };
              }
            }

            function deleteContact(contactId) {
              try {
                const contactWriteBlocked = getContactWriteBlockedResult("deleteContact");
                if (contactWriteBlocked) return contactWriteBlocked;
                if (typeof contactId !== "string" || !contactId) {
                  return { error: "contactId must be a non-empty string" };
                }

                const found = findContactByUID(contactId);
                if (found.error) return found;
                const { card, book } = found;

                book.deleteCards([card]);
                return {
                  success: true,
                  message: `Contact "${card.displayName || card.primaryEmail}" deleted`,
                };
              } catch (e) {
                return { error: e.toString() };
              }
            }

            // END CONTACT TOOL HANDLERS

            // BEGIN CALENDAR TOOLS
            const ATTENDEE_REVIEW_ERROR = 'The "Block skipReview" setting in GZX Mail Options makes events with attendees other than the calendar user read-only through MCP and blocks adding attendees. Updates and deletions can send invitations or cancellations without review. Disable that setting to allow these writes.';
            const EVENT_INVITATION_SAVE_ERROR = "Thunderbird's calendar transaction manager is unavailable. Use Thunderbird's native event editor to save events with attendees.";
            const MAX_EVENT_ATTENDEES = 100;
            const MAX_EVENT_OCCURRENCES = 501;
            const MAX_EVENT_EXPANSION = 5000;
