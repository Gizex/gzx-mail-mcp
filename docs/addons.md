# Thunderbird Add-ons · 1.0.0

[Download 1.0.0 from GitHub](https://github.com/Gizex/gzx-mail-mcp/releases/download/v1.0.0/GZX-Mail-MCP.xpi) for Thunderbird desktop 153.9–162.x. The [Thunderbird Add-ons listing](https://addons.thunderbird.net/en-US/thunderbird/addon/gzx-mail-mcp-reader/) has a separate review process and may still offer 0.6.1. Check its version before installing. For 0.6.1 use the [matching Windows companion](https://github.com/Gizex/gzx-mail-mcp/blob/v0.6.1/docs/store.md) or [migrate to 1.0.0](store.md#migration-and-rollback). Both versions use `gzx-mail-store@gizex.github.io`.

## English listing

**MCP Server for Thunderbird · GZX Mail**

Connect an AI assistant to Thunderbird mail and calendars. Search, prepare meetings and draft replies with one extension. No separate background app.

Which customers still need a reply? What did you promise last week? What should you read before tomorrow’s meeting? Ask your local MCP client to review Inbox, Sent and your calendar together and cite the source messages.

1. Install the extension and keep Thunderbird open.
2. Share one mailbox or calendar for reading and create a client key.
3. Connect your local MCP client using the address and key from settings. A client supporting Streamable HTTP and bearer authentication is required.

On Windows, optionally confirm adding the server to a supported client's default settings. The backup beside an existing file may contain other secrets. Supply your key separately.

For advanced use, enable the entire profile, including attachments, contacts and future accounts. Changes and sending are separate choices. With permission a client can delete data or send files without asking again. All keys share those permissions. Revoke individual keys at any time. Thunderbird requires full system access for the privileged APIs. The endpoint uses HTTP on this computer. Your AI provider may receive data from your client. Exchange requires a licensed Owl installation. [Setup and rollback](https://github.com/Gizex/gzx-mail-mcp/blob/main/docs/store.md) · [Privacy](https://github.com/Gizex/gzx-mail-mcp/blob/main/PRIVACY.md)

## Описание на русском языке

**MCP-сервер для Thunderbird · GZX Mail**

Подключите ИИ-помощника к почте и календарям Thunderbird. Поиск писем, подготовка встреч и ответов в одном расширении. Отдельная программа не требуется.

Кому пора ответить? Что вы обещали на прошлой неделе? Какие письма прочитать перед встречей? Попросите помощника сопоставить входящие, отправленные письма и расписание и дать ссылки на источники.

1. Установите расширение и оставьте Thunderbird открытым.
2. Разрешите чтение одного ящика или календаря и создайте ключ.
3. Укажите в локальном MCP-клиенте адрес и ключ из настроек. Нужна поддержка Streamable HTTP и авторизации Bearer.

В Windows можно отдельно подтвердить добавление сервера в стандартные настройки поддерживаемого клиента. Копия рядом с существующим файлом может содержать секреты других сервисов. Сам ключ передайте отдельно.

Для вложений и контактов разрешите доступ ко всему профилю. В него войдут и будущие аккаунты. Изменения и отправка включаются отдельно. Если вы их разрешите, клиент сможет удалять данные или отправлять файлы без дополнительного подтверждения. Права общие для всех ключей. Каждый ключ можно отозвать отдельно. Для привилегированных API нужен полный системный доступ. Сервер работает по HTTP на вашем компьютере. Клиент может отправлять данные провайдеру ИИ. Для Exchange нужен отдельный Owl с лицензией. [Инструкция](https://github.com/Gizex/gzx-mail-mcp/blob/main/docs/store.md#установка) · [Конфиденциальность](https://github.com/Gizex/gzx-mail-mcp/blob/main/PRIVACY.md#русский)

## Review preparation

- Confirm both descriptions match the candidate XPI, supported Thunderbird versions and actual permission prompts. Set the public links only after the corresponding 1.0.0 documents are available. Keep any live 0.6.x listing pointed at that version's files until the update goes live.
- Provide the matching review source ZIP and [build steps](../CONTRIBUTING.md). Identify bundled code, third-party licenses, OCR models and WebAssembly, including source provenance and build instructions for any binaries required by the current [review policy](https://thunderbird.github.io/atn-review-policy/). Verify the policy and size limits before submission. Acceptance of the previous version does not cover these changes.
- Explain that privileged APIs operate on selected or full-profile sources, expose the authenticated loopback server, store duplicate-send reservations and export selected documents under the profile. Document the optional Windows `gzxSetup` Experiment, its fixed client paths, confirmation, backups and refusal to replace an existing entry. Include the current [privacy policy](../PRIVACY.md).
- Test in a private disposable profile with synthetic data. Check access before grants, after granting a single source, after key revocation and after restart. Test denied changes, wrong origin, wrong host, invalid tokens and an occupied port. Use only controlled test accounts for outgoing mail.
- Prepare screenshots of mailbox selection, connected status and key revocation with invented accounts. Omit tokens, account IDs and private attachments. Use the [sample briefing](assets/demo.svg) as an illustration and label it as such.
- Mark other Thunderbird versions, Linux and macOS supported only after testing installation, restart, read, calendar, permissions and rollback on each. Test both native builds and sandboxed packages where offered.

See [the release demo](launch.md).
