# GZX Mail MCP Reader · Windows x64

[Русский](#установка) · [Release and SHA-256](https://github.com/Gizex/gzx-mail-mcp/releases/tag/v0.5.0-beta.1)

Reader is a **read-only beta** for Thunderbird 162.x and Codex on Windows. [Thunderbird Add-ons](https://addons.thunderbird.net/en-US/thunderbird/addon/gzx-mail-mcp-reader/) received version 0.5.0b1 for review. Check the listing for its current status. Keep the [full edition](../README.md) if you need sending, drafts, attachment export, write access or the dedicated Owl integration. Choose one edition per OS user.

1. [Download Reader](https://github.com/Gizex/gzx-mail-mcp/releases/download/v0.5.0-beta.1/GZX-Mail-Reader.xpi). In Thunderbird open Add-ons Manager → gear → Install Add-on From File. The calendar API requires the full-access warning. Nothing is shared by default.
2. In Reader settings choose [Download for Windows](https://github.com/Gizex/gzx-mail-mcp/releases/download/v0.5.0-beta.1/GZX-Mail-Setup-Windows.zip). Extract the entire ZIP to a short path and run **setup.cmd**. The package includes Node.js. No administrator rights are required. Use only the official, checksum-verified download. The setup script is unsigned.
3. Select mail accounts and calendars, review the [privacy notice](../PRIVACY.md) and click **Allow selected access**. Wait for Connected. Restart Codex and ask it to list shared mailboxes and calendars. Leave Thunderbird running.

If disconnected, reopen settings and click Reconnect. Only one profile can connect at a time. An existing gzx_mail configuration stops setup. Setup stores the app in `%LOCALAPPDATA%\GZX-Mail-Store`, registers a per-user Mozilla native messaging host and adds an MCP entry to Codex. Existing config.toml is backed up next to it. Protect the backup like the original. If Codex is configured elsewhere, check CODEX_HOME.

To disconnect, **revoke access first**, disable Reader and close Thunderbird and Codex. Run **rollback.cmd** from the same extracted ZIP. It removes the unchanged configuration block and unregisters the host. If the block moved or changed, review your config before restoring it. Remove the app directory after rollback before installing another version. Remove Reader in Thunderbird. Revocation cannot erase client history.

## Установка

[Reader](https://addons.thunderbird.net/ru/thunderbird/addon/gzx-mail-mcp-reader/) — отдельная бета-версия для чтения в Thunderbird 162.x и Codex под Windows x64. Для отправки, черновиков, выгрузки вложений, изменения данных и специальных функций Owl оставьте [полную версию](README-ru.md). Установщик останавливается, если gzx_mail уже настроен.

1. [Скачайте Reader](https://github.com/Gizex/gzx-mail-mcp/releases/download/v0.5.0-beta.1/GZX-Mail-Reader.xpi). В Thunderbird откройте управление дополнениями → шестерёнка → «Установить дополнение из файла». Предупреждение о полном доступе связано с API календаря. По умолчанию ничего не передаётся.
2. В настройках Reader нажмите [Скачать для Windows](https://github.com/Gizex/gzx-mail-mcp/releases/download/v0.5.0-beta.1/GZX-Mail-Setup-Windows.zip), распакуйте весь архив в папку с коротким путём и запустите **setup.cmd**. Node.js уже внутри. Права администратора не нужны. Сценарий установки без цифровой подписи. Сверьте SHA-256 на странице релиза.
3. Выберите ящики и календари, прочтите [условия передачи данных](../PRIVACY.md) и нажмите «Разрешить доступ к выбранному». Дождитесь подключения, перезапустите Codex и попросите показать доступные ящики и календари. Оставьте Thunderbird открытым. При необходимости нажмите «Подключить снова».

Одновременно работает один профиль. Установщик сохраняет программу в `%LOCALAPPDATA%\GZX-Mail-Store`, регистрирует локальную программу для текущего пользователя, создаёт резервную копию существующего config.toml рядом с оригиналом и добавляет сервер в Codex.

Для отката **сначала отзовите доступ**, отключите Reader и закройте Thunderbird и Codex. Запустите **rollback.cmd** из той же распакованной папки. Он уберёт регистрацию и неизменённый блок настроек. Если блок перемещён или изменён, проверьте конфигурацию вручную. После отката можно удалить каталог программы и дополнение. У клиента останутся уже полученные данные.

## Coverage

14 tools cover account and folder lists, mail search, reading, threads, digests, follow-ups, commitments, calendar lists, agenda and meeting preparation. Search may fetch full messages through Thunderbird to check protection. It cannot guarantee provider freshness, complete threading or coverage of large folders. Reader withholds encrypted, signed, ambiguous and oversized bodies. It checks up to 10,000 rows per scan and reads messages up to 8 MiB and 100,000 text characters. Calendar windows are limited to 31 days and 500 occurrences per calendar. Check original messages before acting. Owl behavior depends on what Thunderbird exposes to standard APIs.

Reader protocol 1 is independent of full-edition version matching. A protocol mismatch remains disconnected. Update both Reader and companion from the same release if this happens.
