<p align="center"><img src="assets/banner.svg" width="100%" alt="GZX Mail · Thunderbird MCP"></p>

<p align="center"><a href="../README.md">English</a> · <b>Русский</b> · <a href="https://github.com/Gizex/gzx-mail-mcp/releases/latest">Скачать</a> · <a href="setup.md">Установка</a> · <a href="tools.md">Инструменты</a> · <a href="../PRIVACY.md">Конфиденциальность</a></p>

# GZX Mail MCP для Thunderbird

**Впервые подключаете Codex под Windows?** В [бета-версии Reader](store.md#установка) есть чтение почты и календарей, встроенный Node.js и автоматическая настройка. Для отправки и специальных функций Owl используйте полную версию ниже. [Thunderbird Add-ons](https://addons.thunderbird.net/ru/thunderbird/addon/gzx-mail-mcp-reader/)

Узнайте, кто ждёт вашего ответа, что вы обещали на прошлой неделе и какие письма стоит перечитать перед встречей. GZX Mail подключает ИИ-ассистента к **почте и календарям в вашем Thunderbird**. Работает с уже настроенными аккаунтами, включая Exchange через [Owl](https://www.beonex.com/owl/).

[![Тесты](https://github.com/Gizex/gzx-mail-mcp/actions/workflows/test.yml/badge.svg)](https://github.com/Gizex/gzx-mail-mcp/actions/workflows/test.yml)
[![Версия](https://img.shields.io/github/v/release/Gizex/gzx-mail-mcp?color=16665B)](https://github.com/Gizex/gzx-mail-mcp/releases/latest)
[![MCP Registry](https://img.shields.io/badge/MCP_Registry-io.github.Gizex%2Fgzx--mail--mcp-1956B4)](https://registry.modelcontextprotocol.io/v0.1/servers?search=gzx-mail-mcp)
[![Лицензия](https://img.shields.io/badge/license-MIT-44546a)](credits.md)

> **Первый запрос** — «Разбери рабочую почту за семь дней. Отдельно покажи, кому я должен ответить и от кого сам жду ответа. Дай ссылки на письма и проверь, что пересекается с завтрашними встречами. Ничего не отправляй».

| Задача | Что сделает ассистент |
| --- | --- |
| Разобрать почту | Найдёт переписку во входящих и отправленных, сгруппирует уведомления Jira и GitLab, покажет оригиналы. |
| Подготовиться к встрече | Подберёт письма по теме, проверит пересечения и общее свободное время. Учтёт пробелы в данных Exchange. |
| Написать ответ | Подготовит текст, покажет адресатов и вложения. Перед отправкой проверит, изменилось ли исходное письмо. |
| Проверить доставку | Сопоставит отправленную копию с письмом в доступном ящике получателя. Для внешнего адреса доставка может остаться неподтверждённой. |

## Установка из двух частей

Потребуются **Thunderbird 162.x** и MCP-клиент на одном компьютере. Exchange проверен с Owl 1.6.2. Для IMAP и CalDAV устанавливать Owl не требуется. По умолчанию клиент получает доступ только на чтение.

**1. Установите [расширение Thunderbird (.xpi)](https://github.com/Gizex/gzx-mail-mcp/releases/download/v0.4.2/gzx-mail-0.4.2.xpi).** Сначала сделайте резервную копию профиля. Откройте «Дополнения и темы» → «Расширения» → шестерёнка → «Установить дополнение из файла». Проверьте запрашиваемые расширенные полномочия. В настройках GZX Mail ограничьте доступ нужными аккаунтами и инструментами. Для работы с почтой оставьте Thunderbird запущенным.

**2. Выберите один клиентский пакет той же версии.**

| Клиент | Пакет |
| --- | --- |
| Codex, Cursor, OpenCode, Claude Desktop | [Архив Node (.tgz)](https://github.com/Gizex/gzx-mail-mcp/releases/download/v0.4.2/gzx-mail-mcp-0.4.2.tgz) · Node.js 22.18+ и npm |
| Настольные клиенты с поддержкой MCPB | [Пакет только для чтения (.mcpb)](https://github.com/Gizex/gzx-mail-mcp/releases/download/v0.4.2/gzx-mail-mcp-0.4.2.mcpb) · [Настройка](mcpb.md) |

Для установки через Node положите скачанный архив в отдельную постоянную папку и выполните в ней команды ниже. Для других клиентов вместо `codex` укажите `cursor`, `opencode` или `claude`.

```sh
npm install --ignore-scripts ./gzx-mail-mcp-0.4.2.tgz
npx --no-install gzx-mail-mcp setup --client codex --with-skill
```

Проверьте предложенные настройки и закройте клиент перед применением. Если [скилл](../skills/gzx-mail/SKILL.md) не нужен, уберите `--with-skill` из обеих команд настройки.

```sh
npx --no-install gzx-mail-mcp setup --client codex --with-skill --apply
npx --no-install gzx-mail-mcp doctor --client codex
```

Снова откройте клиент и попросите вызвать `listAccounts` и `listCalendars`. Каталог инструментов загружается даже до запуска Thunderbird. Успешное чтение подтверждает подключение. Если профилей несколько, добавьте `--profile "путь/к/профилю"` к командам setup и doctor.

## Обновление и откат

Для установленной версии 0.4.0 или новее выполните `npx --no-install gzx-mail-mcp update --with-skill`. Проверьте план, закройте Thunderbird и MCP-клиенты, повторите команду с `--apply`. Без установленного скилла уберите `--with-skill`. Сохраните путь к резервной копии. Команда `npx --no-install gzx-mail-mcp rollback --backup "путь"` покажет план отката, а `--apply` применит его. [Подробности и ограничения](setup.md)

## Доступ и приватность

- **Локальное подключение.** Сервер общается с расширением через 127.0.0.1. Повторно вводить пароль от почты не нужно. Thunderbird продолжает обращаться к провайдерам, а ИИ-клиент может передавать данные поставщику модели. [Подробнее](../PRIVACY.md)
- **Разрешения.** При стандартных настройках расширения доступны 26 инструментов в режиме чтения, 31 с записью и отправкой, 81 в полном режиме. Ограничения расширения действуют независимо от настроек клиента. [Управление доступом](permissions.md)
- **Проверка результатов.** Сверяйте выводы сводки с оригиналами. Owl не всегда подтверждает актуальность данных на сервере Exchange. Защищённое содержимое может быть скрыто. Никогда не публикуйте `connection.json`.

## Документация

[Установка](setup.md) · [Руководство для агентов](agents.md) · [Инструменты](tools.md) · [Работа с документами](documents.md) · [История изменений](../CHANGELOG.md)

[Сообщить об ошибке](https://github.com/Gizex/gzx-mail-mcp/issues/new/choose) · [Безопасность](../SECURITY.md) · [Участие в проекте](../CONTRIBUTING.md) · [Лицензии](credits.md)

Независимый проект на основе [Thunderbird MCP Томаша Касперчика](https://github.com/TKasperczyk/thunderbird-mcp/tree/v0.11.0/extension). Код GZX распространяется по лицензии MIT. [Исходная лицензия](../extension/LICENSE) · [Компонент MPL 2.0](credits.md).
