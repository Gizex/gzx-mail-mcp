// Inject next to dispatchTool. Use only Thunderbird's registered providers and
// the local folder tree. Never broadcast a query via the global free/busy service.
function exchangeAccount(accountId) {
  const account = getAccessibleAccounts().find(a => a.key === accountId);
  return ["owl", "owl-ews", "owl-graph", "owl-eas"].includes(account?.incomingServer?.type)
    ? account : null;
}

function exchangeRequest(start) {
  return new Promise(resolve => {
    const timer = refreshTimer(15000, () => resolve({ error: "Exchange provider timed out" }));
    const finish = result => {
      timer.cancel();
      resolve(result);
    };
    Promise.resolve().then(() => start(finish)).catch(() => finish({ error: "Exchange provider unavailable" }));
  });
}

function listExchangeSharedMailboxes({ accountId }) {
  try {
    const account = exchangeAccount(accountId);
    if (!account) return { error: "Accessible Owl account required" };
    const mailboxes = [];
    for (const folder of account.incomingServer.rootFolder.subFolders) {
      if (folder.getStringProperty("FolderType") !== "ImapOtherUser") continue;
      mailboxes.push({
        name: folder.prettyName,
        email: folder.getStringProperty("AnchorMailbox") || null,
        folderPath: folder.URI,
      });
    }
    return { accountId, mailboxes, source: "localFolderTree" };
  } catch {
    return { error: "Owl folder tree unavailable" };
  }
}

async function searchExchangeDirectory({ accountId, query, maxResults = 20 }) {
  try {
    const account = exchangeAccount(accountId);
    if (!account || isAddressBookAccessRestricted()) return { error: "Owl address book access required" };
    if (typeof query !== "string" || query.trim().length < 2 || query.length > 100 ||
        /[\x00-\x1f\x7f]/.test(query) || !Number.isInteger(maxResults) || maxResults < 1 || maxResults > 100) {
      return { error: "Expected 2–100 search characters and maxResults between 1 and 100" };
    }
    const server = account.incomingServer;
    const books = Array.from(MailServices.ab.directories);
    const results = [];
    const project = card => ({
      name: card.displayName || "",
      email: card.primaryEmail || "",
      organization: getContactCardProperty(card, "Company"),
      title: getContactCardProperty(card, "JobTitle"),
    });
    query = query.trim();
    if (server.getBoolValue("GAL_enabled")) {
      const uid = server.getStringValue("GAL");
      const book = uid && books.find(b => !b.isRemote && b.UID === uid);
      if (!book) return { error: "Downloaded Owl GAL unavailable" };
      const words = query.toLowerCase().split(/\s+/);
      for (const card of book.childCards) {
        if (card.isMailList) continue;
        const text = [card.displayName, card.primaryEmail, card.firstName, card.lastName].join(" ").toLowerCase();
        if (!words.every(word => text.includes(word))) continue;
        if (results.length === maxResults) return { results, source: "cachedGAL", truncated: true };
        results.push(project(card));
      }
      return { results, source: "cachedGAL", truncated: false };
    }

    // Owl creates an ephemeral search book named after the identity's domain.
    // Thunderbird exposes no server key for these books. Reject ambiguity.
    const domain = a => a.defaultIdentity?.email?.split("@")[1]?.toLowerCase();
    const target = domain(account);
    const owners = Array.from(MailServices.accounts.accounts)
      .filter(a => a.incomingServer?.type?.startsWith("owl") && domain(a) === target);
    const matches = books.filter(b => b.isRemote && b.isSecure && b.URI.startsWith("searchaddr://") &&
      b.dirName.toLowerCase() === target + " gal");
    if (!target || owners.length !== 1 || matches.length !== 1) {
      return { error: "No unique secure GAL provider for this account domain" };
    }
    let truncated = false;
    return exchangeRequest(finish => matches[0].search("", query, {
      onSearchFoundCard(card) {
        if (results.length >= maxResults) truncated = true;
        else results.push(project(card));
      },
      onSearchFinished(status, complete) {
        finish(status === 0 ? { results, source: "remoteGAL", truncated: truncated || !complete }
          : { error: "GAL lookup failed" });
      },
    }));
  } catch {
    return { error: "Exchange directory unavailable" };
  }
}

async function getExchangeFreeBusy({ accountId, email, startDate, endDate }) {
  try {
    const account = exchangeAccount(accountId);
    if (!account || !cal || isPrivacyScopeRestricted(PREF_ALLOW_ALL_CALENDARS)) {
      return { error: "Owl calendar access required" };
    }
    if (typeof email !== "string" || email.length > 254 ||
        !/^[\p{L}\p{N}._%+'-]+@[\p{L}\p{N}-]+(?:\.[\p{L}\p{N}-]+)+$/u.test(email)) {
      return { error: "One plain SMTP address required" };
    }
    for (const value of [startDate, endDate]) {
      if (typeof value !== "string" ||
          !/^\d{4}-\d\d-\d\dT(?:[01]\d|2[0-3]):[0-5]\d(?::[0-5]\d(?:\.\d{1,3})?)?(?:Z|[+-](?:[01]\d|2[0-3]):[0-5]\d)$/.test(value) ||
          !Number.isFinite(Date.parse(value)) || new Date(value.slice(0, 10)).toISOString().slice(0, 10) !== value.slice(0, 10)) {
        return { error: "Expected valid ISO timestamps with explicit timezone" };
      }
    }
    const start = Date.parse(startDate), end = Date.parse(endDate);
    if (end <= start || end - start > 31 * 86400000) return { error: "Expected positive range up to 31 days" };
    const matches = getEnabledCalendars().filter(c => c.type === "owl" && c.uri.filePath === "/" &&
      MailServices.accounts.findServerByURI(c.uri, false)?.key === account.incomingServer.key);
    if (matches.length !== 1) return { error: "Expected one enabled primary Owl calendar" };
    const calendar = matches[0].wrappedJSObject || matches[0];
    const provider = (calendar.mUncachedCalendar || calendar).QueryInterface(Ci.calIFreeBusyProvider);
    const instant = ms => cal.dtz.jsDateToDateTime(new Date(ms), cal.dtz.UTC);
    return exchangeRequest(finish => provider.getFreeBusyIntervals(
      "mailto:" + email, instant(start), instant(end), Ci.calIFreeBusyInterval.BUSY_ALL, {
        QueryInterface: ChromeUtils.generateQI(["calIGenericOperationListener"]),
        onResult(operation, items) {
          if (operation?.status !== 0 || !Array.isArray(items)) return finish({ error: "Exchange free/busy failed" });
          try {
            const statuses = { 1: "free", 2: "busy", 4: "outOfOffice", 8: "tentative" };
            const intervals = [];
            for (const item of items) {
              const from = item.interval.start.nativeTime / 1000;
              const to = item.interval.end.nativeTime / 1000;
              if (!Number.isFinite(from) || !Number.isFinite(to) || to <= from) {
                return finish({ error: "Invalid Exchange interval" });
              }
              if (from >= end || to <= start) continue;
              intervals.push({
                startDate: new Date(Math.max(start, from)).toISOString(),
                endDate: new Date(Math.min(end, to)).toISOString(),
                status: statuses[item.freeBusyType] || "unknown",
              });
            }
            finish({ email, intervals, gaps: "unconfirmed" });
          } catch {
            finish({ error: "Invalid Exchange free/busy response" });
          }
        },
      }));
  } catch {
    return { error: "Owl free/busy provider unavailable" };
  }
}
