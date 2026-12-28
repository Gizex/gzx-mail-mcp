"use strict";

const labels = {
  en: {
    title: "MCP Server for Thunderbird",
    windows: "Set a key on Windows",
    winKey: "Open “Edit environment variables for your account” in Windows. In User variables create {env} and paste only the key as the value. Confirm the dialogs.",
    winFile: "Skip this step if already configured. Back up {path}. Merge the template below, keeping only one gzx_mail entry.",
    winTest: "Fully quit and reopen your client and terminal. Keep Thunderbird open and ask the client to list shared mailboxes or calendars. Check the last successful call here.",
    winRisk: "Windows user variables can be read by other local programs. Use only a trusted computer. Keep the key out of chats, commands and configuration files. Clear the clipboard after pasting.",
    copySteps: "Copy instructions without key",
    expanded: "This extends access for every existing key immediately. Revoke keys you no longer trust before saving.",
    accept: "I agree to extend access for all clients.",
    start: "Choose a mailbox or calendar and save. Read access is enough to get started.",
    nextKey: "Create one key for your client. The server will start automatically.",
    pendingCall: "Waiting for a successful tool call. Ask your client to list shared calendars or mailboxes.",
    success: "Last successful tool call",
    noReply: "The settings page cannot reach the extension. Retry or reopen Thunderbird.",
    noGrants: "Access is no longer available. Reopen settings to review permissions.",
    intro: "Give your AI client access to mail and calendars on this computer. Keep Thunderbird open during use.",
    retry: "Retry",
    access: "1. Set permissions",
    privacy: "Every key shares these permissions. Clients may send data to cloud AI models. Only give keys to trusted clients.",
    connect: "2. Connect a client",
    keysIntro: "Create a separate key for each client. You can revoke it at any time.",
    choose: "Client",
    other: "Other HTTP",
    keyName: "Key name",
    create: "Create key",
    copyUrl: "Copy URL",
    keys: "Client keys",
    once: "Save this key now. It disappears in five minutes or when you leave this page. Never paste it into a chat.",
    show: "Reveal key",
    hide: "Hide key",
    done: "Done",
    copyToken: "Copy key",
    configure: "Client configuration",
    copyConfig: "Copy template",
    verify: "Restart your client and ask it to list the shared mailboxes or calendars.",
    env: "Save the key as {env} in the client environment. Setup adds the server without the key.",
    gemini: "Gemini CLI can filter this variable. To allow it, add its name to security.allowedEnvironmentVariables in settings.json. This also exposes it to Gemini tools.",
    vscode: "Start gzx_mail in VS Code and paste the key into the private “GZX Mail token” prompt.",
    merge: "Manual setup · Merge this entry into {path}. Keep other servers and inputs.",
    userConfig: "the VS Code user mcp.json (MCP: Open User Configuration)",
    preview: "Set up ",
    open: "Open in ",
    copyLink: "Copy link",
    cli: "Alternative command for PowerShell or Bash",
    copyCommand: "Copy command",
    confirm: "Close the client. Add gzx_mail to this user configuration for all projects? The key stays out of the file.",
    backup: "A backup will be saved next to the file. It may contain other secrets. Keep it private.",
    install: "Add server",
    cancel: "Cancel",
    ready: "Review the destination",
    installed: "Server added. Finish the key step above and restart the client.",
    exists: "The server already exists. Check its settings before using the key.",
    unsupported: "Automatic setup is unavailable here. Use the manual template.",
    invalid: "Could not safely edit this file. Check it and merge the template manually.",
    conflict: "Conflicting settings found. Review them and merge the template manually.",
    changed: "The file or preview changed. Review it again.",
    error: "Setup failed. Check the file before trying again or use manual setup.",
    http: "Use Streamable HTTP. Replace <token> with the key in your client's private authorization settings.",
    lock: "Save access permissions to enable key creation.",
    pending: "Save or discard permission changes before creating a key.",
    keyError: "Could not update keys. Check the server and try again.",
    fresh: "Not used yet",
    last: "Last success",
    none: "No client keys yet.",
    usage: "Keys used at least once",
    remove: "Revoke",
    copied: "Copied to clipboard.",
    manual: "Clipboard unavailable. Select and copy manually.",
    keyRevoked: "Key revoked.",
    unavailable: "Server unavailable. Retry or reopen Thunderbird. Check whether another profile is already using port 17831.",
    local: "Key usage stays in this profile. No telemetry.",
    mode: "Choose what to share",
    selected: "Read selected mailboxes and calendars only",
    full: "Entire Thunderbird profile with optional actions",
    actions: "Profile permissions",
    exposure: "Clients can read original messages and attachments, events, tasks and contacts across all current and future accounts, calendars and address books. Encrypted content stays hidden. Clients can also query the Exchange directory and availability via Owl. Both additional permissions are optional.",
    write: "Allow changes and deletion",
    writeInfo: "Edit mail, drafts, folders, rules, contacts, tasks and events. Attach local files to drafts and save attachments to disk.",
    send: "Allow sending mail",
    sendInfo: "Send, forward and reply from your accounts, including Exchange via Owl. Local files can be sent as attachments.",
    risk: "Actions run without a confirmation window. Allowing both can also send meeting notifications or replies via filters. With both enabled, GZX checks for the optional Send Later add-on and requests its scheduling settings. Revoking permissions cannot undo actions already started.",
    current: "Current access",
    limited: "Selected items, read only",
    profile: "Entire profile",
    read: "Read only",
    edit: "Changes",
    sending: "Sending",
    grantFull: "Allow access to the entire profile",
    grantWrite: "Allow profile access and changes",
    grantSend: "Allow profile access and sending",
    grantBoth: "Allow profile access, changes and sending",
    policy: "Privacy policy",
    accounts: "Mail accounts",
    calendars: "Calendars",
    allow: "Allow selected access",
    update: "Save access changes",
    revoke: "Revoke all access",
    working: "Checking…",
    connected: "Server running",
    waiting: "Ready for a key",
    offline: "Offline",
    idle: "No access granted",
    empty: "Nothing here yet. Add an entry in Thunderbird and reopen this page.",
    failure: "Could not load permissions. Reopen this page or disable the extension to stop access.",
    saveFailed: "Could not save changes. Try again or disable the extension to stop access.",
    saved: "Permissions saved.",
    revoked: "Access revoked. Data already shared stays with your client.",
  },
  ru: {
    title: "MCP-сервер для Thunderbird",
    windows: "Как сохранить ключ в Windows",
    winKey: "В поиске Windows найдите «Изменение переменных среды текущего пользователя». В пользовательских переменных создайте {env} и вставьте в поле значения только ключ. Нажмите ОК во всех окнах.",
    winFile: "Пропустите этот шаг, если сервер уже добавлен. Сделайте копию {path}. Добавьте шаблон ниже, оставив только одну запись gzx_mail.",
    winTest: "Полностью закройте и снова откройте клиент и терминал. Оставьте Thunderbird открытым. Попросите клиент показать доступные ящики или календари. Здесь появится время успешного вызова.",
    winRisk: "Переменные пользователя видны другим локальным программам. Используйте только доверенный компьютер. Не вставляйте ключ в чат, команду или файл настроек. После вставки очистите буфер обмена.",
    copySteps: "Скопировать инструкцию без ключа",
    expanded: "Все действующие ключи сразу получат расширенные права. Перед сохранением отзовите ключи, которым больше не доверяете.",
    accept: "Согласен расширить доступ для всех клиентов.",
    start: "Выберите ящик или календарь и сохраните доступ. Для начала достаточно чтения.",
    nextKey: "Создайте ключ для своего клиента. Сервер запустится автоматически.",
    pendingCall: "Ждём первого успешного вызова. Попросите клиент показать доступные календари или ящики.",
    success: "Последний успешный вызов",
    noReply: "Нет ответа от расширения. Повторите попытку или перезапустите Thunderbird.",
    noGrants: "Доступ закрыт. Откройте настройки заново и проверьте разрешения.",
    intro: "Подключите ИИ-клиент к почте и календарям на этом компьютере. Во время работы оставляйте Thunderbird открытым.",
    retry: "Повторить",
    access: "1. Выберите доступ",
    privacy: "Все ключи дают одинаковые права. Клиенты могут передавать данные облачным ИИ-сервисам. Выдавайте ключи только доверенным приложениям.",
    connect: "2. Подключите клиент",
    keysIntro: "Создайте отдельный ключ для каждого клиента. Любой ключ можно отозвать.",
    choose: "Клиент",
    other: "Другой HTTP",
    keyName: "Название ключа",
    create: "Создать ключ",
    copyUrl: "Копировать URL",
    keys: "Ключи клиентов",
    once: "Сохраните ключ сейчас. Он исчезнет через пять минут или при закрытии страницы. Не вставляйте ключ в чат.",
    show: "Показать ключ",
    hide: "Скрыть ключ",
    done: "Готово",
    copyToken: "Копировать ключ",
    configure: "Настройка клиента",
    copyConfig: "Копировать шаблон",
    verify: "Перезапустите клиент и попросите его показать доступные ящики или календари.",
    env: "Сохраните ключ в переменной окружения клиента {env}. Автонастройка добавит сервер без ключа.",
    gemini: "Gemini CLI может отфильтровать переменную. Чтобы разрешить её, добавьте имя в security.allowedEnvironmentVariables в settings.json. Тогда она станет доступна и инструментам Gemini.",
    vscode: "Запустите gzx_mail в VS Code и вставьте ключ в защищённое поле «GZX Mail token».",
    merge: "Вручную добавьте запись в {path}. Сохраните остальные серверы и поля ввода.",
    userConfig: "пользовательский mcp.json VS Code (MCP: Open User Configuration)",
    preview: "Настроить ",
    open: "Открыть в ",
    copyLink: "Скопировать ссылку",
    cli: "Вариант с командой для PowerShell или Bash",
    copyCommand: "Скопировать команду",
    confirm: "Закройте клиент. Добавить gzx_mail в этот файл для всех проектов пользователя? Ключ в файл не попадёт.",
    backup: "Рядом с файлом появится резервная копия. Защитите её, в ней могут быть другие секреты.",
    install: "Добавить сервер",
    cancel: "Отмена",
    ready: "Проверьте путь к файлу",
    installed: "Сервер добавлен. Завершите настройку ключа по инструкции выше и перезапустите клиент.",
    exists: "Сервер уже добавлен. Перед использованием ключа проверьте его настройки.",
    unsupported: "Здесь автонастройка недоступна. Используйте шаблон ниже.",
    invalid: "Не удалось безопасно изменить файл. Проверьте его и добавьте запись вручную.",
    conflict: "Обнаружен конфликт настроек. Проверьте файл и добавьте запись вручную.",
    changed: "Файл или условия установки изменились. Проверьте путь ещё раз.",
    error: "Не удалось настроить клиент. Проверьте файл перед повтором или используйте шаблон.",
    http: "Выберите Streamable HTTP. Замените <token> ключом в защищённых настройках авторизации клиента.",
    lock: "Для создания ключа сохраните настройки доступа.",
    pending: "Перед созданием ключа сохраните или отмените изменения доступа.",
    keyError: "Не удалось обновить ключи. Проверьте сервер и повторите попытку.",
    fresh: "Пока не использован",
    last: "Последний успешный вызов",
    none: "Ключей пока нет.",
    usage: "Использовано ключей",
    remove: "Отозвать",
    copied: "Скопировано в буфер обмена.",
    manual: "Буфер обмена недоступен. Выделите и скопируйте вручную.",
    keyRevoked: "Ключ отозван.",
    unavailable: "Сервер недоступен. Повторите попытку или перезапустите Thunderbird. Проверьте, не занят ли порт 17831 другим профилем.",
    local: "История использования ключей остаётся в профиле. Телеметрии нет.",
    mode: "Что открыть клиенту",
    selected: "Только чтение выбранных ящиков и календарей",
    full: "Весь профиль Thunderbird с выбором действий",
    actions: "Доступ к профилю",
    exposure: "Клиент сможет читать исходные письма и вложения, встречи, задачи и контакты во всех аккаунтах, календарях и адресных книгах, включая добавленные позднее. Зашифрованное содержимое скрыто. Через Owl доступны справочник Exchange и сведения о занятости. Оба разрешения ниже необязательны.",
    write: "Разрешить изменения и удаление",
    writeInfo: "Клиент сможет менять письма, черновики, папки, фильтры, контакты, задачи и встречи, прикреплять локальные файлы к черновикам и сохранять вложения на диск.",
    send: "Разрешить отправку писем",
    sendInfo: "Клиент сможет отправлять и пересылать письма, отвечать от вашего имени, в том числе через Owl для Exchange, и отправлять локальные файлы во вложениях.",
    risk: "Действия выполняются без окна подтверждения. При выдаче обоих разрешений возможна отправка уведомлений о встречах и автоответов через фильтры. В этом режиме GZX проверит наличие дополнения Send Later и запросит его настройки отложенной отправки. Отзыв доступа не отменяет уже начатые действия.",
    current: "Текущий доступ",
    limited: "Чтение выбранных данных",
    profile: "Весь профиль",
    read: "Только чтение",
    edit: "Изменения",
    sending: "Отправка",
    grantFull: "Разрешить чтение всего профиля",
    grantWrite: "Разрешить чтение и изменения во всём профиле",
    grantSend: "Разрешить чтение и отправку во всём профиле",
    grantBoth: "Разрешить чтение, изменения и отправку во всём профиле",
    policy: "Конфиденциальность",
    accounts: "Почтовые ящики",
    calendars: "Календари",
    allow: "Разрешить доступ к выбранному",
    update: "Сохранить изменения",
    revoke: "Отозвать весь доступ",
    working: "Проверка…",
    connected: "Сервер работает",
    waiting: "Создайте первый ключ",
    offline: "Нет связи",
    idle: "Доступ закрыт",
    empty: "Список пуст. Добавьте данные в Thunderbird и откройте эту страницу заново.",
    failure: "Не удалось загрузить настройки. Откройте страницу заново. Чтобы закрыть доступ, отключите расширение.",
    saveFailed: "Изменения не сохранены. Повторите попытку. Чтобы закрыть доступ, отключите расширение.",
    saved: "Разрешения сохранены.",
    revoked: "Доступ закрыт. Ранее переданные данные останутся у клиента.",
  },
};

