// Optional, fail-closed allowlist of mutations per account, calendar or address book.
// Read visibility remains controlled independently by account and tool selection.
function permitOperation({name, group, crud}, args) {
  const exporting = (name === "getMessage" || name === "getMessages") && (args.saveAttachments || args.rawSource);
  if (crud === "read" && !exporting) return true;
  try {
    const pref = "extensions.gzx-mail-mcp.permissions";
    if (Services.prefs.getPrefType(pref) === Ci.nsIPrefBranch.PREF_INVALID) return true;
    const raw = Services.prefs.getStringPref(pref);
    const policy = JSON.parse(raw);
    if (!policy || typeof policy !== "object" || Array.isArray(policy)) return false;
    const scopes = new Set();
    function add(key) {
      if (typeof key !== "string" || !key) throw new Error("No scope");
      scopes.add(key);
    }
    if (group === "calendar") {
      if (!args.calendarId) return false;
      add("calendar:" + args.calendarId);
    } else if (group === "contacts") {
      add("contacts");
    } else {
      if (args.accountId) add(args.accountId);
      const folderScope = path => {
        const folder = getAccessibleFolder(path).folder;
        add(MailServices.accounts.findAccountForServer(folder.server)?.key);
      };
      if (args.from || ["saveDraft","updateDraft","sendMail","replyToMessage","forwardMessage"].includes(name)) {
        const owners = getAccessibleAccounts().filter(a => Array.from(a.identities).some(i => i.key === args.from));
        if (owners.length !== 1) return false;
        add(owners[0].key);
        if (name === "saveDraft" || name === "updateDraft") {
          const identity = Array.from(owners[0].identities).find(i => i.key === args.from);
          folderScope(getIdentityDraftFolderURI(identity));
        }
      }
      for (const key of ["folderPath","moveTo","copyTo","parentFolderPath","newParentPath","replaceFolderPath"])
        if (args[key]) folderScope(args[key]);
      for (const item of args.messages || []) folderScope(item.folderPath);
      // Refuse implicit all-account or indirect filter destinations under scoped policy.
      if (["applyFilters","updateFilter","createFilter","createVirtualFolder"].includes(name)) return false;
    }
    return scopes.size > 0 && [...scopes].every(scope =>
      Object.hasOwn(policy, scope) && Array.isArray(policy[scope]) && policy[scope].includes(name));
  } catch { return false; }
}
