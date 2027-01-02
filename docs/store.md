# Connect an MCP client to Thunderbird

[Русский](#установка) · [Data handling](../PRIVACY.md) · [Install from Thunderbird Add-ons](https://addons.thunderbird.net/en-US/thunderbird/addon/gzx-mail-mcp-reader/) · [Update or migrate](#migration-and-rollback)

## Compatibility

- **Thunderbird desktop 153.9 through 162.x** is the [manifest](../store/manifest.json) range. The Windows test targets are 153.9 ESR and 162.0. Intermediate builds and Exchange sending need separate verification. Only run builds you trust. The add-on uses privileged APIs and requires full system access. Do not force-install on older releases.
- **Local Streamable HTTP clients** must be able to reach Thunderbird on the same computer and attach a bearer token. A cloud-only connector, a remote execution host or a container has its own loopback address. Do not expose this endpoint through a tunnel, LAN address or public proxy.
- **No standalone runtime** is needed by the add-on. The previous Windows installer, Native Messaging host and MCPB are for older versions. Keep the old files for rollback. macOS, Linux and additional Thunderbird versions require separate acceptance testing.
- An existing Exchange account configured through [Owl](https://www.beonex.com/owl/) needs its own license and network access. VPN requirements remain unchanged. Scheduled drafts depend on Send Later.

## First connection

1. Install from [Thunderbird Add-ons](https://addons.thunderbird.net/en-US/thunderbird/addon/gzx-mail-mcp-reader/) (recommended). Click **Download Now**. While Mozilla reviews the release, use the direct link and expect an unreviewed add-on warning. If the store is unavailable or you prefer manual downloads, get `GZX-Mail-MCP.xpi` from [GitHub Releases](https://github.com/Gizex/gzx-mail-mcp/releases/latest). Open the downloaded XPI through Thunderbird → **Add-ons and Themes → ⚙ → Install Add-on From File**. Review the privileged access prompt and check the publisher before confirming.
2. Open the extension settings. Choose just one mailbox or calendar for reading and save. Full profile covers every current and future account. Changes and sending are separate options.
3. Create a named key for one client. Copy the token once and keep it in a private credential store. If you lose it, revoke the key and issue another. **Every active key has the same mailbox and action permissions.** Revoke unused keys before broadening access.
4. Keep Thunderbird open. Use [Windows setup](#windows-setup) or [manual setup](#manual-setup), then supply the key separately.
5. Restart the client and its terminal. Ask it to call `listAccounts` or `listCalendars`. Verify that only the selected sources appear and check **Last successful tool call** in Thunderbird.

## Windows setup

1. Close the client. In the add-on select the client and click **Set up Codex** or the corresponding button. The `gzxSetup` Experiment checks that client's default user file. This configuration applies across projects.
2. Check the destination before clicking **Add server**. Only that separate confirmation permits writing. Setup creates the file or adds an entry. Before editing an existing file it saves a complete copy beside it with the suffix `.gzx-backup-<uuid>`. Keep the backup private. It may contain other secrets.
3. Setup leaves an existing `gzx_mail` entry untouched. If the file conflicts, uses a custom location or already contains a server, [review it manually](#manual-setup). If it changed during preview, review the new preview.
4. Supply the key as shown below. Setup writes no token to the file and does not set environment variables.

| Client | Default user configuration | Where to supply the raw key |
| --- | --- | --- |
| Codex | `~/.codex/config.toml` | `GZX_MAIL_TOKEN` |
| Claude Code | `~/.claude.json` | `GZX_MAIL_CLAUDE_TOKEN` |
| Cursor | `~/.cursor/mcp.json` | `GZX_MAIL_CURSOR_TOKEN` |
| VS Code | `%APPDATA%\Code\User\mcp.json` via **MCP: Open User Configuration** | **GZX Mail token** password prompt |
| OpenCode 2 | `~/.config/opencode/opencode.json` | `GZX_MAIL_OPENCODE_TOKEN` |
| Gemini CLI | `~/.gemini/settings.json` | `GZX_MAIL_GEMINI_TOKEN` |

Here `~` is your home directory. Prefer an approved secret manager that sets the variable only for the client process. Alternatively, open **Edit environment variables for your account** in Windows, create the indicated user variable and paste the raw key without quotes or `Bearer`. Save, clear the clipboard and its history, then fully restart the client and terminal. Persistent user variables are accessible to other local programs.

- **VS Code** asks for the key when you start `gzx_mail`. Use the private prompt. No environment variable is needed.
- **Gemini CLI** may filter the variable. If required, add its name to `security.allowedEnvironmentVariables` in [settings.json](https://geminicli.com/docs/reference/configuration/). This also exposes it to Gemini tools. Only do this if you trust them.

## Manual setup

Use manual setup for custom paths, JSON with comments, unsupported TOML layouts or files over 4 MiB. Select the client in Thunderbird and choose **Copy template**. Back up the active user configuration. Merge the template, preserving other servers, inputs and settings. Supply the key as in the table. For VS Code merge both `servers` and `inputs`. OpenCode 2 uses `mcp.servers`. For OpenCode 1 select the legacy template and merge the entry directly under `mcp`.

For other local clients choose Streamable HTTP at `http://127.0.0.1:17831/mcp`. Use the raw key in a private token field or a single `Bearer ` prefix in the Authorization header. Never place the key in a URL, command line or chat.

## Codex

For manual setup, edit `%USERPROFILE%\.codex\config.toml` or your active `CODEX_HOME/config.toml` if you changed the location.

Use a single entry in your active Codex configuration. If you already have a `gzx_mail` section, back it up and replace it including nested tables. A server cannot have both a URL and an executable command.

```toml
[mcp_servers.gzx_mail]
url = "http://127.0.0.1:17831/mcp"
bearer_token_env_var = "GZX_MAIL_TOKEN"
```

Set `GZX_MAIL_TOKEN` to the raw key in the local environment of the process that starts Codex. Use your OS or client secret manager when available. The value in TOML is the **variable name**. Do not paste a key into a prompt, commit it to source control or put it in the URL. See the [Codex MCP documentation](https://developers.openai.com/codex/mcp/) and [other clients](mcpb.md).

## Troubleshooting

| Symptom | First check |
| --- | --- |
| Cannot connect | Check Thunderbird is running with the right profile, permissions are saved, a key exists and the server is listening. If the port is occupied, identify the owner before sending a key. |
| Authentication rejected | Verify the app sees the variable. Enter a raw key for a token field, or a single `Bearer ` prefix for an Authorization header. Reissue a lost key. |
| HTTP 403 | Use the exact numeric loopback address shown in settings. The endpoint does not accept browser-origin requests. |
| A tool is missing | Check the selected access mode and refresh the client catalog. Avoid granting extra access as a diagnostic shortcut. |
| Messages seem old | Compare with Thunderbird and check provider synchronization. A cached Exchange folder can open while offline. |
| Installed but no connection | Check that you installed 1.0.2 on the same machine as the MCP client. Remove stale stdio settings from the active server entry. |

## Migration and rollback

**From 1.0.0 or 1.0.1** install 1.0.2 over the existing add-on in the same profile. Keep the client connection, keys and permissions. Check the version in Add-ons Manager.

**From 0.6.1** replace the Windows companion and stdio connection with Streamable HTTP. Install the current release from Thunderbird Add-ons using the steps above, or use the GitHub XPI for a manual upgrade. The two versions share an add-on ID.

Before upgrading, save the old XPI and the relevant client configuration securely. Record the selected accounts and permissions. Reconcile any pending sends in Sent, Outbox and the destination before switching. Do not replay old requests. Turn off legacy connections while testing. Install 1.0.2, review permissions and create a new client key. Replace the old `gzx_mail` entry manually, including the command, arguments, environment and nested tables. Keep the old companion for rollback. Preserve request reservations in `~/.gzx-mail-mcp/requests` across versions. The 0.4.2 add-on has a different ID and should remain disabled.

To roll back, revoke the new keys, disable 1.0.2 and stop its clients. Remove its saved tokens and environment variables. Reinstall the previous XPI, restore its matching companion and the original client settings. Keep unrelated later changes. Verify permissions before reconnecting. Review old exports, saved secrets and client history separately. [Version 0.6.1 guide](https://github.com/Gizex/gzx-mail-mcp/blob/v0.6.1/docs/store.md).

## Установка

1. Установите расширение из [Thunderbird Add-ons](https://addons.thunderbird.net/ru/thunderbird/addon/gzx-mail-mcp-reader/) (рекомендуемый способ). Нажмите «Загрузить сейчас». Пока Mozilla проверяет выпуск, используйте прямую ссылку — магазин покажет предупреждение о модерации. Если магазин недоступен или вы предпочитаете ручную загрузку, скачайте `GZX-Mail-MCP.xpi` из [GitHub Releases](https://github.com/Gizex/gzx-mail-mcp/releases/latest). В Thunderbird откройте «Дополнения и темы → ⚙ → Установить дополнение из файла» и выберите скачанный XPI. Из-за привилегированных API расширению нужен полный системный доступ. Проверьте источник сборки.
2. В настройках выберите один ящик или календарь для чтения. Сохраните выбор. Доступ ко всему профилю распространится и на будущие аккаунты. Изменения и отправка включаются отдельно.
3. Создайте именной ключ для клиента. Скопируйте его сразу и сохраните в защищённом месте. **У всех ключей общие права.** Перед расширением прав отзовите ненужные ключи.
4. Оставьте Thunderbird открытым. Используйте [настройку в Windows](#настройка-в-windows) или добавьте сервер вручную по шаблону из расширения. В локальном клиенте выберите Streamable HTTP и адрес из настроек. Для Codex используйте [шаблон выше](#codex). Передайте сам ключ отдельно по [таблице клиентов](#windows-setup). Если клиент запрашивает заголовок Authorization, укажите `Bearer`, пробел и ключ. В поле токена нужен только ключ.
5. Переподключите клиент. Проверьте через `listAccounts` или `listCalendars`, что видны только выбранные источники.

Если нет связи, проверьте профиль, статус сервера, порт и доступность ключа в клиенте. При утере ключа отзовите его и создайте новый. Не публикуйте адрес через туннель и не копируйте ключ в чат. Для удалённого клиента адрес 127.0.0.1 указывает на другую машину. Для Exchange нужен настроенный Owl с лицензией и доступ к почтовому серверу.

## Настройка в Windows

1. Закройте клиент. В настройках расширения выберите его и нажмите «Настроить Codex» или кнопку с именем нужного клиента. Расширение проверит стандартный файл настроек пользователя для всех проектов.
2. Для предварительного просмотра расширение читает файл. Проверьте путь. Только после отдельного подтверждения «Добавить сервер» расширение создаст файл или дополнит существующий. Рядом с исходным файлом появится полная копия с суффиксом `.gzx-backup-<uuid>`. В ней могут быть другие секреты. Храните её в защищённом месте.
3. Расширение не заменяет существующую запись `gzx_mail`. При конфликте или нестандартном пути нажмите «Копировать шаблон» и внесите изменения вручную, сохранив остальные настройки. Для OpenCode 2 используется `mcp.servers`, для OpenCode 1 выберите старый формат и добавьте запись в `mcp` вручную.
4. Ключ в файл не записывается. Для VS Code запустите `gzx_mail` и вставьте ключ в закрытое поле **GZX Mail token**. При ручной настройке скопируйте из шаблона и `servers`, и `inputs`.
5. Для остальных клиентов задайте переменную среды из [таблицы](#windows-setup), как в примере Codex ниже. Gemini CLI может потребовать добавления имени переменной в `security.allowedEnvironmentVariables` файла `settings.json`. Тогда ключ станет доступен и инструментам Gemini.

## Codex для Windows

1. В настройках расширения выберите Codex и создайте ключ. Скопируйте его. В поиске Windows откройте «Изменение переменных среды текущего пользователя». Создайте пользовательскую переменную `GZX_MAIL_TOKEN`. Вставьте сам ключ без кавычек и префикса `Bearer`. Очистите буфер обмена и его журнал. Значение сохраняется на компьютере и доступно другим программам этого пользователя. На рабочем компьютере предпочтительно использовать одобренное хранилище секретов.
2. Если сервер уже добавлен, переходите к шагу 3. Для ручной настройки нажмите «Копировать шаблон». Откройте в редакторе `%USERPROFILE%\.codex\config.toml` или действующий файл настроек, если меняли `CODEX_HOME`. Сохраните копию, вставьте [шаблон](#codex) и сохраните файл. Если раздел `gzx_mail` уже есть, замените его вместе с вложенными таблицами. В файле должно остаться только имя переменной с ключом.
3. Полностью закройте Codex и откройте снова. В новом локальном чате попросите «Через gzx_mail перечисли только доступные ящики». Сверьте список с выбором в Thunderbird.

## Обновление и откат

**С версии 1.0.0 или 1.0.1** установите 1.0.2 поверх прежнего расширения в том же профиле. Подключение, ключи и права сохраняются. Проверьте номер версии в списке дополнений.

**С версии 0.6.1** замените подключение stdio через отдельную программу на Streamable HTTP. Идентификатор расширения остаётся прежним. Сохраните прежний XPI и копию настроек клиента. Проверьте, нет ли неподтверждённых отправок. Отключите прежнее подключение, установите актуальный выпуск по инструкции выше, перепроверьте права и создайте ключ. Вручную замените раздел `gzx_mail` целиком, включая вложенные настройки. Не удаляйте старую программу до окончания проверки. Для отката отзовите новые ключи, удалите их из среды клиента, отключите 1.0.2 и верните прежнее расширение, совместимую программу и настройки клиента. Перепроверьте права. Не повторяйте отправку автоматически. [Инструкция версии 0.6.1](https://github.com/Gizex/gzx-mail-mcp/blob/v0.6.1/docs/store.md).