const byId = id => document.getElementById(id);
let language = browser.i18n.getUILanguage().startsWith("ru") ? "ru" : "en";
let saved = { accountIds: [], calendarIds: [] };
let busy = true;
let ready = false;
let status = "working";
let feedback = "";
let warning = "";
let checking = 0;
let serverIssue = "";
let refreshing = false;
let renderedLanguage = "";
function setText(el, value) {
  if (el.textContent !== value) el.textContent = value;
}

function selected() {
  if (byId("full").checked) {
    return { accountIds: [], calendarIds: [], full: true, write: byId("write").checked, send: byId("send").checked };
  }
  const ids = key => [...byId(key).querySelectorAll("input:checked")].map(input => input.value);
  return { accountIds: ids("accountIds"), calendarIds: ids("calendarIds") };
}

function hasAccess(grants) {
  return grants.full || grants.accountIds.length + grants.calendarIds.length > 0;
}

function render() {
  const text = labels[language];
  if (renderedLanguage !== language) {
    document.documentElement.lang = renderedLanguage = language;
    document.querySelectorAll("[data-label]").forEach(el => setText(el, text[el.dataset.label]));
  }
  byId("language").textContent = language === "ru" ? "English" : "Русский";
  byId("privacy").textContent = text.privacy;
  setText(byId("status"), text[status]);
  byId("status").dataset.state = status;
  setText(byId("warning"), text[warning] || "");
  setText(byId("feedback"), text[feedback] || "");
  byId("revoke").hidden = !hasAccess(saved);
  byId("revoke").disabled = busy;
  const active = saved.full ? [text.profile, !saved.write && !saved.send && text.read,
    saved.write && text.edit, saved.send && text.sending].filter(Boolean).join(" · ") : text.limited;
  byId("active").textContent = hasAccess(saved) ? text.current + " · " + active : "";
  const choice = selected();
  const full = choice.full === true;
  byId("permissions").hidden = !full;
  byId("permissions").disabled = busy || !ready || !full;
  byId("modes").disabled = busy || !ready;
  byId("accountIds").hidden = byId("calendarIds").hidden = full || !ready;
  byId("accountIds").disabled = byId("calendarIds").disabled = busy || !ready || full;
  const fullButton = choice.send ? (choice.write ? text.grantBoth : text.grantSend)
    : (choice.write ? text.grantWrite : text.grantFull);
  byId("apply").textContent = full ? fullButton : saved.full || !hasAccess(saved) ? text.allow : text.update;
  byId("apply").setAttribute("aria-describedby", full ? "privacy exposure risk" : "privacy");
  const changed = ["full","write","send"].some(key => saved[key] !== choice[key]) ||
    ["accountIds","calendarIds"].some(key => saved[key].length !== choice[key].length ||
    choice[key].some(id => !saved[key].includes(id)));
  // All existing keys inherit new grants. Explain any increase before it takes effect.
  const expanding = hasAccess(saved) && (full
    ? !saved.full || (choice.send && !saved.send) || (choice.write && !saved.write)
    : !saved.full && ["accountIds","calendarIds"].some(key => choice[key].some(id => !saved[key].includes(id))));
  byId("expansion").hidden = !expanding;
  if (!expanding) byId("accept").checked = false;
  byId("apply").disabled = busy || !ready || !hasAccess(choice) || !changed || (expanding && !byId("accept").checked);
  renderConnect(changed);
}

