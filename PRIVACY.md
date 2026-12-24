# GZX Mail MCP for Thunderbird · Privacy

[English](#english) · [Русский](#русский)

## GZX Mail MCP Reader · separate beta

Reader lists accounts and calendars locally for selection. Only after approval can programs running as your OS user request selected account and identity details, folders, headers, message text and event details including times, titles, locations and participation status. Thunderbird may fetch full messages from your provider even during search. Reader does not request decryption. It uses a privileged calendar API and native messaging to a local companion. Local client connections to the companion use authenticated encryption. Trust every program running as your OS user. Clients may store results or send them to cloud AI services under their own policies.

Reader stores selected IDs in Thunderbird, keeps recent search data in memory and writes private session metadata in ~/.gzx-mail-native. The companion installer registers the host and backs up existing Codex settings locally. GZX runs no collection service and adds no telemetry. Download links open GitHub. Revoke access in Reader settings to stop future sharing. Remove the add-on, run rollback and remove local backups when no longer needed. Contact your client provider to remove data already transferred.

Reader показывает список ящиков и календарей локально. После разрешения программы под вашей учётной записью ОС могут запрашивать сведения о выбранных аккаунтах и адресах, папки, заголовки, тексты писем, названия, время и место встреч и статус участия. При поиске Thunderbird может загружать целые письма с сервера. Reader не запрашивает расшифровку. Для календаря нужен привилегированный API. Расширение связывается с локальной программой через Native Messaging. Локальные подключения клиентов к программе защищены шифрованием с аутентификацией. Клиенты могут сохранять ответы и передавать их облачным ИИ-сервисам по собственным правилам.

Reader сохраняет выбранные идентификаторы в Thunderbird, недавние результаты поиска в памяти, данные сеанса в ~/.gzx-mail-native. Установщик регистрирует программу и локально копирует существующие настройки Codex для отката. У GZX нет сервера сбора данных и телеметрии. Ссылки загрузки ведут на GitHub. Чтобы остановить передачу, отзовите доступ в настройках Reader. Удалите расширение, выполните откат и удалите ненужные резервные копии. Для удаления уже переданных данных обратитесь к поставщику клиента.

## Full edition · Полная версия

## English

This policy covers the Thunderbird extension, its local Node.js MCP server and the optional document worker. **The agent you connect can receive the contents of your mailbox.** A cloud-based agent may transmit them to its model provider and keep them in conversation history. Check that provider's retention settings and your organization's rules before connecting.

### What flows where

1. The extension starts a local HTTP listener on IPv4 loopback. The MCP server connects to `127.0.0.1` with a bearer token. This local link uses no TLS. The agent exchanges tool inputs and results with the server over standard input and output. Treat processes that can read the connection file as potential clients.
2. Depending on the request and permissions, results can include account names, identities and addresses, folder paths and counts, tags, filters, message headers and IDs, subjects, bodies, drafts, original MIME data, embedded images, filenames and file contents. A briefing may read several folders. Contact, task and calendar tools can return addresses, phone numbers, notes, titles, times, locations, attendees, meeting links and availability. Diagnostics may show software versions, process IDs, local paths, ports, counts and error details.
3. Thunderbird and its providers may fetch messages, sync changes, send mail and attachments, or notify meeting participants. Exchange directory and availability requests can send search terms, addresses and time windows through Owl. The extension checks the local Send Later add-on for its scheduling ID and settings at startup and every minute. Active MCP subscriptions check inbox counts or calendar revisions every minute.
4. Document analysis passes selected original messages to a local Python process. Optional OCR runs locally. Extracted text, snippets and comparisons can be returned to the agent. Online updates requested from the CLI contact GitHub and its download hosts, which receive normal network details such as the IP address and requested release. GZX Mail has no hosted mailbox service, analytics endpoint or tracking cookies.

### Controls and retention

- The extension uses a privileged Thunderbird Experiment with unrestricted system access. **By default all accounts are in scope.** Restrict accounts and tools in the extension options before connecting a client. Restricting mail accounts also blocks calendars and address books unless you separately permit access to all calendars or all address books. Standard CLI setup disables writes and sending in that client. These flags do not limit other clients with the token.
- Encrypted bodies and attachments are withheld by default. Some cached headers, including subjects, may remain visible. Enabling encrypted-message access can disclose decrypted material to the agent.
- The Thunderbird profile stores settings and `gzx-mail-mcp/connection.json` with the token, port, process ID and version. The extension attempts to remove the file on shutdown. An optional stable token persists in preferences. Never share the file, token, profile, logs or configuration backups.
- The optional search index holds up to 200 recent message headers and previews in memory for up to 60 seconds. Calendar comparison keeps up to eight snapshots of identifiers, dates, status indicators and hashes per server process. Stopping that process clears these caches.
- Local exports may remain under the system temporary directory in `gzx-mail-mcp` or in the configured document directory. Delete unwanted copies yourself. Setup may back up the client configuration beside the original. Updates store rollback files under `~/.gzx-mail-mcp/backups`. Empty files named by hashes of request IDs under `~/.gzx-mail-mcp/requests` prevent duplicate submissions. Removing them loses this protection.
- To disconnect, disable the extension and remove the client entry. Review saved files, backups, agent history and any remaining local settings separately. Uninstalling cannot recall mail, reverse provider changes or erase copies held by other services.

For general questions use [GitHub Issues](https://github.com/Gizex/gzx-mail-mcp/issues) with synthetic examples only. Issues are public.

## Русский

Эта политика охватывает расширение Thunderbird, локальный MCP-сервер на Node.js и дополнительный модуль обработки документов. **Подключённый агент может получить содержимое вашей почты.** Облачный агент может передать его поставщику модели и сохранить в истории чата. До подключения проверьте настройки хранения данных у поставщика и правила вашей организации.

### Какие данные передаются и кому

1. Расширение запускает локальный HTTP-сервер. MCP-сервер подключается к `127.0.0.1` с токеном доступа. Локальное соединение работает без TLS. Агент передаёт запросы и получает ответы через стандартные потоки ввода и вывода. Процессы, которые могут прочитать файл подключения, потенциально способны обращаться к расширению.
2. В зависимости от запроса и разрешений агент может получить имена аккаунтов, адреса, пути и счётчики папок, метки, фильтры, заголовки, идентификаторы, темы и тексты писем, черновики, исходные MIME-сообщения, встроенные изображения, имена и содержимое файлов. Сводка может охватывать несколько папок. Инструменты контактов, задач и календаря могут вернуть адреса, телефоны, заметки, названия, время и место встреч, участников, ссылки и сведения о занятости. Диагностика может показывать версии программ, идентификаторы процессов, локальные пути, порты, счётчики и детали ошибок.
3. Thunderbird и подключённые сервисы могут загружать письма, синхронизировать изменения, отправлять почту с вложениями и уведомлять участников встреч. Поиск по справочнику Exchange и проверка занятости могут передать через Owl поисковую строку, адреса и интервалы времени. При запуске и каждую минуту расширение запрашивает у локального дополнения Send Later идентификатор и настройки отложенной отправки. Активные подписки MCP раз в минуту проверяют счётчики входящих или изменения календаря.
4. Для анализа документов локальный процесс Python получает выбранные письма целиком. Распознавание текста выполняется локально. Агент может получить извлечённый текст, фрагменты и сравнения. При запросе онлайн-обновления через командную строку GitHub и его серверы загрузки получают обычные сетевые данные, включая IP-адрес и запрошенную версию. У GZX Mail нет собственного облачного хранилища почты, сервиса аналитики или отслеживающих cookie.

### Управление доступом и хранение

- Расширение использует привилегированный механизм Thunderbird Experiment с неограниченным системным доступом. **По умолчанию доступны все аккаунты.** До подключения клиента ограничьте аккаунты и инструменты в настройках расширения. При ограничении почтовых аккаунтов доступ к календарям и адресным книгам блокируется, пока вы отдельно не разрешите все календари или все адресные книги. Обычная настройка через командную строку отключает запись и отправку в выбранном клиенте. Эти ограничения не распространяются на другие клиенты с токеном.
- Содержимое зашифрованных писем и вложения по умолчанию скрыты. Некоторые заголовки из кеша, включая темы, могут оставаться видимыми. Если разрешить доступ к зашифрованным письмам, агент может получить расшифрованные данные.
- В профиле Thunderbird хранятся настройки и файл `gzx-mail-mcp/connection.json` с токеном, портом, идентификатором процесса и версией. При завершении работы расширение пытается удалить файл. Постоянный токен, если он задан, остаётся в настройках. Не передавайте файл, токен, профиль, журналы и резервные копии настроек другим людям.
- Поисковый индекс хранит в памяти до 200 недавних заголовков и фрагментов писем не дольше 60 секунд. Сравнение календаря сохраняет до восьми снимков с идентификаторами, датами, признаками статуса и хешами в памяти процесса сервера. После завершения процесса эти данные исчезают.
- Сохранённые вложения могут оставаться в папке `gzx-mail-mcp` системного временного каталога или в выбранном каталоге документов. Удалите ненужные копии вручную. Установщик может создать резервную копию настроек рядом с исходным файлом. Обновления сохраняют файлы отката в `~/.gzx-mail-mcp/backups`. Пустые файлы в `~/.gzx-mail-mcp/requests` названы по хешам идентификаторов запросов и защищают от повторной отправки. После их удаления эта защита пропадёт.
- Для отключения выключите расширение и удалите запись сервера в клиенте. Отдельно проверьте сохранённые файлы, резервные копии, историю агента и оставшиеся настройки. Удаление расширения не отзывает отправленные письма, не отменяет изменения у провайдера и не удаляет копии в других сервисах.

Общие вопросы можно задать в [GitHub Issues](https://github.com/Gizex/gzx-mail-mcp/issues). Обсуждения публичны, используйте только вымышленные данные.
