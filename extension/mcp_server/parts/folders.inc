            function createFolder(parentFolderPath, name) {
              try {
                if (typeof parentFolderPath !== "string" || !parentFolderPath) {
                  return { error: "parentFolderPath must be a non-empty string" };
                }
                if (typeof name !== "string" || !name) {
                  return { error: "name must be a non-empty string" };
                }

                const parentResult = getAccessibleFolder(parentFolderPath);
                if (parentResult.error) return parentResult;
                const parent = parentResult.folder;
                if (isOutboxFolder(parent)) return { error: OUTBOX_CREATE_PARENT_ERROR };
                if (isVirtualFolder(parent)) return { error: VIRTUAL_PARENT_ERROR };
                if (wouldBecomeOutbox(parent, name)) return { error: OUTBOX_FOLDER_NAME_ERROR };

                parent.createSubfolder(name, null);

                // Try to return the new folder's URI
                let newPath = null;
                try {
                  if (parent.hasSubFolders) {
                    for (const sub of parent.subFolders) {
                      if (sub.prettyName === name || sub.name === name) {
                        newPath = sub.URI;
                        break;
                      }
                    }
                  }
                } catch {
                  // Folder may not be immediately visible (IMAP)
                }

                return {
                  success: true,
                  message: `Folder "${name}" created`,
                  path: newPath
                };
              } catch (e) {
                const msg = e.toString();
                if (msg.includes("NS_MSG_FOLDER_EXISTS")) {
                  return { error: `Folder "${name}" already exists under this parent` };
                }
                return { error: msg };
              }
            }

            // BEGIN VIRTUAL FOLDER (SAVED SEARCH) HELPERS
            const SAVED_SEARCH_ACCESS_ERROR = "Saved searches cannot use hidden or inaccessible folders";
            const SAVED_SEARCH_ROOT_NAMES = new Set([
              ...OUTBOX_FOLDER_NAMES, "inbox", "trash", "drafts", "sent", "templates", "archives",
            ]);
            const SAVED_SEARCH_CHILD_DIRECTORY_SUFFIX = ".sbd";
            const SAVED_SEARCH_SUMMARY_SUFFIX = ".msf";
            const SAVED_SEARCH_DATABASE_SERVICE = "@mozilla.org/msgDatabase/msgDBService;1";
            const SAVED_SEARCH_CREATE_STORAGE_ERROR = "Existing or unexpected folder storage; saved search not configured";
            const SAVED_SEARCH_STORAGE_ERROR = "Cannot delete a saved search with nonempty, unreadable or unexpected storage";
            const SAVED_SEARCH_OWNERSHIP_ERROR = "Cannot verify exclusive saved-search storage";
            const SAVED_SEARCH_DEFINITION_FILE = "virtualFolders.dat";
            const SAVED_SEARCH_DEFINITION_MAX_BYTES = 1024 * 1024;
            const SAVED_SEARCH_MBOX_STORE = "mbox";
            const SAVED_SEARCH_MAILDIR_STORE = "maildir";
            // nsMsgMaildirStore uses cur and tmp; Thunderbird does not use new.
            const SAVED_SEARCH_MAILDIR_DIRECTORIES = new Set(["cur", "tmp"]);

            // Applies to the view, its parent and every scope folder. Do not
            // broaden the global account-access helper's policy for other tools.
            function isVisibleFolder(folder) {
              return !!folder && Number.isInteger(folder.flags) &&
                typeof folder.URI === "string" && folder.URI.length > 0 &&
                folder.server?.hidden === false && isFolderAccessible(folder);
            }

            function getVirtualFolderCandidateURIs(parent, name) {
              const netUtil = Cc["@mozilla.org/network/io-service;1"].getService(Ci.nsINetUtil);
              // nsINetUtil accepts ACString bytes, not a Unicode JS string.
              const bytes = Array.from(new TextEncoder().encode(name), byte => String.fromCharCode(byte)).join("");
              const path = netUtil.escapeString(bytes, Ci.nsINetUtil.ESCAPE_URL_PATH);
              // 128/140 and IMAP use the path form; 153/158's folder lookup also
              // escapes path separators. Check both, including cached aliases.
              const component = netUtil.escapeURL(path,
                Ci.nsINetUtil.ESCAPE_URL_FILE_BASENAME | Ci.nsINetUtil.ESCAPE_URL_FILE_EXTENSION);
              return [...new Set([path, component].map(part => `${parent.URI}/${part}`))];
            }

            function snapshotVirtualFolderStorage(parent) {
              // nsMsgDBFolder::CreateDirectoryForFolder (TB 128/140/153/158):
              // roots store children in filePath, other folders beside it in
              // filePath + .sbd. Do not create that directory here.
              const directory = parent.filePath.clone();
              if (!parent.isServer) directory.leafName += SAVED_SEARCH_CHILD_DIRECTORY_SUFFIX;
              const names = new Set();
              const files = [];
              if (directory.exists()) {
                if (!directory.isDirectory()) throw new Error("Cannot inspect parent folder storage");
                const entries = directory.directoryEntries;
                try {
                  for (const entry of entries) {
                    if (typeof entry.leafName !== "string" || !entry.leafName) {
                      throw new Error("Cannot inspect existing folder storage");
                    }
                    // Cover canonically equivalent filenames on macOS too.
                    names.add(entry.leafName.normalize().toLowerCase());
                    // Keep native identities as well: Windows short names can
                    // address existing storage despite different leaf names.
                    files.push(entry.clone());
                  }
                } finally {
                  entries.close();
                }
              }
              return { directory, names, files };
            }

            function savedSearchStorageKey(path) {
              if (typeof path !== "string" || !path) throw new Error(SAVED_SEARCH_STORAGE_ERROR);
              const key = path.replace(/\\/g, "/").normalize().toLowerCase();
              if (key.split("/").some(part => part === "." || part === "..")) throw new Error(SAVED_SEARCH_STORAGE_ERROR);
              return key.replace(/\/+$/, "");
            }

            function sameSavedSearchStorage(first, second) {
              return first.equals(second) || savedSearchStorageKey(first.path) === savedSearchStorageKey(second.path);
            }

            function containsSavedSearchStorage(container, file) {
              const seen = new Set();
              for (let ancestor = file.parent; ancestor; ancestor = ancestor.parent) {
                const key = savedSearchStorageKey(ancestor.path);
                if (seen.has(key)) throw new Error(SAVED_SEARCH_OWNERSHIP_ERROR);
                seen.add(key);
                if (sameSavedSearchStorage(container, ancestor)) return true;
              }
              return false;
            }

            function savedSearchStoragePaths(folder) {
              const backing = folder.filePath.clone();
              if (folder.isServer === true) return [backing];
              if (folder.isServer !== false) throw new Error(SAVED_SEARCH_STORAGE_ERROR);
              const children = backing.clone();
              children.leafName += SAVED_SEARCH_CHILD_DIRECTORY_SUFFIX;
              return [backing, folder.summaryFile.clone(), children];
            }

            function assertReadableSavedSearchStorage(file, root) {
              // Check every component down to the account's configured storage
              // root. An immediate-parent check misses deeper POSIX symlinks.
              const seen = new Set();
              let leaf = true;
              for (let component = file.clone(); component; component = component.parent) {
                const key = savedSearchStorageKey(component.path);
                if (seen.has(key) || component.isReadable() !== true || component.isSymlink() !== false ||
                    (!leaf && component.isDirectory() !== true)) throw new Error(SAVED_SEARCH_STORAGE_ERROR);
                seen.add(key);
                // Windows isSymlink misses junctions; isReadable forces native
                // resolution before reading target, as in attachment validation.
                if (Services.appinfo?.OS === "WINNT" &&
                    savedSearchStorageKey(component.target) !== key) throw new Error(SAVED_SEARCH_STORAGE_ERROR);
                // Case-folding is conservative for collision refusals, but
                // cannot prove positive identity on a case-sensitive volume.
                if (root && component.equals(root)) return;
                leaf = false;
              }
              if (root) throw new Error(SAVED_SEARCH_STORAGE_ERROR);
            }

            function assertExclusiveSavedSearchStorage(folder) {
              try {
                const paths = savedSearchStoragePaths(folder);
                if (paths.some((path, index) => paths.slice(index + 1).some(other => sameSavedSearchStorage(path, other)))) {
                  throw new Error(SAVED_SEARCH_OWNERSHIP_ERROR);
                }
                const root = folder.server.localPath.clone();
                if (!root.equals(folder.server.rootFolder.filePath) || root.isDirectory() !== true) throw new Error(SAVED_SEARCH_OWNERSHIP_ERROR);
                const directory = folder.parent.filePath.clone();
                if (!folder.parent.isServer) directory.leafName += SAVED_SEARCH_CHILD_DIRECTORY_SUFFIX;
                if (paths.some(file => !file.parent.equals(directory)) ||
                    paths[1].leafName !== paths[0].leafName + SAVED_SEARCH_SUMMARY_SUFFIX) throw new Error(SAVED_SEARCH_OWNERSHIP_ERROR);
                assertReadableSavedSearchStorage(directory, root);

                // Public accounts/allServers/allFolders omit hidden servers.
                // Include registered preference keys without applying access
                // filters; never return another folder's name/path in a refusal.
                const manager = MailServices.accounts;
                const servers = new Set(manager.allServers);
                for (const account of manager.accounts) servers.add(account.incomingServer);
                for (const key of Services.prefs.getCharPref("mail.accountmanager.accounts", "").split(",").filter(Boolean)) {
                  servers.add(manager.getAccount(key.trim()).incomingServer);
                }
                const serverKeys = new Set();
                for (const pref of Services.prefs.getChildList("mail.server.")) {
                  const match = /^mail\.server\.([^.]+)\./.exec(pref);
                  if (!match) throw new Error(SAVED_SEARCH_OWNERSHIP_ERROR);
                  if (match[1] !== "default") serverKeys.add(match[1]);
                }
                for (const key of serverKeys) servers.add(manager.getIncomingServer(key));
                const pending = [...manager.allFolders];
                for (const server of servers) pending.push(server.rootFolder);
                const visited = new Set();
                while (pending.length) {
                  const other = pending.pop();
                  if (visited.has(other)) continue;
                  visited.add(other);
                  pending.push(...other.subFolders);
                  if (other === folder) continue;
                  const otherPaths = savedSearchStoragePaths(other);
                  // POSIX equals does not resolve symlinks. A different account
                  // can alias this storage through any of its ancestors too.
                  for (const path of otherPaths) {
                    visitSavedSearchStorageDirectory(path.parent, entry => {
                      if (sameSavedSearchStorage(path, entry)) assertReadableSavedSearchStorage(entry);
                    });
                  }
                  const ownsNestedStorage = other.isServer
                    ? other.server !== folder.server
                    : other.msgStore.storeType === SAVED_SEARCH_MAILDIR_STORE;
                  if (paths.some(path => otherPaths.some(otherPath => sameSavedSearchStorage(path, otherPath) || containsSavedSearchStorage(path, otherPath))) ||
                      (ownsNestedStorage && paths.some(path => containsSavedSearchStorage(otherPaths[0], path)))) throw new Error(SAVED_SEARCH_OWNERSHIP_ERROR);
                }
                if (!visited.has(folder)) throw new Error(SAVED_SEARCH_OWNERSHIP_ERROR);
                return root;
              } catch {
                throw new Error(SAVED_SEARCH_OWNERSHIP_ERROR);
              }
            }

            function visitSavedSearchStorageDirectory(directory, visit, root) {
              assertReadableSavedSearchStorage(directory, root);
              if (directory.isDirectory() !== true) throw new Error(SAVED_SEARCH_STORAGE_ERROR);
              const entries = directory.directoryEntries;
              try {
                for (const entry of entries) visit(entry);
              } finally {
                entries.close();
              }
            }

            function inspectSavedSearchStorage(folder, root) {
              const storeType = folder.msgStore.storeType;
              if (storeType !== SAVED_SEARCH_MBOX_STORE && storeType !== SAVED_SEARCH_MAILDIR_STORE) {
                throw new Error(SAVED_SEARCH_STORAGE_ERROR);
              }
              const paths = savedSearchStoragePaths(folder);
              const [file] = paths;
              if (!file || typeof file.leafName !== "string" || !file.leafName) {
                throw new Error(SAVED_SEARCH_STORAGE_ERROR);
              }
              const found = paths.map(() => null);
              const items = [];
              // exists() can report false on access errors. Establish absence
              // through a successful parent-directory scan, not a false exists.
              visitSavedSearchStorageDirectory(file.parent, entry => {
                for (let i = 0; i < paths.length; i++) {
                  if (paths[i].equals(entry) || paths[i].leafName.normalize().toLowerCase() ===
                      entry.leafName.normalize().toLowerCase()) {
                    // Normalization detects ambiguity; only native equality can
                    // authorize deleting an actual directory entry.
                    if (found[i] || !paths[i].equals(entry)) throw new Error(SAVED_SEARCH_STORAGE_ERROR);
                    found[i] = entry.clone();
                  }
                }
              }, root);
              const refuseEntry = () => { throw new Error(SAVED_SEARCH_STORAGE_ERROR); };
              const [backing, summary, children] = found;
              if (backing) {
                assertReadableSavedSearchStorage(backing, root);
                if (storeType === SAVED_SEARCH_MBOX_STORE) {
                  if (backing.isFile() === true) {
                    // remove(false) still unlinks a file that gained mail after
                    // inspection. Refuse even zero-byte regular backing files.
                    throw new Error("Cannot safely delete a saved search with a regular backing file");
                  } else {
                    // nsMsgBrkMBoxStore::DiscoverSubFolders (TB 128/140/153/158)
                    // creates an empty backing directory beside a saved search's
                    // .msf. Accept that native placeholder only with no entries,
                    // including no empty subdirectories.
                    visitSavedSearchStorageDirectory(backing, refuseEntry, root);
                  }
                } else {
                  visitSavedSearchStorageDirectory(backing, entry => {
                    if (!SAVED_SEARCH_MAILDIR_DIRECTORIES.has(entry.leafName)) {
                      throw new Error(SAVED_SEARCH_STORAGE_ERROR);
                    }
                    visitSavedSearchStorageDirectory(entry, refuseEntry, root);
                    items.push({ file: entry.clone(), directory: true });
                  }, root);
                }
                items.push({ file: backing, directory: true });
              }
              if (children) {
                visitSavedSearchStorageDirectory(children, refuseEntry, root);
                items.push({ file: children, directory: true });
              }
              if (summary) {
                assertReadableSavedSearchStorage(summary, root);
                if (summary.isFile() !== true) throw new Error(SAVED_SEARCH_STORAGE_ERROR);
                items.push({ file: summary, directory: false });
              }
              return { paths, items };
            }

            function remainingSavedSearchStorage(paths, root) {
              const remaining = new Set();
              visitSavedSearchStorageDirectory(paths[0].parent, entry => {
                if (paths.some(path => sameSavedSearchStorage(path, entry))) remaining.add(entry.path);
              }, root);
              return [...remaining];
            }

            function verifySavedSearchPersistence(uri) {
              // loadVirtualFolders can turn a real folder into a view from a
              // stale URI, so never call it here. SaveVirtualFolders silently
              // does nothing before loading: verify the saved file instead.
              const profile = Services.dirsvc.get("ProfD", Ci.nsIFile).clone();
              let definition;
              visitSavedSearchStorageDirectory(profile, entry => {
                if (entry.leafName.normalize().toLowerCase() === SAVED_SEARCH_DEFINITION_FILE.toLowerCase()) {
                  if (definition || entry.leafName !== SAVED_SEARCH_DEFINITION_FILE) throw new Error(SAVED_SEARCH_STORAGE_ERROR);
                  definition = entry.clone();
                }
              });
              if (!definition) return true;
              assertReadableSavedSearchStorage(definition, profile);
              if (definition.isFile() !== true || !Number.isSafeInteger(definition.fileSize) ||
                  definition.fileSize < 0 || definition.fileSize > SAVED_SEARCH_DEFINITION_MAX_BYTES) {
                throw new Error(SAVED_SEARCH_STORAGE_ERROR);
              }
              const stream = Cc["@mozilla.org/network/file-input-stream;1"].createInstance(Ci.nsIFileInputStream);
              let text;
              try {
                stream.init(definition, 0x01, 0, 0);
                const raw = readMessageStreamFully(stream, SAVED_SEARCH_DEFINITION_MAX_BYTES);
                text = new TextDecoder("utf-8", { fatal: true }).decode(Uint8Array.from(raw, byte => byte.charCodeAt(0)));
              } finally {
                stream.close();
              }
              const lines = text.split(/\r?\n/);
              if (lines[0] !== "version=1") throw new Error(SAVED_SEARCH_STORAGE_ERROR);
              const key = decodeURIComponent(uri).normalize().toLowerCase();
              return !lines.some(line => line.startsWith("uri=") &&
                decodeURIComponent(line.slice(4)).normalize().toLowerCase() === key);
            }

            function getVirtualFolderHelper() {
              return ChromeUtils.importESModule(
                "resource:///modules/VirtualFolderWrapper.sys.mjs"
              ).VirtualFolderHelper;
            }

            // Build nsIMsgSearchTerm objects outside of a filter. A saved search has
            // no nsIMsgFilter to mint terms from, so a throwaway search session
            // stands in: it exposes the same createTerm/appendTerm pair, which lets
            // buildTerms apply its allow-lists, header handling and typed search
            // values unchanged.
            function buildSearchTerms(conditions) {
              const session = Cc["@mozilla.org/messenger/searchSession;1"]
                .createInstance(Ci.nsIMsgSearchSession);
              buildTerms(session, conditions);
              return session.searchTerms;
            }

            function createVirtualFolder(name, parentFolderPath, searchFolderPaths, conditions, searchOnline) {
              let collisionError;
              let previousDatabases;
              try {
                if (typeof name !== "string" || !name) {
                  return { error: "name must be a non-empty string" };
                }
                collisionError = `A folder named "${name}" already exists under this parent`;
                if (typeof parentFolderPath !== "string" || !parentFolderPath) {
                  return { error: "parentFolderPath must be a non-empty string" };
                }
                if (!Array.isArray(searchFolderPaths) || searchFolderPaths.length === 0) {
                  return { error: "searchFolderPaths must be a non-empty array of folder URIs" };
                }
                if (!Array.isArray(conditions) || conditions.length === 0) {
                  return { error: "conditions must be a non-empty array" };
                }
                validateFilterText(name, "Saved-search name");
                // Thunderbird's New Saved Search dialog (virtualFolderProperties.js).
                if (/^\.|[.~ ]$|[;#]/.test(name)) {
                  return { error: "Invalid saved-search name: cannot start with '.', end with '.', '~' or a space, or contain ';' or '#'" };
                }
                // Refuse possible Windows 8.3 aliases on every platform, even
                // when no open database or matching folder URI exposes them.
                if (/~[0-9]/.test(name)) {
                  return { error: "Saved-search names cannot contain '~' followed by a digit (Windows short-name alias)" };
                }
                if (searchOnline !== undefined && typeof searchOnline !== "boolean") {
                  return { error: "searchOnline must be a boolean" };
                }

                const parentResult = getAccessibleFolder(parentFolderPath);
                if (parentResult.error) return parentResult;
                const parent = parentResult.folder;
                if (!isVisibleFolder(parent)) return { error: SAVED_SEARCH_ACCESS_ERROR };
                if (isOutboxFolder(parent)) return { error: OUTBOX_CREATE_PARENT_ERROR };
                if (isVirtualFolder(parent)) return { error: VIRTUAL_PARENT_ERROR };
                if (parent.canCreateSubfolders !== true || typeof parent.isServer !== "boolean") {
                  return { error: "Parent folder cannot create subfolders" };
                }
                if (wouldBecomeOutbox(parent, name)) return { error: OUTBOX_FOLDER_NAME_ERROR };
                if (parent.isServer && SAVED_SEARCH_ROOT_NAMES.has(name.trim().toLowerCase())) {
                  return { error: "A saved search cannot use a reserved special-folder name at an account root" };
                }

                // Every searched folder goes through the same access check as the
                // parent -- otherwise a saved search would be a way to read mail
                // from an account the user excluded in settings.
                const searchFolders = [];
                const searchURIs = new Set();
                for (const p of searchFolderPaths) {
                  if (typeof p !== "string" || !p) return { error: "searchFolderPaths must contain non-empty folder URIs" };
                  const r = getAccessibleFolder(p);
                  if (r.error) return { error: `searchFolderPaths: ${p}: ${r.error}` };
                  if (!isVisibleFolder(r.folder)) return { error: SAVED_SEARCH_ACCESS_ERROR };
                  if (r.folder.isServer !== false || isVirtualFolder(r.folder)) {
                    return { error: "Search scope must contain real folders, not account roots or saved searches" };
                  }
                  validateFilterText(r.folder.URI, "Search folder URI");
                  if (r.folder.URI.includes("|")) return { error: "Invalid search folder URI" };
                  if (!searchURIs.has(r.folder.URI)) {
                    searchURIs.add(r.folder.URI);
                    searchFolders.push(r.folder);
                  }
                }

                const terms = buildSearchTerms(conditions);
                if (getFilterConditionRestriction({ searchTerms: terms }, {
                  addressBooksRestricted: isAddressBookAccessRestricted(),
                })) throw new Error(ADDRESS_BOOK_CONDITION_ERROR);

                // Initialize and snapshot native children even if containsChildNamed
                // returns false: its implementation can swallow enumeration errors.
                const previous = new Set([...parent.subFolders]);
                const previousURIs = new Set();
                for (const child of previous) {
                  if (typeof child.URI !== "string" || !child.URI) throw new Error("Cannot inspect existing child folders");
                  previousURIs.add(child.URI.toLowerCase());
                }
                const containsName = parent.containsChildNamed(name);
                if (containsName !== false) throw new Error(collisionError);
                const candidates = getVirtualFolderCandidateURIs(parent, name);
                for (const uri of candidates) {
                  if (previousURIs.has(uri.toLowerCase()) || parent.getChildWithURI(uri, false, true) ||
                      MailServices.folderLookup.getFolderForURL(uri)) throw new Error(collisionError);
                }
                const storage = snapshotVirtualFolderStorage(parent);
                const dbService = Cc[SAVED_SEARCH_DATABASE_SERVICE].getService(Ci.nsIMsgDBService);
                previousDatabases = new Set([...dbService.openDBs]);
                const helper = getVirtualFolderHelper();
                if (typeof helper.wrapVirtualFolder !== "function") throw new Error("Saved-search wrapper unavailable");

                const folder = parent.addSubfolder(name);
                // Never call createNewVirtualFolder here: on 153/158 it can set
                // Virtual on an existing folder before the caller can inspect it.
                // Check the returned native object BEFORE any flag/name/DB writes.
                if (!folder || previous.has(folder) || previousURIs.has(folder.URI?.toLowerCase())) {
                  throw new Error(collisionError);
                }
                // Native lookup hides cached orphan folders, but addSubfolder
                // can reuse them. Its Mail flag write can also create a new .msf,
                // so compare storage against the snapshot from BEFORE allocation.
                const file = folder.filePath;
                const summary = folder.summaryFile;
                if (!file || !summary || typeof file.leafName !== "string" || !file.leafName ||
                    !file.parent?.equals(storage.directory) || !summary.parent?.equals(storage.directory) ||
                    summary.leafName !== file.leafName + SAVED_SEARCH_SUMMARY_SUFFIX ||
                    [file.leafName, summary.leafName, file.leafName + SAVED_SEARCH_CHILD_DIRECTORY_SUFFIX]
                      .some(leaf => storage.names.has(leaf.normalize().toLowerCase()))) {
                  throw new Error(SAVED_SEARCH_CREATE_STORAGE_ERROR);
                }
                const childDirectory = file.clone();
                childDirectory.leafName += SAVED_SEARCH_CHILD_DIRECTORY_SUFFIX;
                const storagePaths = [file, summary, childDirectory];
                if (storagePaths.some(candidate => storage.files.some(existing => candidate.equals(existing)))) {
                  throw new Error(SAVED_SEARCH_CREATE_STORAGE_ERROR);
                }
                // A cached orphan may have an in-memory DB even with no files.
                // Both service APIs are read-only; never close a borrowed DB.
                if (previousDatabases.has(dbService.cachedDBForFolder(folder))) {
                  throw new Error("Existing folder database; saved search not configured");
                }
                const children = [...parent.subFolders];
                const specialFlags = Ci.nsMsgFolderFlags.SpecialUse;
                const allMailFlag = Ci.nsMsgFolderFlags.AllMail;
                if (!isVisibleFolder(folder) || folder.isServer !== false || isVirtualFolder(folder) ||
                    !Number.isInteger(specialFlags) || (folder.flags & specialFlags) !== 0 ||
                    (Number.isInteger(allMailFlag) && (folder.flags & allMailFlag) !== 0) ||
                    folder.parent !== parent || folder.server !== parent.server ||
                    !candidates.includes(folder.URI) || children.length !== previous.size + 1 ||
                    !children.includes(folder) || children.some(child => child !== folder && !previous.has(child)) ||
                    folder.hasSubFolders !== false || [...folder.subFolders].length !== 0) {
                  throw new Error("Unexpected folder returned by Thunderbird; saved search not configured");
                }

                // Replicate VirtualFolderHelper.createNewVirtualFolder, with the
                // allocation/identity guard above. Version-pinned native sources:
                // https://hg.mozilla.org/releases/comm-esr128/file/THUNDERBIRD_128_0esr_RELEASE/mailnews/base/src/VirtualFolderWrapper.sys.mjs
                // https://hg.mozilla.org/releases/comm-esr140/file/THUNDERBIRD_140_17_0esr_RELEASE/mailnews/base/src/VirtualFolderWrapper.sys.mjs
                // https://hg.mozilla.org/releases/comm-esr153/file/THUNDERBIRD_153_5_1esr_RELEASE/mailnews/base/src/VirtualFolderWrapper.sys.mjs
                // https://hg.mozilla.org/releases/comm-release/file/THUNDERBIRD_158_0_1_RELEASE/mailnews/base/src/VirtualFolderWrapper.sys.mjs
                // 128/140 set prettyName; that property is absent in 153/158.
                // No destructive rollback, including after partial native failure.
                let wrapper;
                try {
                  if ("prettyName" in folder) folder.prettyName = name;
                  folder.setFlag(VIRTUAL_FOLDER_FLAG);
                  wrapper = helper.wrapVirtualFolder(folder);
                  if (wrapper.virtualFolder !== folder) throw new Error("Unexpected saved-search wrapper");
                  wrapper.searchTerms = terms;
                  wrapper.searchFolders = searchFolders;
                  wrapper.onlineSearch = searchOnline === true;
                  const db = folder.msgDatabase;
                  if (!db) throw new Error("Could not access saved-search database");
                  db.summaryValid = true;
                  db.close(true);
                  parent.notifyFolderAdded(folder);
                  MailServices.accounts.saveVirtualFolders();
                } finally {
                  // Notifications may reopen the DB. Release it on failure too;
                  // never clean up a wrapper that unexpectedly names another folder.
                  try {
                    if (wrapper?.virtualFolder === folder) wrapper.cleanUpMessageDatabase();
                  } finally {
                    folder.msgDatabase = null;
                  }
                }

                return {
                  success: true,
                  message: `Saved search "${name}" created`,
                  path: folder.URI,
                  searchFolders: searchFolders.map((f) => f.URI),
                };
              } catch (e) {
                const msg = e.toString();
                if (msg.includes("NS_MSG_FOLDER_EXISTS")) {
                  return { error: collisionError };
                }
                return { error: msg };
              } finally {
                previousDatabases?.clear();
              }
            }

            function listVirtualFolders(accountId) {
              try {
                if (accountId !== undefined) {
                  if (typeof accountId !== "string" || !accountId) return { error: "accountId must be a non-empty account key from listAccounts" };
                  if (!isAccountAllowed(accountId)) return { error: `Account not accessible: "${accountId}". Call listAccounts to see available accounts.` };
                  const account = Array.from(MailServices.accounts.accounts).find(item => item.key === accountId);
                  if (!account || account.incomingServer?.hidden !== false) {
                    return { error: `Account not found: "${accountId}". Use an account key from listAccounts.` };
                  }
                }
                const helper = getVirtualFolderHelper();
                const out = [];
                for (const folder of MailServices.accounts.allFolders) {
                  let wrapper;
                  let entry;
                  try {
                    if (!isVisibleFolder(folder) || !isVirtualFolder(folder)) continue;
                    const key = MailServices.accounts.findAccountForServer(folder.server)?.key;
                    if (typeof key !== "string" || !key || (accountId !== undefined && key !== accountId)) continue;
                    const candidate = helper.wrapVirtualFolder(folder);
                    if (candidate.virtualFolder !== folder) continue;
                    wrapper = candidate;
                    // searchFolders uses getOrCreateFolderForURL and drops bad
                    // URIs. Inspect the complete raw scope with read-only lookup.
                    const raw = wrapper.searchFolderURIs;
                    if (typeof raw !== "string" || !raw.trim()) continue;
                    const scope = raw.split("|").map(uri => uri.trim());
                    const searchFolders = new Set();
                    let accessible = true;
                    for (const uri of scope) {
                      if (!uri || uri === "*") { accessible = false; break; }
                      const source = MailServices.folderLookup.getFolderForURL(uri);
                      if (!isVisibleFolder(source) || source.isServer !== false || isVirtualFolder(source)) {
                        accessible = false;
                        break;
                      }
                      searchFolders.add(source.URI);
                    }
                    if (!accessible) continue;
                    // Do not reveal even the view's name/conditions if its scope
                    // is unsafe: these can themselves describe restricted mail.
                    entry = {
                      name: folder.prettyName || folder.name,
                      path: folder.URI,
                      accountId: key,
                      searchFolders: [...searchFolders],
                      onlineSearch: !!wrapper.onlineSearch,
                      terms: Array.from(wrapper.searchTerms, serializeSearchTerm),
                    };
                  } catch {
                    // Exceptions can contain restricted URIs. Omit this entire view.
                    entry = null;
                  } finally {
                    if (wrapper) {
                      try { wrapper.cleanUpMessageDatabase(); } catch { entry = null; }
                      finally { folder.msgDatabase = null; }
                    }
                  }
                  if (entry) out.push(entry);
                }
                return out;
              } catch {
                return { error: "Could not list saved searches" };
              }
            }

            function deleteVirtualFolder(folderPath) {
              try {
                if (typeof folderPath !== "string" || !folderPath) {
                  return { error: "folderPath must be a non-empty string" };
                }
                if (Services.prefs.getBoolPref("mail.panorama.enabled", false)) {
                  return { error: "Saved-search deletion is not supported with Panorama enabled" };
                }
                const r = getAccessibleFolder(folderPath);
                if (r.error) return r;
                const folder = r.folder;
                // GetFlags may open/rebuild the summary. Read only the in-memory
                // Virtual bit until storage ownership and links are inspected.
                if (folder.server.hidden !== false || typeof folder.URI !== "string" || !folder.URI) {
                  return { error: SAVED_SEARCH_ACCESS_ERROR };
                }

                // Guard: deleting a real folder here would destroy mail, whereas
                // deleting a saved search only removes a view.
                if (folder.getFlag(VIRTUAL_FOLDER_FLAG) !== true) {
                  return { error: "Not a saved search (virtual folder). Use deleteFolder for real folders." };
                }
                const parent = folder.parent;
                if (!parent) return { error: "Saved search has no parent folder" };
                if (parent.server !== folder.server || !isFolderAccessible(parent) || ![...parent.subFolders].includes(folder)) {
                  return { error: "Could not verify saved-search parent" };
                }
                if (folder.hasSubFolders !== false || [...folder.subFolders].length !== 0) {
                  return { error: "Cannot delete a saved search with subfolders or unreadable child state" };
                }

                const storageRoot = assertExclusiveSavedSearchStorage(folder);
                // Inspect before opening a summary: even committing a linked or
                // aliased summary could modify storage this view does not own.
                const plan = inspectSavedSearchStorage(folder, storageRoot);

                // Counts describe search hits, not the folder's own storage. A
                // genuine view may have positive counts but must have no headers.
                const dbService = Cc[SAVED_SEARCH_DATABASE_SERVICE].getService(Ci.nsIMsgDBService);
                let db;
                try {
                  // The folder getter may rebuild a missing/unreadable summary,
                  // concealing stored mail behind a new empty DB. Open the existing
                  // summary without recovery (leaveInvalidDB=true) instead.
                  // nsIMsgDatabase.idl: nsIMsgDBService.openFolderDB, TB 128+.
                  db = dbService.openFolderDB(folder, true);
                  if (!db || db.summaryValid !== true) throw new Error("Could not inspect a valid saved-search database");
                  for (const _header of db.enumerateMessages()) {
                    throw new Error("Cannot delete a saved search containing message headers of its own");
                  }
                } finally {
                  // Close(true) only commits Mork; ForceClosed releases its
                  // tables/store even when other native references still exist.
                  try { if (db) db.forceClosed(); }
                  finally { db = null; folder.msgDatabase = null; }
                }

                const label = folder.prettyName || folder.name;
                const uri = folder.URI;
                // nsMailDatabase::GetSummaryValid bypasses store validation for
                // Virtual folders. An empty DB alone cannot prove storage empty:
                // storage is checked separately and retained until after detach.
                if (folder.hasSubFolders !== false || [...folder.subFolders].length !== 0 ||
                    folder.parent !== parent || ![...parent.subFolders].includes(folder) || folder.getFlag(VIRTUAL_FOLDER_FLAG) !== true) {
                  return { error: "Saved-search hierarchy changed during inspection" };
                }

                // TB 128/140/153/158: nsMsgDBFolder::PropagateDelete(false) removes
                // the child/cache entry and calls NotifyFolderRemoved, without
                // DeleteStorage. Keep Virtual set: nsMsgAccountManager's listener
                // removes VF listeners/registration and saves virtualFolders.dat.
                // 128/140/153 also clear flags, potentially reopening the summary.
                // Pinned source citations are in this change's commit message.
                let detachFailed = false;
                try { parent.propagateDelete(folder, false); }
                catch { detachFailed = true; } // Exactly one call, even on failure.

                let viewRemoved = null;
                try { viewRemoved = folder.parent === null && ![...parent.subFolders].includes(folder); }
                catch { /* Preserve storage if the native outcome is unreadable. */ }
                let persisted = false;
                if (viewRemoved) {
                  try {
                    // Native observer errors are swallowed. Save explicitly and
                    // verify persistence before removing inspected paths.
                    MailServices.accounts.saveVirtualFolders();
                    persisted = verifySavedSearchPersistence(uri);
                  } catch { /* Report a partial result and preserve all storage. */ }
                }

                let releaseFailed = false;
                let reopened;
                try {
                  try {
                    reopened = dbService.cachedDBForFilePath(plan.paths[0]);
                    if (reopened) reopened.forceClosed();
                  } finally {
                    reopened = null;
                    folder.msgDatabase = null;
                  }
                } catch { releaseFailed = true; }

                if (viewRemoved === null) {
                  return {
                    error: "Could not confirm saved-search detach; storage retained. Inspect the folder pane before retrying.",
                    partial: true, viewRemoved: null, persisted: false, cleanupComplete: false,
                    leftoverStorage: plan.paths.map(file => file.path),
                  };
                }
                if (!viewRemoved) {
                  return { error: "Native saved-search detach failed; storage retained" };
                }

                let cleanupFailed = detachFailed || releaseFailed || !persisted;
                if (!cleanupFailed) {
                  for (const item of plan.items) {
                    try {
                      assertReadableSavedSearchStorage(item.file, storageRoot);
                      if (item.directory ? item.file.isDirectory() !== true : item.file.isFile() !== true) {
                        throw new Error(SAVED_SEARCH_STORAGE_ERROR);
                      }
                      // Never recursively remove storage or enumerate new items
                      // into the plan. A directory that gained a message/child
                      // must fail removal, preserving that content.
                      item.file.remove(false);
                    } catch { cleanupFailed = true; }
                  }
                }
                let leftoverStorage;
                try { leftoverStorage = remainingSavedSearchStorage(plan.paths, storageRoot); }
                catch {
                  cleanupFailed = true;
                  leftoverStorage = plan.paths.map(file => file.path);
                }
                const partial = cleanupFailed || leftoverStorage.length !== 0;
                const result = {
                  success: true, viewRemoved: true, persisted,
                  cleanupComplete: !partial, partial, leftoverStorage,
                  message: `Saved search "${label}" removed`,
                };
                if (partial) {
                  result.warning = persisted
                    ? "View removed and its definition saved, but storage cleanup was incomplete. Retained storage may reappear as a folder after restart. Review leftoverStorage; do not retry deletion."
                    : "View removed, but persistence failed and storage was retained. It may reappear after restart. Review leftoverStorage; do not retry deletion.";
                }
                return result;
              } catch (e) {
                return { error: e.toString() };
              }
            }
            // END VIRTUAL FOLDER (SAVED SEARCH) HELPERS

            function renameFolder(folderPath, newName) {
              try {
                if (typeof folderPath !== "string" || !folderPath) {
                  return { error: "folderPath must be a non-empty string" };
                }
                if (typeof newName !== "string" || !newName) {
                  return { error: "newName must be a non-empty string" };
                }

                const renameResult = getAccessibleFolder(folderPath);
                if (renameResult.error) return renameResult;
                const folder = renameResult.folder;
                if (wouldBecomeOutbox(folder.parent, newName)) return { error: OUTBOX_FOLDER_NAME_ERROR };

                folder.rename(newName, null);
                return {
                  success: true,
                  message: `Folder renamed to "${newName}"`,
                  oldPath: folderPath,
                };
              } catch (e) {
                return { error: e.toString() };
              }
            }

            function deleteFolder(folderPath) {
              try {
                if (typeof folderPath !== "string" || !folderPath) {
                  return { error: "folderPath must be a non-empty string" };
                }

                const delResult = getAccessibleFolder(folderPath);
                if (delResult.error) return delResult;
                const folder = delResult.folder;
                const folderName = folder.prettyName || folder.name || folderPath;

                const parent = folder.parent;
                if (!parent) {
                  return { error: "Cannot delete a root folder" };
                }

                // Check if folder is already in Trash — if so, permanently delete
                if (isTrashOrDescendant(folder)) {
                  return { error: "Permanent folder deletion requires an interactive prompt" };
                } else {
                  // Move to trash
                  const trashFolder = findTrashFolder(folder);
                  if (!trashFolder) {
                    return { error: "Trash folder not found" };
                  }
                  MailServices.copy.copyFolder(folder, trashFolder, true, null, null);
                  return { success: true, message: `Folder "${folderName}" moved to Trash` };
                }
              } catch (e) {
                return { error: e.toString() };
              }
            }

            /**
             * Find a special folder by flag bit, searching the account's folder tree.
             */
            function findSpecialFolder(root, flagBit) {
              const search = (folder) => {
                try {
                  if (folder.getFlag && folder.getFlag(flagBit)) return folder;
                } catch {}
                if (folder.hasSubFolders) {
                  for (const sub of folder.subFolders) {
                    const found = search(sub);
                    if (found) return found;
                  }
                }
                return null;
              };
              return search(root);
            }

            /**
             * Recursively delete all messages in a folder and its subfolders.
             * Returns total count of messages deleted.
             */
            function deleteAllMessagesRecursive(folder) {
              let count = 0;
              try {
                const db = folder.msgDatabase;
                if (db) {
                  const hdrs = [];
                  for (const hdr of db.enumerateMessages()) hdrs.push(hdr);
                  if (hdrs.length > 0) {
                    folder.deleteMessages(hdrs, null, true, false, null, false);
                    count += hdrs.length;
                  }
                }
              } catch (e) {
                // Continue traversal; log per-folder failures so partial empties are visible.
                console.error("gzx-mail-mcp: deleteMessages failed for folder", folder?.URI || folder?.name, ":", e);
              }
              if (folder.hasSubFolders) {
                for (const sub of folder.subFolders) {
                  count += deleteAllMessagesRecursive(sub);
                }
              }
              return count;
            }

            function emptyTrash(accountId) {
              try {
                const accounts = accountId
                  ? [MailServices.accounts.getAccount(accountId)].filter(Boolean)
                  : Array.from(getAccessibleAccounts());
                if (accountId && accounts.length === 0) {
                  return { error: `Account not found: ${accountId}` };
                }
                if (accountId && !isAccountAllowed(accountId)) {
                  return { error: `Account not accessible: ${accountId}` };
                }

                const results = [];
                for (const account of accounts) {
                  const root = account.incomingServer?.rootFolder;
                  if (!root) continue;
                  const trash = findSpecialFolder(root, Ci.nsMsgFolderFlags.Trash);
                  if (!trash) {
                    results.push({ account: account.key, status: "no Trash folder found" });
                    continue;
                  }
                  // Use Thunderbird's native emptyTrash when available (handles
                  // IMAP expunge, subfolders, and compaction correctly)
                  if (typeof trash.emptyTrash === "function") {
                    try {
                      // TB 128+ dropped msgWindow arg
                      trash.emptyTrash(null);
                    } catch (e) {
                      const isArgError = (e && (e.result === 0x80570001 || e.result === 0x80570009)) ||
                        String(e).includes("Not enough arguments") ||
                        String(e).includes("Could not convert JavaScript argument");
                      if (isArgError) {
                        const win = Services.wm.getMostRecentWindow("mail:3pane");
                        trash.emptyTrash(win?.msgWindow ?? null, null);
                      } else {
                        throw e;
                      }
                    }
                    results.push({ account: account.key, folder: trash.URI, status: "emptied" });
                  } else {
                    const deleted = deleteAllMessagesRecursive(trash);
                    results.push({ account: account.key, folder: trash.URI, deleted });
                  }
                }
                return { success: true, results };
              } catch (e) {
                return { error: e.toString() };
              }
            }

            function emptyJunk(accountId) {
              try {
                const JUNK_FLAG = 0x40000000;
                const accounts = accountId
                  ? [MailServices.accounts.getAccount(accountId)].filter(Boolean)
                  : Array.from(getAccessibleAccounts());
                if (accountId && accounts.length === 0) {
                  return { error: `Account not found: ${accountId}` };
                }
                if (accountId && !isAccountAllowed(accountId)) {
                  return { error: `Account not accessible: ${accountId}` };
                }

                const results = [];
                for (const account of accounts) {
                  const root = account.incomingServer?.rootFolder;
                  if (!root) continue;
                  const junk = findSpecialFolder(root, JUNK_FLAG);
                  if (!junk) {
                    results.push({ account: account.key, status: "no Junk folder found" });
                    continue;
                  }
                  // No native emptyJunk in Thunderbird, delete recursively
                  const deleted = deleteAllMessagesRecursive(junk);
                  results.push({ account: account.key, folder: junk.URI, deleted });
                }
                return { success: true, results };
              } catch (e) {
                return { error: e.toString() };
              }
            }

            function moveFolder(folderPath, newParentPath) {
              try {
                if (typeof folderPath !== "string" || !folderPath) {
                  return { error: "folderPath must be a non-empty string" };
                }
                if (typeof newParentPath !== "string" || !newParentPath) {
                  return { error: "newParentPath must be a non-empty string" };
                }

                const srcResult = getAccessibleFolder(folderPath);
                if (srcResult.error) return srcResult;
                const folder = srcResult.folder;
                const folderName = folder.prettyName || folder.name || folderPath;

                const destResult = getAccessibleFolder(newParentPath);
                if (destResult.error) return destResult;
                const newParent = destResult.folder;
                if (isOutboxFolder(newParent)) return { error: OUTBOX_MOVE_PARENT_ERROR };
                if (isVirtualFolder(newParent)) return { error: VIRTUAL_PARENT_ERROR };
                if ([folder.name, folder.prettyName].some(name => wouldBecomeOutbox(newParent, name))) {
                  return { error: OUTBOX_FOLDER_NAME_ERROR };
                }
                const parentName = newParent.prettyName || newParent.name || newParentPath;

                if (folder.parent && folder.parent.URI === newParentPath) {
                  return { error: "Folder is already under this parent" };
                }

                MailServices.copy.copyFolder(folder, newParent, true, null, null);
                return {
                  success: true,
                  message: `Folder "${folderName}" moved to "${parentName}"`,
                };
              } catch (e) {
                return { error: e.toString() };
              }
            }

            // BEGIN REFRESH FOLDER TOOL
            const folderOpsInFlight = new Map();
            const LOCAL_FOLDER_OPERATION_TYPES = new Set(["none", "pop3", "rss"]);
            const OWL_FOLDER_TYPES = new Set(["owl", "owl-ews", "owl-eas", "owl-graph"]);

            function folderFreshness(folder, outcome) {
              const type = folder.server?.type;
              // FolderLoaded and a change in counts are local observations.
              // The only provider callback we verify is an IMAP update URL.
              const confirmed = type === "imap" && outcome.status === "loaded" && outcome.updateConfirmed === true;
              const freshness = LOCAL_FOLDER_OPERATION_TYPES.has(type) ? "local"
                : Services.io.offline ? "offline" : confirmed ? "confirmed" : "unconfirmed";
              return { checkedAt: new Date().toISOString(), freshness, updateConfirmed: freshness === "confirmed" };
            }

            function refreshFolderCounts(folder) {
              try {
                return { total: folder.getTotalMessages(false), unread: folder.getNumUnread(false) };
              } catch {
                return { total: null, unread: null };
              }
            }

            function rebuildLocalFolderIndex(folder) {
              // Thunderbird's Repair Folder flow rebuilds the summary from the
              // store and notifies open views that use this folder's index.
              try { MailServices.mfn.notifyFolderReindexTriggered(folder); } catch { /* Older Thunderbird. */ }
              try { folder.msgDatabase.summaryValid = false; } catch { /* Missing or corrupt summary. */ }
              try {
                folder.closeAndBackupFolderDB("");
              } catch {
                folder.ForceDBClosed();
              }
              if (typeof folder.msgStore?.ensureLocalStore === "function") {
                folder.msgStore.ensureLocalStore(folder);
              }
            }

            function startFolderSync(folder, { settle, addCleanup, hasActiveWaiter }, localOperation) {
              let finished = false;
              let retried = false;
              let cleanupAttempt = () => {};
              addCleanup(() => { finished = true; cleanupAttempt(); });

              function startAttempt() {
                let active = true;
                let inImapUpdate = false;
                function complete(outcome) {
                  if (!active || finished) return;
                  cleanupAttempt();
                  if (!retried && outcome.status === "loaded" && outcome.updateConfirmed !== true &&
                      hasActiveWaiter(request => request.requireFreshUpdate)) {
                    settle(outcome, request => !request.requireFreshUpdate);
                    retried = true;
                    if (Services.io.offline) settle({ status: "error", error: REFRESH_OFFLINE_ERROR });
                    else startAttempt();
                    return;
                  }
                  settle(outcome);
                }
                const listener = {
                  QueryInterface: ChromeUtils.generateQI(["nsIFolderListener"]),
                  onFolderEvent(eventFolder, event) {
                    if (!active || event !== "FolderLoaded" || eventFolder?.URI !== folder.URI) return;
                    const noUpdateRan = inImapUpdate;
                    // IMAP fires FolderLoaded even on failure, before the URL
                    // listener. Give that listener's exit code the first say.
                    Services.tm.dispatchToMainThread(() => complete(localOperation ? { status: "loaded" } : {
                      status: "loaded",
                      updateConfirmed: false,
                      warning: noUpdateRan
                        ? "No update ran: Thunderbird reported the folder loaded synchronously (the folder may be busy or the update was aborted)."
                        : "Thunderbird reported the folder loaded; a successful server update could not be confirmed.",
                    }));
                  },
                };
                cleanupAttempt = () => {
                  if (!active) return;
                  active = false;
                  try { MailServices.mailSession.RemoveFolderListener(listener); } catch { /* Retire callbacks even if removal fails. */ }
                };
                const fail = error => complete({ status: "error", error: String(error?.message || error) });
                // Busy IMAP updates do not keep our URL listener, but their
                // eventual FolderLoaded permits one shared trailing update.
                try {
                  if (localOperation === "repair") rebuildLocalFolderIndex(folder);
                  MailServices.mailSession.AddFolderListener(listener, Ci.nsIFolderListener.event);
                  if (folder.server.type === "imap") {
                    inImapUpdate = true;
                    try {
                      folder.QueryInterface(Ci.nsIMsgImapMailFolder).updateFolderWithListener(null, {
                        QueryInterface: ChromeUtils.generateQI(["nsIUrlListener"]),
                        OnStartRunningUrl() {},
                        OnStopRunningUrl(url, exitCode) {
                          if (!active) return;
                          // The folder has one stashed listener: an unrelated URL
                          // can consume it before the update completes.
                          let updatingFolder = false;
                          try { updatingFolder = url.QueryInterface(Ci.nsIMsgMailNewsUrl).updatingFolder; } catch {}
                          if (!updatingFolder) return;
                          complete(Components.isSuccessCode(exitCode)
                            ? { status: "loaded", updateConfirmed: true }
                            : { status: "error", error: `IMAP update failed (status 0x${(exitCode >>> 0).toString(16)})` });
                        },
                      });
                    } finally {
                      inImapUpdate = false;
                    }
                  } else {
                    const pending = folder.updateFolder(null);
                    if (pending && typeof pending.then === "function") {
                      Promise.resolve(pending).catch(fail);
                    }
                  }
                } catch (error) {
                  fail(error);
                }
              }
              startAttempt();
            }

            // Internal adapter: callers choose their wait budget and receive an
            // outcome without tool metadata or message-count reads. Resolve
            // access and reject roots/virtual/no-select folders before calling.
            // loaded means a load was reported; updateConfirmed additionally
            // requires a successful folder-update URL exit code.
            // requireFreshUpdate permits ONE trailing attempt after an
            // unconfirmed load, shared by opted-in callers within their original
            // budgets. Default callers settle on their first observed completion.
            function waitForFolderRefresh(folder, timeoutMs, { requireFreshUpdate = false, repair = false, retryIdleRemote = false } = {}) {
              const local = LOCAL_FOLDER_OPERATION_TYPES.has(folder.server?.type);
              const localOperation = local ? (repair ? "repair" : "refresh") : undefined;
              const operation = folderOpsInFlight.get(folder.URI);
              if ((operation && operation.localOperation !== localOperation) ||
                  (local && !operation && folder.locked)) {
                return Promise.resolve({ status: "error", error: "The folder is busy; try again after the current operation finishes." });
              }
              if (Services.io.offline && !local) {
                return Promise.resolve({ status: "error", error: REFRESH_OFFLINE_ERROR, joinedInFlight: false });
              }
              return waitForRefresh(folderOpsInFlight, folder.URI, timeoutMs,
                lifecycle => startFolderSync(folder, lifecycle, localOperation),
                { requireFreshUpdate: requireFreshUpdate && !local && !OWL_FOLDER_TYPES.has(folder.server?.type),
                  localOperation, retryIdleRemote });
            }

            async function syncOneFolder(folder, timeoutMs, repair = false) {
              const uri = folder.URI;
              const local = LOCAL_FOLDER_OPERATION_TYPES.has(folder.server?.type);
              const started = Date.now();
              const before = refreshFolderCounts(folder);
              const outcome = await waitForFolderRefresh(folder, timeoutMs, { requireFreshUpdate: true, repair });
              const toolName = repair ? "repairFolder" : "refreshFolder";
              if (!isToolEnabled(toolName)) return { error: `Tool '${toolName}' is disabled in extension options` };
              if (!isFolderAccessible(folder)) return { error: `Account not accessible for folder: ${uri}` };
              const after = refreshFolderCounts(folder);
              const result = {
                success: outcome.status === "loaded",
                folderPath: uri,
                status: outcome.status,
                ...folderFreshness(folder, outcome),
                ...(local && { localStore: true }),
                ...(repair && { indexRebuilt: outcome.status === "loaded" }),
                elapsedMs: Date.now() - started,
                totalBefore: before.total,
                totalAfter: after.total,
                unreadBefore: before.unread,
                unreadAfter: after.unread,
                // A net count change, not arrivals: an expunge or a filter
                // move can cancel out new mail.
                netMessageDelta: (before.total !== null && after.total !== null) ? after.total - before.total : null,
              };
              if (outcome.joinedInFlight) result.joinedInFlight = true;
              if (outcome.error) result.error = outcome.error;
              if (outcome.warning) result.warning = outcome.warning;
              return result;
            }

            async function runFolderOperation(folderPath, timeoutMs, repair) {
              try {
                const lookup = getAccessibleFolder(folderPath);
                if (lookup.error) return lookup;
                const { folder } = lookup;
                const action = repair ? "repaired" : "refreshed";
                if (folder.isServer) {
                  return { error: `Account roots cannot be ${action}; select an individual folder: ${folderPath}` };
                }
                if (folder.flags & Ci.nsMsgFolderFlags.Virtual) {
                  return { error: `Saved-search (virtual) folders cannot be ${action}; select a source folder: ${folderPath}` };
                }
                if (folder.flags & Ci.nsMsgFolderFlags.ImapNoselect) {
                  return { error: `IMAP folder cannot be selected (no-select): ${folderPath}` };
                }
                const type = folder.server?.type;
                if (repair && !LOCAL_FOLDER_OPERATION_TYPES.has(type)) {
                  return { error: "repairFolder only supports Local Folders, POP and RSS folders" };
                }
                if (!type || type === "nntp") {
                  return { success: true, folderPath: folder.URI, skipped: "refresh is not supported for this folder type" };
                }
                if (Services.io.offline && !LOCAL_FOLDER_OPERATION_TYPES.has(type)) {
                  return { success: false, status: "error", error: REFRESH_OFFLINE_ERROR };
                }
                return await syncOneFolder(folder, clampRefreshTimeout(timeoutMs), repair);
              } catch (e) {
                return { error: e.toString() };
              }
            }

            function refreshFolder(folderPath, timeoutMs) {
              return runFolderOperation(folderPath, timeoutMs, false);
            }

            function repairFolder(folderPath, timeoutMs) {
              return runFolderOperation(folderPath, timeoutMs, true);
            }

            // END REFRESH FOLDER TOOL

            // BEGIN FILTER TOOL HANDLERS