let clients = [];
let endpoint = "";
let updatingKeys = false;
let issued;
let expiry;
const clientRows = new Map();
let clientType = "Codex";
let setup;

// Only the fixed loopback URL and literal variable references go into client payloads.
function configuration(client, url, legacy, t) {
  const headers = ref => ({Authorization:"Bearer " + ref});
  const server = definition => ({gzx_mail:definition});
  switch (client) {
    case "Codex":
      return {
        id:"codex", env:"GZX_MAIL_TOKEN", path:"~/.codex/config.toml",
        command:"codex mcp add gzx_mail --url " + url + " --bearer-token-env-var GZX_MAIL_TOKEN",
        config:'[mcp_servers.gzx_mail]\nurl = "' + url + '"\nbearer_token_env_var = "GZX_MAIL_TOKEN"',
      };
    case "Cursor": {
      const entry = {url, headers:headers("${env:GZX_MAIL_CURSOR_TOKEN}")};
      return {
        id:"cursor", env:"GZX_MAIL_CURSOR_TOKEN", path:"~/.cursor/mcp.json",
        link:"cursor://anysphere.cursor-deeplink/mcp/install?name=gzx_mail&config=" + encodeURIComponent(btoa(JSON.stringify(entry))),
        config:{mcpServers:server(entry)},
      };
    }
    case "VS Code": {
      const entry = {type:"http", url, headers:headers("${input:gzx-mail-token}")};
      const inputs = [{id:"gzx-mail-token",type:"promptString",description:"GZX Mail token",password:true}];
      return {
        id:"vscode", path:t.userConfig,
        link:"vscode:mcp/install?" + encodeURIComponent(JSON.stringify({name:"gzx_mail",...entry,inputs})),
        config:{servers:server(entry),inputs},
      };
    }
    case "Claude Code":
      return {
        id:"claude", env:"GZX_MAIL_CLAUDE_TOKEN", path:"~/.claude.json",
        command:"claude mcp add --scope user --transport http gzx_mail " + url + " --header 'Authorization: Bearer ${GZX_MAIL_CLAUDE_TOKEN}'",
        config:{mcpServers:server({type:"http",url,headers:headers("${GZX_MAIL_CLAUDE_TOKEN}")})},
      };
    case "Gemini CLI":
      return {
        id:"gemini", env:"GZX_MAIL_GEMINI_TOKEN", path:"~/.gemini/settings.json",
        config:{mcpServers:server({httpUrl:url,headers:headers("${GZX_MAIL_GEMINI_TOKEN}")})},
      };
    case "OpenCode": {
      const servers = server({type:"remote",url,oauth:false,headers:headers("{env:GZX_MAIL_OPENCODE_TOKEN}")});
      return {
        id:legacy ? undefined : "opencode", env:"GZX_MAIL_OPENCODE_TOKEN", path:"~/.config/opencode/opencode.json",
        config:{mcp:legacy ? servers : {servers}},
      };
    }
    default:
      return {config:{mcpServers:server({type:"http",url,headers:headers("<token>")})}};
  }
}

