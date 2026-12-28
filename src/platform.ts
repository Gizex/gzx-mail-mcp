import { mkdir, open } from "node:fs/promises";
import { join } from "node:path";
export { isAbsolute } from "node:path";
export { createHash, randomUUID } from "node:crypto";

export async function reserveKey(dir:string,key:string) {
  await mkdir(dir,{recursive:true,mode:0o700});
  const handle=await open(join(dir,key),"wx",0o600);
  await handle.close();
}
