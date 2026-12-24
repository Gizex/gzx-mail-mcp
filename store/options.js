"use strict";

const labels = {
  en: {
    title: "Connect your AI client",
    host: "Local companion",
    install: "On Windows, download and extract the ZIP. Run setup.cmd, then restart your AI client. Choose what to share below.",
    download: "Download for Windows",
    guide: "Setup guide",
    retry: "Reconnect",
    access: "Read-only access",
    privacy: "Local MCP clients can request mail and events from selected accounts and calendars through the companion without further prompts. Clients may send that data to a cloud AI service. Only grant access on a trusted computer.",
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
    saved: "Permissions saved. You can revoke access here at any time.",
    revoked: "Access revoked. Data already shared stays with your client.",
  },
  ru: {
    title: "Подключение ИИ-клиента",
    host: "Локальная программа",
    install: "В Windows скачайте и распакуйте ZIP, запустите setup.cmd и перезапустите ИИ-клиент. Выберите данные для доступа ниже.",
    download: "Скачать для Windows",
    guide: "Инструкция",
    retry: "Подключить снова",
    access: "Доступ только для чтения",
    privacy: "Локальные MCP-клиенты смогут получать письма и события из выбранных ящиков и календарей через эту программу без дополнительных подтверждений. Клиенты могут передать данные облачному ИИ-сервису. Разрешайте доступ только на доверенном компьютере.",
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
    saved: "Разрешения сохранены. Отозвать доступ можно здесь в любой момент.",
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
  const ids = key => [...byId(key).querySelectorAll("input:checked")].map(input => input.value);
  return { accountIds: ids("accountIds"), calendarIds: ids("calendarIds") };
}

function hasAccess(grants) {
  return grants.accountIds.length + grants.calendarIds.length > 0;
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
  byId("retry").hidden = status !== "offline";
  byId("warning").textContent = text[warning] || "";
  byId("feedback").textContent = text[feedback] || "";
  byId("revoke").hidden = !hasAccess(saved);
  byId("revoke").disabled = busy;
  byId("apply").textContent = hasAccess(saved) ? text.update : text.allow;
  const choice = selected();
  const changed = Object.keys(saved).some(key => saved[key].length !== choice[key].length ||
    choice[key].some(id => !saved[key].includes(id)));
  byId("apply").disabled = busy || !ready || !hasAccess(choice) || !changed;
  byId("accountIds").disabled = byId("calendarIds").disabled = busy || !ready;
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
    status = reply?.connected ? "connected" : "offline";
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
    if (!hasAccess(saved)) document.querySelectorAll("input").forEach(input => input.checked = false);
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

async function load() {
  render();
  try {
    const { grants } = await browser.storage.local.get("grants");
    saved = { accountIds: grants?.accountIds || [], calendarIds: grants?.calendarIds || [] };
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
document.onchange = () => { feedback = ""; render(); };
browser.storage.onChanged.addListener((changes, area) => {
  if (area === "local" && changes.grants && !busy &&
      JSON.stringify(changes.grants.newValue) !== JSON.stringify(saved)) location.reload();
});
setInterval(() => {
  if (!document.hidden && !busy && hasAccess(saved) && status !== "working") check();
}, 4000);
load();