function renderSetup(changed) {
  const t = labels[language];
  const spec = configuration(clientType, endpoint, byId("legacy").checked, t);
  const locked = busy || updatingKeys || changed || status !== "connected" || !ready;
  if (changed || !clients.length || !endpoint || status === "offline") setup = undefined;
  byId("setup").hidden = !spec.id || !browser.gzxSetup;
  byId("preview").disabled = byId("install").disabled = locked;
  byId("preview").hidden = setup?.status === "ready" || setup?.status === "installed";
  byId("cancel").disabled = byId("legacy").disabled = updatingKeys;
  byId("confirmSetup").hidden = setup?.status !== "ready";
  byId("backup").hidden = !setup?.backup;
  byId("setupFeedback").dataset.installed = String(setup?.status === "installed");
  setText(byId("setupFeedback"), t[setup?.status] || "");
  setText(byId("destination"), setup?.path || "");
  setText(byId("preview"), t.preview + clientType);
  setText(byId("auth"), spec.env
    ? t.env.replace("{env}", spec.env) + (spec.id === "gemini" ? " " + t.gemini : "")
    : spec.id === "vscode" ? t.vscode : t.http);
  byId("legacyChoice").hidden = clientType !== "OpenCode";
  byId("windows").hidden = !spec.env;
  setText(byId("winKey"), t.winKey.replace("{env}", spec.env || ""));
  setText(byId("winFile"), t.winFile.replace("{path}", (spec.path || "").replace(/^~/,"%USERPROFILE%").replaceAll("/","\\")));
  byId("links").hidden = !spec.link;
  if (spec.link) byId("openClient").href = spec.link;
  else byId("openClient").removeAttribute("href");
  setText(byId("openClient"), t.open + clientType);
  byId("cli").hidden = !spec.command;
  setText(byId("command"), spec.command || "");
  setText(byId("help"), spec.path ? t.merge.replace("{path}",spec.path) : "");
  setText(byId("config"), typeof spec.config === "string" ? spec.config : JSON.stringify(spec.config,null,2));
}

