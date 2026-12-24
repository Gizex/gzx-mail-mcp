# Thunderbird Add-ons submission · GZX Mail MCP Reader

Submit only **GZX-Mail-Reader.xpi**, ID `gzx-mail-store@gizex.github.io`. This is the separate Reader channel. The full edition remains on GitHub. No store approval is implied. Use the matching language paragraphs of [Reader privacy](../PRIVACY.md) in ATN's privacy fields.

## English listing

**GZX Mail MCP Reader**
Read selected Thunderbird mail and calendars in Codex. Requires a free local Windows x64 companion.

Find correspondence that might need a reply, look up commitments and check tomorrow’s agenda. Choose which accounts and calendars to share. Revoke access in settings. Reader cannot send mail or edit your mailbox through MCP. It requires full system access for its Thunderbird calendar integration.

Requires Thunderbird 162.x and a trusted Windows user account. Install the [companion and setup guide](https://github.com/Gizex/gzx-mail-mcp/blob/main/docs/store.md) separately. Local programs running as your user can request selected data. Your AI client may transmit results to cloud services and may require a paid plan. Search can fetch full messages from your provider. Results may be incomplete. Encrypted bodies are withheld. This beta does not include dedicated Exchange features.

## Описание

**GZX Mail MCP Reader**
Читайте выбранную почту и календари Thunderbird в Codex. Нужна бесплатная локальная программа для Windows x64.

Находите переписку, где могли пропустить вопрос, проверяйте обещания и расписание на завтра. Выберите ящики и календари для доступа. Разрешение можно отозвать в настройках. Через MCP нельзя отправлять письма или изменять почту. Для чтения календаря расширению требуется полный системный доступ.

Нужен Thunderbird 162.x. Установите [локальную программу по инструкции](https://github.com/Gizex/gzx-mail-mcp/blob/main/docs/store.md#установка). Программы вашей учётной записи Windows смогут запрашивать выбранные данные. ИИ-клиент может передавать их в облако и требовать подписку. При поиске Thunderbird может скачивать письма целиком. Результаты могут быть неполными. Тексты зашифрованных писем скрыты. В бета-версии нет специальных функций Exchange.

## Reviewer notes

- The XPI contains readable source, no third-party libraries or generated code. From the release tag run `node scripts/store.mjs` with Node 22.18. The script packages store/ and the project icons and license without transpilation. To rebuild the separate Windows helper run `npm ci --ignore-scripts`, `npm run build`, then `python scripts/store-setup.py` with Python 3.13. This downloads a checksum-pinned Node.js distribution. See [setup and rollback](store.md).
- The [standard Thunderbird 162 APIs](https://webextension-api.thunderbird.net/en/mv2/) provide accounts, folders and messages. The sole Experiment lists calendars and reads bounded occurrences because this Thunderbird version lacks a standard calendar interface. It provides no network, filesystem or execution API. The Node companion is separate from the XPI. Native Messaging restricts the host to the Reader ID. No HTTP server, message writes, send or credential access.
- Use an isolated Windows account with a test Thunderbird profile, local folders containing a synthetic unencrypted email and a local calendar with a test appointment. No paid mailbox or cloud model is required. Start the installed node.exe with dist/store-server.js in an MCP stdio client. Before consent, tool discovery works but reads fail. Grant one account and calendar. Check listAccounts, listFolders, mail_search with query empty and folderPath from listFolders, getMessage with the returned ID and calendar_agenda for the appointment window. Revoke access. Check that reads stop.
- See [ATN policy](https://thunderbird.github.io/atn-review-policy/) and [reviewer guidance](https://addons-reviewer-guide.thunderbird.net/add-on-review-guide).
