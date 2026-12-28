"use strict";
// Single-purpose export. No path supplied by an attachment or MCP client.
var gzxDocuments = class extends ExtensionCommon.ExtensionAPI {
  getAPI() {
    function regular(file, directory) {
      if (!file.isReadable() || file.isSymlink() || !(directory ? file.isDirectory() : file.isFile()))
        throw Error("Invalid destination.");
      if (Services.appinfo.OS === "WINNT" &&
          (!file.target || file.target.toLowerCase() !== file.path.toLowerCase()))
        throw Error("Redirected path.");
    }
    return {gzxDocuments: {
      async save(file,grants) {
        if (grants?.full !== true || grants?.write !== true) throw Error("Missing write access.");
        const {category,sha256,extension,data} = file;
        if (![category,sha256,extension,data].every(v=>typeof v==="string") ||
            !/^[A-Za-z0-9_-]{1,48}$/.test(category) || !/^[a-f0-9]{64}$/.test(sha256) ||
            !/^(?:pdf|docx|xlsx|png|jpg|jpeg|tif|tiff)$/.test(extension) ||
            !data || data.length > 16*1024*1024) throw Error("Invalid document.");
        const bytes=Uint8Array.fromBase64(data);
        if(!bytes.length || bytes.length>12*1024*1024)throw Error("Invalid document.");
        const hash=Cc["@mozilla.org/security/hash;1"].createInstance(Ci.nsICryptoHash);
        hash.init(hash.SHA256);
        hash.update(bytes,bytes.length);
        const digest=Array.from(hash.finish(false),v=>v.charCodeAt(0).toString(16).padStart(2,"0")).join("");
        if(digest!==sha256)throw Error("Digest mismatch.");
        const target=Services.dirsvc.get("ProfD",Ci.nsIFile).clone();
        for(const name of ["GZX Documents","category-"+category]){
          target.append(name);
          if (!target.exists()) target.create(Ci.nsIFile.DIRECTORY_TYPE,0o700);
          regular(target,true);
        }
        target.append(sha256+"."+extension);
        const alreadySaved=target.exists();
        if(alreadySaved){
          regular(target,false);
          if(target.fileSize!==bytes.length || await IOUtils.computeHexDigest(target.path,"sha256")!==sha256)
            throw Error("Existing file differs.");
        }else{
          await IOUtils.write(target.path,bytes,{mode:"create",permissions:0o600});
        }
        return {path:target.path,alreadySaved};
      }
    }};
  }
};