async function configure(install) {
  if (busy || updatingKeys || byId("snippet").hidden || byId("setup").hidden ||
      byId(install ? "install" : "preview").disabled) return;
  const {id} = configuration(clientType, endpoint, byId("legacy").checked, labels[language]);
  const ticket = setup?.ticket;
  if (!id || (install && (!ticket || setup?.status !== "ready"))) return;
  updatingKeys = true;
  ++checking;
  setup = {status:"working"};
  render();
  try {
    const reply = install ? await browser.gzxSetup.install(id,ticket) : await browser.gzxSetup.preview(id);
    const valid = install ? ["installed","changed","error"] : ["ready","exists","unsupported","invalid","conflict","error"];
    if (!valid.includes(reply?.status) || (reply.status === "ready" && (!reply.path || !reply.ticket))) throw Error();
    setup = reply;
  } catch {
    setup = {status:"error"};
  } finally {
    updatingKeys = false;
    render();
    if (setup?.status === "ready") byId("cancel").focus();
  }
}

function renderClients() {
  const t = labels[language];
  const seen = new Set(clients.map(c => c.id));
  for (const [id, row] of clientRows) {
    if (!seen.has(id)) {
      row.remove();
      clientRows.delete(id);
    }
  }
  setText(byId("usage"), clients.length
    ? t.usage + " · " + clients.filter(c => c.lastUsed > 0).length + " / " + clients.length
    : t.none);
  // Keep each button in place while background usage timestamps change.
  for (const c of clients) {
    let row = clientRows.get(c.id);
    if (!row) {
      row = document.createElement("li");
      const info = document.createElement("div");
      const revoke = document.createElement("button");
      revoke.onclick = () => updateKeys(c.id);
      info.append(document.createElement("strong"), document.createElement("small"));
      row.append(info, revoke);
      byId("clients").append(row);
      clientRows.set(c.id, row);
    }
    setText(row.querySelector("strong"), c.name);
    setText(row.querySelector("small"), c.lastUsed > 0
      ? t.last + " · " + new Date(c.lastUsed).toLocaleString(language) : t.fresh);
    const button = row.querySelector("button");
    setText(button, t.remove);
    button.disabled = updatingKeys || busy;
    button.setAttribute("aria-label", t.remove + " · " + c.name);
  }
}

