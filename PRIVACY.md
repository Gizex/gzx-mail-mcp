# GZX Mail MCP · Privacy · 0.6.0

[English](#english) · [Русский](#русский) · [Previous versions](#archive)

## English

GZX Mail connects Thunderbird to your MCP client through a local companion. It has no hosted mailbox service, telemetry or advertising. **Programs running as your operating system user can exercise the permissions you grant.** Your client may store results and send them to a cloud model under its own policies. Check organizational rules and retention settings first.

The extension needs privileged Thunderbird APIs with full system access. It lists accounts and calendars locally so you can choose what to share. No client access is granted on a fresh installation. Updating Reader retains its previous selections without enabling full-profile access.

- **Selected sources.** Clients can read selected account names, addresses, identity details, folders, message IDs, headers, subjects, text and calendar data including titles, times, locations and participation status.
- **Entire profile.** Clients can also request all current and future accounts, calendars and address books, including drafts, filters, tags, original MIME messages, attachments, inline images, contact details, notes, meeting links, attendees, tasks, directory entries and availability. Encrypted bodies and attachments are withheld. Some cached headers may remain visible. Thunderbird can fetch messages and refresh data through providers. Exchange queries can send search terms, addresses and time windows through Owl.
- **Changes and sending are separate choices.** Changes can edit or delete data, export attachments and attach local files to drafts. Sending can transmit messages and files to recipients. With both enabled, clients can also trigger calendar notifications, respond to invitations and apply filters. While connected with both permissions the extension periodically checks the optional Send Later extension for its scheduling ID and settings. Actions can run without another prompt.
- **Optional features.** Active subscriptions can check inbox counts and calendar changes periodically. Document tools pass selected original messages to a local Python process. OCR runs locally. Extracted text and comparisons may reach your client. Download links lead to GitHub. Installing document support downloads packages from the configured Python package index. These services can see network details such as your IP address.

The client uses standard input and output. Local connections between the server and the companion host use authenticated encryption. The host communicates with Thunderbird through Native Messaging. The add-on stores permissions in Thunderbird. The host writes private session metadata to `~/.gzx-mail-native`. Recent searches and calendar comparisons can stay in process memory. Empty files named by hashes of request IDs in `~/.gzx-mail-mcp/requests` help prevent duplicate submissions. Deleting them removes that protection.

Setup registers the host, configures Codex and may keep local configuration and program backups. Protect these like the originals. Exports may remain in temporary folders or your configured document directory. To stop new requests, revoke access in GZX Mail settings or disable the extension. Close Thunderbird and the client, then follow the [rollback guide](docs/store.md#migration-and-rollback). Review exports, backups and client history separately. Revocation cannot undo operations already started or remove copies held by other services. For help use [GitHub Issues](https://github.com/Gizex/gzx-mail-mcp/issues) with synthetic examples only.

## Русский

GZX Mail подключает Thunderbird к MCP-клиенту через локальную программу. У GZX Mail нет своего облачного почтового сервиса, телеметрии или рекламы. **Программы под вашей учётной записью ОС могут использовать выданные разрешения.** Клиент может сохранять результаты и отправлять их облачной модели по собственным правилам. Перед подключением проверьте правила своей организации и условия хранения данных.

Расширению нужны привилегированные API Thunderbird с полным системным доступом. Оно показывает список аккаунтов и календарей локально для выбора. При первой установке доступ клиентов закрыт. Обновление Reader сохраняет прежний выбор и не открывает весь профиль.

- **Выбранные источники.** Клиент может читать названия выбранных аккаунтов, адреса, сведения об отправителях, папки, идентификаторы, заголовки, темы и тексты писем, названия, время и место встреч, статус участия.
- **Весь профиль.** Клиент получает доступ и ко всем текущим и будущим аккаунтам, календарям и адресным книгам. Ему доступны черновики, фильтры, метки, исходные MIME-сообщения, вложения, встроенные изображения, контакты, заметки, ссылки и участники встреч, задачи, справочник и сведения о занятости. Содержимое зашифрованных писем и их вложения скрыты. Некоторые заголовки из кеша могут быть видны. Thunderbird может загружать письма и обновлять данные у провайдеров. Запросы Exchange могут передавать через Owl поисковую строку, адреса и интервалы времени.
- **Изменения и отправка разрешаются отдельно.** Разрешение на изменения позволяет править и удалять данные, сохранять вложения и прикреплять локальные файлы к черновикам. Разрешение на отправку позволяет передавать письма и файлы получателям. С обоими разрешениями клиент также может уведомлять участников встреч, отвечать на приглашения и применять фильтры. При активном подключении с обоими разрешениями расширение периодически запрашивает у дополнительного расширения Send Later идентификатор и настройки отложенной отправки. Действия могут выполняться без дополнительного подтверждения.
- **Дополнительные функции.** Активные подписки могут периодически проверять счётчики входящих и изменения календаря. Для обработки документов выбранные письма целиком передаются локальному процессу Python. Распознавание текста выполняется локально. Клиент может получить извлечённый текст и результаты сравнения. Ссылки на скачивание ведут на GitHub. При установке обработки документов пакеты загружаются из настроенного репозитория Python. Эти сервисы видят сетевые данные, включая IP-адрес.

Клиент использует стандартные потоки ввода и вывода. Локальные подключения сервера к вспомогательному процессу защищены шифрованием с аутентификацией. Этот процесс связан с Thunderbird через Native Messaging. Разрешения хранятся в Thunderbird, закрытые данные сеанса в `~/.gzx-mail-native`. Недавние результаты поиска и сравнения календарей могут оставаться в памяти процессов. Пустые файлы в `~/.gzx-mail-mcp/requests` названы по хешам идентификаторов запросов и помогают избежать повторной отправки. При удалении файлов эта защита пропадёт.

Установщик регистрирует локальную программу, настраивает Codex и может оставлять резервные копии настроек и программы. Защищайте копии так же, как оригиналы. Выгруженные файлы могут сохраняться во временных папках или в настроенном каталоге документов. Для остановки новых запросов отзовите доступ в настройках GZX Mail или отключите расширение. Закройте Thunderbird и клиент и следуйте [инструкции по откату](docs/store.md#обновление-и-откат). Отдельно проверьте сохранённые файлы, резервные копии и историю клиента. Отзыв доступа не отменяет начатые операции и не удаляет копии в других сервисах. Для вопросов используйте [GitHub Issues](https://github.com/Gizex/gzx-mail-mcp/issues) только с вымышленными примерами.

## Archive

The following policies apply only to older releases. Далее приведены политики только для предыдущих версий.


### Reader 0.5.0b1

Reader lists accounts and calendars locally for selection. Only after approval can programs running as your OS user request selected account and identity details, folders, headers, message text and event details including times, titles, locations and participation status. Thunderbird may fetch full messages from your provider even during search. Reader does not request decryption. It uses a privileged calendar API and native messaging to a local companion. Local client connections to the companion use authenticated encryption. Trust every program running as your OS user. Clients may store results or send them to cloud AI services under their own policies.

Reader stores selected IDs in Thunderbird, keeps recent search data in memory and writes private session metadata in ~/.gzx-mail-native. The companion installer registers the host and backs up existing Codex settings locally. GZX runs no collection service and adds no telemetry. Download links open GitHub. Revoke access in Reader settings to stop future sharing. Remove the add-on, run rollback and remove local backups when no longer needed. Contact your client provider to remove data already transferred.

Reader показывает список ящиков и календарей локально. После разрешения программы под вашей учётной записью ОС могут запрашивать сведения о выбранных аккаунтах и адресах, папки, заголовки, тексты писем, названия, время и место встреч и статус участия. При поиске Thunderbird может загружать целые письма с сервера. Reader не запрашивает расшифровку. Для календаря нужен привилегированный API. Расширение связывается с локальной программой через Native Messaging. Локальные подключения клиентов к программе защищены шифрованием с аутентификацией. Клиенты могут сохранять ответы и передавать их облачным ИИ-сервисам по собственным правилам.

Reader сохраняет выбранные идентификаторы в Thunderbird, недавние результаты поиска в памяти, данные сеанса в ~/.gzx-mail-native. Установщик регистрирует программу и локально копирует существующие настройки Codex для отката. У GZX нет сервера сбора данных и телеметрии. Ссылки загрузки ведут на GitHub. Чтобы остановить передачу, отзовите доступ в настройках Reader. Удалите расширение, выполните откат и удалите ненужные резервные копии. Для удаления уже переданных данных обратитесь к поставщику клиента.

### 0.4.2 · Full edition · Полная версия

#### English · 0.4.2

This policy covers the Thunderbird extension, its local Node.js MCP server and the optional document worker. **The agent you connect can receive the contents of your mailbox.** A cloud-based agent may transmit them to its model provider and keep them in conversation history. Check that provider's retention settings and your organization's rules before connecting.

##### What flows where

1. The extension starts a local HTTP listener on IPv4 loopback. The MCP server connects to `127.0.0.1` with a bearer token. This local link uses no TLS. The agent exchanges tool inputs and results with the server over standard input and output. Treat processes that can read the connection file as potential clients.
2. Depending on the request and permissions, results can include account names, identities and addresses, folder paths and counts, tags, filters, message headers and IDs, subjects, bodies, drafts, original MIME data, embedded images, filenames and file contents. A briefing may read several folders. Contact, task and calendar tools can return addresses, phone numbers, notes, titles, times, locations, attendees, meeting links and availability. Diagnostics may show software versions, process IDs, local paths, ports, counts and error details.
3. Thunderbird and its providers may fetch messages, sync changes, send mail and attachments, or notify meeting participants. Exchange directory and availability requests can send search terms, addresses and time windows through Owl. The extension checks the local Send Later add-on for its scheduling ID and settings at startup and every minute. Active MCP subscriptions check inbox counts or calendar revisions every minute.
4. Document analysis passes selected original messages to a local Python process. Optional OCR runs locally. Extracted text, snippets and comparisons can be returned to the agent. Online updates requested from the CLI contact GitHub and its download hosts, which receive normal network details such as the IP address and requested release. GZX Mail has no hosted mailbox service, analytics endpoint or tracking cookies.

##### Controls and retention

- The extension uses a privileged Thunderbird Experiment with unrestricted system access. **By default all accounts are in scope.** Restrict accounts and tools in the extension options before connecting a client. Restricting mail accounts also blocks calendars and address books unless you separately permit access to all calendars or all address books. Standard CLI setup disables writes and sending in that client. These flags do not limit other clients with the token.
- Encrypted bodies and attachments are withheld by default. Some cached headers, including subjects, may remain visible. Enabling encrypted-message access can disclose decrypted material to the agent.
- The Thunderbird profile stores settings and `gzx-mail-mcp/connection.json` with the token, port, process ID and version. The extension attempts to remove the file on shutdown. An optional stable token persists in preferences. Never share the file, token, profile, logs or configuration backups.
- The optional search index holds up to 200 recent message headers and previews in memory for up to 60 seconds. Calendar comparison keeps up to eight snapshots of identifiers, dates, status indicators and hashes per server process. Stopping that process clears these caches.
- Local exports may remain under the system temporary directory in `gzx-mail-mcp` or in the configured document directory. Delete unwanted copies yourself. Setup may back up the client configuration beside the original. Updates store rollback files under `~/.gzx-mail-mcp/backups`. Empty files named by hashes of request IDs under `~/.gzx-mail-mcp/requests` prevent duplicate submissions. Removing them loses this protection.
- To disconnect, disable the extension and remove the client entry. Review saved files, backups, agent history and any remaining local settings separately. Uninstalling cannot recall mail, reverse provider changes or erase copies held by other services.

For general questions use [GitHub Issues](https://github.com/Gizex/gzx-mail-mcp/issues) with synthetic examples only. Issues are public.

#### Русский · 0.4.2

Эта политика охватывает расширение Thunderbird, локальный MCP-сервер на Node.js и дополнительный модуль обработки документов. **Подключённый агент может получить содержимое вашей почты.** Облачный агент может передать его поставщику модели и сохранить в истории чата. До подключения проверьте настройки хранения данных у поставщика и правила вашей организации.

##### Какие данные передаются и кому

1. Расширение запускает локальный HTTP-сервер. MCP-сервер подключается к `127.0.0.1` с токеном доступа. Локальное соединение работает без TLS. Агент передаёт запросы и получает ответы через стандартные потоки ввода и вывода. Процессы, которые могут прочитать файл подключения, потенциально способны обращаться к расширению.
2. В зависимости от запроса и разрешений агент может получить имена аккаунтов, адреса, пути и счётчики папок, метки, фильтры, заголовки, идентификаторы, темы и тексты писем, черновики, исходные MIME-сообщения, встроенные изображения, имена и содержимое файлов. Сводка может охватывать несколько папок. Инструменты контактов, задач и календаря могут вернуть адреса, телефоны, заметки, названия, время и место встреч, участников, ссылки и сведения о занятости. Диагностика может показывать версии программ, идентификаторы процессов, локальные пути, порты, счётчики и детали ошибок.
3. Thunderbird и подключённые сервисы могут загружать письма, синхронизировать изменения, отправлять почту с вложениями и уведомлять участников встреч. Поиск по справочнику Exchange и проверка занятости могут передать через Owl поисковую строку, адреса и интервалы времени. При запуске и каждую минуту расширение запрашивает у локального дополнения Send Later идентификатор и настройки отложенной отправки. Активные подписки MCP раз в минуту проверяют счётчики входящих или изменения календаря.
4. Для анализа документов локальный процесс Python получает выбранные письма целиком. Распознавание текста выполняется локально. Агент может получить извлечённый текст, фрагменты и сравнения. При запросе онлайн-обновления через командную строку GitHub и его серверы загрузки получают обычные сетевые данные, включая IP-адрес и запрошенную версию. У GZX Mail нет собственного облачного хранилища почты, сервиса аналитики или отслеживающих cookie.

##### Управление доступом и хранение

- Расширение использует привилегированный механизм Thunderbird Experiment с неограниченным системным доступом. **По умолчанию доступны все аккаунты.** До подключения клиента ограничьте аккаунты и инструменты в настройках расширения. При ограничении почтовых аккаунтов доступ к календарям и адресным книгам блокируется, пока вы отдельно не разрешите все календари или все адресные книги. Обычная настройка через командную строку отключает запись и отправку в выбранном клиенте. Эти ограничения не распространяются на другие клиенты с токеном.
- Содержимое зашифрованных писем и вложения по умолчанию скрыты. Некоторые заголовки из кеша, включая темы, могут оставаться видимыми. Если разрешить доступ к зашифрованным письмам, агент может получить расшифрованные данные.
- В профиле Thunderbird хранятся настройки и файл `gzx-mail-mcp/connection.json` с токеном, портом, идентификатором процесса и версией. При завершении работы расширение пытается удалить файл. Постоянный токен, если он задан, остаётся в настройках. Не передавайте файл, токен, профиль, журналы и резервные копии настроек другим людям.
- Поисковый индекс хранит в памяти до 200 недавних заголовков и фрагментов писем не дольше 60 секунд. Сравнение календаря сохраняет до восьми снимков с идентификаторами, датами, признаками статуса и хешами в памяти процесса сервера. После завершения процесса эти данные исчезают.
- Сохранённые вложения могут оставаться в папке `gzx-mail-mcp` системного временного каталога или в выбранном каталоге документов. Удалите ненужные копии вручную. Установщик может создать резервную копию настроек рядом с исходным файлом. Обновления сохраняют файлы отката в `~/.gzx-mail-mcp/backups`. Пустые файлы в `~/.gzx-mail-mcp/requests` названы по хешам идентификаторов запросов и защищают от повторной отправки. После их удаления эта защита пропадёт.
- Для отключения выключите расширение и удалите запись сервера в клиенте. Отдельно проверьте сохранённые файлы, резервные копии, историю агента и оставшиеся настройки. Удаление расширения не отзывает отправленные письма, не отменяет изменения у провайдера и не удаляет копии в других сервисах.

Общие вопросы можно задать в [GitHub Issues](https://github.com/Gizex/gzx-mail-mcp/issues). Обсуждения публичны, используйте только вымышленные данные.
