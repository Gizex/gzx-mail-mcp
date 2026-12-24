# Thunderbird Add-ons · GZX Mail MCP 0.6.0

Update the [existing listing](https://addons.thunderbird.net/en-US/thunderbird/addon/gzx-mail-mcp-reader/) for `gzx-mail-store@gizex.github.io`. Reader 0.5.0b1 and 0.6.0 share this ID. The older 0.4.2 extension has a different ID. Check the listing for the actual published version and review status.

Submit [GZX-Mail-MCP.xpi](https://github.com/Gizex/gzx-mail-mcp/releases/download/v0.6.0/GZX-Mail-MCP.xpi) and [GZX-Mail-Source.zip](https://github.com/Gizex/gzx-mail-mcp/releases/download/v0.6.0/GZX-Mail-Source.zip). Select **Yes** for source code because the packager combines Experiment fragments. Provide the full matching 0.6.0 section of the [privacy policy](../PRIVACY.md) for each locale. Use the MIT/X11 license. The [Windows companion](https://github.com/Gizex/gzx-mail-mcp/releases/download/v0.6.0/GZX-Mail-Setup-Windows.zip) is a separate download.

## English listing

**GZX Mail MCP**

Connect Thunderbird to Codex or another MCP client. Search mail, plan meetings and optionally send through Exchange via Owl. Requires Thunderbird 162.x and the free Windows x64 companion.

Check which messages need a reply and what you promised last week. Share selected mailboxes and calendars for reading, or explicitly allow the entire profile, including original messages, attachments, contacts and future accounts. Encrypted content stays hidden.

Open GZX Mail settings, download and extract the companion ZIP, run setup.cmd, choose permissions and restart Codex. If upgrading Reader, update the companion too. Existing selections do not enable additional access. See [setup and rollback](https://github.com/Gizex/gzx-mail-mcp/blob/main/docs/store.md).

Full-profile mode offers separate permissions for changes and sending. Clients can edit or delete data, save attachments and send local files without further confirmation when authorized. Meeting updates and filters can notify others. Revoke access in settings. The extension needs full system access for privileged Thunderbird APIs. Only use it on a trusted computer. Programs running as your OS user can exercise these permissions. AI clients may send results to cloud providers and may charge for use. Exchange requires a separately configured and licensed Owl installation. Owl is not included.

## Описание

**GZX Mail MCP**

Подключите Thunderbird к Codex или другому MCP-клиенту. Ищите письма, планируйте встречи и при желании отправляйте почту через Owl для Exchange. Нужны Thunderbird 162.x и бесплатная программа для Windows x64.

Узнайте, кому вы ещё не ответили и что обещали на прошлой неделе. Откройте для чтения выбранные ящики и календари или разрешите доступ ко всему профилю, включая исходные письма, вложения, контакты и будущие аккаунты. Зашифрованное содержимое скрыто.

В настройках GZX Mail скачайте ZIP, распакуйте его, запустите setup.cmd, выберите разрешения и перезапустите Codex. При переходе с Reader обновите и локальную программу. Прежние настройки не открывают дополнительные возможности. См. [установку и откат](https://github.com/Gizex/gzx-mail-mcp/blob/main/docs/store.md#установка).

Для всего профиля доступны отдельные разрешения на изменения и отправку. С ними клиенты могут менять и удалять данные, сохранять вложения и отправлять локальные файлы без повторного подтверждения. Изменения встреч и фильтры могут уведомлять других людей. Отозвать разрешения можно в настройках. Для привилегированных API Thunderbird нужен полный системный доступ. Используйте дополнение только на доверенном компьютере. Программы под вашей учётной записью ОС могут пользоваться выданными разрешениями. ИИ-клиенты могут передавать данные в облако и требовать оплаты. Для Exchange нужен отдельно установленный и настроенный Owl с лицензией.

## Reviewer notes

1. Extract the source ZIP and run `node scripts/store.mjs` from its root with Node.js 22.18.0. No npm installation is required for the XPI. Compare `dist/store/GZX-Mail-MCP.xpi` with the submission. The packager expands local fragments into readable `full.js`. It excludes the legacy HTTP transport. The add-on includes upstream and project MIT licenses.
2. For the separate Windows companion, see [the release source](https://github.com/Gizex/gzx-mail-mcp/tree/v0.6.0). Use `npm ci --ignore-scripts`, `npm run build` and `python scripts/store-setup.py` with Python 3.13. The build downloads a checksum-pinned Node.js distribution. The setup program configures the user’s native host and Codex. See [setup and rollback](store.md).
3. Scoped reading uses standard Thunderbird APIs for mail and the calendar Experiment for bounded occurrences. The full-profile Experiment reuses native Thunderbird implementations for mail, direct compose, provider access, calendars, filters and contacts. Review the broader privilege boundary in `extension/full-native.inc` and the assembled `full.js`. Native Messaging is restricted to the store extension ID. The extension connects only after access is granted. No HTTP listener is required.
4. Use an isolated Windows user and disposable Thunderbird profile containing a test mailbox and calendar with synthetic messages and appointments. No cloud model is required. Run setup.cmd. Launch `%LOCALAPPDATA%\GZX-Mail-Store\node.exe` with the absolute path to `dist\store-server.js` in that directory from an MCP stdio client. Discovery works before consent, reads fail. Select one mailbox and calendar. Test `listAccounts`, `listFolders`, `mail_search` with empty query and folderPath, `getMessage` with matching messageId and folderPath, and `calendar_agenda` with ISO timestamps.
5. Switch to the entire profile with both optional permissions off. Verify reads and refusal of changes and sending. Enable changes only and test a disposable draft. Never send to real recipients. Exchange-specific testing requires a configured Owl test account. An optional Send Later check runs only with both additional permissions enabled. Revoke access and check reads stop. Close Thunderbird and Codex before rollback.

[ATN policy](https://thunderbird.github.io/atn-review-policy/) · [Reviewer guidance](https://addons-reviewer-guide.thunderbird.net/add-on-review-guide)
