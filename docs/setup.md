# Set up GZX Mail MCP

Use Node 22.18+ on the machine running Thunderbird. From a checkout, run
`npm ci --ignore-scripts` and `npm run build`. Substitute `node dist/setup.js`
for `gzx-mail-mcp` below. Keep the installation in a stable location because
the generated entry uses absolute paths to Node and `dist/index.js`.
Running the command without arguments starts the stdio server.

## Choose a profile

Run `gzx-mail-mcp setup`. It reads the registered profile paths from
`profiles.ini`, the last Thunderbird version from `compatibility.ini` and the
add-on versions and activation flags from `extensions.json`. It checks whether
the connection file exists without reading the secret or opening a connection.
These are offline hints. The metadata can be stale.

With multiple profiles or a custom location, append `--profile "/path/to/profile"`
to each setup command. Use the folder shown in Thunderbird under Help →
Troubleshooting Information → Profile Folder. On Windows use the roaming
profile, not the local cache. Setup never edits Thunderbird profiles.

## Install the extension

1. Use Thunderbird 162.x. For Exchange, configure [Owl](https://www.beonex.com/owl/)
   and sign in first. Owl 1.6.2 is the tested version. Other accounts can run
   without Owl.
2. Back up the profile. Obtain the matching `gzx-mail-<version>.xpi` from
   [Releases](https://github.com/Gizex/gzx-mail-mcp/releases) or build from
   reviewed sources with `python3 scripts/package.py`. This Experiment extension
   runs with privileged access. Only install a build you trust.
3. In Thunderbird, open Add-ons and Themes → Extensions → gear → Install Add-on
   From File. Select the XPI and review the prompts. Restrict allowed accounts
   and tools in GZX Mail options. Keep Thunderbird open and rerun setup.
   Treat `gzx-mail-mcp/connection.json` like a password.

## Configure one client at a time

```sh
gzx-mail-mcp setup --client codex
gzx-mail-mcp setup --client codex --apply
```

The first command previews only the new entry and its destination. Close the
client before applying. Select the intended client using the table below.

| Client | Default user config |
| --- | --- |
| [codex](https://developers.openai.com/codex/mcp/) | `~/.codex/config.toml` or `CODEX_HOME/config.toml` |
| [cursor](https://cursor.com/docs/context/mcp) | `~/.cursor/mcp.json` |
| [claude](https://modelcontextprotocol.io/docs/develop/connect-local-servers) | `%APPDATA%/Claude/claude_desktop_config.json` on Windows or `~/Library/Application Support/Claude/claude_desktop_config.json` on macOS |
| [opencode](https://opencode.ai/docs/mcp-servers/) | `~/.config/opencode/opencode.json` or under `XDG_CONFIG_HOME` |

OpenCode uses `mcp.servers`. For older versions with servers directly under
`mcp`, append `--legacy-opencode`. For JSONC or custom config paths, merge
the preview manually. Verify your client's actual config path before applying.

The default entry sets both write and send flags to `0`. To opt into full
access, add `--full` to **both** commands. This sets `GZX_MODE=full`,
`GZX_ALLOW_WRITE=1` and `GZX_ALLOW_SEND=1`. Only use this with a trusted client
and require confirmation for outbound and destructive actions. Extension
restrictions still apply.

Setup creates a private sibling `.bak` before replacing an existing config.
Keep backups confidential. JSON is reformatted. Codex TOML is appended
without parsing the entire file. Setup refuses an existing `gzx_mail` entry.
To change it, edit that entry using the new preview. To undo setup with the
client closed, restore the backup if there are no intervening edits, or remove
just the generated entry and its environment settings.

Restart the client with Thunderbird running. Check `tools/list` for the
expected extension tools and try `listAccounts`. If only local helpers appear,
verify the selected profile, active XPI version and connection file, then
restart the client. Never paste the file contents into a support request.

## Agent skill

Add `--with-skill` to both preview and apply commands to copy the bundled
skill into the current user's shared `~/.agents/skills/gzx-mail` directory.
The destination is independent of `CODEX_HOME` and the chosen MCP client.
Clients without shared skill discovery can still use the MCP server.

For an existing server use `gzx-mail-mcp setup --skill-only`, then repeat
with `--apply`. This standalone mode needs no Thunderbird profile and never
changes the client entry. You can also run `node dist/setup.js setup --skill-only`
from a built checkout. The optional read helper requires Python 3.11+ and a
trusted, enabled Codex stdio entry named `gzx_mail`. Normal MCP calls do not
require this helper.

Setup skips an existing destination, including a symlink or junction. To update,
review local edits, move your previous skill outside the skills directory and
run the standalone command again with `--apply`. For a linked installation,
update the managed source instead. To uninstall, move only the installed
`gzx-mail` directory out of the skills directory. Restore any previous copy
and restart the agent. MCP configuration and Thunderbird remain unchanged.
