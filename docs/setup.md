> **Legacy 0.4.x only.** For 0.6.0 see [installation, access and rollback](store.md). The old updater cannot switch extension IDs.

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

Restart the client once to load the new MCP build. The everyday catalog
can be listed before Thunderbird is ready. Once Thunderbird starts, call
`listAccounts` in that same session. If the read fails, check the profile,
active XPI version and connection file. Never share its contents.
For additional full-mode tools refresh the catalog after Thunderbird starts.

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

## Doctor

With Thunderbird running, run `gzx-mail-mcp doctor --client codex`. For another
client choose the same name as in setup. Use `--profile PATH` whenever profile
selection is ambiguous. Doctor compares the standard setup entry to this
installation and profile without launching the configured command. Custom
TOML layouts, wrappers and environment overrides may need manual inspection.

Doctor reads add-on metadata, checks the authenticated local extension,
requests an Inbox refresh for each accessible account with identities and
checks calendar access over the next 24 hours. It prints counts and statuses
without printing message text, tokens or addresses. No test mail is sent.
An Owl refresh can complete locally with provider freshness unconfirmed.
Configured write and send flags do not prove that a specific operation is
permitted. An exit code of 1 means at least one check needs attention.

If the live bridge works but tools are missing in a current conversation,
check the client's enabled MCP servers and tool filters. Restart the client
and check a new conversation before editing the Thunderbird profile.

## Update and rollback

Use the CLI from the installed `node_modules/gzx-mail-mcp` package at
version 0.4.0 or later. For older versions, install a matched pair first.
The updater requires Python 3.11+ (`python` on Windows or `python3` elsewhere)
to inspect archive contents. It never runs downloaded scripts or npm hooks.

```sh
gzx-mail-mcp update --with-skill
gzx-mail-mcp update --with-skill --version X.Y.Z --apply
```

The first command previews the latest GitHub release. Review the release
and replace X.Y.Z with that exact version. Only install releases you trust.
Close Thunderbird and every MCP client before applying. Setup checks the
process list and refuses updates if Thunderbird appears to be running.
Omit `--with-skill` from both commands to leave the shared skill untouched.
The flag updates an existing unmodified shared copy. Use `setup --skill-only`
afterward for a first installation. Select a custom profile with `--profile PATH`.

For an offline update use `--bundle DIR` instead of `--version X.Y.Z` on both
commands. Supply only trusted release assets in DIR, including SHA256SUMS,
the XPI and the tgz. The updater checks both digests. Checksums shipped
alongside the downloads detect corruption but do not authenticate a publisher.

The updater requires a Thunderbird 162.x profile, a matching installed
`extensions/gzx-mail@gizex.github.io.xpi` and, if active, the tested Owl
1.6.2. It replaces package files in place. If dependencies, command paths,
scripts or compatibility requirements change, use a fresh installation.
It does not modify the enclosing npm project's dependency pins or lockfile.
Reinstalling from an older lockfile can revert the Node package independently
of the extension. Keep the installation directory dedicated to this tool.

Before replacing files, the updater prints a backup directory under
`~/.gzx-mail-mcp/backups`. Keep it private. This backup covers the affected
package, XPI and optional skill files only. It does not include the mailbox
or replace a profile backup. After updating, start Thunderbird, run doctor
and restart the clients. To undo the update with the applications closed,
provide the exact backup directory from the same installation and profile.

```sh
gzx-mail-mcp rollback --backup DIR
gzx-mail-mcp rollback --backup DIR --apply
```

Rollback checks backup integrity and refuses to overwrite subsequent edits.
After a failed write, the updater attempts to undo changes automatically.
If interrupted, keep the applications closed and check the rollback preview.
