            function getFilterListForAccount(accountId) {
              if (!isAccountAllowed(accountId)) {
                return { error: `Account not accessible: ${accountId}` };
              }
              const account = MailServices.accounts.getAccount(accountId);
              if (!account) return { error: `Account not found: ${accountId}` };
              const server = account.incomingServer;
              if (!server) return { error: "Account has no server" };
              if (server.canHaveFilters === false) return { error: "Account does not support filters" };
              const filterList = server.getFilterList(null);
              if (!filterList) return { error: "Could not access filter list" };
              return { account, server, filterList };
            }

            function serializeFilter(filter, index) {
              const terms = [];
              let matchAll;
              try {
                for (const term of filter.searchTerms) {
                  terms.push(serializeSearchTerm(term));
                }
                // Only a lone ALL is the native unconditional rule. Empty
                // filters match nothing; compound rules retain their terms.
                matchAll = terms.length === 1 && terms[0].matchAll === true;
              } catch {
                // A partially read ALL must not make the whole rule unconditional.
                matchAll = false;
              }

              const actions = [];
              for (let a = 0; a < filter.actionCount; a++) {
                try {
                  actions.push(serializeRuleAction(filter.getActionAt(a)));
                } catch {
                  // Skip unreadable actions
                }
              }

              return {
                index,
                name: filter.filterName,
                enabled: filter.enabled,
                type: filter.filterType,
                temporary: filter.temporary,
                ...(matchAll ? { matchAll: true } : {}),
                terms: matchAll ? [] : terms,
                actions,
              };
            }

            // ── Filter tool handlers ──

            function listFilters(accountId) {
              try {
                const results = [];
                let accounts;
                if (accountId) {
                  if (!isAccountAllowed(accountId)) {
                    return { error: `Account not accessible: ${accountId}` };
                  }
                  const account = MailServices.accounts.getAccount(accountId);
                  if (!account) return { error: `Account not found: ${accountId}` };
                  accounts = [account];
                } else {
                  accounts = Array.from(getAccessibleAccounts());
                }

                for (const account of accounts) {
                  if (!account) continue;
                  try {
                    const server = account.incomingServer;
                    if (!server || server.canHaveFilters === false) continue;

                    const filterList = server.getFilterList(null);
                    if (!filterList) continue;

                    const filters = [];
                    for (let i = 0; i < filterList.filterCount; i++) {
                      try {
                        filters.push(serializeFilter(filterList.getFilterAt(i), i));
                      } catch {
                        // Skip unreadable filters
                      }
                    }

                    results.push({
                      accountId: account.key,
                      accountName: server.prettyName,
                      filterCount: filterList.filterCount,
                      loggingEnabled: filterList.loggingEnabled,
                      filters,
                    });
                  } catch {
                    // Skip inaccessible accounts
                  }
                }

                return results;
              } catch (e) {
                return { error: e.toString() };
              }
            }

            function createFilter(accountId, name, enabled, type, conditions, actions, insertAtIndex) {
              try {
                // Coerce arrays from MCP client string serialization
                if (typeof conditions === "string") {
                  try { conditions = JSON.parse(conditions); } catch { /* leave as-is */ }
                }
                if (typeof actions === "string") {
                  try { actions = JSON.parse(actions); } catch { /* leave as-is */ }
                }
                if (typeof enabled === "string") enabled = enabled === "true";
                if (type !== undefined) type = parseFilterType(type);
                if (insertAtIndex !== undefined) insertAtIndex = parseStrictInteger(insertAtIndex, "insertAtIndex", "a non-negative integer", { min: 0 });

                if (!Array.isArray(conditions) || conditions.length === 0) {
                  return { error: "conditions must be a non-empty array" };
                }
                if (!Array.isArray(actions) || actions.length === 0) {
                  return { error: "actions must be a non-empty array" };
                }
                validateFilterText(name, "Filter name");

                const fl = getFilterListForAccount(accountId);
                if (fl.error) return fl;
                const { filterList } = fl;

                const filter = filterList.createFilter(name);
                filter.enabled = enabled !== false;
                filter.filterType = type ?? (Ci.nsMsgFilterType.InboxRule | Ci.nsMsgFilterType.Manual);

                buildTerms(filter, conditions);
                buildActions(filter, actions, { checkTargetFolder: getAccessibleFolder });
                validateFilterForWrite(filter, { addressBooksRestricted: isAddressBookAccessRestricted() });

                const idx = (insertAtIndex != null && insertAtIndex >= 0)
                  ? Math.min(insertAtIndex, filterList.filterCount)
                  : filterList.filterCount;
                filterList.insertFilterAt(idx, filter);
                try {
                  filterList.saveToDefaultFile();
                } catch (e) {
                  filterList.removeFilterAt(idx);
                  throw e;
                }

                return {
                  success: true,
                  name: filter.filterName,
                  index: idx,
                  filterCount: filterList.filterCount,
                };
              } catch (e) {
                return { error: e.toString() };
              }
            }

            function updateFilter(accountId, filterIndex, name, enabled, type, conditions, actions) {
              try {
                // Coerce from MCP client
                filterIndex = parseStrictInteger(filterIndex, "filterIndex", "an integer");
                if (typeof enabled === "string") enabled = enabled === "true";
                if (type !== undefined) type = parseFilterType(type);
                if (typeof conditions === "string") {
                  try { conditions = JSON.parse(conditions); } catch {
                    return { error: "conditions must be a valid JSON array" };
                  }
                }
                if (typeof actions === "string") {
                  try { actions = JSON.parse(actions); } catch {
                    return { error: "actions must be a valid JSON array" };
                  }
                }
                if (conditions !== undefined && (!Array.isArray(conditions) || !conditions.length)) {
                  return { error: "conditions must be a non-empty array" };
                }
                if (actions !== undefined && (!Array.isArray(actions) || !actions.length)) {
                  return { error: "actions must be a non-empty array" };
                }
                validateFilterText(name, "Filter name");

                const fl = getFilterListForAccount(accountId);
                if (fl.error) return fl;
                const { filterList } = fl;

                if (filterIndex < 0 || filterIndex >= filterList.filterCount) {
                  return { error: `Invalid filter index: ${filterIndex}` };
                }

                const filter = filterList.getFilterAt(filterIndex);
                const changes = [];
                if (filter.unparseable) {
                  return { error: "Cannot update an unparseable filter; repair it in Thunderbird or delete it" };
                }

                // Validate a detached replacement even for metadata-only updates.
                const candidate = filterList.createFilter(name !== undefined ? name : filter.filterName);
                candidate.enabled = enabled !== undefined ? enabled : filter.enabled;
                candidate.filterType = type !== undefined ? type : filter.filterType;
                candidate.filterDesc = filter.filterDesc;
                candidate.temporary = filter.temporary;
                if (name !== undefined) changes.push("name");
                if (enabled !== undefined) changes.push("enabled");
                if (type !== undefined) changes.push("type");

                if (conditions !== undefined) {
                  buildTerms(candidate, conditions);
                  changes.push("conditions");
                } else if (copySearchTerms(filter, candidate) === 0) {
                  return { error: "Cannot update: failed to read existing filter conditions" };
                }
                if (actions !== undefined) {
                  buildActions(candidate, actions, { checkTargetFolder: getAccessibleFolder });
                  changes.push("actions");
                } else {
                  copyActions(filter, candidate);
                }
                const onlyDisable = enabled === false && name === undefined && type === undefined
                  && conditions === undefined && actions === undefined;
                validateFilterForWrite(candidate, {
                  onlyDisable,
                  checkTargetFolder: getAccessibleFolder,
                  addressBooksRestricted: isAddressBookAccessRestricted(),
                });

                filterList.setFilterAt(filterIndex, candidate);
                try {
                  filterList.saveToDefaultFile();
                } catch (e) {
                  filterList.setFilterAt(filterIndex, filter);
                  throw e;
                }

                return {
                  success: true,
                  changes,
                  filter: serializeFilter(filterList.getFilterAt(filterIndex), filterIndex),
                };
              } catch (e) {
                return { error: e.toString() };
              }
            }

            function deleteFilter(accountId, filterIndex) {
              try {
                if (typeof filterIndex === "string") filterIndex = parseInt(filterIndex);
                if (!Number.isInteger(filterIndex)) return { error: "filterIndex must be an integer" };

                const fl = getFilterListForAccount(accountId);
                if (fl.error) return fl;
                const { filterList } = fl;

                if (filterIndex < 0 || filterIndex >= filterList.filterCount) {
                  return { error: `Invalid filter index: ${filterIndex}` };
                }

                const filter = filterList.getFilterAt(filterIndex);
                const filterName = filter.filterName;
                filterList.removeFilterAt(filterIndex);
                try {
                  filterList.saveToDefaultFile();
                } catch (e) {
                  filterList.insertFilterAt(filterIndex, filter);
                  throw e;
                }

                return { success: true, deleted: filterName, remainingCount: filterList.filterCount };
              } catch (e) {
                return { error: e.toString() };
              }
            }

            function reorderFilters(accountId, fromIndex, toIndex) {
              try {
                if (typeof fromIndex === "string") fromIndex = parseInt(fromIndex);
                if (typeof toIndex === "string") toIndex = parseInt(toIndex);
                if (!Number.isInteger(fromIndex)) return { error: "fromIndex must be an integer" };
                if (!Number.isInteger(toIndex)) return { error: "toIndex must be an integer" };

                const fl = getFilterListForAccount(accountId);
                if (fl.error) return fl;
                const { filterList } = fl;

                if (fromIndex < 0 || fromIndex >= filterList.filterCount) {
                  return { error: `Invalid source index: ${fromIndex}` };
                }
                if (toIndex < 0 || toIndex >= filterList.filterCount) {
                  return { error: `Invalid target index: ${toIndex}` };
                }

                // moveFilterAt is unreliable — use remove + insert instead
                // toIndex is the final position, including moves toward the end.
                const filter = filterList.getFilterAt(fromIndex);
                filterList.removeFilterAt(fromIndex);
                let inserted = false;
                try {
                  filterList.insertFilterAt(toIndex, filter);
                  inserted = true;
                  filterList.saveToDefaultFile();
                } catch (e) {
                  if (inserted) filterList.removeFilterAt(toIndex);
                  filterList.insertFilterAt(fromIndex, filter);
                  throw e;
                }

                return { success: true, name: filter.filterName, fromIndex, toIndex };
              } catch (e) {
                return { error: e.toString() };
              }
            }

            function applyFilters(accountId, folderPath) {
              try {
                const fl = getFilterListForAccount(accountId);
                if (fl.error) return fl;
                const { filterList } = fl;

                const afResult = getAccessibleFolder(folderPath);
                if (afResult.error) return afResult;
                const folder = afResult.folder;

                // Try MailServices.filters first, fall back to XPCOM contract ID
                let filterService;
                try {
                  filterService = MailServices.filters;
                } catch {}
                if (!filterService) {
                  try {
                    filterService = Cc["@mozilla.org/messenger/filter-service;1"]
                      .getService(Ci.nsIMsgFilterService);
                  } catch {}
                }
                if (!filterService) {
                  return { error: "Filter service not available in this Thunderbird version" };
                }
                const manualType = resolveXpcomConstant("nsMsgFilterType", "Manual");
                if (manualType === undefined) return { error: "Manual filters are unavailable in this Thunderbird version" };
                const allowSending = isFilterSendAllowed();
                const addressBooksRestricted = isAddressBookAccessRestricted();
                const temporaryList = filterService.getTempFilterList(folder);
                const submitted = [];
                const skipped = [];
                for (let i = 0; i < filterList.filterCount; i++) {
                  const filter = filterList.getFilterAt(i);
                  let reason;
                  if (!filter.enabled) reason = "disabled";
                  else if (!(filter.filterType & manualType)) reason = "non-manual";
                  else if (filter.unparseable) reason = "unparseable";
                  else reason = getFilterActionRestriction(filter, { allowSending, checkTargetFolder: getAccessibleFolder });
                  if (reason === "custom") {
                    return { error: `Custom filter actions are unsupported (filter: ${filter.filterName})` };
                  }
                  if (!reason) reason = getFilterConditionRestriction(filter, { addressBooksRestricted });
                  if (reason) {
                    skipped.push({ name: filter.filterName, reason });
                    continue;
                  }
                  // The native folder executor runs every supplied rule. Copy
                  // only eligible rules, leaving the persistent list untouched.
                  const candidate = temporaryList.createFilter(filter.filterName);
                  candidate.enabled = true;
                  candidate.filterType = filter.filterType;
                  candidate.temporary = true;
                  copySearchTerms(filter, candidate);
                  copyActions(filter, candidate);
                  temporaryList.insertFilterAt(temporaryList.filterCount, candidate);
                  submitted.push(filter.filterName);
                }
                if (submitted.length) {
                  temporaryList.loggingEnabled = filterList.loggingEnabled;
                  if (filterList.loggingEnabled) temporaryList.logStream = filterList.logStream;
                  filterService.applyFiltersToFolders(temporaryList, [folder], null);
                }

                // Submission returns before Thunderbird finishes processing.
                return {
                  success: true,
                  message: submitted.length ? "Filter processing started" : "No eligible filters to run",
                  folder: folderPath,
                  submittedFilters: submitted.length,
                  submitted,
                  skipped,
                  ...(skipped.some((filter) => filter.reason === "sending")
                    ? { note: `Enable ${FILTER_SEND_OPTION} to include Forward/Reply rules.` } : {}),
                };
              } catch (e) {
                return { error: e.toString() };
              }
            }
            // END FILTER TOOL HANDLERS

            /**
             * Validate tool arguments against the tool's inputSchema.
             * Checks required fields, types (string, number, boolean, array, object),
             * and rejects unknown properties.
             * Returns an array of error strings (empty = valid).
             */
            /**
             * Walk a JSON-Schema subtree and report any errors against `value`.
             * Not a full JSON Schema implementation -- intentionally minimal --
             * but covers the keywords actually used by toolSchemas:
             *   - type (string/number/integer/boolean/array/object)
             *   - enum, minLength, and base64 contentEncoding
             *   - properties + required + additionalProperties (on objects)
             *   - items (on arrays), oneOf, and anyOf
             * `path` is the dotted property path used in error messages.
             */
            // BEGIN TOOL SCHEMA VALIDATOR
