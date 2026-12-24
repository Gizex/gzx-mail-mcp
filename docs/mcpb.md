# Read-only MCP bundle · Пакет MCP для чтения

Use this option with a desktop client that accepts [MCP bundles](https://github.com/modelcontextprotocol/mcpb)
and provides Node.js 22.18+ or can launch it from PATH. For Codex, Cursor,
OpenCode, sending mail, writing calendars or processing document contents,
use the [Node package](setup.md).

1. Download the XPI, MCPB and `server.json` from the [same release](https://github.com/Gizex/gzx-mail-mcp/releases/latest).
   Compare the MCPB's SHA-256 with `packages[0].fileSha256` in `server.json`.
   The checksum checks integrity. Trust the publisher before installing either component.
2. Back up the Thunderbird profile. In Thunderbird 162.x install the XPI from
   **Add-ons and Themes → Extensions → ⚙ → Install Add-on From File**.
   This privileged extension can access profile data. Limit accounts and
   allowed tools in its options. Keep Thunderbird running.
3. Import the `.mcpb` in the MCP client on the same computer. For **Thunderbird
   connection file**, select `gzx-mail-mcp/connection.json` inside the active
   Thunderbird profile. Find the profile under **Help → Troubleshooting
   Information → Profile Folder**. Use the roaming profile on Windows.
   The client passes the absolute path as `GZX_CONNECTION_FILE`. Never copy
   the file contents into a prompt, bug report or public configuration.
4. Ask the client to call `listAccounts` and `listCalendars`. A visible tool
   list alone does not verify the live connection.

The bundle includes the server's production npm dependencies. It forces
read-only mode, even when the host has enabled writes or sending elsewhere.
Compose tools can only preview. The optional Python document worker is absent.
Mail and calendar results enter the MCP client and may reach its model provider.
Review [privacy details](../PRIVACY.md).

To update or roll back, install both files from the desired release and restart
the client. Importing `.mcpb` does not update Thunderbird or its extension.

## По-русски

Для клиента с поддержкой MCPB и Node.js 22.18+ возьмите XPI, MCPB и
`server.json` из [одного релиза](https://github.com/Gizex/gzx-mail-mcp/releases/latest).
Сверьте SHA-256 пакета с `packages[0].fileSha256`. Для Codex, Cursor, OpenCode,
отправки писем, изменения событий или работы с содержимым документов выберите
[вариант с Node](setup.md).

1. Сделайте резервную копию профиля Thunderbird 162.x. Установите XPI через
   **Дополнения и темы → Расширения → ⚙ → Установить дополнение из файла**.
   У расширения широкие права. Ограничьте доступ к ящикам и инструментам в его
   настройках. Оставьте Thunderbird запущенным.
2. На том же компьютере импортируйте `.mcpb` в MCP-клиент. В поле **Thunderbird
   connection file** выберите `gzx-mail-mcp/connection.json` из действующего
   профиля. Найти его можно через **Справка → Информация для решения проблем →
   Папка профиля**. В Windows используйте профиль из Roaming. Клиенту нужен
   путь к файлу. Его содержимое секретно.
3. Проверьте подключение вызовами `listAccounts` и `listCalendars`.
   Пакет блокирует запись и отправку, но поддерживает предпросмотр. Результаты
   чтения получает клиент и потенциально провайдер модели. Подробнее в
   [политике конфиденциальности](../PRIVACY.md).

При обновлении или откате установите обе части одной версии и перезапустите
MCP-клиент. Импорт MCPB не обновляет расширение Thunderbird.
