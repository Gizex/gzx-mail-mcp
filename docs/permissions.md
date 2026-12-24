> **Legacy 0.4.x only.** For 0.6.0 see [installation, access and rollback](store.md). The old updater cannot switch extension IDs.

# Scoped operation permissions

The optional string preference `extensions.gzx-mail-mcp.permissions` in
Thunderbird contains JSON. It is independent of the account visibility
and tool allowlists. Leave it absent for the base extension settings.
When present, unlisted mutations and MIME exports are denied. Invalid
JSON blocks those operations. The following example permits one sender
to send and update messages, another account to receive moved messages,
and one calendar to create events.

```json
{
  "account1": ["sendMail", "updateMessage"],
  "account2": ["updateMessage"],
  "calendar:example-id": ["createEvent"],
  "contacts": ["createContact"]
}
```

Use exact low-level names and local IDs. Reply requires replyToMessage.
Draft writes need an explicit identity ID and permission for the account
holding the drafts folder. Supply explicit calendar IDs. An update across
accounts requires both scopes. The scoped policy refuses implicit bulk
destinations, virtual folder creation and applying, creating or changing
filters. Raw MIME or saved attachments require getMessage or getMessages
in the allowlist, including reads by the document worker. This is an operation
control, not a data loss prevention system. Restrict read visibility separately.
Reset the preference to remove the additional restrictions.
