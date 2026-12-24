"use strict";

const labels = {
  en: {
    title: "Connect your AI client",
    host: "Local companion",
    install: "On Windows x64, extract the ZIP and run setup.cmd to configure Codex. Choose what to share below, then restart your AI client.",
    upgrade: "Update the companion to 0.6.0",
    download: "Download for Windows",
    guide: "Setup guide",
    retry: "Reconnect",
    access: "Access",
    privacy: "Programs running as your OS user can use the permissions you grant without further prompts. Clients may send data to cloud AI services. Only grant access on a trusted computer.",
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
    connected: "Connected",
    offline: "Unavailable · check setup",
    idle: "No access granted",
    empty: "Nothing here yet. Add an entry in Thunderbird and reopen this page.",
    failure: "Could not load permissions. Reopen this page or disable the extension to stop access.",
    saveFailed: "Could not save changes. Try again or disable the extension to stop access.",
    saved: "Permissions saved. Restart your AI client to refresh the list of tools.",
    revoked: "Access revoked. Data already shared stays with your client.",
  },
  ru: {
    title: "Подключение ИИ-клиента",
    host: "Локальная программа",
    install: "В Windows x64 распакуйте ZIP и запустите setup.cmd для настройки Codex. Выберите разрешения ниже и перезапустите ИИ-клиент.",
    upgrade: "Обновите программу до 0.6.0",
    download: "Скачать для Windows",
    guide: "Инструкция",
    retry: "Подключить снова",
    access: "Разрешения",
    privacy: "Программы под вашей учётной записью ОС смогут пользоваться выданными разрешениями без дополнительных подтверждений. Клиенты могут передать данные облачному ИИ-сервису. Разрешайте доступ только на доверенном компьютере.",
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
    connected: "Подключено",
    offline: "Нет связи · проверьте установку",
    idle: "Доступ закрыт",
    empty: "Список пуст. Добавьте данные в Thunderbird и откройте эту страницу заново.",
    failure: "Не удалось загрузить настройки. Откройте страницу заново. Чтобы закрыть доступ, отключите расширение.",
    saveFailed: "Изменения не сохранены. Повторите попытку. Чтобы закрыть доступ, отключите расширение.",
    saved: "Разрешения сохранены. Перезапустите ИИ-клиент для обновления списка инструментов.",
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
  document.documentElement.lang = language;
  document.querySelectorAll("[data-label]").forEach(el => el.textContent = text[el.dataset.label]);
  byId("language").textContent = language === "ru" ? "English" : "Русский";
  byId("privacy").textContent = text.privacy;
  byId("status").textContent = text[status];
  byId("status").dataset.state = status;
  byId("setup").hidden = status === "connected";
  byId("retry").hidden = !["offline", "upgrade"].includes(status);
  byId("warning").textContent = text[warning] || "";
  byId("feedback").textContent = text[feedback] || "";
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
  byId("apply").disabled = busy || !ready || !hasAccess(choice) || !changed;
}

async function check(type = "status") {
  const generation = ++checking;
  if (!hasAccess(saved)) {
    status = "idle";
  } else {
    if (type === "retry") {
      status = "working";
      render();
    }
    const reply = await browser.runtime.sendMessage({ type }).catch(() => null);
    if (generation !== checking) return;
    status = reply?.upgradeRequired ? "upgrade" : reply?.connected ? "connected" : "offline";
  }
  render();
}

function list(key, items) {
  const field = byId(key);
  field.hidden = false;
  if (!items.length) {
    const hint = document.createElement("p");
    hint.dataset.label = "empty";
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
  feedback = "";
  render();
  try {
    await browser.storage.local.set({ grants });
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
  if (event.target.name === "scope") byId("send").checked = byId("write").checked = false;
  feedback = "";
  render();
};
browser.storage.onChanged.addListener((changes, area) => {
  if (area === "local" && changes.grants && !busy &&
      JSON.stringify(changes.grants.newValue) !== JSON.stringify(saved)) location.reload();
});
setInterval(() => {
  if (!document.hidden && !busy && hasAccess(saved) && status !== "working") check();
}, 4000);
load();
