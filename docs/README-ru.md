# MCP-сервер для Thunderbird · GZX Mail

[![Thunderbird Add-ons](https://img.shields.io/badge/Thunderbird-%D0%A3%D1%81%D1%82%D0%B0%D0%BD%D0%BE%D0%B2%D0%B8%D1%82%D1%8C-0D73CC?style=for-the-badge&logo=thunderbird&logoColor=white)](https://addons.thunderbird.net/ru/thunderbird/addon/gzx-mail-mcp-reader/)
[![GitHub Releases](https://img.shields.io/badge/GitHub-XPI-24292F?style=for-the-badge&logo=github&logoColor=white)](https://github.com/Gizex/gzx-mail-mcp/releases/latest)
[![MCP Registry](https://img.shields.io/badge/MCP-%D0%A0%D0%B5%D0%B5%D1%81%D1%82%D1%80-6D45C5?style=for-the-badge&logo=modelcontextprotocol&logoColor=white)](https://registry.modelcontextprotocol.io/v0.1/servers/io.github.Gizex%2Fgzx-mail-mcp/versions/latest)

[English](../README.md) · [Настройка](store.md#установка) · [Интерактивное демо](https://gizex.github.io/gzx-mail-mcp/demo.html) · [Как это работает](https://gizex.pro/posts/thunderbird-mcp/) · [Что нового](../CHANGELOG.md)

Подключите ИИ-помощника к Thunderbird. Попросите его найти письма без ответа, собрать информацию к встрече, сравнить вложения или подготовить ответ. MCP-сервер работает прямо в Thunderbird.

<p align="center">
  <a href="assets/screenshots/permissions-ru.png"><img src="assets/screenshots/permissions-ru.png" alt="Настройки доступа в тёмной теме" width="46%"></a>
  <a href="assets/screenshots/connection-en.png"><img src="assets/screenshots/connection-en.png" alt="Подключение ИИ-клиента" width="46%"></a>
  <br><em>Настройки GZX Mail 1.0.1 на демонстрационных данных.</em>
</p>

**Попробуйте без доступа к почте.** [Откройте демо в браузере](https://gizex.github.io/gzx-mail-mcp/demo.html) или [запустите тесты на пяти вымышленных письмах](verification.md#проверка-на-вымышленных-письмах). Они показывают, почему без папки «Отправленные» уже закрытый вопрос может снова попасть в сводку.

## Что умеет

- **Разбирать почту.** Найти, кому вы ещё не ответили и от кого сами ждёте ответа.
- **Готовить к встречам.** Собрать связанную переписку, договорённости и открытые вопросы.
- **Работать с вложениями.** Искать и сравнивать PDF, Word и Excel, распознавать текст в сканах PDF на вашем компьютере.
- **Управлять почтой и календарём.** Создавать черновики, отправлять письма и редактировать события с вашего разрешения.

## Как начать

Проверено на Windows с Thunderbird 153.9 ESR и 162.0. Диапазон совместимости Thunderbird — 153.9–162.x.

1. Установите расширение из [Thunderbird Add-ons](https://addons.thunderbird.net/ru/thunderbird/addon/gzx-mail-mcp-reader/) (рекомендуемый способ). Нажмите «Загрузить сейчас». Пока Mozilla проверяет выпуск, используйте прямую ссылку — магазин покажет предупреждение о модерации. Если магазин недоступен или вы предпочитаете ручную загрузку, скачайте `GZX-Mail-MCP.xpi` из [GitHub Releases](https://github.com/Gizex/gzx-mail-mcp/releases/latest). В Thunderbird откройте «Дополнения и темы → ⚙ → Установить дополнение из файла» и выберите скачанный XPI.
2. Откройте настройки GZX Mail, выберите ящик или календарь, разрешите чтение и создайте ключ.
3. Подключите помощника по [инструкции](store.md#установка). В Windows есть мастер для Codex, Claude Code, Cursor, VS Code, OpenCode 2 и Gemini CLI. Другие локальные клиенты с поддержкой Streamable HTTP можно подключить вручную. Оставьте Thunderbird открытым и храните ключ в защищённом месте.

Попробуйте такой запрос.

> Сравни входящие и отправленные за последнюю неделю. Кто ждёт моего ответа, а от кого жду ответа я? Добавь ссылки на письма. Ничего не меняй.

<details>
<summary>Посмотреть пример сводки по письмам</summary>

<img src="assets/screenshots/mail-briefing-demo.png" alt="Демонстрационная сводка по вымышленным письмам" width="680">

</details>

## Доступ к данным

Начните с одного ящика или календаря. Доступ ко всему профилю охватывает текущие и будущие аккаунты, контакты и вложения. Изменения и отправка разрешаются отдельно. У всех ключей общие права, каждый ключ можно отозвать. Для расширенных функций Thunderbird запрашивает полный системный доступ. ИИ-клиент может передавать данные своему провайдеру. Для Exchange требуется лицензия [Owl](https://www.beonex.com/owl/).

## Как помочь

Пробуете другой клиент или версию Thunderbird? [Проверьте совместимость](verification.md#проверка-на-вымышленных-письмах) на отдельном тестовом профиле. Для отчёта достаточно версий и результатов. В [плане работ](../ROADMAP.md) есть задачи по разбору писем и вложений.

[Инструменты](tools.md) · [Вложения](documents.md) · [Конфиденциальность](../PRIVACY.md#русский) · [Безопасность](../SECURITY.md) · [Разработка](../CONTRIBUTING.md) · [Авторы и лицензии](credits.md)

Независимый проект на основе [Thunderbird MCP Томаша Касперчика](https://github.com/TKasperczyk/thunderbird-mcp/tree/v0.11.0/extension). Лицензия MIT.
