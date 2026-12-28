# Thunderbird Add-ons

[Install and connect](store.md) · [Migration and rollback](store.md#migration-and-rollback) · [Public listing](https://addons.thunderbird.net/en-US/thunderbird/addon/gzx-mail-mcp-reader/)

## English listing

**MCP Server for Thunderbird · GZX Mail**

Connect your AI assistant to Thunderbird mail and calendars through MCP. Find messages you still owe a reply to or ask for a summary of what you agreed on before a meeting.

“I'm meeting the contractor at three. What have we agreed on, and which questions are still open?”

With GZX Mail, your assistant can find the meeting on your calendar, compare incoming messages with your replies and prepare a short brief. Ask for links to the original messages so you can check the details.

More things to try

• Look back over the past week and separate people waiting for your reply from people you’re waiting to hear from.
• Compare two versions of a contract attached to emails. Text recognition for scanned PDFs runs on your computer.
• Write a reply in chat or save it as a Thunderbird draft if you have enabled changes.

Getting started

The MCP server runs inside Thunderbird. In GZX Mail settings, choose a mailbox or calendar, allow read access and create a key for your assistant. Keep Thunderbird open.

On Windows, guided setup supports Codex, Claude Code, Cursor, VS Code, OpenCode 2 and Gemini CLI. Supply the key separately. You can also connect other local clients that support Streamable HTTP and bearer authentication. Exchange requires a licensed copy of Owl.

You control access

Start with read-only access to one mailbox. Attachments and contacts require full-profile access, including future accounts. Changes and sending are separate options. With these permissions, a client can delete data and send files without asking again. All keys share the same permissions. You can revoke individual keys at any time.

Thunderbird requests full system access for privileged features. The HTTP connection is limited to this computer and is unencrypted. Your client may send data to its AI provider. Guided setup saves a backup beside any configuration file it edits. That backup may contain credentials for other services.

Setup guide
https://github.com/Gizex/gzx-mail-mcp/blob/main/docs/store.md

Privacy
https://github.com/Gizex/gzx-mail-mcp/blob/main/PRIVACY.md

## Описание на русском языке

**MCP-сервер для Thunderbird · GZX Mail**

Подключите ИИ-помощника к почте и календарю Thunderbird через MCP. Попросите его найти письма, на которые вы ещё не ответили, или собрать к встрече все договорённости из переписки.

«У меня в три встреча с подрядчиком. О чём мы уже договорились и какие вопросы остались открытыми?»

С GZX Mail ваш помощник может найти встречу в календаре, сопоставить входящие письма с вашими ответами и подготовить краткую сводку. Попросите добавить ссылки на письма, чтобы проверить детали.

Что ещё можно поручить помощнику

• Разделить переписку за неделю на два списка — кто ждёт ответа от вас и от кого ждёте ответа вы.
• Сравнить две версии договора во вложениях и показать, что изменилось. Распознавание текста в сканах PDF работает на вашем компьютере.
• Подготовить ответ в чате или сохранить черновик в Thunderbird, если вы разрешили изменения.

Как подключить

MCP-сервер работает внутри Thunderbird. В настройках GZX Mail выберите ящик или календарь, разрешите чтение и создайте ключ для помощника. Оставьте Thunderbird открытым.

В Windows мастер поможет настроить Codex, Claude Code, Cursor, VS Code, OpenCode 2 и Gemini CLI. Ключ нужно указать отдельно. Другие локальные клиенты можно подключить вручную, если они поддерживают Streamable HTTP и авторизацию Bearer. Для Exchange требуется лицензия Owl.

Вы управляете доступом

Начните с чтения одного ящика. Для работы с вложениями и контактами нужен доступ ко всему профилю, включая будущие аккаунты. Изменения и отправка включаются отдельно. С этими правами клиент может удалять данные и отправлять файлы без повторного запроса. Все ключи дают одинаковые права. Любой ключ можно отозвать отдельно.

Для расширенных функций Thunderbird запрашивает полный системный доступ. Соединение по HTTP ограничено этим компьютером и не шифруется. ИИ-клиент может передавать данные своему провайдеру. Мастер сохраняет резервную копию изменяемого файла настроек рядом с оригиналом. Она может содержать ключи других сервисов.

Инструкция
https://github.com/Gizex/gzx-mail-mcp/blob/main/docs/README-ru.md

Конфиденциальность
https://github.com/Gizex/gzx-mail-mcp/blob/main/PRIVACY.md#русский

## Review preparation

- Confirm both descriptions match the candidate XPI, supported Thunderbird versions and actual permission prompts. Set the public links only after the corresponding documents are available.
- Provide the matching review source ZIP and [build steps](../CONTRIBUTING.md). Identify bundled code, third-party licenses, OCR models and WebAssembly, including source provenance and build instructions for any binaries required by the current [review policy](https://thunderbird.github.io/atn-review-policy/). Verify the policy and size limits before submission. Acceptance of the previous version does not cover these changes.
- Explain that privileged APIs operate on selected or full-profile sources, expose the authenticated loopback server, store duplicate-send reservations and export selected documents under the profile. Document the optional Windows `gzxSetup` Experiment, its fixed client paths, confirmation, backups and refusal to replace an existing entry. Include the current [privacy policy](../PRIVACY.md).
- Test in a private disposable profile with synthetic data. Check access before grants, after granting a single source, after key revocation and after restart. Test denied changes, wrong origin, wrong host, invalid tokens and an occupied port. Use only controlled test accounts for outgoing mail.
- Prepare screenshots of mailbox selection, connected status and key revocation with invented accounts. Omit tokens, account IDs and private attachments. Use the [sample briefing](assets/demo.svg) as an illustration and label it as such.
- Mark other Thunderbird versions, Linux and macOS supported only after testing installation, restart, read, calendar, permissions and rollback on each. Test both native builds and sandboxed packages where offered.

See [the release demo](launch.md).
