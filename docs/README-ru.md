<p align="center"><img src="assets/banner.svg" width="100%" alt="GZX Mail · Thunderbird MCP"></p>

<p align="center"><a href="../README.md">English</a> · <b>Русский</b> · <a href="https://github.com/Gizex/gzx-mail-mcp/releases/latest">Скачать</a> · <a href="store.md">Установка</a> · <a href="tools.md">Инструменты</a> · <a href="../PRIVACY.md">Конфиденциальность</a></p>

# GZX Mail MCP для Thunderbird

[**Расширение 0.6.0**](https://github.com/Gizex/gzx-mail-mcp/releases/download/v0.6.0/GZX-Mail-MCP.xpi) · [**Установщик Windows x64**](https://github.com/Gizex/gzx-mail-mcp/releases/download/v0.6.0/GZX-Mail-Setup-Windows.zip) · [Магазин Thunderbird](https://addons.thunderbird.net/ru/thunderbird/addon/gzx-mail-mcp-reader/)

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

## Установка для Codex и Windows

1. Установите XPI в Thunderbird 162.x через «Дополнения и темы» → шестерёнка → «Установить дополнение из файла». Проверьте номер версии, пока магазин рассматривает обновление. [Переход с Reader и 0.4.2](store.md#обновление-и-откат).
2. При закрытых Codex и Thunderbird распакуйте архив Windows и запустите **setup.cmd**. Node.js уже внутри.
3. Откройте настройки GZX Mail в Thunderbird. Выберите отдельные ящики и календари для чтения либо весь профиль для работы с почтой, адресными книгами, встречами и задачами. Для отправки через Owl включите **отправку**, для черновиков и редактирования включите **изменения**. Перезапустите Codex.

Разрешения действуют для программ под вашей учётной записью ОС. Они могут передавать данные в облако и выполнять разрешённые действия без дополнительного подтверждения. Для Exchange нужен установленный Owl с лицензией. Поддержка документов подключается отдельно. [Установка и откат](store.md#установка) · [Другие клиенты](mcpb.md)

## Документация

[Установка](store.md) · [Руководство для агентов](agents.md) · [Инструменты](tools.md) · [Работа с документами](documents.md) · [История изменений](../CHANGELOG.md)

[Сообщить об ошибке](https://github.com/Gizex/gzx-mail-mcp/issues/new/choose) · [Безопасность](../SECURITY.md) · [Участие в проекте](../CONTRIBUTING.md) · [Лицензии](credits.md)

Независимый проект на основе [Thunderbird MCP Томаша Касперчика](https://github.com/TKasperczyk/thunderbird-mcp/tree/v0.11.0/extension). Код GZX распространяется по лицензии MIT. [Исходная лицензия](../extension/LICENSE) · [Компонент MPL 2.0](credits.md).
