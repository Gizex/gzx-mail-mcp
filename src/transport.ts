import { readFileSync } from "node:fs";
import { Refusal } from "./mail.js";
import { request } from "node:http";
import { readFile, lstat } from "node:fs/promises";
import { isAbsolute } from "node:path";
import { randomUUID } from "node:crypto";
import { ToolSchema } from "@modelcontextprotocol/sdk/types.js";
import { z } from "zod";
import type { Call } from "./mail.js";

export const version: string = JSON.parse(readFileSync(new URL("../package.json", import.meta.url), "utf8")).version;
const connection = z.object({
  product: z.literal("gzx-mail-mcp"), version: z.string().max(64),
  port: z.number().int().min(1024).max(65535), token: z.string().regex(/^[a-f0-9]{64}$/)
});

async function rpc(method: string, params: unknown, timeoutMs = 150000) {
  const path = process.env.GZX_CONNECTION_FILE;
  if (!path || !isAbsolute(path)) throw new Error("Missing GZX_CONNECTION_FILE");
  const stat = await lstat(path);
  if (!stat.isFile() || stat.size > 4096 || (process.platform !== "win32" &&
    (stat.uid !== process.getuid?.() || (stat.mode & 0o077)))) throw new Error("Unsafe connection file");
  const {port, token, version: installed} = connection.parse(JSON.parse(await readFile(path, "utf8")));
  if (installed !== version) throw new Refusal("GZX Mail XPI and MCP versions differ. Run gzx-mail-mcp doctor and install the matching pair.");
  const id = randomUUID();
  const body = Buffer.from(JSON.stringify({jsonrpc:"2.0", id, method, params}));
  if (body.length > 32 * 1024 * 1024) throw new Error("Request too large");
  // Fixed loopback target. Never follow redirects or replay a mutation.
  const bytes = await new Promise<Buffer>((resolve, reject) => {
    const req = request({host:"127.0.0.1", port, method:"POST", agent:false,
      signal: AbortSignal.timeout(timeoutMs),
      headers: {"Content-Type":"application/json", "Content-Length":body.length, Authorization:"Bearer " + token}
    }, res => {
      res.on("error", reject);
      if (res.statusCode !== 200) { res.destroy(); reject(new Error("Backend refused request")); return; }
      const chunks: Buffer[] = [];
      let total = 0;
      res.on("data", (buf: Buffer) => {
        total += buf.length;
        if (total > 64 * 1024 * 1024) res.destroy(new Error("Response too large"));
        else chunks.push(buf);
      });
      res.on("end", () => resolve(Buffer.concat(chunks)));
    });
    req.on("error", reject);
    req.end(body);
  });
  const response = JSON.parse(bytes.toString("utf8"));
  if (response.jsonrpc !== "2.0" || response.id !== id || response.error) throw new Error("RPC failed");
  return response.result;
}

export async function catalog(timeoutMs?: number) {
  return z.array(ToolSchema).parse((await rpc("tools/list", {}, timeoutMs)).tools);
}

export const call: Call = async (name, args) => {
  const result = await rpc("tools/call", {name, arguments: args});
  if (result.isError || result.content?.[0]?.type !== "text") throw new Error("Invalid response");
  const data = JSON.parse(result.content[0].text);
  if (data?.error) throw new Error("Extension refused operation");
  if (result.content.length > 1) return {...data, inlineContent: result.content.slice(1)};
  return data;
};
