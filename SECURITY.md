# Security · Безопасность

[Report a vulnerability privately](https://github.com/Gizex/gzx-mail-mcp/security/advisories/new). Please include the affected version, operating system, minimal reproduction using synthetic data, impact and any mitigations. Never upload a profile, connection file, bearer token, raw email, customer document or unredacted log.

Use the latest paired release. Restrict account and tool visibility in the add-on, keep encrypted-message access disabled and give your client only the permissions it needs. Other processes with access to your profile may read the local bridge credential. If exposed, disable GZX Mail, stop its clients and restart Thunderbird with a new connection before reconnecting trusted clients. Review Sent, Outbox, drafts and calendar changes.

[Приватно сообщить об уязвимости](https://github.com/Gizex/gzx-mail-mcp/security/advisories/new). Укажите версию, ОС, последствия и шаги воспроизведения на вымышленных данных. Не прикладывайте профиль, файл подключения, токен, письма, документы или полные журналы.

Ограничьте аккаунты и инструменты в настройках дополнения. При утечке данных подключения отключите расширение, остановите клиенты, перезапустите Thunderbird и убедитесь, что создано новое подключение. Проверьте исходящие, отправленные, черновики и изменения календаря.

[Data flow](PRIVACY.md) · [Permissions](docs/permissions.md)