function renderConnect(changed) {
  const t = labels[language];
  const online = status === "connected" && !!endpoint;
  const last = online && clients.reduce((prev,c) => c.lastUsed > (prev?.lastUsed || 0) ? c : prev, null);
  const progress = byId("progress");
  progress.dataset.verified = String(Boolean(last));
  setText(progress, last ? t.success + " · " + last.name + " · " + new Date(last.lastUsed).toLocaleString(language)
    : online ? t.pendingCall : status === "waiting" ? t.nextKey : status === "idle" ? t.start : "");
  setText(byId("host"), endpoint || "Streamable HTTP");
  byId("copyUrl").hidden = byId("snippet").hidden = !endpoint || !clients.length;
  byId("retry").hidden = status !== "offline";
  setText(byId("trouble"), status === "offline" ? t[serverIssue] : "");
  setText(byId("lockNote"), !hasAccess(saved) ? t.lock : changed ? t.pending : "");
  byId("keyForm").disabled = !ready || !hasAccess(saved) || changed || updatingKeys || busy || !!issued;
  byId("create").disabled = !["connected","waiting"].includes(status) || !byId("keyName").value.trim();
  byId("issued").hidden = !issued;
  byId("issuedTitle").textContent = issued ? issued.name : "";
  byId("show").textContent = byId("token").hidden ? t.show : t.hide;
  byId("revoke").disabled = busy || updatingKeys;
  byId("apply").disabled ||= updatingKeys;
  renderSetup(changed);
  renderClients();
}

