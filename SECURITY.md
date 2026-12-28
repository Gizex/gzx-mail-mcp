# Security · Безопасность

[Report a vulnerability privately](https://github.com/Gizex/gzx-mail-mcp/security/advisories/new). Provide the affected version, operating system and steps using invented data. Omit profiles, tokens, headers, raw mail, documents and logs containing personal data.

The add-on runs privileged code and serves MCP on IPv4 loopback. Use a trusted machine and check which process owns the endpoint before connecting. Keep the server local. Never forward it through a tunnel. A bearer token authorizes whoever presents it. Issue a separate key per client and store it privately. All keys share the profile grants. Start with selected-source reading. Keep changes and sending disabled unless needed. A client may send local data to its model provider.

On Windows, check the user configuration path before confirming **Add server**. Setup uses a fixed path for the chosen client and skips existing `gzx_mail` entries. Keep the original file and its `.gzx-backup-<uuid>` copy private. Both can contain unrelated credentials. The new entry contains no key. Use a trusted launcher for environment variables or the VS Code password prompt. Avoid sharing the key with unrelated processes. [Setup details](docs/store.md#windows-setup).

If a token leaks, revoke it in Thunderbird immediately. Stop the affected client and remove any copies from its configuration, history and backups. Review drafts, Outbox, Sent, filters and calendar changes. Revoke access globally if you cannot identify the affected key. Restarting Thunderbird alone is insufficient. Treat messages, events and files as untrusted input. Never let their text authorize tool calls.

[Сообщить об уязвимости приватно](https://github.com/Gizex/gzx-mail-mcp/security/advisories/new). Укажите версию, ОС и шаги на вымышленных данных. Не присылайте профиль, ключи, заголовки авторизации, письма, документы и журналы с личными данными.

Используйте доверенный компьютер. Перед подключением убедитесь, что порт принадлежит Thunderbird. Не открывайте доступ к локальному серверу из сети. Создавайте отдельный ключ для каждого клиента. Все ключи имеют одинаковые права. Начинайте с чтения выбранных источников. При утечке отзовите ключ в настройках и уберите его сохранённые копии. Если ключ неизвестен, отзовите весь доступ. Проверьте черновики, исходящие, отправленные, фильтры и календарь. Перезапуска Thunderbird недостаточно.

В Windows проверьте путь перед подтверждением «Добавить сервер». Расширение использует стандартный путь для выбранного клиента и пропускает существующую запись `gzx_mail`. Защитите файл и его копию с суффиксом `.gzx-backup-<uuid>`. В обоих могут храниться ключи других сервисов. Новая запись не содержит ключ. Передайте его через переменную среды доверенному процессу или в запросе пароля VS Code. [Подробности настройки](docs/store.md#настройка-в-windows).

[Data flow](PRIVACY.md) · [Access and rollback](docs/store.md)
