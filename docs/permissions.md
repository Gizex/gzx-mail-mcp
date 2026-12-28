# Access in GZX Mail 1.0.1

Thunderbird grants the extension full system access for its privileged APIs. The extension's settings control what authenticated MCP clients may do. **All active keys share the same permissions.** Revoke unused keys before increasing access.

| Choice | What it allows |
| --- | --- |
| Selected sources | Read mail from selected accounts and events from selected calendars. Start here. |
| Entire profile | Read across current and future accounts, calendars and address books, including attachments, tasks and contacts. |
| Allow changes and deletion | With full profile access, edit data, create drafts, attach local files and save attachments to disk. |
| Allow sending mail | With full profile access, send, reply or forward, including file attachments. |
| Both action permissions | Also allow operations such as applying filters and notifying meeting attendees. |

Actions can run without another prompt. To test the boundary, ask the client to list shared sources, revoke its key and verify that a new request fails. Revocation cannot undo prior actions or remove copies saved by a client.

## Windows client configuration

[Optional setup](store.md#windows-setup) is a separate action in the add-on settings. Choosing **Set up** reads the selected client's default user file for preview. Only **Add server** authorizes writing. Existing files are backed up beside the original with the suffix `.gzx-backup-<uuid>`. Those backups may include other credentials. The new entry contains a reference to a variable or prompt. An existing `gzx_mail` entry is never replaced.

[Privacy](../PRIVACY.md) · [Security](../SECURITY.md) · [0.6.1 guide](https://github.com/Gizex/gzx-mail-mcp/blob/v0.6.1/docs/store.md) · [Legacy 0.4.2 operation preferences](https://github.com/Gizex/gzx-mail-mcp/blob/v0.4.2/docs/permissions.md)