function forget() {
  clearTimeout(expiry);
  issued = undefined;
  byId("token").value = "";
  byId("token").hidden = byId("issued").hidden = true;
  byId("keyFeedback").textContent = "";
}

async function updateKeys(id) {
  if (updatingKeys || busy) return;
  const name = byId("keyName").value.trim();
  if (!id && (!name || byId("keyForm").disabled || byId("create").disabled)) return;
  updatingKeys = true;
  byId("keyFeedback").textContent = "";
  ++checking;
  render();
  try {
    if (id) {
      const result = await browser.runtime.sendMessage({type:"revokeClient", id});
      if (!result?.ok) throw Error();
      if (issued?.id === id) forget();
      clients = clients.filter(c => c.id !== id);
      byId("keyFeedback").textContent = labels[language].keyRevoked;
    } else {
      const result = await browser.runtime.sendMessage({type:"createClient", name});
      if (!result?.token || !result.id) throw Error();
      issued = {token:result.token, id:result.id, name};
      clients.push({id:result.id, name, lastUsed:0});
      expiry = setTimeout(() => { forget(); render(); }, 300000);
    }
  } catch {
    byId("keyFeedback").textContent = labels[language].keyError;
  } finally {
    updatingKeys = false;
    render();
    if (issued && !id) byId("copyToken").focus();
    await check();
  }
}

async function copy(value, feedbackId) {
  if (!value) return;
  try {
    await navigator.clipboard.writeText(value);
    byId(feedbackId).textContent = labels[language].copied;
  } catch {
    byId(feedbackId).textContent = labels[language].manual;
  }
}

byId("keyName").oninput = () => { byId("create").disabled = !["connected","waiting"].includes(status) || !byId("keyName").value.trim(); };
byId("create").onclick = () => updateKeys();
byId("preview").onclick = () => configure(false);
byId("install").onclick = () => configure(true);
byId("cancel").onclick = () => { setup = undefined; render(); byId("preview").focus(); };
byId("copyLink").onclick = () => copy(byId("openClient").getAttribute("href"), "configFeedback");
byId("copyCommand").onclick = () => copy(byId("command").textContent, "configFeedback");
byId("copyUrl").onclick = () => copy(endpoint, "urlFeedback");
byId("copyToken").onclick = () => copy(issued?.token, "keyFeedback");
byId("copyConfig").onclick = () => copy(byId("config").textContent, "configFeedback");
byId("copySteps").onclick = () => {
  const t = labels[language];
  const steps = [t.windows, t.winRisk, byId("auth").textContent, "1. " + byId("winKey").textContent, "2. " + byId("winFile").textContent, byId("config").textContent, "3. " + t.winTest];
  copy(steps.join("\n\n"), "configFeedback");
};
byId("show").onclick = () => {
  const field = byId("token");
  field.hidden = !field.hidden || !issued;
  field.value = field.hidden ? "" : issued.token;
  byId("show").textContent = field.hidden ? labels[language].show : labels[language].hide;
  if (!field.hidden) field.select();
};
byId("done").onclick = () => { forget(); render(); byId("keyName").focus(); };
window.addEventListener("pagehide", forget);

async function check(type = "status") {
  const generation = ++checking;
  if (!hasAccess(saved)) {
    status = "idle";
    clients = [];
    endpoint = "";
    forget();
  } else {
    if (type === "retry") {
      status = "working";
      render();
    }
    let timeout;
    const reply = await Promise.race([
      browser.runtime.sendMessage({ type }).catch(() => null),
      new Promise(resolve => { timeout = setTimeout(() => resolve(null), 10000); }),
    ]).finally(() => clearTimeout(timeout));
    if (generation !== checking) return;
    if (reply) endpoint = /^http:\/\/127\.0\.0\.1:17831\/mcp$/.test(reply?.url) ? reply.url : "";
    serverIssue = !reply ? "noReply" : reply.error === "permissions" ? "noGrants" : "unavailable";
    status = reply?.connected && endpoint ? "connected" : reply?.error === "clients" && endpoint ? "waiting" : "offline";
    if (Array.isArray(reply?.clients)) {
      clients = reply.clients;
      if (issued && !clients.some(c => c.id === issued.id)) forget();
    }
  }
  render();
}

