/* Public Thunderbird APIs only. Never transfer MessageHeader objects or decoded
 * cached subjects directly. A folder id always comes from a granted account. */
globalThis.GzxMail = (() => {
  const names = ["listAccounts", "listFolders", "searchMessages", "getMessage",
    "getMessages", "getMessageHeaders", "batchGetMessageHeaders", "searchByThread"];
  const bare = value => String(value ?? "").replace(/^<|>$/g, "");
  const valid = id => typeof id === "string" && /^[^<>\s\x00-\x1f\x7f]{1,998}$/u.test(id);
  const denied = () => { throw new Error("Message or folder unavailable."); };
  const physical = f => f && f.id && !f.isRoot && !f.isVirtual && !f.isUnified && !f.isTag;
  // The review workflow requests these exact headers again immediately after
  // search. Reuse one page once, only on the same connection/grant object.
  const lastPage = new WeakMap();

  async function folders(allowed, args) {
    const result = [];
    for (const accountId of allowed) {
      if (args.accountId !== undefined && args.accountId !== accountId) continue;
      const items = await browser.folders.query({accountId, isRoot:false, isVirtual:false});
      for (const f of items) {
        if (f.accountId !== accountId || !physical(f) ||
            (args.folderPath !== undefined && f.id !== args.folderPath)) continue;
        result.push({accountId, name:f.name, path:f.id, type:f.specialUse?.[0] || "folder"});
      }
    }
    return result;
  }

  async function* pages(first) {
    let page = await first;
    try {
      while (page) {
        yield* page.messages;
        if (!page.id) break;
        page = await browser.messages.continueList(page.id);
      }
    } finally {
      if (page?.id) await browser.messages.abortList(page.id).catch(() => {});
    }
  }

  function scoped(row, f) {
    return !row.external && physical(row.folder) && row.folder.id === f.id &&
      row.folder.accountId === f.accountId && valid(row.headerMessageId);
  }

  async function lookup(f, id) {
    if (!valid(id)) denied();
    const query = {folderId:f.id, headerMessageId:id, includeSubFolders:false};
    let found;
    for await (const row of pages(browser.messages.query(query))) {
      if (!scoped(row, f) || row.headerMessageId !== id || found) denied();
      found = row;
    }
    return found || denied();
  }

  // Require Thunderbird's original MIME tree and a positive unencrypted status.
  // Also withhold signed envelopes, attached messages, inline PGP and malformed trees.
  function inspect(root) {
    if (root.contentType !== "message/rfc822" || root.decryptionStatus !== "none" ||
        root.parts?.length !== 1) return null;
    const bodies = [];
    let count = 0;
    function visit(part, depth) {
      if (++count > 256 || depth > 12 || !part.contentType ||
          /(?:pkcs7|pgp|encrypted|signed|^message\/)/i.test(part.contentType) ||
          part.headers?.["content-type"]?.some(v => /pkcs7|pgp|encrypted|signed|protected-headers/i.test(v)) ||
          /-----BEGIN PGP /i.test(part.body || "")) return false;
      if (part.contentType.startsWith("multipart/") && !part.parts?.length) return false;
      if (part.body && part.name === undefined && ["text/plain", "text/html"].includes(part.contentType)) {
        bodies.push(part);
      }
      return !part.parts || part.parts.every(child => visit(child, depth + 1));
    }
    return visit(root.parts[0], 0) ? bodies : null;
  }

  async function read(f, row, body = false) {
    const base = {id:row.headerMessageId, folderPath:f.id, date:row.date.toISOString(),
      read:row.read, flagged:row.flagged};
    const withheld = {...base, encryptedContentWithheld:true};
    if (row.headersOnly || !(row.size > 0 && row.size <= 8 * 1024 * 1024)) return withheld;
    const tree = await browser.messages.getFull(row.id, {decrypt:false});
    // Numeric Thunderbird IDs may follow messages moved during a fetch.
    const current = await browser.messages.get(row.id);
    if (!scoped(current, f) || current.headerMessageId !== base.id) denied();
    const parts = inspect(tree);
    const headers = tree.headers;
    if (!parts || headers?.["message-id"]?.length !== 1 ||
        bare(headers["message-id"][0].trim()) !== base.id) return withheld;
    const parent = bare(headers["in-reply-to"]?.[0]?.trim());
    const result = {...base, encryptedContentWithheld:false,
      author:row.author.slice(0,1024), recipients:row.recipients.join(", ").slice(0,4096),
      ccList:row.ccList.join(", ").slice(0,2048), subject:(headers.subject?.[0] || "").slice(0,2048),
      references:(headers.references || []).join(" ").slice(-8192), inReplyTo:valid(parent) ? parent : null};
    if (body) {
      const plain = parts.find(p => p.contentType === "text/plain");
      const html = parts.find(p => p.contentType === "text/html");
      if (!plain && !html) denied();
      const text = plain ? plain.body : await browser.messengerUtilities.convertToPlainText(html.body);
      if (!text || text.length > 100000 || /-----BEGIN PGP /i.test(text)) return withheld;
      result.body = text;
    }
    return result;
  }

  function matches(info, query) {
    if (!query) return true;
    const [prefix, term] = /^(from|to|cc|subject|mid|messageid):(.*)$/is.exec(query)?.slice(1) ?? ["", query];
    const key = prefix.toLowerCase();
    if (key === "mid" || key === "messageid") return bare(term.trim()) === info.id;
    if (info.encryptedContentWithheld) return false;
    const values = {from:info.author, to:info.recipients, cc:info.ccList, subject:info.subject};
    return (key ? [values[key]] : Object.values(values))
      .some(value => value.toLowerCase().includes(term.trim().toLowerCase()));
  }

  async function search(f, args) {
    const {offset=0, maxResults=20, query=""} = args;
    if (args.searchBody || !Number.isInteger(maxResults) || maxResults < 1 || maxResults > 200 ||
        !Number.isInteger(offset) || offset < 0 || typeof query !== "string" || query.length > 512) denied();
    const start = args.startDate ? Date.parse(args.startDate) : -Infinity;
    const end = args.endDate ? Date.parse(args.endDate) : Infinity;
    if (!(start < end)) denied();
    const messages = [];
    let scanned = 0, skipped = 0, truncated = false, hasMore = false;
    const deadline = Date.now() + 20000;
    const first = browser.messages.list(f.id, {sortType:"date", sortOrder:"descending"});
    for await (const row of pages(first)) {
      if (++scanned > 10000 || Date.now() > deadline) { truncated = true; break; }
      if (!scoped(row, f)) { truncated = true; continue; }
      if (row.date < start) break;
      if (row.date >= end || (args.unreadOnly && row.read) || (args.flaggedOnly && !row.flagged)) continue;
      // Prefilter locally, then verify against the checked original before returning any match.
      if (!matches({id:row.headerMessageId, author:row.author, recipients:row.recipients.join(", "),
        ccList:row.ccList.join(", "), subject:row.subject}, query)) continue;
      if (!query && skipped < offset) { skipped++; continue; }
      let item;
      try { item = await read(f, row); }
      catch { truncated = true; continue; }
      if (!matches(item, query)) continue;
      if (skipped++ < offset) continue;
      if (messages.length === maxResults) { hasMore = true; break; }
      messages.push(item);
    }
    return {messages, hasMore, truncated, folderRefresh:{status:"local", freshness:"unconfirmed",
      updateConfirmed:false, checkedAt:new Date().toISOString()}};
  }

  async function call(name, args, grants) {
    if (!names.includes(name) || !Array.isArray(grants?.accountIds) || !grants.accountIds.length) denied();
    const allowed = new Set(grants.accountIds);
    if (name === "listAccounts") {
      return (await browser.accounts.list(false)).filter(a => allowed.has(a.id)).map(a => ({
        id:a.id, name:a.name, type:a.type, identities:a.identities.map(({id, name, email}) => ({id, name, email}))
      }));
    }
    if (name === "listFolders") return folders(allowed, args);
    if (args.rawSource || args.saveAttachments || args.includeInlineImages || args.bodyFormat === "html") denied();
    async function folder(path) {
      if (typeof path !== "string" || !path) denied();
      const f = await browser.folders.get(path, false);
      if (!physical(f) || f.id !== path || !allowed.has(f.accountId)) denied();
      return f;
    }
    if (name === "getMessages") {
      if (!Array.isArray(args.messages) || args.messages.length > 5) denied();
      const messages = [];
      for (const [index, {messageId, folderPath}] of args.messages.entries()) {
        try {
          const f = await folder(folderPath);
          const item = await read(f, await lookup(f, bare(messageId)), true);
          messages.push({...item, index, messageId:item.id});
        } catch { messages.push({index, error:"Message unavailable."}); }
      }
      return {messages};
    }
    const f = await folder(args.folderPath);
    if (name === "searchMessages") {
      const page = await search(f, args);
      clearTimeout(lastPage.get(grants)?.timer);
      const timer = setTimeout(() => lastPage.delete(grants), 5000);
      timer?.unref?.();
      lastPage.set(grants, {rows:page.messages, timer});
      return page;
    }
    if (name === "batchGetMessageHeaders") {
      if (!Array.isArray(args.messageIds) || args.messageIds.length > 200) denied();
      const {rows, timer} = lastPage.get(grants) || {};
      clearTimeout(timer);
      lastPage.delete(grants);
      if (rows?.length === args.messageIds.length &&
          new Set(args.messageIds).size === rows.length &&
          rows.every((row, i) => row.folderPath === f.id && row.id === args.messageIds[i])) {
        return {headers:Object.fromEntries(rows.map(row => [row.id, row])), truncated:false};
      }
      const headers = Object.create(null);
      let truncated = false;
      const deadline = Date.now() + 20000;
      for (const id of args.messageIds) {
        if (Date.now() > deadline) { truncated = true; break; }
        try { headers[id] = await read(f, await lookup(f, id)); }
        catch { truncated = true; }
      }
      return {headers, truncated};
    }
    const row = await lookup(f, bare(args.messageId));
    const item = await read(f, row, name === "getMessage");
    // Public APIs expose no native thread tree. The server expands this anchor
    // through References and In-Reply-To in the permitted Inbox and Sent folders.
    return name === "searchByThread" ? {thread:[item], truncated:true} : item;
  }

  return {names, call};
})();
