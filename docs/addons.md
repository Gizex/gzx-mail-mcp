# Thunderbird Add-ons submission draft

**Status: preparation only.** Install the matching XPI and local server from [GitHub Releases](https://github.com/Gizex/gzx-mail-mcp/releases). GZX Mail targets [Thunderbird Add-ons (ATN)](https://addons.thunderbird.net/), not the Firefox browser. No ATN approval or listing is implied.

## Before submission

The [ATN review policy](https://thunderbird.github.io/atn-review-policy/) requires manual review for this privileged [Experiment](https://developer.thunderbird.net/add-ons/mailextensions/experiments) and message access. Address these open issues before submission.

1. **Transport and consent.** The current bridge uses bearer-authenticated HTTP on IPv4 loopback. ATN requires encryption for sensitive data and HTTPS for tokens. Do not assume a localhost exemption. Resolve transport requirements with reviewers or replace the bridge. Require an explicit first-run choice of what to share before clients can access personal data. Current defaults include all accounts.
2. **Experiment scope.** Follow the [reviewer guide](https://addons-reviewer-guide.thunderbird.net/add-on-review-guide). Move control logic into the WebExtension and use supported APIs where available. In particular, assess `browser.messages.query` in place of the privileged Gloda search. Document each remaining privileged operation and remove unused permissions.
3. **Third-party code.** The bundled Mozilla `httpd.sys.mjs` has local safety patches. ATN requires unmodified released libraries. Replace this dependency or resolve its treatment with reviewers without removing size and request checks. Recheck the source archive against the [submission guide](https://webextension-api.thunderbird.net/en/mv2/guides/sourceCodeSubmission.html).
4. **Distribution.** Test a store-managed XPI update independently of the Node package. The bridge requires matching versions. Confirm that users can restore service after an automatic add-on update. Revise the text below and [privacy policy](../PRIVACY.md) to match the submitted build. Paste the full policy into ATN's privacy field for each locale.

## English listing

**GZX Mail MCP for Thunderbird**

Connect a trusted AI client to your Thunderbird mail and calendars. Requires the matching local GZX Mail MCP server.

Search conversations, find requests that may need a reply, check meeting conflicts and prepare drafts. With additional permissions, clients can send mail, export attachments and edit messages, contacts, filters, tasks and events. Direct actions can run without a review window.

Requires Thunderbird 162.x, Node.js 22.18+ and a client supporting MCP over stdio. GZX Mail is free. Optional Exchange access uses a separately licensed Owl installation. Your AI service may charge for use.

The extension requires full system access. Choose accounts and tools in its options before connecting. The local server passes requested data, including message and attachment contents, to your client. Your client may send it to a cloud model. GZX Mail operates no hosted mailbox service.

## Описание на русском

**GZX Mail MCP for Thunderbird**

Подключите доверенный ИИ-клиент к почте и календарям Thunderbird. Нужен локальный сервер GZX Mail MCP той же версии.

Ищите переписку, находите вопросы без ответа, проверяйте пересечения встреч и готовьте черновики. С дополнительными разрешениями клиент может отправлять письма, сохранять вложения, изменять сообщения, контакты, фильтры, задачи и встречи. Прямые действия могут выполняться без окна подтверждения.

Нужны Thunderbird 162.x, Node.js 22.18+ и клиент с поддержкой MCP через stdio. GZX Mail бесплатен. Для работы с Exchange нужен Owl с отдельной лицензией. ИИ-сервис может взимать плату.

Расширение запрашивает полный системный доступ. Перед подключением выберите аккаунты и инструменты в настройках. Локальный сервер передаёт клиенту запрошенные данные, в том числе тексты писем и содержимое вложений. Клиент может отправить их облачной модели. У GZX Mail нет собственного облачного сервиса хранения почты.

## Notes for reviewers

- ID `gzx-mail@gizex.github.io`. This fork of [Thunderbird MCP](https://github.com/TKasperczyk/thunderbird-mcp) adds a separate local Node server, Exchange workflows via Owl, calendar comparisons and guarded send previews. See [credits](credits.md).
- From a release checkout, run `node scripts/package.mjs`. For independent XPI reproduction extract `dist/gzx-mail-<version>-source.zip`, then run `npm ci` and `npm run build` in the extracted directory with Node.js 22.18.0 and npm 10.9.3. Compare the resulting `dist/gzx-mail-<version>.xpi` with the submission. The separate server source is in the matching Git tag.
- Use a disposable profile with a test mailbox, two synthetic messages and one local calendar event. Follow [setup](setup.md) with default read-only access. Run `gzx-mail-mcp doctor` and call `listAccounts`, `mail_search`, `getMessage` and `calendar_agenda`. Disable `getMessage` in extension options and verify that direct reading fails. Do not send real mail.
- Supply isolated test access privately to reviewers where necessary, including for Exchange. Never provide real users' credentials or connection files. Include the tested server package, access instructions and details of any external costs.
