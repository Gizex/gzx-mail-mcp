# GZX Mail MCP 0.6.1 · Windows x64

[Русский](#установка) · [Release and checksums](https://github.com/Gizex/gzx-mail-mcp/releases/tag/v0.6.1) · [Privacy](../PRIVACY.md)

Use one Thunderbird 162.x extension and one local companion for Codex. The [Thunderbird Add-ons listing](https://addons.thunderbird.net/en-US/thunderbird/addon/gzx-mail-mcp-reader/) retains the original Reader address. Check the listed version and review status. If it still offers Reader 0.5, use the matching GitHub files below for 0.6.1. **Upgrading?** Read [migration](#migration-and-rollback) first.

## Install

1. [Download GZX-Mail-MCP.xpi](https://github.com/Gizex/gzx-mail-mcp/releases/download/v0.6.1/GZX-Mail-MCP.xpi). In Thunderbird open Add-ons Manager → gear → Install Add-on From File. The calendar and full-profile APIs require privileged access. No data is shared on a fresh install.
2. [Download the Windows companion](https://github.com/Gizex/gzx-mail-mcp/releases/download/v0.6.1/GZX-Mail-Setup-Windows.zip), extract the entire ZIP to a short path and double-click **setup.cmd**. Node.js is included. No administrator rights are required. The setup script is unsigned. Check the release hashes before running it.
3. In GZX Mail settings select your permissions and click the button below them. Wait for **Connected**. Restart Codex, keep Thunderbird open and ask for a list of shared accounts and calendars. If necessary click **Reconnect**. Only one Thunderbird profile can connect per OS user at a time.

| Permission | What the client can do |
| --- | --- |
| Selected mailboxes and calendars | Read selected sources with 14 tools. Search, review unanswered messages and prepare for meetings. |
| Entire profile | Read original messages and attachments, contacts, calendars and tasks across all current and future accounts and data sources. Query Exchange availability and the directory through a configured Owl account. |
| Entire profile + changes | Also create drafts, edit or delete data, manage folders and save attachments. Local files can be attached to drafts. |
| Entire profile + sending | Send, reply and forward, including local attachments. Exchange requires your existing licensed Owl installation. |
| Both additional permissions | Also modify meetings that may notify participants, respond to invitations and apply filters. Scheduling requires the optional Send Later add-on. |

**No further confirmation window opens.** Only grant these permissions on a trusted computer. Programs running as your OS user can request data and actions. AI clients can transmit results to cloud providers. Check sender and recipients before authorizing a send. Verify uncertain outcomes in Sent and Outbox before retrying. Search may fetch full messages, and results may be stale or incomplete. Encrypted bodies are withheld. Check the original messages before acting.

Optional document processing requires Python 3.13, the Windows Python launcher and internet access for dependencies. Run **documents.cmd** after setup and restart Codex. Reading does not require write permission. Saving via `gzx_documents` requires write access and an absolute `GZX_DOCUMENTS_DIR` in the server environment. See [document support](documents.md) for OCR and export details. To use another stdio client, configure the absolute paths to `%LOCALAPPDATA%\GZX-Mail-Store\node.exe` and its argument `%LOCALAPPDATA%\GZX-Mail-Store\dist\store-server.js`, expanding the variable first.

## Migration and rollback

Run **status.cmd** from the matching extracted ZIP to check the installed host and effective access without reading messages. Exit codes are 0 for connected, 1 for installation problems and 2 for disconnected. After upgrading from 0.6.0, rerun **documents.cmd** if you use document extraction. The previous environment stays in the backup. Rolling back restores 0.6.0 first, even if you originally used Reader or 0.4.2. Keep all earlier installations and their ZIPs for further rollback.

- **Before updating**, revoke existing access where available and close Thunderbird and Codex. Disable the separate 0.4.2 extension in Thunderbird before switching. Keep the previous installation for rollback. Run the new **setup.cmd**, install the new XPI and select permissions afresh. An automatic XPI update alone preserves Reader selections and cannot enable profile access, sending or edits.
- Setup registers the native host for the current OS user and configures `gzx_mail` in Codex. It backs up a changed existing `config.toml` beside the original. Protect backups as carefully as the original. Check `CODEX_HOME` if you use a custom location. Setup recognizes the original Reader beta package and the standard 0.4.2 Codex layout. It preserves a recognized 0.4.2 documents directory. A conflicting install or customized entry can stop setup. Review the reported conflict before making manual changes.
- **To roll back**, revoke access, disable the extension and close Thunderbird and Codex. Run **rollback.cmd** from the same extracted ZIP. A recognized Reader upgrade restores the saved Reader companion. A recognized 0.4.2 migration restores the previous Codex entry. Otherwise rollback removes the unchanged managed entry and unregisters the host. Restore the matching XPI separately. Check any manually edited settings before restoring backups. Keep only the installation directories you still need. Revocation cannot recall sent mail, stop actions already started or erase client history.

## Установка

Для Thunderbird 162.x и Codex под Windows x64 нужны одно расширение и локальная программа. [Карточка Thunderbird Add-ons](https://addons.thunderbird.net/ru/thunderbird/addon/gzx-mail-mcp-reader/) сохранила прежний адрес Reader. Проверьте номер версии и статус проверки в магазине. Если доступна только версия 0.5, скачайте оба файла 0.6.1 с GitHub. При обновлении сначала прочтите [инструкцию по переходу](#обновление-и-откат).

1. [Скачайте GZX-Mail-MCP.xpi](https://github.com/Gizex/gzx-mail-mcp/releases/download/v0.6.1/GZX-Mail-MCP.xpi). В Thunderbird откройте управление дополнениями → шестерёнка → «Установить дополнение из файла». Календарь и функции всего профиля требуют системного доступа. При первой установке передача данных отключена.
2. [Скачайте программу для Windows](https://github.com/Gizex/gzx-mail-mcp/releases/download/v0.6.1/GZX-Mail-Setup-Windows.zip), распакуйте ZIP целиком в папку с коротким путём и дважды нажмите **setup.cmd**. Node.js уже внутри. Права администратора не нужны. Сценарий установки без цифровой подписи. Перед запуском сверьте контрольные суммы на странице релиза.
3. В настройках GZX Mail выберите разрешения и подтвердите их кнопкой внизу. Дождитесь статуса «Подключено». Перезапустите Codex и попросите показать доступные ящики и календари. Оставьте Thunderbird открытым. При необходимости нажмите «Подключить снова». Одновременно можно подключить один профиль Thunderbird на пользователя ОС.

| Разрешение | Что доступно клиенту |
| --- | --- |
| Чтение выбранных данных | 14 инструментов для работы с выбранными ящиками и календарями. Поиск переписки, вопросов без ответа и подготовка к встречам. |
| Весь профиль | Чтение исходных писем и вложений, контактов, календарей и задач во всех текущих и будущих источниках. Проверка занятости и поиск в справочнике Exchange через настроенный Owl. |
| Весь профиль и изменения | Создание черновиков, правка и удаление данных, управление папками и сохранение вложений. К черновикам можно прикреплять локальные файлы. |
| Весь профиль и отправка | Отправка, ответы и пересылка писем, в том числе с локальными вложениями. Для Exchange нужен установленный Owl с собственной лицензией. |
| Оба дополнительных разрешения | Изменение встреч с возможным уведомлением участников, ответы на приглашения и применение фильтров. Для отложенной отправки нужно дополнение Send Later. |

**Действия выполняются без дополнительного окна подтверждения.** Разрешайте доступ только на доверенном компьютере. Программы под вашей учётной записью ОС могут запрашивать данные и выполнять разрешённые действия. ИИ-клиенты могут отправлять результаты в облако. Проверьте отправителя и получателей до отправки. Если результат неясен, проверьте «Отправленные» и «Исходящие» перед повторной попыткой. При поиске Thunderbird может скачивать письма целиком. Результаты могут быть неполными или устаревшими. Тексты зашифрованных писем скрыты. Сверяйте выводы с оригиналами.

Для дополнительной обработки документов нужны Python 3.13, средство запуска Python для Windows и интернет для загрузки зависимостей. После установки запустите **documents.cmd** и перезапустите Codex. Для чтения разрешение на изменения не нужно. Для сохранения через `gzx_documents` нужны разрешение на изменения и абсолютный путь `GZX_DOCUMENTS_DIR` в окружении сервера. Подробнее в [инструкции по обработке вложений](documents.md). В другом клиенте MCP с поддержкой stdio укажите путь к `%LOCALAPPDATA%\GZX-Mail-Store\node.exe` и аргумент `%LOCALAPPDATA%\GZX-Mail-Store\dist\store-server.js`. Подставьте полный путь вместо переменной.

## Обновление и откат

Запустите **status.cmd** из распакованного ZIP той же версии. Он проверит регистрацию, подключение и права без чтения писем. Код 0 означает подключение, 1 — ошибку установки, 2 — отсутствие связи. После обновления с 0.6.0 повторно запустите **documents.cmd**, если используете извлечение текста. Старое окружение останется в копии. Откат сначала вернёт 0.6.0, даже если раньше стоял Reader или 0.4.2. Сохраните прежние установки и архивы для дальнейшего отката.

- **Перед обновлением** отзовите доступ, если такая настройка есть. Отключите отдельное расширение 0.4.2 и закройте Thunderbird и Codex. Сохраните старую установку для отката. Запустите новый **setup.cmd**, установите XPI и выберите разрешения заново. Автообновление одного XPI сохраняет выбор Reader и не открывает доступ ко всему профилю, изменениям или отправке.
- Установщик регистрирует программу для текущего пользователя и настраивает `gzx_mail` в Codex. При изменении существующего `config.toml` он сохраняет копию рядом с оригиналом. Защищайте её наравне с оригиналом. Для нестандартной папки проверьте `CODEX_HOME`. Установщик распознаёт исходную бета-версию Reader и типовую конфигурацию Codex 0.4.2. Для распознанной конфигурации 0.4.2 он сохраняет путь к документам. При конфликте или ручных изменениях установка может остановиться. Проверьте причину до дальнейших правок.
- **Для отката** отзовите доступ, отключите расширение и закройте Thunderbird и Codex. Запустите **rollback.cmd** из той же распакованной папки. При переходе с Reader он восстановит сохранённую программу Reader, при переходе с распознанной 0.4.2 вернёт прежнюю запись Codex. При новой установке уберёт неизменённую запись и регистрацию программы. Соответствующий XPI восстановите отдельно. Если настройки правили вручную, сравните их с копией. Оставьте только нужные каталоги программы. Отзыв доступа не отменяет уже начатые действия, не возвращает отправленные письма и не удаляет историю клиента.
