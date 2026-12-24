import { createInterface } from "node:readline";
for await (const line of createInterface({input:process.stdin})) {
  const {id,method,params} = JSON.parse(line);
  if (id == null) continue;
  const result = method === "initialize" ?
    {protocolVersion:params.protocolVersion,capabilities:{tools:{}},serverInfo:{name:"thunderbird-mcp",version:"test"}} :
    {content:[{type:"text",text:params.name==="listAccounts"?"[]":"secret-fake-token"}],isError:params.name!=="listAccounts"};
  console.log(JSON.stringify({jsonrpc:"2.0",id,result}));
}
