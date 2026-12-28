"use strict";
var gzxLedger = class extends ExtensionCommon.ExtensionAPI {
  getAPI() {
    return {gzxLedger: {
      async reserve(key) {
        if (!/^[a-f0-9]{64}$/.test(key)) throw new Error("Invalid request hash");
        // Same exclusive-create ledger as the legacy stdio process. Never
        // truncate a reservation, even across concurrently running profiles.
        const file = Services.dirsvc.get("Home", Ci.nsIFile);
        for (const component of [".gzx-mail-mcp","requests"]) {
          file.append(component);
          try { file.create(Ci.nsIFile.DIRECTORY_TYPE, 0o700); }
          catch (e) { if (!file.isDirectory() || file.isSymlink()) throw e; }
        }
        file.append(key);
        try { file.create(Ci.nsIFile.NORMAL_FILE_TYPE, 0o600); return true; }
        catch (e) { if (file.exists()) return false; throw e; }
      }
    }};
  }
};
