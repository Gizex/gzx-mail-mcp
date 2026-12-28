# Connecting other MCP clients

Use the [1.0.0 setup guide](store.md) to create a client key and select read-only sources. In your local MCP client choose **Streamable HTTP**. Use `http://127.0.0.1:17831/mcp` and pass your key in the Authorization header as a bearer token. Prefer a client with secret storage. Check that the process making requests runs on the same computer as Thunderbird.

Verify the connection with `listAccounts`. In a fresh connection, revoke that key and confirm a new request is refused. Create a separate key for each client you keep. Revocation is per key, permissions are shared.

## Earlier releases

The old MCPB is a read-only stdio client for the previous native host. It cannot run the extension-only server or act as a direct HTTP client. A client that supports only stdio requires a different integration. [0.6.1 instructions](https://github.com/Gizex/gzx-mail-mcp/blob/v0.6.1/docs/mcpb.md).

## MCP Registry

For 1.x, the [registry entry](https://registry.modelcontextprotocol.io/v0.1/servers/io.github.Gizex%2Fgzx-mail-mcp/versions/latest) can point to the setup guide for the matching tag through [`websiteUrl`](https://github.com/modelcontextprotocol/registry/blob/v1.8.41/internal/validators/validators.go#L63-L70). Installation is manual. The XPI runs inside Thunderbird and the [remote server option](https://modelcontextprotocol.io/registry/remote-servers) requires a publicly accessible service. Keep the listener on loopback.

Maintainers can generate and validate the metadata before publishing a release.

```sh
node scripts/store.mjs
node scripts/registry.mjs
mcp-publisher validate dist/store/server.json
```

Review `dist/store/server.json` and its printed SHA-256. Attach that file and `dist/store/GZX-Mail-MCP.xpi` to the matching GitHub release. Verify that the tagged setup guide opens before manually running **Publish to MCP Registry** with the version and reviewed metadata digest. The workflow retains the MCPB checks for 0.x.
