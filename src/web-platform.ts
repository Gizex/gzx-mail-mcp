import { sha256 } from "@noble/hashes/sha2.js";
import { bytesToHex } from "@noble/hashes/utils.js";

declare const browser:{gzxLedger:{reserve(key:string):Promise<boolean>}};

export function createHash(algorithm:string) {
  if (algorithm !== "sha256") throw new Error("Unexpected digest");
  return { update(data:string) {
    return {digest(format:string) {
      if (format !== "hex") throw new Error("Unexpected digest format");
      return bytesToHex(sha256(new TextEncoder().encode(data)));
    }};
  }};
}

export const randomUUID=()=>crypto.randomUUID();
export const isAbsolute=(path:string)=>/^(?:[a-z]:[\\/]|[\\/])/i.test(path);

export async function reserveKey(_dir:string,key:string) {
  if (await browser.gzxLedger.reserve(key)!==true) throw new Error("Reservation failed");
}
