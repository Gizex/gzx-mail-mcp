// Full-profile access is deliberately separate from Reader's scoped grants.
// Only the background script provides grants. Never use options from MCP params.
var gzxFull = class extends ExtensionCommon.ExtensionAPI {
  getAPI() {
    let active;
    function invalidate() {
      if (active) active.revoked = true;
      active = null;
      globalThis.__gzxFullSendLaterInfo = null;
    }
    this.invalidate = invalidate;
    return {
      gzxFull: {
        async clear() { invalidate(); },
        // @native sendLater
        async rpc(method, params, grants) {
          if (grants?.full !== true || !params || typeof params !== "object" || Array.isArray(params))
            throw new Error("Full profile access required");
          const write = grants.write === true;
          const send = grants.send === true;
          if (!active || active.write !== write || active.send !== send) {
            if (active) invalidate();
            const scope = { write, send, revoked: false };
            scope.run = makeDispatcher(scope);
            active = scope;
          }
          const scope = active;
          const result = await scope.run(method, params);
          if (scope.revoked) throw new Error("Access revoked");
          return result;
        }
      }
    };
  }
  onShutdown() {
    this.invalidate?.();
    // @native cleanup
  }
};

function makeDispatcher(scope) {
  // An allowlist also prevents newly added tools and interactive commands
  // (such as displayMessage) from becoming available on an automatic update.
  const reads = new Set([
    "listAccounts","listFolders","getAccountAccess","searchMessages","getMessage",
    "getMessages","getRecentMessages","searchContacts","getContact","listCalendars",
    "listEvents","listCategories","listTasks","listFilters","dryRunCompose",
    "refreshFolder","refreshCalendar","getMessageHeaders","batchGetMessageHeaders",
    "searchAttachments","listVirtualFolders","searchByThread","getUnsubscribeInfo",
    "getAvailability","getExchangeFreeBusy","searchExchangeDirectory","listExchangeSharedMailboxes"
  ]);
  const writes = new Set([
    "updateMessage","deleteMessages","saveDraft","updateDraft","createFolder",
    "renameFolder","moveFolder","deleteFolder","emptyTrash","emptyJunk",
    "createContact","updateContact","deleteContact","createEvent","createTask",
    "updateTask","deleteTask","createFilter","reorderFilters","deleteFilter",
    "createVirtualFolder","deleteVirtualFolder","repairFolder"
  ]);
  const sends = new Set(["sendMail","replyToMessage","forwardMessage"]);
  const both = new Set(["respondToInvitation","applyFilters","updateFilter","updateEvent","deleteEvent"]);
  function isToolEnabled(name) {
    return !scope.revoked && (reads.has(name) || (scope.write && writes.has(name)) ||
      (scope.send && sends.has(name)) || (scope.send && scope.write && both.has(name)));
  }
  function permitOperation({name}, args) {
    if (!isToolEnabled(name)) return false;
    // rawSource returns the exact MIME snapshot only after the same encryption
    // guard as a normal message read. Saving attachments writes to disk.
    if (!scope.write && args.saveAttachments) return false;
    // Check after argument coercion, before the preview inspects local files.
    if (name === "dryRunCompose" && !scope.write && !scope.send &&
        (args.inlineImages || args.attachments?.some(item => typeof item === "string"))) return false;
    if (!scope.send && (args.sendAt != null || (name === "createEvent" && args.attendees?.length))) return false;
    // Filter actions are separately checked by validateFilterForWrite using
    // resolved Thunderbird constants, including aliases and numeric action IDs.
    return true;
  }

  // Per-session predicates let existing provider guards see a revocation. This
  // extension never reads the legacy bridge's preferences or account allowlist.
  const PREF_ALLOW_ENCRYPTED_MESSAGES = "encrypted";
  const PREF_ALLOW_ALL_CALENDARS = "calendars";
  const PREF_ALLOW_ALL_ADDRESS_BOOKS = "addressBooks";
  const isPrivacyOptInEnabled = () => false;
  const isPrivacyScopeRestricted = () => scope.revoked;
  const isAddressBookAccessRestricted = () => scope.revoked;
  const isAccountAllowed = id => !scope.revoked && !!id;
  const getAllowedAccountIds = () => scope.revoked ? ["__revoked__"] : [];
  const isSkipReviewBlocked = () => !isToolEnabled("sendMail");
  const readAttendeeFreeEventsOptIn = () => ({ allowSkipReviewAttendeeFreeEvents: isToolEnabled("createEvent") });
  const FILTER_SEND_OPTION = "both write and send permissions";
  const isFilterSendAllowed = () => isToolEnabled("applyFilters");
  const getContactWriteBlockedResult = name => isToolEnabled(name) ? null : { error: "Contact writes disabled" };
  const getConfiguredGetMessagesLimit = () => DEFAULT_GET_MESSAGES_LIMIT;

  // @native handlers

  return async (method, params) => {
    if (method === "tools/list") {
      return { tools: tools.filter(t => isToolEnabled(t.name))
        .map(({name, description, inputSchema}) => ({name, description, inputSchema})) };
    }
    const name = params.name;
    const input = params.arguments === undefined ? {} : params.arguments;
    if (method !== "tools/call" || !isToolEnabled(name) || !input ||
        typeof input !== "object" || Array.isArray(input)) throw new Error("Not permitted");
    const args = coerceToolArgs(name, {...input});
    const blockers = [];
    if (validateToolArgs(name, args, blockers).length || !permitOperation({name}, args))
      throw new Error("Invalid or unauthorized arguments");
    if (name === "dryRunCompose" && args.skipReview !== true)
      throw new Error("Headless mode required");
    const result = blockers.length ? dryRunCompose(args, blockers) : await callTool(name, args);
    return {content: buildToolResultContent(result)};
  };
}
