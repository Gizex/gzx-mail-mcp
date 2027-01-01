# Verify a mail briefing

[Русский](#проверка-на-вымышленных-письмах) · [Browser demo](https://gizex.github.io/gzx-mail-mcp/demo.html) · [Test source](../test/briefing-demo.test.mjs)

Can the assistant tell which side owes a reply? Run the same four checks as CI with five synthetic messages. This path needs no Thunderbird profile, mailbox, MCP client, API key or model. Use Node.js 26 from the repository root. Dependency installation needs network access. The checks run offline.

```sh
npm ci --ignore-scripts
npm run bundle
node --test --test-reporter=spec test/briefing-demo.test.mjs
```

The test runs the [extension's JSON-RPC handler](../store/protocol.js) and the [bundled tool implementation](../src/web-core.ts) with a simulated Thunderbird provider. It covers tool behavior in selected-source mode. The HTTP listener, authentication, actual synchronization and the model's final wording require separate checks.

| Message | Expected interpretation |
| --- | --- |
| Budget question followed by a reply in Sent | The reply references the question, even though the subject changed. Omit the question. |
| Review request with me in Cc | No direct request for me. |
| «Пришлите отчёт?» in Inbox | `mail_unanswered` → `mid:report@example.org` |
| Venue question in Sent | `mail_waiting` → `mid:venue@example.org` |

**Why the same mailbox can give different answers.** With cached folders and an offline provider, the two candidates remain visible and `providerConfirmed` is false. Remove Sent instead and the budget question reappears because the reply is missing. The tool sets `partial` and warns about coverage. An agent should disclose that gap before suggesting a follow-up. The final check verifies that the scoped catalog excludes `sendMail` and that a direct call fails before it reaches the simulated provider.

## Check a desktop client

Use a disposable profile, a test account containing only invented mail and a separate key. Keep all real accounts out of that profile. Follow [setup](store.md) with **selected sources** and read access only. All keys share permissions. Your client may send results to a model provider.

1. **Discovery.** Refresh the live tool list. Look for `mail_briefing`. If the client filters tools, record that limitation.
2. **Read.** Ask for a fresh `listAccounts` call. Check the selected account locally. Stop if any unexpected source appears.
3. **Briefing.** Ask for `mail_briefing` for that account over the last seven days. Check Inbox and Sent against the originals. Record only whether the result was complete, partial or unavailable. No send or write is needed.
4. **Revocation.** Revoke the disposable key in Thunderbird. A new `listAccounts` request using that same key should fail. A cached tool list proves nothing about access.

If the scope or revocation check fails, disconnect and [report privately](../SECURITY.md). Otherwise [share a compatibility result](https://github.com/Gizex/gzx-mail-mcp/issues/new?template=compatibility.yml) using only versions and outcomes. Check [existing reports](https://github.com/Gizex/gzx-mail-mcp/issues?q=is%3Aissue+%22%5BCompatibility%5D%22+in%3Atitle) first. Never post keys, logs, screenshots, addresses or message contents.

## Проверка на вымышленных письмах

Запустите три команды в начале страницы из корня проекта с Node.js 26. Интернет нужен для установки зависимостей. Сами тесты выполняются локально без Thunderbird, почтового аккаунта, ключей и модели. Они проверяют обработчик JSON-RPC и код расширения. Почтовый провайдер заменён тестовыми данными.

Из пяти писем остаются два кандидата. На запрос отчёта нужно ответить вам, а по месту встречи вы ждёте ответа. Письмо в копии и вопрос о бюджете с ответом в «Отправленных» не попадают в список. Без сети данные могут устареть. Без «Отправленных» вопрос о бюджете появляется снова, и инструмент предупреждает о неполном результате. Четвёртый тест проверяет запрет отправки в режиме выбранных источников.

Для проверки клиента используйте отдельный профиль с тестовой почтой и временным ключом. [Откройте только чтение выбранного ящика](store.md#установка). Обновите список инструментов, вызовите `listAccounts`, сверьте доступ и запросите `mail_briefing` за неделю. Отзовите ключ и убедитесь, что новый запрос с ним отклонён. Если видны лишние источники или ключ продолжает работать, отключите клиент и [сообщите об этом приватно](../SECURITY.md). В остальных случаях можно [поделиться результатом](https://github.com/Gizex/gzx-mail-mcp/issues/new?template=compatibility.yml). Укажите только версии и итоги проверок.
