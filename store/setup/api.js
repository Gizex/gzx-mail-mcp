"use strict";
// Only the options page uses this Experiment. Each entry has a fixed path and
// fixed, secret-free content. No path, command or template comes from a caller.
var gzxSetup = class extends ExtensionCommon.ExtensionAPI {
  getAPI() {
    const paths = new Map([
      ["codex",[".codex","config.toml"]],
      ["cursor",[".cursor","mcp.json"]],
      ["vscode",["Code","User","mcp.json"]],
      ["claude",[".claude.json"]],
      ["gemini",[".gemini","settings.json"]],
      ["opencode",[".config","opencode","opencode.json"]]
    ]);
    const endpoint = "http://127.0.0.1:17831/mcp";
    const object = value => value !== null && typeof value === "object" && !Array.isArray(value);
    function merge(client,text) {
      const newline = text.includes("\r\n") ? "\r\n" : "\n";
      if (client === "codex") {
        if (/gzx_mail/i.test(text)) return {status:"exists"};
        // Never append inside a multi-line string or to inline server tables.
        if (/"""|'''|^\s*(?:["']?mcp_servers["']?\s*=|\[\[\s*mcp_servers)/m.test(text))
          return {status:"invalid"};
        return {next:text+(text ? newline+newline : "")+[
          "[mcp_servers.gzx_mail]",'url = "'+endpoint+'"','bearer_token_env_var = "GZX_MAIL_TOKEN"',""
        ].join(newline)};
      }
      const data = text ? JSON.parse(text) : {};
      // Round-trip only strict JSON. Do not silently drop comments, repeated
      // keys, precision, or unsupported syntax from another application's file.
      if (!object(data) || (text && text.replace(/"(?:[^"\\]|\\.)*"|\s+/g,m=>m[0]==='"'?m:"") !== JSON.stringify(data)))
        return {status:"invalid"};
      const table = client==="vscode" ? "servers" : client==="opencode" ? "mcp" : "mcpServers";
      if (!Object.hasOwn(data,table)) data[table]={};
      let servers=data[table];
      if (!object(servers)) return {status:"invalid"};
      if (client==="opencode") {
        if (Object.hasOwn(servers,"gzx_mail")) return {status:"exists"};
        if (!Object.hasOwn(servers,"servers")) {
          if (Object.keys(servers).length) return {status:"conflict"};
          servers.servers={};
        }
        servers=servers.servers;
        if(!object(servers)) return {status:"invalid"};
      }
      if (Object.hasOwn(servers,"gzx_mail")) return {status:"exists"};
      const env="GZX_MAIL_"+client.toUpperCase()+"_TOKEN";
      let value="$"+"{"+env+"}";
      if (client==="cursor") value="$"+"{env:"+env+"}";
      if (client==="opencode") value="{env:"+env+"}";
      if (client==="vscode") {
        if(!Object.hasOwn(data,"inputs")) data.inputs=[];
        if (!Array.isArray(data.inputs) || data.inputs.some(x=>x?.id==="gzx-mail-token")) return {status:"conflict"};
        data.inputs.push({id:"gzx-mail-token",type:"promptString",description:"GZX Mail token",password:true});
        value="$"+"{input:gzx-mail-token}";
      }
      const headers={Authorization:"Bearer "+value};
      servers.gzx_mail=client==="gemini" ? {httpUrl:endpoint,headers} :
        client==="cursor" ? {url:endpoint,headers} :
        client==="opencode" ? {type:"remote",url:endpoint,oauth:false,headers} :
        {type:"http",url:endpoint,headers};
      return {next:JSON.stringify(data,null,2).replaceAll("\n",newline)+newline};
    }
    function check(file,dir) {
      if(file.isSymlink() || !(dir?file.isDirectory():file.isFile()) ||
         !file.target || file.target.toLowerCase()!==file.path.toLowerCase()) throw Error("Unsafe configuration path");
    }
    function resolve(client,create=false) {
      const file=Services.dirsvc.get(client==="vscode"?"AppData":"Home",Ci.nsIFile).clone();
      check(file,true);
      const parts=paths.get(client);
      for (const part of parts.slice(0,-1)) {
        file.append(part);
        if (!file.exists() && create) file.create(Ci.nsIFile.DIRECTORY_TYPE,0o700);
        if (file.exists()) check(file,true);
      }
      file.append(parts.at(-1));
      return file;
    }
    async function read(file) {
      if(!file.exists()) return null;
      check(file,false);
      if(file.fileSize>4*1024*1024) throw Error("Configuration too large");
      const size=file.fileSize;
      const value=await IOUtils.readUTF8(file.path);
      if (size!==file.fileSize || value.includes("\uFFFD")) throw Error("Configuration changed");
      return value;
    }
    let pending, busy=false;
    const uuid=()=>Services.uuid.generateUUID().toString().slice(1,-1);
    return {gzxSetup:{
      async preview(client) {
        pending=undefined;
        if(Services.appinfo.OS!=="WINNT" || !paths.has(client)) return {status:"unsupported",path:""};
        let path="";
        try {
          const file=resolve(client);
          path=file.path;
          if(client==="opencode" && await IOUtils.exists(path+"c"))return {status:"conflict",path};
          const before=await read(file);
          const input=before??"";
          const bom=input.startsWith("\uFEFF")?"\uFEFF":"";
          const result=merge(client,input.slice(bom.length));
          if(result.status) return {status:result.status,path};
          const ticket=uuid();
          pending={ticket,client,path,before,next:bom+result.next,until:Date.now()+120000};
          return {status:"ready",path,ticket,backup:before!==null};
        } catch { return {status:"invalid",path}; }
      },
      async install(client,ticket) {
        const job=pending;
        pending=undefined;
        if(busy || !job || job.ticket!==ticket || job.client!==client || Date.now()>=job.until)
          return {status:"changed",path:""};
        const {path,before,next}=job;
        const tmp=path+".gzx-"+uuid(),backup=path+".gzx-backup-"+uuid();
        let staged=false,moved=false;
        busy=true;
        try {
          const file=resolve(client,true);
          if(file.path!==path || await read(file)!==before || (client==="opencode" && await IOUtils.exists(path+"c")))
            return {status:"changed",path};
          await IOUtils.writeUTF8(tmp,next,{mode:"create",permissions:0o600});
          staged=true;
          if(before!==null) {
            await IOUtils.move(path,backup,{noOverwrite:true});
            moved=true;
            const saved=file.clone();
            saved.leafName=backup.slice(backup.lastIndexOf("\\")+1);
            if(await read(saved)!==before) return {status:"changed",path};
          }
          await IOUtils.move(tmp,path,{noOverwrite:true});
          staged=moved=false;
          return {status:"installed",path};
        } catch { return {status:"error",path}; }
        finally {
          try {
            if(moved) await IOUtils.move(backup,path,{noOverwrite:true});
          } catch { /* Never replace a competing writer. The original remains in the backup. */ }
          try { if(staged) await IOUtils.remove(tmp); }
          catch { /* Cleanup failure must not replace the original error. */ }
          busy=false;
        }
      }
    }};
  }
};