function list(key, items) {
  const field = byId(key);
  field.hidden = false;
  if (!items.length) {
    const hint = document.createElement("p");
    hint.dataset.label = "empty";
    hint.textContent = labels[language].empty;
    field.append(hint);
  }
  for (const item of items) {
    const label = document.createElement("label");
    const input = document.createElement("input");
    input.type = "checkbox";
    input.value = item.id;
    input.checked = saved[key].includes(item.id);
    const name = document.createElement("bdi");
    name.textContent = item.name || item.id;
    const note = document.createElement("small");
    note.textContent = items.some(other => other !== item && other.name === item.name)
      ? item.id : item.type;
    label.append(input, name, note);
    field.append(label);
  }
}

async function save(grants) {
  busy = true;
  ++checking;
  feedback = "";
  render();
  try {
    const response = await browser.runtime.sendMessage({type:"setGrants", grants});
    if (!response?.ok) throw Error("Cannot update permissions");
    saved = grants;
    restoreChoices();
    feedback = hasAccess(saved) ? "saved" : "revoked";
    if (ready) warning = "";
  } catch {
    warning = "saveFailed";
  } finally {
    busy = false;
    render();
    await check();
  }
}

function restoreChoices() {
  byId("full").checked = saved.full === true;
  byId("scoped").checked = !saved.full;
  byId("write").checked = saved.write === true;
  byId("send").checked = saved.send === true;
  for (const key of ["accountIds", "calendarIds"]) {
    byId(key).querySelectorAll("input").forEach(input => input.checked = saved[key].includes(input.value));
  }
}

async function load() {
  render();
  try {
    const { grants } = await browser.storage.local.get("grants");
    if (grants) {
      if (!Array.isArray(grants.accountIds) || !Array.isArray(grants.calendarIds)) throw Error("Invalid grants");
      saved = grants.full === true
        ? { accountIds: [], calendarIds: [], full: true, write: grants.write === true, send: grants.send === true }
        : { accountIds: grants.accountIds, calendarIds: grants.calendarIds };
      restoreChoices();
    }
    list("accountIds", await browser.accounts.list(false));
    const calendars = await browser.gzxCalendar.listCalendars();
    list("calendarIds", calendars.filter(item => !item.disabled && item.supportsEvents !== false));
    ready = true;
  } catch {
    warning = "failure";
  } finally {
    busy = false;
    await check();
  }
}

byId("language").onclick = () => {
  language = language === "ru" ? "en" : "ru";
  render();
};
byId("retry").onclick = () => check("retry");
byId("revoke").onclick = () => save({ accountIds: [], calendarIds: [] });
byId("apply").onclick = () => save(selected());
document.onchange = event => {
  if (event.target.name === "client" || event.target.id === "legacy") {
    setup = undefined;
    byId("configFeedback").textContent = "";
  }
  if (event.target.name === "client") {
    byId("legacy").checked = false;
    clientType = event.target.value;
    byId("keyName").value = clientType;
    byId("keyFeedback").textContent = byId("configFeedback").textContent = "";
  }
  if (event.target.id !== "accept" && event.target.closest("#permissions, #modes, #accountIds, #calendarIds")) {
    byId("accept").checked = false;
  }
  if (event.target.name === "scope") byId("send").checked = byId("write").checked = false;
  feedback = "";
  render();
};
browser.storage.onChanged.addListener((changes, area) => {
  if (area === "local" && changes.clients && !changes.grants) refresh();
  if (area === "local" && changes.grants && !busy &&
      JSON.stringify(changes.grants.newValue) !== JSON.stringify(saved)) location.reload();
});
async function refresh() {
  if (document.hidden || busy || updatingKeys || refreshing || !hasAccess(saved) || status === "working") return;
  refreshing = true;
  try { await check(); }
  finally { refreshing = false; }
}
document.addEventListener("visibilitychange", refresh);
setInterval(refresh, 4000);
byId("version").textContent = browser.runtime.getManifest().version;
load();
