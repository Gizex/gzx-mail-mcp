# GZX Mail 1.0.1 for Thunderbird

[Install from Thunderbird Add-ons](https://addons.thunderbird.net/en-US/thunderbird/addon/gzx-mail-mcp-reader/) · [First connection](store.md) · [Update or migrate](store.md#migration-and-rollback) · [Русский](README-ru.md)

Which messages still need a reply? Which answers are you waiting for? Ask an MCP client to compare Inbox and Sent, cite each source and flag gaps in synchronization. The server runs inside Thunderbird. Start with a single read-only mailbox. Your client may transmit results to its AI provider.

## Try the demo

[Open the interactive demo](https://gizex.github.io/gzx-mail-mcp/demo.html) in your browser. Select Play or step through the example with the arrows. It uses synthetic data. [View the example briefing](assets/demo.svg).

## Try your own briefing

1. Follow the [setup guide](store.md). Review the shared sources and give your client a separate key. All keys share the same permissions.
2. Ask “Which mailboxes can you see?” Compare the result with your selection in Thunderbird.
3. Ask “Compare the last week of Inbox and Sent. Separate replies I owe from replies I’m waiting for. Cite dates and original messages. Flag incomplete folders. Keep everything read-only.”
4. Open the original messages and check the latest replies. A message in Sent alone cannot establish delivery.
5. To disconnect this client, revoke its key and check that a fresh request fails.

## Share feedback

[Report a setup issue](https://github.com/Gizex/gzx-mail-mcp/issues) with the operating system, Thunderbird version, client version and the step that failed. Use invented examples. Leave out mail, names, keys, settings and backups. Report security concerns [privately](../SECURITY.md).
