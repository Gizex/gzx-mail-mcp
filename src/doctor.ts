import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { call, catalog } from "./transport.js";
import { Refusal } from "./mail.js";
import { health } from "./insights.js";

// Inspect the shape emitted by setup without executing any command from client config.
function registration(client: string, path: string) {
  const text = readFileSync(path, "utf8");
  if (client !== "codex") {
    const data = JSON.parse(text);
    const item = client === "opencode" ? (data.mcp?.servers ?? data.mcp)?.gzx_mail : data.mcpServers?.gzx_mail;
    if (!item) return;
    return {enabled: item.enabled !== false && !item.disabled,
      args: client === "opencode" ? item.command?.slice(1) : item.args,
      env: item.environment ?? item.env};
  }
  const section = (suffix: string) => text.split(/(?=^\s*\[)/m)
    .find(s => s.trimStart().startsWith("[mcp_servers.gzx_mail" + suffix + "]"));
  const main = section("");
  if (!main) return;
  const env: Record<string, string> = {};
  const settings = section(".env") ?? "";
  for (const match of settings.matchAll(/^\s*(GZX_(?:ALLOW_WRITE|ALLOW_SEND|CONNECTION_FILE))\s*=\s*("(?:\\.|[^"\\])*"|'[^']*')/gm))
    env[match[1]] = match[2][0] === "'" ? match[2].slice(1, -1) : JSON.parse(match[2]);
  return {enabled: !/^\s*enabled\s*=\s*false\b/m.test(main),
    args: JSON.parse(/^\s*args\s*=\s*(\[.*\])/m.exec(main)?.[1] ?? "[]"), env};
}

export async function doctor(connection: string, client: string, config: string, entry: string) {
  let ok = true;
  function problem(reason: string) { ok = false; console.log("CHECK", reason); }
  try {
    const item = registration(client, config);
    if (!item?.enabled) problem(client + " gzx_mail entry missing or disabled.");
    else {
      const env = item.env ?? {};
      if (!item.args?.some((arg: string) => resolve(arg) === resolve(entry)))
        problem("Client points to another installation or uses a custom command.");
      if (!env.GZX_CONNECTION_FILE || resolve(env.GZX_CONNECTION_FILE) !== resolve(connection))
        problem("Client profile differs or uses a custom environment.");
      console.log(client, "configured flags (extension restrictions still apply): write",
        env.GZX_ALLOW_WRITE === "1", "send", env.GZX_ALLOW_SEND === "1");
    }
  } catch { problem("Cannot inspect standard " + client + " config. Check setup preview."); }
  process.env.GZX_CONNECTION_FILE = connection;
  let names: Set<string>;
  try {
    names = new Set((await catalog()).map(t => t.name));
    console.log("Live extension tools", names.size);
  } catch (error) {
    if (error instanceof Refusal) throw new Error("GZX XPI and MCP versions differ. Install a matching pair.");
    throw new Error("Live bridge unavailable. Check Thunderbird, profile, extension version and connection permissions.");
  }
  for (const name of ["listAccounts","listFolders","searchMessages","getMessage","listCalendars","listEvents"])
    if (!names.has(name)) problem("Tool unavailable: " + name);
  try {
    const rows = await health(call);
    console.log("Accessible accounts with identities", rows.length);
    rows.forEach((row, i) => {
      const status = row.providerConfirmed ? "provider confirmed" : row.freshness === "offline" ?
        "offline" : row.freshness === "local" ? "local only" : "provider unconfirmed";
      console.log("Account", i+1, row.type.startsWith("owl") ? "Owl" : "other", status);
      if (row.status !== "loaded") problem("Cannot confirm inbox refresh.");
    });
  } catch { problem("Account checks failed. Check account visibility and folder access."); }
  try {
    const calendars = await call("listCalendars", {});
    if (!Array.isArray(calendars)) throw new Error();
    console.log("Visible calendars", calendars.length);
    const now = Date.now();
    const events = await call("listEvents", {startDate:new Date(now).toISOString(),
      endDate:new Date(now + 86400000).toISOString(), maxResults:1});
    if (!Array.isArray(events)) throw new Error();
    console.log("Calendar read OK");
  } catch { problem("Calendar check failed. Check calendar visibility and permissions."); }
  if (!ok) process.exitCode = 1;
  else console.log("Checks passed. Restart the MCP client if its tool catalog is stale.");
}
