// XPCOM globals (ExtensionCommon, ChromeUtils, Services, Cc, Ci) are
// declared in eslint.config.mjs's extension/ file group. Per-file
// /* global */ comment triggered no-redeclare.
"use strict";

// BEGIN EXPERIMENT GLOBAL IMPORTS
// addon_parent is a sandbox, not a window or a system ES module. These names
// are supported by xpc::GlobalProperties in js/xpconnect/src/Sandbox.cpp.
try {
  Cu.importGlobalProperties(["DOMParser", "atob", "btoa", "TextDecoder", "TextEncoder"]);
} catch (e) {
  console.warn("gzx-mail-mcp: failed to import Experiment globals:", e);
}
// END EXPERIMENT GLOBAL IMPORTS

/**
 * GZX Mail Server Extension
 * Exposes email, calendar, and contacts via MCP protocol over HTTP.
 *
 * Architecture: MCP Client <-> GZX stdio server (stdio<->HTTP) <-> This extension (port 8765)
 *
 * Key quirks documented inline:
 * - MIME header decoding (mime2Decoded* properties)
 * - HTML body charset handling (emojis require HTML entity encoding)
 * - Compose window body preservation (must use New type, not Reply)
 * - IMAP folder sync (msgDatabase may be stale)
 */

const resProto = Cc[
  "@mozilla.org/network/protocol;1?name=resource"
].getService(Ci.nsISubstitutingProtocolHandler);

const MCP_DEFAULT_PORT = 8765;
const MCP_MAX_PORT_ATTEMPTS = 10;
const CONNECTION_FILE_REFRESH_MS = 30 * 1000;

// Versions of the MCP protocol this server understands. Behavior never depends
// on the negotiated version inside Thunderbird (the bridge intercepts initialize
// for clients), but for the rare case a client talks directly to the HTTP server
// we still need a spec-compliant negotiated value. Keep in sync with GZX stdio server.
const MCP_SUPPORTED_PROTOCOL_VERSIONS = new Set([
  "2024-10-07",
  "2024-11-05",
  "2025-03-26",
  "2025-06-18",
  "2025-11-25",
]);
const MCP_LATEST_PROTOCOL_VERSION = "2025-11-25";

// Bridged into serverInfo.version on initialize. Resolved lazily from the
// packaged manifest generated from package.json.
let _cachedExtVersion = null;
function isListenAllEnabled() {
  try { return Services.prefs.getBoolPref(PREF_LISTEN_ALL, false); } catch { return false; }
}

// BEGIN CONNECTION INFO REFRESH HELPERS
function stopConnectionInfoRefreshTimer() {
  if (globalThis.__tbMcpConnectionInfoRefreshTimer) {
    try {
      globalThis.__tbMcpConnectionInfoRefreshTimer.cancel();
    } catch (e) {
      console.warn("gzx-mail-mcp: failed to stop connection info refresh timer:", e);
    }
    globalThis.__tbMcpConnectionInfoRefreshTimer = null;
  }
}

function ensureFreshConnectionInfo({
  port,
  token,
  expectedPid,
  expectedProfileRoots,
  readConnectionInfo,
  writeConnectionInfo,
  onCheckError,
}) {
  try {
    const current = readConnectionInfo();
    const data = current && current.data;
    if (
      data &&
      data.port === port &&
      data.token === token &&
      data.pid === expectedPid &&
      JSON.stringify(data.profileRoots) === JSON.stringify(expectedProfileRoots)
    ) {
      return current.path;
    }
  } catch (e) {
    if (typeof onCheckError === "function") {
      onCheckError(e);
    }
  }
  return writeConnectionInfo(port, token);
}
// END CONNECTION INFO REFRESH HELPERS

// BEGIN LISTENER OWNERSHIP HELPERS
const LISTENER_PROBE_TIMEOUT_MS = 3000;
const LISTENER_PROBE_MAX_BYTES = 4096;

function classifyListenerProbe({ observed, status, unproxied, completeHead }) {
  if (observed) return "ours";
  // Gecko substitutes 200 for missing/invalid status codes. Even a complete
  // header event cannot distinguish those from a real 200, so keep that port.
  if (completeHead === true && unproxied === true && Number.isInteger(status) &&
      status >= 100 && status <= 599 && status !== 200) {
    return "foreign";
  }
  return "inconclusive";
}

// A successful bind need not mean that a new connection reaches this listener.
// This request has its own nonce and never receives the MCP authentication token.
function probeListenerOwnership({ server, port, NetUtil, generateNonce, startup }) {
  return new Promise((resolve) => {
    let channel = null;
    let timer = null;
    let activityDistributor = null;
    let activityObserver = null;
    let probePath = null;
    let observed = false;
    let status = null;
    let unproxied = false;
    let completeHead = false;
    let receivedBytes = 0;
    let settled = false;
    const finish = (failed = false) => {
      if (settled) return;
      settled = true;
      startup.cancelProbe = null;
      try { timer?.cancel(); } catch { failed = true; }
      try { if (activityObserver) activityDistributor.removeObserver(activityObserver); } catch { failed = true; }
      try { channel?.cancel(Cr.NS_BINDING_ABORTED); } catch { failed = true; }
      try {
        if (probePath) server.registerPathHandler(probePath, null);
      } catch { failed = true; }
      resolve(classifyListenerProbe({ observed, status: failed ? null : status, unproxied, completeHead }));
    };
    startup.cancelProbe = () => finish(true);
    try {
      if (startup.cancelled) {
        finish(true);
        return;
      }
      probePath = `/gzx-mail-mcp-probe/${generateNonce()}`;
      const body = generateNonce();
      server.registerPathHandler(probePath, (req, res) => {
        if (!settled && req.method === "GET" && req.path === probePath) observed = true;
        res.setStatusLine("1.1", 200, "OK");
        res.setHeader("Content-Type", "text/plain", false);
        res.setHeader("Cache-Control", "no-store", false);
        res.write(body);
      });
      channel = NetUtil.newChannel({
        uri: `http://127.0.0.1:${port}${probePath}`,
        loadUsingSystemPrincipal: true,
      });
      // LOAD_FRESH_CONNECTION requires LOAD_INITIAL_DOCUMENT_URI in Necko.
      channel.loadFlags |= Ci.nsIRequest.LOAD_ANONYMOUS |
        Ci.nsIRequest.LOAD_BYPASS_CACHE | Ci.nsIRequest.INHIBIT_CACHING |
        Ci.nsIRequest.LOAD_FRESH_CONNECTION | Ci.nsIChannel.LOAD_INITIAL_DOCUMENT_URI;
      const httpChannel = channel.QueryInterface(Ci.nsIHttpChannel);
      httpChannel.requestMethod = "GET";
      httpChannel.redirectionLimit = 0;
      httpChannel.setRequestHeader("Connection", "close", false);
      activityDistributor = Cc["@mozilla.org/network/http-activity-distributor;1"].getService(Ci.nsIHttpActivityDistributor);
      activityObserver = {
        QueryInterface: ChromeUtils.generateQI(["nsIHttpActivityObserver"]),
        isActive: true,
        observeActivity(subject, type, subtype) {
          if (settled || type !== Ci.nsIHttpActivityObserver.ACTIVITY_TYPE_HTTP_TRANSACTION ||
              subtype !== Ci.nsIHttpActivityObserver.ACTIVITY_SUBTYPE_RESPONSE_HEADER) return;
          try {
            // nsHttpTransaction::ProcessData emits this after receiving the
            // response head; Close's EOF repair does not. The event's text is
            // normalized, so use its occurrence, not its reconstructed text.
            if (subject.QueryInterface(Ci.nsIChannel) === channel) completeHead = true;
          } catch { /* Unmatched activity supplies no evidence. */ }
        },
        observeConnectionActivity() {},
      };
      activityDistributor.addObserver(activityObserver);
      timer = Cc["@mozilla.org/timer;1"].createInstance(Ci.nsITimer);
      timer.initWithCallback(() => finish(), LISTENER_PROBE_TIMEOUT_MS, Ci.nsITimer.TYPE_ONE_SHOT);
      channel.asyncOpen({
        QueryInterface: ChromeUtils.generateQI(["nsIStreamListener"]),
        onStartRequest(request) {
          if (settled) return;
          try {
            const http = request.QueryInterface(Ci.nsIHttpChannel);
            const major = {}, minor = {};
            request.QueryInterface(Ci.nsIHttpChannelInternal).getResponseVersion(major, minor);
            // HTTP/0.9 can have a synthetic 200 without any status line.
            if (major.value !== 1 || (minor.value !== 0 && minor.value !== 1)) {
              finish(true);
              return;
            }
            status = http.responseStatus;
            unproxied = request.QueryInterface(Ci.nsIProxiedChannel).proxyInfo === null;
            // Necko parses headers before this callback. Charge them to our
            // budget before consuming any body; never buffer the whole reply.
            receivedBytes = `HTTP/${major.value}.${minor.value} ${status} ${http.responseStatusText}\r\n\r\n`.length;
            http.visitResponseHeaders({
              QueryInterface: ChromeUtils.generateQI(["nsIHttpHeaderVisitor"]),
              visitHeader(name, value) {
                receivedBytes += name.length + value.length + 4;
                if (receivedBytes >= LISTENER_PROBE_MAX_BYTES) throw Cr.NS_BINDING_ABORTED;
              },
            });
            if (receivedBytes >= LISTENER_PROBE_MAX_BYTES) finish();
          } catch {
            finish(receivedBytes < LISTENER_PROBE_MAX_BYTES);
          }
        },
        onDataAvailable(_request, stream, _offset, count) {
          if (settled) return;
          try {
            const readCount = Math.min(count, LISTENER_PROBE_MAX_BYTES - receivedBytes);
            const bytes = NetUtil.readInputStreamToString(stream, readCount);
            receivedBytes += bytes.length;
            if (bytes.length !== readCount) finish(true);
            else if (receivedBytes >= LISTENER_PROBE_MAX_BYTES || readCount < count) finish();
          } catch {
            finish(true);
          }
        },
        onStopRequest() {
          // Activity delivery can trail onStopRequest. Keep the existing
          // deadline for a possible foreign response without head evidence;
          // the observer only records it, avoiding cleanup during delivery.
          if (observed || completeHead || !unproxied || status === 200) finish();
        },
      });
    } catch {
      finish(true);
    }
  });
}
// END LISTENER OWNERSHIP HELPERS

// BEGIN CONTACT FIELD HELPERS
// BEGIN CONTACT FIELD CONSTANTS
const CONTACT_PHONE_TYPES = ["work", "home", "mobile", "fax", "pager"];
const CONTACT_ADDRESS_TYPES = ["home", "work"];
const CONTACT_EMAIL_TYPES = ["work", "home"];
const CONTACT_EMAIL_CONTROL_CHARACTERS = /[\x00-\x1f\x7f-\x9f]/;
const CONTACT_VCARD_PROPERTY = "_vCard";
// vCard lines end at CR/LF; JavaScript's multiline ^ also treats Unicode
// separators inside NOTE text as line starts and can cause repeated rescans.
const CONTACT_ESCAPED_EMAIL_LINE = /(?:^|[\r\n])(?:[^:;\r\n]+\.)?email[;:][^\r\n]*[\\"]/;
const CONTACT_CACHED_FIELDS = {
  displayName: "DisplayName",
  firstName: "FirstName",
  lastName: "LastName",
  email: "PrimaryEmail",
  secondEmail: "SecondEmail",
};
const CONTACT_SEARCH_PROPERTIES = Object.values(CONTACT_CACHED_FIELDS);
const CONTACT_ADDRESS_FIELDS = [
  "poBox",
  "street2",
  "street",
  "city",
  "region",
  "postalCode",
  "country",
];
const CONTACT_SCALAR_FIELDS = [
  "email",
  "displayName",
  "firstName",
  "lastName",
  "organization",
  "title",
  "note",
  "birthday",
];
const CONTACT_PHONE_FLAT_PROPERTIES = {
  work: "WorkPhone",
  home: "HomePhone",
  mobile: "CellularNumber",
  fax: "FaxNumber",
  pager: "PagerNumber",
};
const CONTACT_ADDRESS_FLAT_PROPERTIES = {
  home: [
    "HomePOBox",
    "HomeAddress2",
    "HomeAddress",
    "HomeCity",
    "HomeState",
    "HomeZipCode",
    "HomeCountry",
  ],
  work: [
    "WorkPOBox",
    "WorkAddress2",
    "WorkAddress",
    "WorkCity",
    "WorkState",
    "WorkZipCode",
    "WorkCountry",
  ],
};
// END CONTACT FIELD CONSTANTS

function contactValueToString(value, separator = ",") {
  if (Array.isArray(value)) {
    return value.map(part => {
      if (Array.isArray(part)) return part.join(" ");
      return part === null || part === undefined ? "" : String(part);
    }).join(separator);
  }
  return value === null || value === undefined ? "" : String(value);
}

function contactStructuredValuePart(value) {
  if (Array.isArray(value)) return value.join(" ");
  return value === null || value === undefined ? "" : String(value);
}

function getContactVCardTypes(entry) {
  const type = entry?.params?.type;
  if (!type) return [];
  const types = Array.isArray(type) ? type : [type];
  return types
    .filter(value => typeof value === "string")
    .map(value => value.toLowerCase());
}

function getContactPhoneType(entry) {
  const vCardType = getContactVCardTypes(entry)
    .find(type => ["home", "work", "cell", "fax", "pager"].includes(type));
  if (vCardType === "cell") return "mobile";
  return vCardType || "work";
}

function getContactAddressType(entry) {
  return getContactVCardTypes(entry).includes("home") ? "home" : "work";
}

// Unlike phones and addresses, an EMAIL entry often has no type; "" keeps it
// untyped instead of defaulting to "work".
function getContactEmailType(entry) {
  return getContactVCardTypes(entry).find(type => CONTACT_EMAIL_TYPES.includes(type)) || "";
}

/**
 * All email addresses of a card, primary first, from nsIAbCard.emailAddresses;
 * an unavailable getter falls back to the cached properties without parsing.
 */
function getContactEmailAddresses(card) {
  let addresses;
  try {
    addresses = card.emailAddresses;
  } catch {
    // Unavailable or malformed vCard: use the cached properties below.
  }
  if (!Array.isArray(addresses)) {
    addresses = [
      getContactCardProperty(card, CONTACT_CACHED_FIELDS.email),
      getContactCardProperty(card, CONTACT_CACHED_FIELDS.secondEmail),
    ];
  }
  return addresses.filter(address => typeof address === "string" && address);
}

function isContactLeapYear(year) {
  return year % 4 === 0 && (year % 100 !== 0 || year % 400 === 0);
}

function isValidContactBirthdayParts(year, month, day) {
  const numericMonth = Number(month);
  const numericDay = Number(day);
  if (!Number.isInteger(numericMonth) || numericMonth < 1 || numericMonth > 12) {
    return false;
  }
  const numericYear = year ? Number(year) : 2000;
  if (year && (!/^\d{4}$/.test(year) || numericYear < 1)) return false;
  const daysInMonth = [
    31,
    isContactLeapYear(numericYear) ? 29 : 28,
    31,
    30,
    31,
    30,
    31,
    31,
    30,
    31,
    30,
    31,
  ];
  return Number.isInteger(numericDay) && numericDay >= 1 && numericDay <= daysInMonth[numericMonth - 1];
}

/**
 * Normalize API and serialized vCard birthday forms to YYYY-MM-DD/--MM-DD.
 * Returns null for invalid input and an empty string for an explicit clear.
 */
function normalizeContactBirthday(value) {
  if (typeof value !== "string") return null;
  if (value === "") return "";
  const trimmed = value.trim();
  if (!trimmed) return null;

  let match = /^(\d{4})-(\d{2})-(\d{2})$/.exec(trimmed);
  if (!match) match = /^(\d{4})(\d{2})(\d{2})$/.exec(trimmed);
  if (match) {
    const [, year, month, day] = match;
    return isValidContactBirthdayParts(year, month, day)
      ? `${year}-${month}-${day}`
      : null;
  }

  match = /^--(\d{2})-(\d{2})$/.exec(trimmed);
  if (!match) match = /^--(\d{2})(\d{2})$/.exec(trimmed);
  if (match) {
    const [, month, day] = match;
    return isValidContactBirthdayParts("", month, day)
      ? `--${month}-${day}`
      : null;
  }
  return null;
}

function contactBirthdayToVCard(value) {
  // VCardPropertyEntry stores ICAL's normalized jCard value. ICAL removes the
  // separators as needed when the card is serialized.
  return normalizeContactBirthday(value) || "";
}

function contactBirthdayToFlatParts(value) {
  const normalized = normalizeContactBirthday(value);
  if (!normalized) return { year: "", month: "", day: "" };
  if (normalized.startsWith("--")) {
    return {
      year: "",
      month: normalized.slice(2, 4),
      day: normalized.slice(5, 7),
    };
  }
  return {
    year: normalized.slice(0, 4),
    month: normalized.slice(5, 7),
    day: normalized.slice(8, 10),
  };
}

function getContactCardProperty(card, name) {
  try {
    const value = card.getProperty(name, "");
    return value === null || value === undefined ? "" : String(value);
  } catch {
    return "";
  }
}

function getContactVCardProperties(card) {
  try {
    const vCardProperties = card.vCardProperties;
    // AddrBookCard can swallow a parse error and return only VERSION:4.0.
    // New cards have no stored vCard and may legitimately have no entries yet.
    if (vCardProperties && (!getContactCardProperty(card, CONTACT_VCARD_PROPERTY) ||
        vCardProperties.entries.some(entry => entry.name !== "version"))) {
      return vCardProperties;
    }
  } catch {
    // Null collections and throwing getters are unreadable too.
  }
  throw new Error("Contact's stored vCard is unreadable; refusing to overwrite it.");
}

function readVCardContactFields(card) {
  const vCardProperties = getContactVCardProperties(card);
  const emails = vCardProperties.getAllEntriesSorted("email")
    .map(entry => {
      const address = contactValueToString(entry.value).trim();
      const type = getContactEmailType(entry);
      return type ? { type, address } : { address };
    })
    .filter(email => email.address);

  const phones = vCardProperties.getAllEntries("tel").map(entry => ({
    type: getContactPhoneType(entry),
    number: normalizeContactPhoneValue(entry.value),
  })).filter(phone => phone.number);

  const addresses = [];
  for (const entry of vCardProperties.getAllEntries("adr")) {
    const rawParts = Array.isArray(entry.value) ? entry.value : [entry.value];
    const parts = CONTACT_ADDRESS_FIELDS.map((field, index) =>
      contactStructuredValuePart(rawParts[index])
    );
    if (!parts.some(Boolean)) continue;
    const address = { type: getContactAddressType(entry) };
    for (let i = 0; i < CONTACT_ADDRESS_FIELDS.length; i++) {
      if (parts[i]) address[CONTACT_ADDRESS_FIELDS[i]] = parts[i];
    }
    addresses.push(address);
  }

  const organizationValue = vCardProperties.getFirstValue("org");
  const organization = Array.isArray(organizationValue)
    ? contactStructuredValuePart(organizationValue[0])
    : contactValueToString(organizationValue);
  const birthdayValue = contactValueToString(vCardProperties.getFirstValue("bday"));

  return {
    displayName: card.displayName || "",
    email: card.primaryEmail || "",
    firstName: card.firstName || "",
    lastName: card.lastName || "",
    emails,
    phones,
    addresses,
    organization,
    title: contactValueToString(vCardProperties.getFirstValue("title")),
    note: contactValueToString(vCardProperties.getFirstValue("note")),
    birthday: normalizeContactBirthday(birthdayValue) || "",
  };
}

function readFlatContactFields(card) {
  // Legacy cards store at most a primary and a second address, without types.
  const primaryEmail = getContactCardProperty(card, CONTACT_CACHED_FIELDS.email);
  const emails = [primaryEmail, getContactCardProperty(card, CONTACT_CACHED_FIELDS.secondEmail)]
    .map(value => contactValueToString(value).trim())
    .filter(Boolean)
    .map(address => ({ address }));

  const phones = [];
  for (const type of CONTACT_PHONE_TYPES) {
    const number = getContactCardProperty(card, CONTACT_PHONE_FLAT_PROPERTIES[type]);
    if (number) phones.push({ type, number });
  }

  const addresses = [];
  for (const type of CONTACT_ADDRESS_TYPES) {
    const properties = CONTACT_ADDRESS_FLAT_PROPERTIES[type];
    const values = properties.map(name => getContactCardProperty(card, name));
    if (!values.some(Boolean)) continue;
    const address = { type };
    for (let i = 0; i < CONTACT_ADDRESS_FIELDS.length; i++) {
      if (values[i]) address[CONTACT_ADDRESS_FIELDS[i]] = values[i];
    }
    addresses.push(address);
  }

  const year = getContactCardProperty(card, "BirthYear").trim();
  const rawMonth = getContactCardProperty(card, "BirthMonth").trim();
  const rawDay = getContactCardProperty(card, "BirthDay").trim();
  let birthday = "";
  if (rawMonth && rawDay) {
    const month = rawMonth.padStart(2, "0");
    const day = rawDay.padStart(2, "0");
    birthday = normalizeContactBirthday(year ? `${year}-${month}-${day}` : `--${month}-${day}`) || "";
  }

  return {
    displayName: getContactCardProperty(card, CONTACT_CACHED_FIELDS.displayName),
    email: primaryEmail,
    firstName: getContactCardProperty(card, CONTACT_CACHED_FIELDS.firstName),
    lastName: getContactCardProperty(card, CONTACT_CACHED_FIELDS.lastName),
    emails,
    phones,
    addresses,
    organization: getContactCardProperty(card, "Company"),
    title: getContactCardProperty(card, "JobTitle"),
    note: getContactCardProperty(card, "Notes"),
    birthday,
  };
}

function readContactFields(card) {
  if (card.supportsVCard) {
    try {
      return readVCardContactFields(card);
    } catch {
      // A malformed vCard should not prevent the rest of an address book from
      // being searched. Legacy properties are the best available fallback.
    }
  }
  return readFlatContactFields(card);
}

function formatContact(card, book) {
  const details = readContactFields(card);
  return {
    id: card.UID,
    ...details,
    addressBook: book.dirName,
    addressBookId: book.URI,
  };
}

function contactFieldsHaveContent(fields) {
  if (CONTACT_SCALAR_FIELDS.some(name =>
    typeof fields[name] === "string" && fields[name].trim().length > 0
  )) {
    return true;
  }
  return (Array.isArray(fields.emails) && fields.emails.length > 0) ||
    (Array.isArray(fields.phones) && fields.phones.length > 0) ||
    (Array.isArray(fields.addresses) && fields.addresses.length > 0);
}

/**
 * Deep validation used inside contact handlers before any card is mutated.
 * Returns an error string, or null for a valid payload.
 */
function validateContactFields(fields, requireContent = false) {
  for (const name of CONTACT_SCALAR_FIELDS) {
    if (fields[name] !== undefined && typeof fields[name] !== "string") {
      return `${name} must be a string`;
    }
  }

  if (fields.email !== undefined && CONTACT_EMAIL_CONTROL_CHARACTERS.test(fields.email)) {
    return "email must not contain control characters";
  }

  if (fields.emails !== undefined) {
    if (!Array.isArray(fields.emails)) return "emails must be an array";
    const seenAddresses = new Set();
    for (let i = 0; i < fields.emails.length; i++) {
      const email = fields.emails[i];
      if (!email || typeof email !== "object" || Array.isArray(email)) {
        return `emails[${i}] must be an object`;
      }
      const unknown = Object.keys(email).find(key => !["type", "address"].includes(key));
      if (unknown) return `Unknown emails[${i}] property: ${unknown}`;
      if (email.type !== undefined && !CONTACT_EMAIL_TYPES.includes(email.type)) {
        return `emails[${i}].type must be one of: ${CONTACT_EMAIL_TYPES.join(", ")}`;
      }
      if (typeof email.address !== "string" || !email.address.trim()) {
        return `emails[${i}].address must be a non-empty string`;
      }
      if (CONTACT_EMAIL_CONTROL_CHARACTERS.test(email.address)) {
        return `emails[${i}].address must not contain control characters`;
      }
      const key = email.address.trim().toLowerCase();
      if (seenAddresses.has(key)) return `emails[${i}].address repeats an earlier address`;
      seenAddresses.add(key);
    }
    // emails sets the primary address too, so email may only restate it.
    const primary = fields.emails.length ? fields.emails[0].address.trim() : "";
    if (fields.email !== undefined && fields.email.trim() !== primary) {
      return "email must equal emails[0].address when both are given";
    }
  }

  if (fields.phones !== undefined) {
    if (!Array.isArray(fields.phones)) return "phones must be an array";
    for (let i = 0; i < fields.phones.length; i++) {
      const phone = fields.phones[i];
      if (!phone || typeof phone !== "object" || Array.isArray(phone)) {
        return `phones[${i}] must be an object`;
      }
      const unknown = Object.keys(phone).find(key => !["type", "number"].includes(key));
      if (unknown) return `Unknown phones[${i}] property: ${unknown}`;
      if (!CONTACT_PHONE_TYPES.includes(phone.type)) {
        return `phones[${i}].type must be one of: ${CONTACT_PHONE_TYPES.join(", ")}`;
      }
      if (typeof phone.number !== "string" || !phone.number.trim()) {
        return `phones[${i}].number must be a non-empty string`;
      }
    }
  }

  if (fields.addresses !== undefined) {
    if (!Array.isArray(fields.addresses)) return "addresses must be an array";
    for (let i = 0; i < fields.addresses.length; i++) {
      const address = fields.addresses[i];
      if (!address || typeof address !== "object" || Array.isArray(address)) {
        return `addresses[${i}] must be an object`;
      }
      const unknown = Object.keys(address)
        .find(key => key !== "type" && !CONTACT_ADDRESS_FIELDS.includes(key));
      if (unknown) return `Unknown addresses[${i}] property: ${unknown}`;
      if (!CONTACT_ADDRESS_TYPES.includes(address.type)) {
        return `addresses[${i}].type must be one of: ${CONTACT_ADDRESS_TYPES.join(", ")}`;
      }
      for (const field of CONTACT_ADDRESS_FIELDS) {
        if (address[field] !== undefined && typeof address[field] !== "string") {
          return `addresses[${i}].${field} must be a string`;
        }
      }
      if (!CONTACT_ADDRESS_FIELDS.some(field =>
        typeof address[field] === "string" && address[field].trim().length > 0
      )) {
        return `addresses[${i}] must contain at least one non-empty address field`;
      }
    }
  }

  if (fields.birthday !== undefined && normalizeContactBirthday(fields.birthday) === null) {
    return "birthday must be YYYY-MM-DD or --MM-DD with a valid calendar date";
  }
  if (requireContent && !contactFieldsHaveContent(fields)) {
    return "At least one non-empty contact field is required";
  }
  return null;
}

function updateVCardOrganization(vCardProperties, organization, VCardPropertyEntry) {
  const entries = vCardProperties.getAllEntries("org");
  const entry = entries[0];
  if (!entry) {
    if (organization) {
      vCardProperties.addEntry(new VCardPropertyEntry("org", {}, "text", [organization]));
    }
    return;
  }

  if (!Array.isArray(entry.value)) {
    if (organization) entry.value = organization;
    else if (entries.length > 1) entry.value = [""];
    else vCardProperties.removeEntry(entry);
    return;
  }

  const remainingComponents = entry.value.slice(1);
  if (organization || remainingComponents.some(value => contactStructuredValuePart(value))) {
    entry.value = [organization, ...remainingComponents];
  } else if (entries.length > 1) {
    entry.value = [""];
  } else {
    vCardProperties.removeEntry(entry);
  }
}

function reconcileVCardContactEntries(vCardProperties, name, items, config) {
  const existingEntries = vCardProperties.getAllEntries(name);
  const matchedEntries = new Array(items.length).fill(null);
  const retainedEntries = new Set();

  // Emails identify entries by address even if their requested type changed.
  // Other collections prefer exact type/value matches, keeping URI-backed TEL
  // and structured ADR values exactly as Thunderbird parsed them.
  for (let i = 0; i < items.length; i++) {
    const item = items[i];
    const entry = existingEntries.find(candidate =>
      !retainedEntries.has(candidate) &&
      (config.matchByValue || config.getEntryType(candidate) === config.getItemType(item)) &&
      config.getEntryValue(candidate) === config.getItemValue(item)
    );
    if (entry) {
      matchedEntries[i] = entry;
      retainedEntries.add(entry);
      if (config.matchByValue) config.updateEntry(entry, item);
    }
  }

  // A changed value still reuses the entry in the same type bucket. Mutating
  // only its value preserves PREF, extra TYPE values, groups/labels, and the
  // parsed vCard value type.
  for (let i = 0; i < items.length; i++) {
    if (matchedEntries[i]) continue;
    const item = items[i];
    const entry = existingEntries.find(candidate =>
      !retainedEntries.has(candidate) &&
      config.getEntryType(candidate) === config.getItemType(item)
    );
    if (entry) {
      matchedEntries[i] = entry;
      retainedEntries.add(entry);
      config.updateEntry(entry, item);
    }
  }

  for (const entry of existingEntries) {
    if (!retainedEntries.has(entry)) vCardProperties.removeEntry(entry);
  }
  for (let i = 0; i < items.length; i++) {
    if (!matchedEntries[i]) {
      matchedEntries[i] = config.createEntry(items[i]);
      vCardProperties.addEntry(matchedEntries[i]);
    }
  }
  // The entry of each item, in item order.
  return matchedEntries;
}

function normalizeContactPhoneValue(value) {
  return contactValueToString(value).trim().replace(/^tel:/i, "").trim();
}

function contactAddressValueParts(value) {
  const rawParts = Array.isArray(value) ? value : [value];
  return CONTACT_ADDRESS_FIELDS.map((_, index) =>
    contactStructuredValuePart(rawParts[index])
  );
}

function contactAddressItemParts(address) {
  return CONTACT_ADDRESS_FIELDS.map(field => address[field] || "");
}

function normalizeContactAddressValue(value) {
  return JSON.stringify(contactAddressValueParts(value).map(part => part.trim()));
}

function updateVCardPhoneEntry(entry, phone) {
  const number = phone.number.trim();
  const hasUriValueType = typeof entry.type === "string" &&
    entry.type.toLowerCase() === "uri";
  const hadTelUri = typeof entry.value === "string" && /^tel:/i.test(entry.value.trim());
  const hasUriScheme = /^[a-z][a-z\d+.-]*:/i.test(number);
  entry.value = (hasUriValueType || hadTelUri) && !hasUriScheme
    ? `tel:${number}`
    : number;
}

function getDuplicateContactType(items) {
  if (!Array.isArray(items)) return null;
  const seen = new Set();
  for (const item of items) {
    if (seen.has(item.type)) return item.type;
    seen.add(item.type);
  }
  return null;
}

function getFlatContactCollectionError(card, fields) {
  if (card.supportsVCard) return null;

  if (Array.isArray(fields.emails) && fields.emails.length > 2) {
    return "Non-vCard contact cards support at most two email addresses (primary and second)";
  }
  const duplicatePhoneType = getDuplicateContactType(fields.phones);
  if (duplicatePhoneType) {
    return `Non-vCard contact cards support only one phone number per type; duplicate phone type "${duplicatePhoneType}" is not supported`;
  }
  const duplicateAddressType = getDuplicateContactType(fields.addresses);
  if (duplicateAddressType) {
    return `Non-vCard contact cards support only one address per type; duplicate address type "${duplicateAddressType}" is not supported`;
  }
  return null;
}

function applyVCardContactFields(card, fields, VCardPropertyEntry) {
  const vCardProperties = card.vCardProperties;

  if (fields.emails !== undefined) {
    const entries = reconcileVCardContactEntries(vCardProperties, "email", fields.emails, {
      matchByValue: true,
      getEntryType: getContactEmailType,
      getItemType: email => email.type || "",
      getEntryValue: entry => contactValueToString(entry.value).trim().toLowerCase(),
      getItemValue: email => email.address.trim().toLowerCase(),
      updateEntry: (entry, email) => {
        entry.value = email.address.trim();
      },
      createEntry: email => new VCardPropertyEntry(
        "email",
        email.type ? { type: email.type } : {},
        "text",
        email.address.trim()
      ),
    });
    // Thunderbird ranks addresses by PREF, then by position: make the first
    // address the only preferred one and store the others in the given order.
    for (const entry of entries) vCardProperties.removeEntry(entry);
    entries.forEach((entry, index) => {
      if (index === 0) entry.params.pref = "1";
      else delete entry.params.pref;
      const previousTypes = Array.isArray(entry.params.type)
        ? entry.params.type : entry.params.type ? [entry.params.type] : [];
      const requestedType = fields.emails[index].type || "";
      const typeChanged = requestedType !== getContactEmailType(entry);
      const types = previousTypes.filter(type => {
        const normalized = typeof type === "string" ? type.toLowerCase() : "";
        return (!typeChanged || !CONTACT_EMAIL_TYPES.includes(normalized) || normalized === requestedType) &&
          (index === 0 || normalized !== "pref");
      });
      if (requestedType && !types.some(type => typeof type === "string" && type.toLowerCase() === requestedType)) {
        types.push(requestedType);
      }
      // The API exposes only the first recognized type. Preserve all existing
      // TYPE tokens on an unchanged round trip; an actual type change replaces
      // work/home. Always remove non-primary vCard-3 TYPE=PREF.
      if (types.length !== previousTypes.length || types.some((type, i) => type !== previousTypes[i])) {
        if (types.length) entry.params.type = types.length === 1 ? types[0] : types;
        else delete entry.params.type;
      }
      vCardProperties.addEntry(entry);
    });
  }

  if (fields.phones !== undefined) {
    reconcileVCardContactEntries(vCardProperties, "tel", fields.phones, {
      getEntryType: getContactPhoneType,
      getItemType: phone => phone.type,
      getEntryValue: entry => normalizeContactPhoneValue(entry.value),
      getItemValue: phone => normalizeContactPhoneValue(phone.number),
      updateEntry: updateVCardPhoneEntry,
      createEntry: phone => new VCardPropertyEntry(
        "tel",
        { type: phone.type === "mobile" ? "cell" : phone.type },
        "text",
        phone.number.trim()
      ),
    });
  }

  if (fields.addresses !== undefined) {
    reconcileVCardContactEntries(vCardProperties, "adr", fields.addresses, {
      getEntryType: getContactAddressType,
      getItemType: address => address.type,
      getEntryValue: entry => normalizeContactAddressValue(entry.value),
      getItemValue: address => normalizeContactAddressValue(contactAddressItemParts(address)),
      updateEntry: (entry, address) => {
        entry.value = contactAddressItemParts(address);
      },
      createEntry: address => new VCardPropertyEntry(
        "adr",
        { type: address.type },
        "text",
        contactAddressItemParts(address)
      ),
    });
  }

  if (fields.organization !== undefined) {
    updateVCardOrganization(vCardProperties, fields.organization, VCardPropertyEntry);
  }
  for (const [field, vCardName] of [["title", "title"], ["note", "note"]]) {
    if (fields[field] === undefined) continue;
    vCardProperties.clearValues(vCardName);
    if (fields[field]) {
      vCardProperties.addEntry(new VCardPropertyEntry(vCardName, {}, "text", fields[field]));
    }
  }
  if (fields.birthday !== undefined) {
    vCardProperties.clearValues("bday");
    const birthday = contactBirthdayToVCard(fields.birthday);
    if (birthday) {
      vCardProperties.addEntry(new VCardPropertyEntry("bday", {}, "date", birthday));
    }
  }
}

function applyFlatContactFields(card, fields) {
  if (fields.emails !== undefined) {
    card.primaryEmail = fields.emails[0]?.address.trim() || "";
    card.setProperty("SecondEmail", fields.emails[1]?.address.trim() || "");
  }

  if (fields.phones !== undefined) {
    for (const property of Object.values(CONTACT_PHONE_FLAT_PROPERTIES)) {
      card.setProperty(property, "");
    }
    for (const phone of fields.phones) {
      card.setProperty(CONTACT_PHONE_FLAT_PROPERTIES[phone.type], phone.number.trim());
    }
  }

  if (fields.addresses !== undefined) {
    for (const properties of Object.values(CONTACT_ADDRESS_FLAT_PROPERTIES)) {
      for (const property of properties) card.setProperty(property, "");
    }
    for (const address of fields.addresses) {
      const properties = CONTACT_ADDRESS_FLAT_PROPERTIES[address.type];
      for (let i = 0; i < CONTACT_ADDRESS_FIELDS.length; i++) {
        card.setProperty(properties[i], address[CONTACT_ADDRESS_FIELDS[i]] || "");
      }
    }
  }

  if (fields.organization !== undefined) card.setProperty("Company", fields.organization);
  if (fields.title !== undefined) card.setProperty("JobTitle", fields.title);
  if (fields.note !== undefined) card.setProperty("Notes", fields.note);
  if (fields.birthday !== undefined) {
    const birthday = contactBirthdayToFlatParts(fields.birthday);
    card.setProperty("BirthYear", birthday.year);
    card.setProperty("BirthMonth", birthday.month);
    card.setProperty("BirthDay", birthday.day);
  }
}

function applyContactFields(card, fields, VCardPropertyEntry) {
  const supportsVCard = !!card.supportsVCard;
  const flatCollectionError = getFlatContactCollectionError(card, fields);
  if (flatCollectionError) return { error: flatCollectionError };
  if (supportsVCard) {
    // Check before scalar setters as well as collection writes: saving any
    // update would serialize the failed parse and discard unrelated data.
    try {
      getContactVCardProperties(card);
    } catch (e) {
      return { error: e.message };
    }
  }

  // emails replaces every address, the primary included; validation keeps
  // email equal to its first entry, so email needs no separate write then.
  if (fields.email !== undefined && fields.emails === undefined) {
    if (supportsVCard && fields.email === "") {
      card.vCardProperties.clearValues("email");
    } else {
      card.primaryEmail = fields.email;
    }
  }
  if (fields.displayName !== undefined) card.displayName = fields.displayName;
  if (fields.firstName !== undefined) card.firstName = fields.firstName;
  if (fields.lastName !== undefined) card.lastName = fields.lastName;

  if (supportsVCard) {
    applyVCardContactFields(card, fields, VCardPropertyEntry);
  } else {
    applyFlatContactFields(card, fields);
  }
  return null;
}

function shouldSynthesizePhoneDisplayName(fields) {
  if (!Array.isArray(fields.phones) || fields.phones.length === 0) return false;
  if (CONTACT_SCALAR_FIELDS.some(name =>
    typeof fields[name] === "string" && fields[name].trim()
  )) {
    return false;
  }
  if (Array.isArray(fields.emails) && fields.emails.length > 0) return false;
  return !Array.isArray(fields.addresses) || fields.addresses.length === 0;
}
// END CONTACT FIELD HELPERS

function getExtVersion() {
  if (_cachedExtVersion) return _cachedExtVersion;
  try {
    const uri = Services.io.newURI("resource://gzx-mail-mcp/manifest.json");
    const channel = Services.io.newChannelFromURI(uri, null,
      Services.scriptSecurityManager.getSystemPrincipal(), null,
      Ci.nsILoadInfo.SEC_ALLOW_CROSS_ORIGIN_SEC_CONTEXT_IS_NULL,
      Ci.nsIContentPolicy.TYPE_OTHER);
    const sis = Cc["@mozilla.org/scriptableinputstream;1"]
      .createInstance(Ci.nsIScriptableInputStream);
    sis.init(channel.open());
    const text = sis.read(sis.available());
    sis.close();
    _cachedExtVersion = JSON.parse(text).version || "0.0.0";
  } catch (e) {
    console.warn("gzx-mail-mcp: could not read extension manifest version:", e);
    _cachedExtVersion = "0.0.0";
  }
  return _cachedExtVersion;
}
// Track temp files created for inline base64 attachments (cleaned up on shutdown).
const _tempAttachFiles = new Set();
// Track compose windows already claimed by an in-flight replyToMessage or
// forwardMessage call, so concurrent reply/forward operations on the same
// original message never bind two observers to the same compose window
// (which would double-inject the body/attachments).
// WeakSet so entries are collected automatically when the window is destroyed.
// BEGIN COMPOSE WINDOW CLAIM STATE
const _claimedComposeWindows = new WeakSet();
// Native forwards create their own compose params asynchronously. Allow only
// one unclaimed opening per type, including a bounded recovery period for an
// abandoned opening. Exact header tokens keep late windows ineligible afterward.
const _composeWindowOpenClaims = new Map();
// END COMPOSE WINDOW CLAIM STATE
// BEGIN INLINE ATTACHMENT BASE64 HELPERS
// Require canonical RFC 4648 base64: complete quartets with padding only in
// the final quartet. In particular, do not silently discard invalid bytes.
// Character-class-only pattern: a group quantifier like (?:[...]{4})* pushes a
// backtrack frame per quartet, and SpiderMonkey throws "InternalError: too
// much recursion" once the input exceeds a few hundred KB — which any real
// attachment does. Quartet alignment is enforced by the length % 4 check.
const STRICT_BASE64_PATTERN = /^[A-Za-z0-9+/]+={0,2}$/;
function isValidBase64(value) {
  return typeof value === "string"
    && value.length > 0
    && value.length % 4 === 0
    && STRICT_BASE64_PATTERN.test(value);
}
// END INLINE ATTACHMENT BASE64 HELPERS
// BEGIN OUTBOUND ATTACHMENT LIMITS
const MAX_BASE64_SIZE = 25 * 1024 * 1024; // 25 MB limit for inline base64 data (encoded)
// Cap file-path attachments to the same magnitude as saved-message attachments.
// Prevents an MCP caller from attaching multi-GB files to a single outgoing message.
const MAX_FILE_PATH_ATTACHMENT_BYTES = 50 * 1024 * 1024;
const MAX_TOTAL_ATTACHMENT_BYTES = 50 * 1024 * 1024;
const MAX_ATTACHMENTS_PER_MESSAGE = 20;
const MAX_CUSTOM_HEADERS = 10;
// END OUTBOUND ATTACHMENT LIMITS
// Must be large enough to carry MAX_BASE64_SIZE plus JSON-RPC framing overhead.
// The httpd.sys.mjs pre-buffer cap uses the same value.
const MAX_REQUEST_BODY = 32 * 1024 * 1024; // 32 MB limit for incoming HTTP request bodies

// BEGIN INLINE IMAGE CONTENT HELPERS
// MCP image payloads are base64 text, so budget the encoded representation that
// actually enters the client's context rather than only the decoded MIME bytes.
const MAX_INLINE_IMAGE_BASE64_BYTES = 1 * 1024 * 1024;
const MAX_INLINE_IMAGES_TOTAL_BASE64_BYTES = 4 * 1024 * 1024;
const SUPPORTED_INLINE_IMAGE_MIME_TYPES = new Set([
  "image/png",
  "image/jpeg",
  "image/gif",
  "image/webp",
]);
const MCP_EXTRA_CONTENT_BLOCKS = Symbol("gzx-mail-mcp.extra-content-blocks");

function normalizeInlineImageMimeType(contentType) {
  return ((String(contentType || "").split(";")[0] || "").trim().toLowerCase());
}

function normalizeInlineImageContentId(contentId) {
  let normalized = String(contentId || "").trim();
  if (/^cid:/i.test(normalized)) normalized = normalized.slice(4).trim();
  try {
    normalized = decodeURIComponent(normalized);
  } catch {
    // Keep malformed-but-usable identifiers in their original form.
  }
  return normalized.replace(/^<+|>+$/g, "").trim().toLowerCase();
}

function findInlineImageRecordIndex(records, target) {
  const targetContentId = normalizeInlineImageContentId(target?.contentId);
  if (targetContentId) {
    const contentIdIndex = records.findIndex(record =>
      normalizeInlineImageContentId(record?.contentId) === targetContentId
    );
    if (contentIdIndex >= 0) return contentIdIndex;
  }

  const targetPartName = String(target?.partName || "").trim();
  if (!targetPartName) return -1;
  return records.findIndex(record =>
    String(record?.partName || "").trim() === targetPartName
  );
}

/**
 * Correlates Gloda's allUserAttachments records with inline MIME-tree parts.
 * Content-ID is authoritative when available; MIME part name is the fallback
 * for Gloda representations where disposition and Content-ID were stripped.
 * The returned arrays are new, and input records are not mutated.
 */
function correlateInlineImageRecords(knownAttachments, inlineImages) {
  const metadataEntries = Array.isArray(knownAttachments)
    ? knownAttachments.slice()
    : [];
  const inlineImageEntries = [];

  for (const inlineImage of Array.isArray(inlineImages) ? inlineImages : []) {
    if (findInlineImageRecordIndex(
      inlineImageEntries.map(entry => entry.inlineImage),
      inlineImage
    ) >= 0) {
      continue;
    }

    const knownAttachmentIndex = findInlineImageRecordIndex(metadataEntries, inlineImage);
    const matchedKnownAttachment = knownAttachmentIndex >= 0;
    let metadataRecord;
    let metadataIndex = knownAttachmentIndex;
    if (matchedKnownAttachment) {
      metadataRecord = metadataEntries[knownAttachmentIndex];
    } else {
      metadataRecord = inlineImage;
      metadataIndex = metadataEntries.length;
      metadataEntries.push(metadataRecord);
    }

    inlineImageEntries.push({
      metadataRecord,
      metadataIndex,
      inlineImage,
      matchedKnownAttachment,
    });
  }

  return { metadataEntries, inlineImageEntries };
}

function getInlineImageContentIdReferences(body) {
  const references = [];
  const seen = new Set();
  const cidPattern = /\bcid\s*:\s*(?:<([^>]+)>|([^"'<>\s)\]]+))/gi;
  let match;
  while ((match = cidPattern.exec(String(body || ""))) !== null) {
    const contentId = normalizeInlineImageContentId(match[1] || match[2]);
    if (!contentId || seen.has(contentId)) continue;
    seen.add(contentId);
    references.push(contentId);
  }
  return references;
}

function orderInlineImageRecordsForBody(inlineImages, body) {
  const remaining = Array.isArray(inlineImages) ? inlineImages.slice() : [];
  const ordered = [];

  // Attempt rendered CID images first, in first-reference document order.
  // Any inline MIME parts not referenced by the rendered body retain MIME order.
  for (const referencedContentId of getInlineImageContentIdReferences(body)) {
    for (let i = 0; i < remaining.length;) {
      const recordContentId = normalizeInlineImageContentId(
        remaining[i]?.contentId ?? remaining[i]?.info?.contentId
      );
      if (recordContentId === referencedContentId) {
        ordered.push(remaining.splice(i, 1)[0]);
      } else {
        i++;
      }
    }
  }

  return ordered.concat(remaining);
}

function getBase64EncodedSize(byteLength) {
  if (!Number.isFinite(byteLength) || byteLength <= 0) return 0;
  return 4 * Math.ceil(byteLength / 3);
}

function getInlineImageSkipReason(mimeType, encodedSize, totalEncodedSize) {
  const normalizedMimeType = normalizeInlineImageMimeType(mimeType);
  if (!SUPPORTED_INLINE_IMAGE_MIME_TYPES.has(normalizedMimeType)) {
    return `Unsupported MIME type "${normalizedMimeType || "(missing)"}"`;
  }
  if (!Number.isFinite(encodedSize) || encodedSize <= 0) {
    return "Image data is empty";
  }
  if (encodedSize > MAX_INLINE_IMAGE_BASE64_BYTES) {
    return `Image exceeds per-image base64 limit (${encodedSize} bytes > ${MAX_INLINE_IMAGE_BASE64_BYTES} bytes)`;
  }
  if (totalEncodedSize + encodedSize > MAX_INLINE_IMAGES_TOTAL_BASE64_BYTES) {
    return `Image would exceed total base64 limit (${totalEncodedSize + encodedSize} bytes > ${MAX_INLINE_IMAGES_TOTAL_BASE64_BYTES} bytes)`;
  }
  return "";
}

function encodeByteStringToBase64(byteString) {
  return btoa(String(byteString || ""));
}

function setExtraMcpContentBlocks(toolResult, blocks) {
  if (!toolResult || typeof toolResult !== "object" || !Array.isArray(blocks) || blocks.length === 0) {
    return toolResult;
  }
  Object.defineProperty(toolResult, MCP_EXTRA_CONTENT_BLOCKS, {
    value: blocks,
    enumerable: false,
    configurable: true,
  });
  return toolResult;
}

function buildToolResultContent(toolResult) {
  const content = [{
    type: "text",
    text: JSON.stringify(toolResult, null, 2),
  }];
  const extraBlocks = toolResult && toolResult[MCP_EXTRA_CONTENT_BLOCKS];
  if (Array.isArray(extraBlocks)) content.push(...extraBlocks);
  return content;
}
// END INLINE IMAGE CONTENT HELPERS

// File paths that an MCP caller must never be allowed to attach to outbound
// mail. Protects against the LLM-confused-deputy chain where attacker-controlled
// email content prompt-injects an assistant into running
// sendMail({attachments: ["/home/user/.ssh/id_rsa"], skipReview: true}).
//
// Patterns match the path AFTER backslashes are normalized to forward slashes
// and the whole string is lower-cased, so a single set covers POSIX and Windows.
// This is a deny-list, not an allow-list -- it intentionally errs toward
// blocking known-sensitive locations rather than restricting users to a
// downloads-only sandbox. Extend it as new high-value targets surface.
// BEGIN SENSITIVE ATTACHMENT PATH HELPERS
// Keep in sync with GZX stdio server isSensitiveFilePath.
const SENSITIVE_ATTACHMENT_PATTERNS = [
  // Network/device namespaces must be rejected before any filesystem access.
  /^\/\//,
  // macOS user Library remains denied even when used as a temp directory.
  /^\/users\/[^/]+\/library(\/|$)/,
  /\/gzx-mail-mcp\/(?:[^/]+\/)?connection\.json$/,
  // Credential names also occur outside the usual profile directories.
  /(^|\/)id_[^/]+$/,
  /(^|\/)private[-_ ]?keys?(\.[^/]+)?$/,
  /\.(keychain|keychain-db)$/,
  /(^|\/)(web data|local state|signons\.sqlite|cert[89]\.db|pkcs11\.txt|secmod\.db|prefs\.js|profiles\.ini)$/,
  // SSH / PGP / cloud / kube / docker credentials
  /\/\.ssh(\/|$)/,
  /\/\.gnupg(\/|$)/,
  /\/\.aws(\/|$)/,
  /\/\.azure(\/|$)/,
  /\/\.config\/gcloud(\/|$)/,
  /\/\.kube(\/|$)/,
  /\/\.docker(\/|$)/,
  /\/\.netrc$/,
  /\/\.npmrc$/,
  /\/\.pypirc$/,
  // Common key / secret file extensions anywhere on disk
  /\/id_(rsa|dsa|ecdsa|ed25519)(\.pub)?$/,
  /\.pem$/,
  /\.pfx$/,
  /\.p12$/,
  /\.kdbx$/,
  /\.key$/,
  /\.asc$/,
  /\.gpg$/,
  /\.(ppk|ovpn|jks|keystore|p8|kdb)$/,
  /(^|\/)wallet\.dat$/,
  /\/snap\/chromium\/common\/chromium(\/|$)/,
  // Linux / macOS system directories
  /^\/etc\//,
  /^\/proc\//,
  /^\/sys\//,
  /^\/root\//,
  /^\/var\/log\//,
  /^\/var\/lib\/sudo\//,
  // macOS keychain locations
  /\/library\/keychains\//,
  // Windows system directories
  /^[a-z]:\/windows\//,
  /^[a-z]:\/programdata\/microsoft\/(crypto|protect)\//,
  /\/appdata\/(local|roaming)\/microsoft\/(credentials|crypto|protect|vault)(\/|$)/,
  // Browser credential stores (Firefox / Chrome / Edge)
  /\/(logins\.json|key3\.db|key4\.db|cookies(\.sqlite)?|login data)$/,
  // Thunderbird's own profile (contains the user's entire mail store + prefs).
  // Linux profile directories and profiles.ini live directly under
  // ~/.thunderbird (or ~/.icedove), while macOS and Windows use the platform
  // application-data directories below. Block each profile root in full.
  /\/\.(?:thunderbird|icedove)(\/|$)/,
  /\/library\/thunderbird(\/|$)/,
  /\/appdata\/roaming\/thunderbird(\/|$)/,
];

function getAttachmentExportPathInfo(attachmentPath, exportRoots = [], windows = false) {
  // Backslashes are literal filename characters on POSIX, not separators.
  const nativePath = windows ? attachmentPath.replace(/\\/g, '/') : attachmentPath;
  if (nativePath.startsWith('//') || nativePath.split('/').some(part => part === '.' || part === '..')) return null;
  // getMessage exports exactly one sanitized message-id directory and one file.
  // The sibling "attachments" directory is outbound inline staging, not exports.
  const match = /^(.*\/gzx-mail-mcp)\/([a-zA-Z0-9_]+)\/([^/]+)$/.exec(nativePath);
  if (!match || match[2].toLowerCase() === 'attachments' ||
      match[3].startsWith('.') || match[3].toLowerCase() === 'connection.json') return null;
  const roots = typeof exportRoots === 'function' ? exportRoots() : exportRoots;
  const root = roots.find(candidate => {
    const nativeRoot = (windows ? candidate.replace(/\\/g, '/') : candidate).replace(/\/$/, '');
    return windows ? nativeRoot.toLowerCase() === match[1].toLowerCase() : nativeRoot === match[1];
  });
  return root ? { root, parts: [match[2], match[3]] } : null;
}

// Windows opens a device for these names in any directory and with any extension.
const WINDOWS_RESERVED_NAME = /^(?:con|prn|aux|nul|com[0-9\u00b9\u00b2\u00b3]|lpt[0-9\u00b9\u00b2\u00b3]|conin\$|conout\$)$/;
// Windows short (8.3) aliases can name a protected location without its long name:
// a base of at most 8 characters ending in ~digits, and an extension of at most 3.
const WINDOWS_SHORT_NAME = /^(?=[^.]{1,8}(?:\.|$))[^.~]+~[0-9]+(?:\.[^.]{0,3})?$/;

function isWindowsReservedName(part) {
  return WINDOWS_RESERVED_NAME.test(part.split('.')[0].replace(/[ .]+$/, ''));
}

// Number of leading components that are the trusted temp directory, which
// Windows may report in short form. Export roots are <temp>/gzx-mail-mcp.
function getWindowsTempPrefixLength(parts, exportRoots) {
  const roots = typeof exportRoots === 'function' ? exportRoots() : exportRoots;
  let prefixLength = 0;
  for (const root of roots) {
    const rootParts = root.replace(/\\/g, '/').toLowerCase().replace(/\/+$/, '').split('/');
    if (rootParts.pop() !== 'gzx-mail-mcp') continue;
    if (rootParts.length > prefixLength && rootParts.length <= parts.length &&
        rootParts.every((part, index) => part === parts[index])) prefixLength = rootParts.length;
  }
  return prefixLength;
}

// Keep every usable root independently; an unsupported entry cannot remove
// another root's protection. Older peers retain the static policy; runtime
// profile protection needs both upgraded.
function normalizeAttachmentProfileRoots(profileRoots, windows = false) {
  const roots = typeof profileRoots === 'function' ? profileRoots() : profileRoots;
  if (!Array.isArray(roots)) return [];
  const normalized = [];
  for (const root of roots) {
    if (typeof root !== 'string' || root.includes('\0')) continue;
    const nativeRoot = windows ? root.replace(/\\/g, '/').toLowerCase() : root;
    if ((windows ? !/^[a-z]:\//.test(nativeRoot) : !nativeRoot.startsWith('/')) ||
        nativeRoot.startsWith('//') || nativeRoot.split('/').some(part => part === '.' || part === '..')) continue;
    normalized.push(nativeRoot.replace(/\/+/g, '/').replace(/\/$/, '') + '/');
  }
  return [...new Set(normalized)];
}

function isSensitiveFilePath(attachmentPath, { windows = false, exportRoots = [], profileRoots = [], profileCaseInsensitive = windows } = {}) {
  if (typeof attachmentPath !== 'string' || !attachmentPath) return false;
  const normalized = attachmentPath.replace(/\\/g, '/').toLowerCase();
  const parts = normalized.split('/');
  if (windows && (normalized.replace(/^[a-z]:/, '').includes(':') ||
      parts.some(part => /[. ]$/.test(part) || isWindowsReservedName(part)))) return true;
  // Traversal must never gain the export-directory exemption.
  if (parts.some(part => part === '.' || part === '..')) return true;
  if (SENSITIVE_ATTACHMENT_PATTERNS.some(re => re.test(normalized))) return true;
  const nativePath = windows ? normalized : attachmentPath;
  const profilePath = profileCaseInsensitive ? nativePath.toLowerCase() : nativePath;
  if (normalizeAttachmentProfileRoots(profileRoots, windows).some(root => {
    const prefix = profileCaseInsensitive ? root.toLowerCase() : root;
    return profilePath === prefix.slice(0, -1) || profilePath.startsWith(prefix);
  })) return true;
  // Refuse short names outside the trusted temp prefix. Roots are resolved only
  // after the network-namespace patterns above have passed.
  if (windows && parts.some(part => WINDOWS_SHORT_NAME.test(part))) {
    const tempPrefixLength = getWindowsTempPrefixLength(parts, exportRoots);
    if (parts.some((part, index) => index >= tempPrefixLength && WINDOWS_SHORT_NAME.test(part))) return true;
  }
  // Only inherited dot-directory/AppData restrictions may be waived for exports.
  if (/(^|\/)(\.[^/]*|appdata)(\/|$)/.test(normalized)) {
    return !getAttachmentExportPathInfo(attachmentPath, exportRoots, windows);
  }
  return false;
}
// END SENSITIVE ATTACHMENT PATH HELPERS

// BEGIN THUNDERBIRD PROFILE ROOTS
function getThunderbirdProfileRoots() {
  const roots = new Set();
  for (const key of ["ProfD", "DefProfRt"]) {
    try {
      const file = Services.dirsvc.get(key, Ci.nsIFile);
      roots.add(file.path);
      const canonical = file.clone();
      canonical.normalize();
      // Windows normalize() only normalizes syntax. As in attachment
      // validation, resolve each ancestor before inspecting its target.
      if (Services.appinfo?.OS === "WINNT") {
        const seen = new Set();
        for (;;) {
          const current = canonical.path.replace(/\\/g, "/").toLowerCase();
          if (seen.has(current)) throw new Error("Profile path resolution cycle");
          seen.add(current);
          const suffix = [];
          let redirected = false;
          for (let component = canonical.clone(); component; component = component.parent) {
            if (!component.isReadable()) throw new Error("Profile path resolution failed");
            const target = component.target;
            if (!target) throw new Error("Profile path target unavailable");
            if (target.replace(/\\/g, "/").toLowerCase() !== component.path.replace(/\\/g, "/").toLowerCase()) {
              canonical.initWithPath(target);
              for (const part of suffix.reverse()) canonical.append(part);
              redirected = true;
              break;
            }
            suffix.push(component.leafName);
          }
          // A target can itself have redirected ancestors; resolve it again.
          if (!redirected) break;
        }
      }
      roots.add(canonical.path);
    } catch {
      // Some directory providers cannot resolve a root. Keep any lexical
      // location already obtained, and retain the static policy regardless.
    }
  }
  return [...roots].filter(root => typeof root === "string" && root.length > 0);
}
// END THUNDERBIRD PROFILE ROOTS
let _tempFileCounter = 0;
// BEGIN MAILBOX ADDRESS PATTERNS
const MAILBOX_DOMAIN = /[a-z0-9](?:[a-z0-9-]*[a-z0-9])?(?:\.[a-z0-9](?:[a-z0-9-]*[a-z0-9])?)*/.source;
const MAILBOX_DOT_ATOM = /[a-z0-9!#$%&'*+/=^_`{|}~-]+/.source;
const MAILBOX_ADDRESS_PATTERN = new RegExp(`^${MAILBOX_DOT_ATOM}(?:\\.${MAILBOX_DOT_ATOM})*@${MAILBOX_DOMAIN}$`, "i");
const QUOTED_MAILBOX_LOCAL_PART = /"(?:[^"\\\u0000-\u001f\u007f-\u009f]|\\[\x20-\x7e])*"/.source;
const QUOTED_MAILBOX_ADDRESS_PATTERN = new RegExp(`^${QUOTED_MAILBOX_LOCAL_PART}@${MAILBOX_DOMAIN}$`, "i");
// END MAILBOX ADDRESS PATTERNS

// BEGIN SEARCH RESULT LIMITS
const DEFAULT_MAX_RESULTS = 50;
const MAX_SEARCH_RESULTS_CAP = 200;
// END SEARCH RESULT LIMITS
const PREF_ALLOWED_ACCOUNTS = "extensions.gzx-mail-mcp.allowedAccounts";
const PREF_DISABLED_TOOLS = "extensions.gzx-mail-mcp.disabledTools";
const PREF_TOOL_ACCESS_STATE = "extensions.gzx-mail-mcp.toolAccessState";
const PREF_TOOL_ACCESS_CUSTOMIZED = "extensions.gzx-mail-mcp.toolAccessCustomized";
const PREF_BLOCK_SKIPREVIEW = "extensions.gzx-mail-mcp.blockSkipReview";
const PREF_ALLOW_SKIP_REVIEW_ATTENDEE_FREE_EVENTS = "extensions.gzx-mail-mcp.allowSkipReviewAttendeeFreeEvents";
const PREF_STABLE_AUTH_TOKEN = "extensions.gzx-mail-mcp.stableAuthToken";
const PREF_GET_MESSAGES_LIMIT = "extensions.gzx-mail-mcp.getMessagesLimit";
const PREF_LISTEN_ALL = "extensions.gzx-mail-mcp.listenAll";
const PREF_ALLOW_ENCRYPTED_MESSAGES = "extensions.gzx-mail-mcp.allowEncryptedMessages";
const PREF_ALLOW_ALL_CALENDARS = "extensions.gzx-mail-mcp.allowAllCalendars";
const PREF_ALLOW_ALL_ADDRESS_BOOKS = "extensions.gzx-mail-mcp.allowAllAddressBooks";
const PREF_ALLOW_CONTACT_WRITES = "extensions.gzx-mail-mcp.allowContactWrites";
const AUTH_TOKEN_PATTERN = /^[0-9a-f]{64}$/;
// Valid group and CRUD values for tool metadata validation
const VALID_GROUPS = ["messages", "folders", "contacts", "calendar", "filters", "system"];
const VALID_CRUD = ["create", "read", "update", "delete"];
// CRUD sort order: read first, then create, update, delete (safe → destructive)
const CRUD_ORDER = { read: 0, create: 1, update: 2, delete: 3 };
// Tools that cannot be disabled via the settings page (infrastructure tools)
const UNDISABLEABLE_TOOLS = new Set(["listAccounts", "listFolders", "getAccountAccess"]);
const SEARCH_COLLECTION_CAP = 10000;
const SEARCH_YIELD_EVERY = 250;
const SEARCH_TIME_BUDGET_MS = 20000;
// A folder-scoped search waits this long for the folder's IMAP sync first.
const SEARCH_SYNC_TIMEOUT_MS = 5000;
const DEFAULT_GET_MESSAGES_LIMIT = 10;
// 20 is a reasonable upper bound for now; adjust later if usage supports it.
const MAX_GET_MESSAGES_LIMIT = 20;
// BEGIN MESSAGE HEADER LIMITS
// Shared by the schemas, descriptions and handler-side guard.
const MAX_HEADER_BATCH_IDS = 200;
const DEFAULT_THREAD_RESULTS = 100;
const MAX_THREAD_RESULTS = 500;
// Thunderbird's nsMsgKey_None sentinel. Zero is a valid thread ID.
const NSMSGKEY_NONE = 0xffffffff;
// END MESSAGE HEADER LIMITS
// Internal IMAP/Thunderbird keywords that should not appear as user-visible tags
const INTERNAL_KEYWORDS = new Set([
  "junk", "notjunk", "$forwarded", "$replied",
  "\\seen", "\\answered", "\\flagged", "\\deleted", "\\draft", "\\recent",
  // Some IMAP servers store flags without the backslash prefix
  "seen", "answered", "flagged", "deleted", "draft", "recent",
]);


// BEGIN BOUNDED REFRESH HELPERS
const REFRESH_DEFAULT_TIMEOUT_MS = 15000;
const REFRESH_MIN_TIMEOUT_MS = 1000;
const REFRESH_MAX_TIMEOUT_MS = 25000;
const REFRESH_ABANDON_MS = 60000;
const REFRESH_TIMEOUT_DESCRIPTION = `Maximum wait in ms (default ${REFRESH_DEFAULT_TIMEOUT_MS}); clamped to ${REFRESH_MIN_TIMEOUT_MS}-${REFRESH_MAX_TIMEOUT_MS}.`;
const REFRESH_OFFLINE_ERROR = "Thunderbird is offline; switch it online to refresh.";
const REFRESH_COMPLETION_DESCRIPTION = "Completion is best effort: a timer cannot interrupt synchronous provider work.";

function clampRefreshTimeout(timeoutMs) {
  const n = Number(timeoutMs);
  if (!Number.isFinite(n) || n <= 0) return REFRESH_DEFAULT_TIMEOUT_MS;
  return Math.min(Math.max(Math.floor(n), REFRESH_MIN_TIMEOUT_MS), REFRESH_MAX_TIMEOUT_MS);
}

function refreshTimer(ms, callback) {
  const timer = Cc["@mozilla.org/timer;1"].createInstance(Ci.nsITimer);
  timer.initWithCallback({ notify: callback }, ms, Ci.nsITimer.TYPE_ONE_SHOT);
  return timer;
}

// The caller supplies its own wait budget; the operation has a separate age.
// start observes before starting work, registers cleanup, and calls settle only
// on a completion signal. A fulfilled start promise is not such a signal.
// Returns { status, error?, warning?, joinedInFlight, ...providerOutcome };
// it neither formats a tool result nor cancels Thunderbird's underlying work.
async function waitForRefresh(inFlight, key, timeoutMs, start, request = {}) {
  const started = Date.now();
  let resolveCompletion;
  const completion = new Promise(resolve => { resolveCompletion = resolve; });
  const waiter = { request, deadline: started + timeoutMs, resolve: resolveCompletion };
  // A retry can retire an unanswered remote attempt after its last waiter
  // leaves. Local folder events and active waiters keep their original owner.
  let entry = inFlight.get(key);
  if (entry && !entry.localOperation &&
      (started - entry.startedAt >= REFRESH_MAX_TIMEOUT_MS || (request.retryIdleRemote && !entry.waiters.size))) {
    entry.settle(entry.unconfirmed());
    entry = null;
  }
  const joinedInFlight = !!entry;
  if (!entry) {
    let settled = false;
    let lastError = null;
    const cleanups = [];
    entry = {
      startedAt: started,
      localOperation: request.localOperation,
      waiters: new Set([waiter]),
      unconfirmed: () => lastError
        ? { status: "error", error: lastError }
        : { status: "timeout", error: "Refresh completion was not confirmed; Thunderbird may still be working." },
      // A predicate completes only matching current callers, leaving the
      // operation alive for callers waiting for a later provider completion.
      settle(outcome, matchesWaiter) {
        if (settled) return;
        if (!matchesWaiter) {
          settled = true;
          for (const cleanup of cleanups) {
            try { cleanup(); } catch { /* The other resources still need cleanup. */ }
          }
          cleanups.length = 0;
          // A late callback must never remove a replacement for this operation.
          if (inFlight.get(key) === entry) inFlight.delete(key);
        }
        if (lastError && outcome.status === "loaded") {
          outcome = { ...outcome, warning: outcome.warning ? `${outcome.warning}; ${lastError}` : lastError };
        }
        for (const current of entry.waiters) {
          if (!matchesWaiter || matchesWaiter(current.request)) {
            current.resolve(outcome);
            entry.waiters.delete(current);
          }
        }
      },
    };
    inFlight.set(key, entry);
    const lifecycle = {
      settle: entry.settle,
      // Follow-up provider work may use only a still-waiting caller's budget.
      hasActiveWaiter(predicate) {
        return !settled && [...entry.waiters].some(current =>
          current.deadline > Date.now() && predicate(current.request));
      },
      reportError(message) { if (!settled) lastError = message; },
      addCleanup(cleanup) {
        if (settled) {
          try { cleanup(); } catch { /* Synchronous completion already won. */ }
        } else {
          cleanups.push(cleanup);
        }
      },
    };
    const fail = error => entry.settle({ status: "error", error: String(error?.message || error) });
    try {
      // Local FolderLoaded events identify only the folder URI. Keep its
      // listener and ownership until native completion, even without waiters.
      if (!entry.localOperation) {
        const abandonTimer = refreshTimer(REFRESH_ABANDON_MS, () => entry.settle(entry.unconfirmed()));
        lifecycle.addCleanup(() => abandonTimer.cancel());
      }
      const pending = start(lifecycle);
      if (pending && typeof pending.then === "function") Promise.resolve(pending).catch(fail);
    } catch (error) {
      fail(error);
    }
  } else {
    entry.waiters.add(waiter);
  }
  let waitTimer;
  try {
    const timedOut = new Promise(resolve => {
      // Account for synchronous provider work, which no timer can interrupt.
      const remaining = Math.max(0, timeoutMs - (Date.now() - started));
      waitTimer = refreshTimer(remaining, () => resolve(entry.unconfirmed()));
    });
    return { ...await Promise.race([completion, timedOut]), joinedInFlight };
  } finally {
    waitTimer?.cancel();
    entry.waiters.delete(waiter);
  }
}
// END BOUNDED REFRESH HELPERS

// BEGIN FILTER SEARCH TERM HELPERS
const PREF_ALLOW_FILTER_SEND_ACTIONS = "extensions.gzx-mail-mcp.allowFilterSendActions";
const FILTER_SEND_OPTION = '"Allow automatic Forward/Reply filter actions" in GZX Mail Options';

function isFilterSendAllowed() {
  try {
    return Services.prefs.getBoolPref(PREF_ALLOW_FILTER_SEND_ACTIONS, false) === true;
  } catch {
    return false;
  }
}

function validateFilterText(value, field) {
  if (typeof value === "string" && /[\x00-\x1f\x7f\\]/.test(value)) {
    throw new Error(`${field} must not contain control characters or backslashes`);
  }
}

// BEGIN OUTBOX DESTINATION GUARD
// nsMsgFolderFlags.Queue marks the Outbox (Unsent Messages). Messages placed
// there are delivered by Thunderbird's send-later service, so it is never a
// valid move/copy destination or new folder parent for MCP callers.
const OUTBOX_FOLDER_FLAG = 0x00000800;
const OUTBOX_DESTINATION_ERROR = "The Outbox (Unsent Messages) cannot be used as a move or copy destination";
const OUTBOX_CREATE_PARENT_ERROR = "Cannot create a folder inside the Outbox (Unsent Messages)";
const OUTBOX_MOVE_PARENT_ERROR = "Cannot move a folder into the Outbox (Unsent Messages)";
// Thunderbird gives the Outbox role to a top-level folder with one of these
// names (compared case-insensitively).
const OUTBOX_FOLDER_NAMES = ["unsent messages", "outbox"];
const OUTBOX_FOLDER_NAME_ERROR = 'A top-level folder named "Unsent Messages" or "Outbox" would become the Outbox; choose another name or location';
const VIRTUAL_FOLDER_FLAG = 0x00000020;
const VIRTUAL_DESTINATION_ERROR = "Saved-search (virtual) folders cannot be used as move or copy destinations";
const VIRTUAL_PARENT_ERROR = "Saved-search (virtual) folders cannot contain subfolders";
const VIRTUAL_DESTINATION_REASON = "virtual-destination";

function isVirtualFolder(folder) {
  // Let unreadable native flags throw: callers must refuse, not assume a real
  // folder. Keep this separate from access checks; views may still be listed.
  return Boolean(folder.flags & VIRTUAL_FOLDER_FLAG);
}

function isOutboxFolder(folder) {
  if (!folder) return false;
  try {
    // Includes folders nested below the Outbox.
    if (typeof folder.isSpecialFolder === "function") return folder.isSpecialFolder(OUTBOX_FOLDER_FLAG, true) === true;
    if (typeof folder.getFlag === "function") return folder.getFlag(OUTBOX_FOLDER_FLAG) === true;
    return typeof folder.flags === "number" && (folder.flags & OUTBOX_FOLDER_FLAG) !== 0;
  } catch {
    return true; // Unknown folder role: refuse rather than risk queueing mail.
  }
}

// True when a folder called `name` directly below `parent` would take the
// Outbox role.
function wouldBecomeOutbox(parent, name) {
  if (typeof name !== "string" || !OUTBOX_FOLDER_NAMES.includes(name.trim().toLowerCase())) return false;
  try {
    return parent?.isServer === true;
  } catch {
    return true;
  }
}
// END OUTBOX DESTINATION GUARD

// ── Filter search-term vocabulary ──
//
// Attribute and operator ids are resolved from the running Thunderbird by
// name, so they cannot drift from the enum the way a hardcoded table did.
// Enumerating the interface object (Object.keys(Ci.nsMsgSearchAttrib)) is NOT
// usable here: in the extension experiment context Ci supports named access
// but yields no own keys, so enumeration silently produced an empty
// vocabulary. Named lookup is the only reliable form.
//
// There are deliberately no fallback ids. Ci itself is guaranteed here -- this
// file dereferences it at module load (line 21) and would not load without it
// -- so the only way resolution fails is the whole search interface being
// absent or renamed, which is also the case where nsIMsgSearchTerm,
// nsIMsgSearchValue and the filter list are gone and no filter tool can work
// anyway. Correct ids would then just describe a vocabulary nothing can
// execute. Thunderbird's own filter UI takes the same position: searchWidgets,
// searchTerm and FilterEditor dereference these constants 49 times between
// them without a single guard. If the interface is missing we say so and
// refuse, rather than inventing a map.

function resolveXpcomConstant(interfaceName, constantName) {
  try {
    const value = Ci[interfaceName][constantName];
    if (typeof value === "number") return value;
  } catch {
    // Interface unavailable (no XPCOM, or renamed constant).
  }
  return undefined;
}

// The operator names we accept are the IDL constant names with a lowered
// first letter (Contains -> contains, IsInAB -> isInAB). Only the names are
// listed; every value comes from the running Thunderbird.
const FILTER_OP_IDL_NAMES = [
  "Contains", "DoesntContain", "Is", "Isnt", "IsEmpty",
  "IsBefore", "IsAfter", "IsHigherThan", "IsLowerThan",
  "BeginsWith", "EndsWith", "SoundsLike", "LdapDwim",
  "IsGreaterThan", "IsLessThan", "NameCompletion",
  "IsInAB", "IsntInAB", "IsntEmpty", "Matches", "DoesntMatch",
];

// Values the hints and range checks refer to, resolved the same way.
// nsMsgPriority bounds the priority condition and the changePriority action;
// the nsMsgMessageFlags rows are the status bits Thunderbird's own filter UI
// offers (it persists them under these names in msgFilterRules.dat).
const PRIORITY_LEVELS = ["lowest", "low", "normal", "high", "highest"]
  .map((name) => ({ name, value: resolveXpcomConstant("nsMsgPriority", name) }))
  .filter((level) => level.value !== undefined);
const STATUS_FLAGS = [
  ["read", "Read"], ["replied", "Replied"], ["flagged", "Marked"],
  ["forwarded", "Forwarded"], ["new", "New"],
]
  .map(([name, idl]) => ({ name, value: resolveXpcomConstant("nsMsgMessageFlags", idl) }))
  .filter((flag) => flag.value !== undefined);
const ATTACHMENT_FLAG = resolveXpcomConstant("nsMsgMessageFlags", "Attachment");
// Custom terms and actions carry a customId naming an add-on's implementation.
// This API does not create custom terms or actions. Existing custom terms can
// be copied; custom actions are readable but cannot be written or executed.
const CUSTOM_SEARCH_ATTRIB = resolveXpcomConstant("nsMsgSearchAttrib", "Custom");
const CUSTOM_ACTION = resolveXpcomConstant("nsMsgFilterAction", "Custom");

const describeLevels = (levels) => levels.map((level) => `${level.value}=${level.name}`).join(", ");
const PRIORITY_HINT = PRIORITY_LEVELS.length
  ? `an integer from ${PRIORITY_LEVELS[0].value} to ${PRIORITY_LEVELS[PRIORITY_LEVELS.length - 1].value} (${describeLevels(PRIORITY_LEVELS)})`
  : "a signed 32-bit integer";
const PRIORITY_RANGE = PRIORITY_LEVELS.length
  ? { min: PRIORITY_LEVELS[0].value, max: PRIORITY_LEVELS[PRIORITY_LEVELS.length - 1].value }
  : { min: -0x80000000, max: 0x7fffffff };
const STATUS_HINT = STATUS_FLAGS.length
  ? `a message-flag bitmask from 1 to 4294967295 (${describeLevels(STATUS_FLAGS)})`
  : "a message-flag bitmask from 1 to 4294967295";

// Our API name, the IDL constant it resolves against, and where its value
// lives. member/codec default to "str"/"text". No numbers: see above.
const FILTER_ATTRIBUTE_DEFS = [
  { attrib: "subject", idl: "Subject" },
  { attrib: "from", idl: "Sender" },
  { attrib: "body", idl: "Body" },
  { attrib: "date", idl: "Date", member: "date", codec: "date" },
  { attrib: "priority", idl: "Priority", member: "priority", codec: "priority" },
  { attrib: "status", idl: "MsgStatus", member: "status", codec: "status" },
  { attrib: "to", idl: "To" },
  { attrib: "cc", idl: "CC" },
  { attrib: "toOrCc", idl: "ToOrCC" },
  { attrib: "allAddresses", idl: "AllAddresses" },
  // nsIMsgSearchValue.age is signed 32-bit; size and status are unsigned 32-bit.
  { attrib: "ageInDays", idl: "AgeInDays", member: "age", codec: "integer", min: 0, max: 0x7fffffff, hint: "a non-negative integer (days), at most 2147483647" },
  // Thunderbird labels this attribute "Size (KB)" and compares against the
  // message size in kilobytes.
  { attrib: "size", idl: "Size", member: "size", codec: "integer", min: 0, max: 0xffffffff, hint: "a non-negative integer (KB), at most 4294967295" },
  // Thunderbird has no separate tag attribute -- tags are stored as keywords,
  // so a tag condition is Keywords with the tag key in .str.
  { attrib: "tag", idl: "Keywords", hint: 'a tag key such as "$label1"' },
  { attrib: "hasAttachment", idl: "HasAttachmentStatus", member: "status", codec: "attachmentFlag" },
  { attrib: "junkStatus", idl: "JunkStatus", member: "junkStatus", codec: "junkStatus" },
  { attrib: "junkPercent", idl: "JunkPercent", member: "junkPercent", codec: "integer", min: 0, max: 100, hint: "an integer from 0 to 100" },
  // OtherHeader matches a named header, which Thunderbird reads from
  // term.arbitraryHeader -- without it the term never matches.
  { attrib: "otherHeader", idl: "OtherHeader", needsHeader: true },
  // Preserve UI-created typed terms without adding them to the creation API.
  { attrib: "folderFlag", idl: "FolderFlag", member: "status", codec: "integer", min: 0, max: 0xffffffff, copyOnly: true },
  { attrib: "uint32HdrProperty", idl: "Uint32HdrProperty", member: "status", codec: "integer", min: 0, max: 0xffffffff, copyOnly: true },
  { attrib: "label", idl: "Label", member: "label", codec: "integer", min: 0, max: 0xffffffff, copyOnly: true },
];

const OP_MAP = (() => {
  const map = {};
  for (const idl of FILTER_OP_IDL_NAMES) {
    const value = resolveXpcomConstant("nsMsgSearchOp", idl);
    if (value === undefined) continue; // not in this Thunderbird
    map[idl[0].toLowerCase() + idl.slice(1)] = value;
  }
  return map;
})();
const OP_NAMES = Object.fromEntries(Object.entries(OP_MAP).map(([k, v]) => [v, k]));

const JUNK_STATUS_MAP = { unclassified: 0, good: 1, notJunk: 1, junk: 2 };
const JUNK_STATUS_NAMES = { 0: "unclassified", 1: "good", 2: "junk" };

// Integers are matched with a regexp rather than parseInt, which would take
// "30abc" as 30 and "1.5" as 1; the range check catches values Thunderbird
// would store as something else (size -5 became 4294967291).
function parseStrictInteger(raw, label, hint, { min, max } = {}) {
  const text = String(raw ?? "").trim();
  const parsed = /^-?\d+$/.test(text) ? Number(text) : NaN;
  const inRange = Number.isSafeInteger(parsed)
    && (min === undefined || parsed >= min)
    && (max === undefined || parsed <= max);
  if (!inRange) {
    throw new Error(`${label} must be ${hint}, got: ${JSON.stringify(raw)}`);
  }
  return parsed;
}

// nsMsgFilterTypeType is a signed 32-bit long. Resolve individual flags:
// nsMsgFilterType.All omits PostPlugin, PostOutgoing, Archive and Periodic.
const FILTER_TYPE_MASK = [
  "InboxRule", "InboxJavaScript", "NewsRule", "NewsJavaScript",
  "Manual", "PostPlugin", "PostOutgoing", "Archive", "Periodic",
].reduce((mask, name) => mask | (resolveXpcomConstant("nsMsgFilterType", name) ?? 0), 0);

function parseFilterType(raw) {
  const type = parseStrictInteger(raw, "type", "a positive signed 32-bit integer", { min: 1, max: 0x7fffffff });
  // Check the native range before bitwise operations can truncate the input.
  if ((type & ~FILTER_TYPE_MASK) !== 0) {
    throw new Error("type contains unknown or unavailable nsMsgFilterType bits");
  }
  return type;
}

const LOCAL_DAY_RE = /^(\d{4})-(\d{2})-(\d{2})$/;
// BEGIN TWO DIGIT PADDING
const pad2 = (n) => String(n).padStart(2, "0");
// END TWO DIGIT PADDING
const formatLocalDay = (d) => `${d.getFullYear()}-${pad2(d.getMonth() + 1)}-${pad2(d.getDate())}`;

// Each codec: the hint shown in the schema and in error messages, parse(raw,
// label, spec) for writing, format(stored) for reading back.
const VALUE_CODECS = {
  text: {
    hint: "text",
    parse: (raw) => (raw == null ? "" : String(raw)),
    format: (stored) => stored || "",
  },
  folder: {
    hint: "a folder URI (from listFolders)",
    parse: (raw) => String(raw),
    format: (stored) => stored || "",
  },
  integer: {
    hint: "an integer",
    parse: (raw, label, spec) => parseStrictInteger(raw, label, spec.hint, spec),
    format: (stored) => String(stored),
  },
  priority: {
    hint: PRIORITY_HINT,
    parse: (raw, label) => parseStrictInteger(raw, label, PRIORITY_HINT, PRIORITY_RANGE),
    format: (stored) => String(stored),
  },
  status: {
    hint: STATUS_HINT,
    parse: (raw, label) => parseStrictInteger(raw, label, STATUS_HINT, { min: 1, max: 0xffffffff }),
    format: (stored) => String(stored),
  },
  date: {
    hint: "YYYY-MM-DD (a local calendar day); date-times are not accepted",
    parse: (raw, label) => {
      const text = String(raw ?? "").trim();
      let ms = NaN;
      const day = LOCAL_DAY_RE.exec(text);
      if (day) {
        // Thunderbird stores and displays filter dates in local time, to the
        // day. Date.parse reads a date-only string as UTC midnight, which is
        // the previous day anywhere west of UTC: "is before 2026-01-01" was
        // saved as 31-Dec-2025 in America/Toronto. Fix from #175 (@ncrosty58).
        const [year, month, dayOfMonth] = [Number(day[1]), Number(day[2]), Number(day[3])];
        const local = new Date(year, month - 1, dayOfMonth);
        const valid = local.getFullYear() === year
          && local.getMonth() === month - 1
          && local.getDate() === dayOfMonth;
        if (valid) ms = local.getTime();
      }
      if (!Number.isFinite(ms)) {
        throw new Error(`${label} must be ${VALUE_CODECS.date.hint}, got: ${JSON.stringify(raw)}`);
      }
      return ms * 1000; // nsIMsgSearchValue.date is PRTime (microseconds)
    },
    format: (stored) => {
      if (!stored) return "";
      const d = new Date(Math.floor(stored / 1000));
      // Thunderbird persists filter dates as local days, so a term reloaded
      // from msgFilterRules.dat always sits at local midnight: report it in
      // the same form it is written in. Anything else keeps its instant.
      const localMidnight = d.getHours() === 0 && d.getMinutes() === 0
        && d.getSeconds() === 0 && d.getMilliseconds() === 0;
      return localMidnight ? formatLocalDay(d) : d.toISOString();
    },
  },
  junkStatus: {
    hint: "junk, good or unclassified (or 2, 1, 0)",
    parse: (raw, label) => {
      const text = String(raw ?? "").trim();
      if (Object.prototype.hasOwnProperty.call(JUNK_STATUS_MAP, text)) {
        return JUNK_STATUS_MAP[text];
      }
      return parseStrictInteger(text, label, VALUE_CODECS.junkStatus.hint, { min: 0, max: 2 });
    },
    format: (stored) => JUNK_STATUS_NAMES[stored] ?? String(stored),
  },
  attachmentFlag: {
    // The stored value is always the attachment flag; has / hasn't is
    // expressed by the operator. A value would be silently ignored by
    // Thunderbird (is + "false" persists as is,true), so it is refused.
    hint: 'no value -- op "is" means has an attachment, "isnt" means has none',
    available: ATTACHMENT_FLAG !== undefined,
    parse: (raw, label) => {
      if (String(raw ?? "").trim() !== "") {
        throw new Error(`${label} must be empty: hasAttachment takes no value, the operator carries has / hasn't, got: ${JSON.stringify(raw)}`);
      }
      return ATTACHMENT_FLAG;
    },
    format: () => "",
  },
};

// One row per attribute the tools expose: our API name, the IDL constant it
// resolves against, and the value member/codec (default "str"/"text"). No
// numeric ids anywhere -- they are resolved from the running Thunderbird, and
// rows whose IDL constant this version does not define are dropped.
const FILTER_ATTRIBUTE_SPECS = FILTER_ATTRIBUTE_DEFS
  .map((def) => {
    const resolved = resolveXpcomConstant("nsMsgSearchAttrib", def.idl);
    if (resolved === undefined) return null; // not in this Thunderbird
    const member = def.member || "str";
    const codec = def.codec || "text";
    if (VALUE_CODECS[codec].available === false) return null;
    return {
      ...def,
      value: resolved,
      member,
      codec,
      hint: def.hint || VALUE_CODECS[codec].hint,
    };
  })
  .filter(Boolean);

const FILTER_ATTRIBUTES = FILTER_ATTRIBUTE_SPECS.filter((a) => !a.copyOnly);
const ATTRIB_MAP = Object.fromEntries(FILTER_ATTRIBUTES.map((a) => [a.attrib, a.value]));
const ATTRIB_NAMES = Object.fromEntries(FILTER_ATTRIBUTES.map((a) => [a.value, a.attrib]));
const ATTRIB_SPECS = Object.fromEntries(FILTER_ATTRIBUTE_SPECS.map((a) => [a.value, a]));
// Attributes we don't model (e.g. a UI-created JunkScoreOrigin term) read as
// text, which is also the union member Thunderbird uses for every attribute
// it does not list as numeric.
const UNKNOWN_ATTRIB_SPEC = { attrib: "unknown", member: "str", codec: "text" };

// Filters are only workable if both interfaces answered. When they did not,
// every generated description says so and buildTerms refuses, instead of
// reporting each attribute as individually "unknown".
const FILTER_VOCABULARY_AVAILABLE =
  FILTER_ATTRIBUTES.length > 0 && Object.keys(OP_MAP).length > 0;
const FILTER_VOCABULARY_UNAVAILABLE_NOTE =
  "unavailable: this Thunderbird did not expose nsMsgSearchAttrib/nsMsgSearchOp";

// nsMsgSearchAttrib.OtherHeader is only the UI's "Customize..." placeholder.
// A real arbitrary-header term uses OtherHeader + 1 + i, where i is the
// header's index in the mailnews.customHeaders pref; Thunderbird writes an
// empty attribute name for a term left at OtherHeader itself, which silently
// breaks the filter on reload. Mirrors NS_MsgGetAttributeFromString in
// mailnews/search/src/nsMsgSearchTerm.cpp.
const MAX_SEARCH_ATTRIB = 100; // nsMsgSearchAttrib.kNumMsgSearchAttributes

function isArbitraryHeaderAttrib(attrib) {
  const otherHeader = ATTRIB_MAP.otherHeader;
  return otherHeader !== undefined && attrib > otherHeader && attrib < MAX_SEARCH_ATTRIB;
}

function arbitraryHeaderAttrib(header) {
  // Same validity rule as the C++ side (IsRFC822HeaderFieldName).
  if (!/^[!-9;-~]+$/.test(header)) {
    throw new Error(`Invalid header name: ${JSON.stringify(header)}`);
  }
  const base = ATTRIB_MAP.otherHeader + 1;
  let custom = "";
  try {
    custom = Services.prefs.getCharPref("mailnews.customHeaders", "");
  } catch {
    // Pref unreadable -- fall through to the unregistered-header id.
  }
  const headers = custom.replace(/\s+/g, "").split(":").filter(Boolean);
  const index = headers.findIndex((h) => h.toLowerCase() === header.toLowerCase());
  // Not in the pref is explicitly tolerated by Thunderbird: the header name is
  // persisted with the term, so it still round-trips.
  const attrib = index >= 0 ? base + index : base;
  return attrib < MAX_SEARCH_ATTRIB ? attrib : base;
}

function attribSpec(attrib) {
  if (ATTRIB_SPECS[attrib]) return ATTRIB_SPECS[attrib];
  if (isArbitraryHeaderAttrib(attrib)) return ATTRIB_SPECS[ATTRIB_MAP.otherHeader];
  return UNKNOWN_ATTRIB_SPEC;
}

function attribName(attrib) {
  if (ATTRIB_NAMES[attrib]) return ATTRIB_NAMES[attrib];
  if (isArbitraryHeaderAttrib(attrib)) return "otherHeader";
  if (CUSTOM_SEARCH_ATTRIB !== undefined && attrib === CUSTOM_SEARCH_ATTRIB) return "custom";
  return String(attrib);
}

function setSearchValue(value, attrib, raw) {
  const spec = attribSpec(attrib);
  // Union members can disappear across Thunderbird versions (label did in TB
  // 115). The read path degrades via its catch; here a clear error beats an
  // opaque XPCOM one.
  if (!(spec.member in value)) {
    throw new Error(`This Thunderbird's nsIMsgSearchValue has no "${spec.member}" member (needed for attribute "${spec.attrib}")`);
  }
  value[spec.member] = VALUE_CODECS[spec.codec].parse(raw, `Condition value for "${spec.attrib}"`, spec);
}

function getSearchValue(value, attrib) {
  const spec = attribSpec(attrib);
  try {
    return VALUE_CODECS[spec.codec].format(value[spec.member]);
  } catch {
    // Union member not set as expected -- fall back to the string form.
    try { return value.str || ""; } catch { return ""; }
  }
}

// Copies one nsIMsgSearchValue into another through the member its attribute
// owns. Reading .str from an AgeInDays value throws (tagged union), so a
// copy that only knew .str and .date left every other typed condition at its
// default: "age in days > 30" came back from updateFilter as "> 0".
function copySearchValue(from, to, attrib) {
  const { member } = attribSpec(attrib);
  to[member] = from[member];
}

// Schema text generated from the resolved vocabulary, so the documented sets
// are by construction the sets the tools accept on this Thunderbird.
const FILTER_ATTRIB_DESCRIPTION = FILTER_VOCABULARY_AVAILABLE
  ? `Attribute, one of: ${FILTER_ATTRIBUTES.map((a) => a.attrib).join(", ")}`
  : `Attribute -- ${FILTER_VOCABULARY_UNAVAILABLE_NOTE}`;

const FILTER_OP_DESCRIPTION = FILTER_VOCABULARY_AVAILABLE
  ? `Operator, one of: ${Object.keys(OP_MAP).join(", ")}`
  : `Operator -- ${FILTER_VOCABULARY_UNAVAILABLE_NOTE}`;

const FILTER_VALUE_DESCRIPTION = (() => {
  const byHint = new Map();
  for (const attribute of FILTER_ATTRIBUTES) {
    if (!byHint.has(attribute.hint)) byHint.set(attribute.hint, []);
    byHint.get(attribute.hint).push(attribute.attrib);
  }
  const groups = [...byHint].map(([hint, names]) => `${names.join("/")}: ${hint}`);
  return `Value to match against. ${groups.join("; ")}`;
})();

const FILTER_HEADER_DESCRIPTION = (() => {
  const names = FILTER_ATTRIBUTES.filter((a) => a.needsHeader).map((a) => a.attrib);
  if (names.length === 0) return "Not used by any available attribute";
  return `Header name to match on. Required when attrib is ${names.join(" or ")}, rejected otherwise`;
})();

// ── Filter actions ──
//
// Same story as the attributes: the old ACTION_MAP invented an ordering and
// numbered it 1..21. The real nsMsgFilterAction is neither contiguous (8 is a
// hole since Label was dropped in TB 115) nor in that order, so only
// moveToFolder(1) and addTag(17) were ever right -- markRead(5) actually meant
// KillThread, copyToFolder(2) meant ChangePriority, junkScore(15) meant
// FetchBodyFromPop3Server. Real values come from
// nsMsgFilterCore.idl. Resolved by name from the running Thunderbird, with no
// fallback ids for the same reason as the search attributes above.
//
// member/codec say where an action's value goes (nsIMsgRuleAction); actions
// with neither take no value at all. nsIMsgRuleAction's typed members throw
// unless the action's type owns them (SetPriority checks ChangePriority, and
// so on), which is why the table, not a guess, decides what is written.
const FILTER_ACTION_DEFS = [
  { action: "moveToFolder", idl: "MoveToFolder", member: "targetFolderUri", codec: "folder" },
  { action: "copyToFolder", idl: "CopyToFolder", member: "targetFolderUri", codec: "folder" },
  { action: "changePriority", idl: "ChangePriority", member: "priority", codec: "priority" },
  // nsMsgRuleAction::SetJunkScore rejects anything outside 0..100.
  { action: "junkScore", idl: "JunkScore", member: "junkScore", codec: "integer", min: 0, max: 100, hint: "an integer from 0 (not junk) to 100 (junk)" },
  { action: "addTag", idl: "AddTag", member: "strValue", codec: "text", hint: 'a tag key such as "$label1"' },
  { action: "reply", idl: "Reply", member: "strValue", codec: "text", hint: "a reply template message URI" },
  { action: "forward", idl: "Forward", member: "strValue", codec: "text", hint: "an email address" },
  { action: "delete", idl: "Delete" },
  { action: "markRead", idl: "MarkRead" },
  { action: "markUnread", idl: "MarkUnread" },
  { action: "markFlagged", idl: "MarkFlagged" },
  { action: "killThread", idl: "KillThread" },
  { action: "killSubthread", idl: "KillSubthread" },
  { action: "watchThread", idl: "WatchThread" },
  { action: "stopExecution", idl: "StopExecution" },
  { action: "deleteFromServer", idl: "DeleteFromPop3Server" },
  { action: "leaveOnServer", idl: "LeaveOnPop3Server" },
  { action: "fetchBody", idl: "FetchBodyFromPop3Server" },
  // Only in Thunderbird < 115; dropped automatically where it no longer exists.
  { action: "label", idl: "Label", member: "label", codec: "integer", min: 0, max: 5, hint: "a label index 0-5" },
];

const FILTER_ACTIONS = FILTER_ACTION_DEFS
  .map((def) => {
    const resolved = resolveXpcomConstant("nsMsgFilterAction", def.idl);
    if (resolved === undefined) return null; // not in this Thunderbird
    return { ...def, value: resolved, hint: def.hint || (def.codec ? VALUE_CODECS[def.codec].hint : undefined) };
  })
  .filter(Boolean);

const FILTER_ACTIONS_AVAILABLE = FILTER_ACTIONS.length > 0;

const ACTION_MAP = Object.fromEntries(FILTER_ACTIONS.map((a) => [a.action, a.value]));
const ACTION_SPECS = Object.fromEntries(FILTER_ACTIONS.map((a) => [a.value, a]));

const FILTER_ACTION_TYPE_DESCRIPTION = FILTER_ACTIONS_AVAILABLE
  ? `Action, one of: ${FILTER_ACTIONS.map((a) => a.action).join(", ")}`
  : "Action -- unavailable: this Thunderbird did not expose nsMsgFilterAction";

const FILTER_ACTION_VALUE_DESCRIPTION = (() => {
  const byHint = new Map();
  const valueless = [];
  for (const spec of FILTER_ACTIONS) {
    if (!spec.member) { valueless.push(spec.action); continue; }
    if (!byHint.has(spec.hint)) byHint.set(spec.hint, []);
    byHint.get(spec.hint).push(spec.action);
  }
  const groups = [...byHint].map(([hint, names]) => `${names.join("/")}: ${hint}`);
  if (valueless.length) groups.push(`${valueless.join("/")}: no value`);
  return `Action parameter, required for every action that takes one. ${groups.join("; ")}`;
})();

const ADDRESS_BOOK_CONDITION_ERROR = 'Address book not accessible: isInAB/isntInAB conditions require "Allow all address books" while account restrictions are active';

const CUSTOM_ONLY_NOTE = "needs a customId this API does not expose; listFilters reports existing ones and updateFilter keeps them";

function buildTerms(filter, conditions) {
  if (!FILTER_VOCABULARY_AVAILABLE) {
    throw new Error(`Cannot build filter conditions -- ${FILTER_VOCABULARY_UNAVAILABLE_NOTE}`);
  }
  for (const cond of conditions) {
    validateFilterText(cond.value, "Condition value");
    validateFilterText(cond.header, "Custom header name");
    // SECURITY: strict allow-list. The previous `?? parseInt(...)` fallback let
    // callers pass raw nsMsgSearchAttrib enum values that aren't in
    // ATTRIB_MAP, bypassing the intended named-action set.
    if (cond.attrib === "custom") {
      throw new Error(`Condition attrib "custom" cannot be created: a custom search term ${CUSTOM_ONLY_NOTE}`);
    }
    if (!Object.prototype.hasOwnProperty.call(ATTRIB_MAP, cond.attrib)) {
      throw new Error(`Unknown attribute: ${cond.attrib}`);
    }
    const spec = ATTRIB_SPECS[ATTRIB_MAP[cond.attrib]];
    if (!Object.prototype.hasOwnProperty.call(OP_MAP, cond.op)) {
      throw new Error(`Unknown operator: ${cond.op}`);
    }

    const term = filter.createTerm();
    term.attrib = spec.value;
    term.op = OP_MAP[cond.op];

    if (spec.needsHeader) {
      if (!cond.header) {
        throw new Error(`Condition with attrib "${spec.attrib}" requires a "header" name`);
      }
      term.attrib = arbitraryHeaderAttrib(cond.header);
      term.arbitraryHeader = cond.header;
    } else if (cond.header) {
      throw new Error(`Condition "header" is not valid for attrib "${spec.attrib}"`);
    }

    const value = term.value;
    value.attrib = term.attrib;
    setSearchValue(value, term.attrib, cond.value);
    term.value = value;

    term.booleanAnd = cond.booleanAnd !== false;
    filter.appendTerm(term);
  }
}

// checkTargetFolder(uri) resolves an accessible folder, or returns { error }.
function buildActions(filter, actions, { checkTargetFolder } = {}) {
  if (!FILTER_ACTIONS_AVAILABLE) {
    throw new Error("Cannot build filter actions -- this Thunderbird did not expose nsMsgFilterAction");
  }
  for (const act of actions) {
    validateFilterText(act.value, "Action value");
    // SECURITY: strict allow-list. The previous `?? parseInt(...)`
    // fallback accepted any numeric nsMsgFilterAction value, which
    // would auto-expose new (or legacy) action types we never
    // intended to surface -- including historic "run program" flavors.
    if (act.type === "custom") {
      throw new Error("Custom filter actions are unsupported");
    }
    if (!Object.prototype.hasOwnProperty.call(ACTION_MAP, act.type)) {
      throw new Error(`Unknown action type: ${act.type}`);
    }
    const spec = ACTION_SPECS[ACTION_MAP[act.type]];
    const raw = act.value;
    const hasValue = raw != null && String(raw).trim() !== "";
    if (!spec.member) {
      if (hasValue) throw new Error(`Action "${act.type}" does not take a value`);
    } else if (!hasValue) {
      // Thunderbird happily saves "Move to folder" with no folder, which then
      // does nothing when the filter runs.
      throw new Error(`Action "${act.type}" requires a value: ${spec.hint}`);
    }

    const action = filter.createAction();
    action.type = spec.value;
    if (spec.member) {
      if (!(spec.member in action)) {
        throw new Error(`This Thunderbird's nsIMsgRuleAction has no "${spec.member}" member`);
      }
      let parsed = VALUE_CODECS[spec.codec].parse(raw, `Action value for "${act.type}"`, spec);
      if (spec.codec === "folder" && checkTargetFolder) {
        const targetCheck = checkTargetFolder(parsed);
        const canonicalURI = targetCheck?.folder?.URI;
        if (targetCheck?.error || typeof canonicalURI !== "string" || !canonicalURI.trim()) {
          throw new Error(`Filter target folder not accessible: ${parsed}`);
        }
        if (isOutboxFolder(targetCheck.folder)) throw new Error(OUTBOX_DESTINATION_ERROR);
        if (isVirtualFolder(targetCheck.folder)) throw new Error(VIRTUAL_DESTINATION_ERROR);
        // Folder lookup accepts spellings the native action setter rejects.
        parsed = canonicalURI;
      }
      action[spec.member] = parsed;
    }
    filter.appendAction(action);
  }
}

// ── Reading filters back ──

function serializeSearchTerm(term) {
  // An ALL term has no attribute, operator or search value to serialize.
  if (term.matchAll) return { matchAll: true, booleanAnd: term.booleanAnd };
  const t = {
    attrib: attribName(term.attrib),
    op: OP_NAMES[term.op] || String(term.op),
    booleanAnd: term.booleanAnd,
  };
  try {
    t.value = getSearchValue(term.value, term.attrib);
  } catch { t.value = ""; }
  if (term.arbitraryHeader) t.header = term.arbitraryHeader;
  // Custom terms are identified by their customId, HdrProperty terms by the
  // database property they read; without these the term is not reproducible.
  try { if (term.customId) t.customId = term.customId; } catch { /* not readable on this build */ }
  try { if (term.hdrProperty) t.hdrProperty = term.hdrProperty; } catch { /* not readable on this build */ }
  return t;
}

function serializeRuleAction(action) {
  const spec = ACTION_SPECS[action.type];
  const isCustom = CUSTOM_ACTION !== undefined && action.type === CUSTOM_ACTION;
  const act = { type: spec ? spec.action : (isCustom ? "custom" : String(action.type)) };
  if (spec && spec.member) {
    try {
      act.value = VALUE_CODECS[spec.codec].format(action[spec.member]);
    } catch {
      // Member not applicable on this action -- report no value.
    }
  } else if (isCustom) {
    try { if (action.strValue) act.value = action.strValue; } catch { /* report no value */ }
  }
  try { if (action.customId) act.customId = action.customId; } catch { /* not readable on this build */ }
  return act;
}

// ── Copying filters ──
//
// nsIMsgFilter has no clearTerms/clearActions, so updateFilter replaces one
// half of a filter by rebuilding it and copying the other half. Both copies
// are exact: every property that nsMsgFilter writes to msgFilterRules.dat is
// carried over, values through the member their type owns. Errors propagate
// so the caller can abort instead of saving a filter with reset conditions
// (the previous copy swallowed them and left "age in days > 30" at "> 0").
// The typed copy follows #175 by @rdkr.

function copySearchTerms(fromFilter, toFilter) {
  let copied = 0;
  for (const term of fromFilter.searchTerms) {
    const newTerm = toFilter.createTerm();
    newTerm.attrib = term.attrib;
    newTerm.op = term.op;
    newTerm.booleanAnd = term.booleanAnd;
    newTerm.beginsGrouping = term.beginsGrouping;
    newTerm.endsGrouping = term.endsGrouping;
    newTerm.matchAll = term.matchAll;
    if (term.arbitraryHeader) newTerm.arbitraryHeader = term.arbitraryHeader;
    if (term.hdrProperty) newTerm.hdrProperty = term.hdrProperty;
    if (term.customId) newTerm.customId = term.customId;
    const value = newTerm.value;
    value.attrib = term.attrib;
    copySearchValue(term.value, value, term.attrib);
    newTerm.value = value;
    toFilter.appendTerm(newTerm);
    copied++;
  }
  return copied;
}

function copyActions(fromFilter, toFilter) {
  let copied = 0;
  for (let i = 0; i < fromFilter.actionCount; i++) {
    const action = fromFilter.getActionAt(i);
    const newAction = toFilter.createAction();
    newAction.type = action.type;
    // targetFolderUri, priority and junkScore throw unless the type owns
    // them, so only the member of this type is touched. strValue and
    // customId are untyped and are what a Custom action consists of.
    const spec = ACTION_SPECS[action.type];
    if (spec && spec.member && spec.member !== "strValue") {
      newAction[spec.member] = action[spec.member];
    }
    if (action.strValue) newAction.strValue = action.strValue;
    if (action.customId) newAction.customId = action.customId;
    toFilter.appendAction(newAction);
    copied++;
  }
  return copied;
}

// Inspect native types, including actions copied from existing rules.
function getFilterActionRestriction(filter, { allowSending = isFilterSendAllowed(), checkTargetFolder } = {}) {
  const forward = resolveXpcomConstant("nsMsgFilterAction", "Forward");
  const reply = resolveXpcomConstant("nsMsgFilterAction", "Reply");
  if (forward === undefined || reply === undefined || CUSTOM_ACTION === undefined) {
    throw new Error("Cannot validate filter actions: native action constants are unavailable");
  }
  let sending = false;
  let inaccessibleDestination = false;
  let outboxDestination = false;
  let virtualDestination = false;
  for (let i = 0; i < filter.actionCount; i++) {
    const action = filter.getActionAt(i);
    const type = action.type;
    if (type === CUSTOM_ACTION) return "custom";
    const spec = ACTION_SPECS[type];
    if (!spec) throw new Error(`Unsupported filter action type: ${type}`);
    if (type === forward || type === reply) sending = true;
    if (spec.codec === "folder" && checkTargetFolder) {
      try {
        const targetCheck = checkTargetFolder(action[spec.member]);
        if (!targetCheck?.folder || targetCheck.error) inaccessibleDestination = true;
        else if (isOutboxFolder(targetCheck.folder)) outboxDestination = true;
        else if (isVirtualFolder(targetCheck.folder)) virtualDestination = true;
      } catch {
        inaccessibleDestination = true;
      }
    }
  }
  if (inaccessibleDestination) return "inaccessible-destination";
  if (outboxDestination) return "outbox-destination";
  if (virtualDestination) return VIRTUAL_DESTINATION_REASON;
  return sending && !allowSending ? "sending" : null;
}

// isInAB/isntInAB conditions consult an address book whenever the rule runs,
// so they follow the same access policy as the contact tools.
function getFilterConditionRestriction(filter, { addressBooksRestricted = false } = {}) {
  if (!addressBooksRestricted) return null;
  const addressBookOps = [OP_MAP.isInAB, OP_MAP.isntInAB];
  try {
    for (const term of filter.searchTerms) {
      if (!term.matchAll && addressBookOps.includes(term.op)) return "inaccessible-address-book";
    }
  } catch {
    return "inaccessible-address-book"; // Unreadable conditions cannot be shown to be safe.
  }
  return null;
}

function validateFilterForWrite(filter, { onlyDisable = false, checkTargetFolder, addressBooksRestricted = false } = {}) {
  if (typeof filter.filterName !== "string" || !filter.filterName.length) {
    throw new Error("Filter name must be a non-empty string");
  }
  validateFilterText(filter.filterName, "Filter name");
  validateFilterText(filter.filterDesc, "Filter description");
  for (const term of filter.searchTerms) {
    validateFilterText(term.value[attribSpec(term.attrib).member], "Condition value");
    validateFilterText(term.arbitraryHeader, "Custom header name");
    validateFilterText(term.hdrProperty, "Condition header property");
    validateFilterText(term.customId, "Custom condition identifier");
  }
  for (let i = 0; i < filter.actionCount; i++) {
    const action = filter.getActionAt(i);
    const spec = ACTION_SPECS[action.type];
    if (spec?.member) validateFilterText(action[spec.member], "Action value");
    validateFilterText(action.strValue, "Action string value");
    validateFilterText(action.customId, "Custom action identifier");
  }
  const restriction = getFilterActionRestriction(filter, {
    checkTargetFolder: onlyDisable ? undefined : checkTargetFolder,
  });
  if (restriction === "custom") throw new Error("Custom filter actions are unsupported");
  if (restriction === "inaccessible-destination") {
    throw new Error("Filter target folder not accessible: a Move/Copy destination is missing or restricted");
  }
  if (restriction === "outbox-destination") throw new Error(OUTBOX_DESTINATION_ERROR);
  if (restriction === VIRTUAL_DESTINATION_REASON) throw new Error(VIRTUAL_DESTINATION_ERROR);
  if (restriction === "sending" && !onlyDisable) {
    throw new Error(`Forward/Reply filter actions are disabled. Enable ${FILTER_SEND_OPTION} to allow them.`);
  }
  if (!onlyDisable && getFilterConditionRestriction(filter, { addressBooksRestricted })) {
    throw new Error(ADDRESS_BOOK_CONDITION_ERROR);
  }
}
// END FILTER SEARCH TERM HELPERS
// BEGIN PRIVACY PREFERENCE HELPERS
function readAccessListPref(prefName) {
  try {
    const prefType = Services.prefs.getPrefType(prefName);
    if (prefType === Ci.nsIPrefBranch.PREF_INVALID) return { values: [], corrupt: false };
    if (prefType !== Ci.nsIPrefBranch.PREF_STRING) return { values: [], corrupt: true };
    const raw = Services.prefs.getStringPref(prefName);
    const values = raw ? JSON.parse(raw) : [];
    if (!Array.isArray(values) || !values.every(value => typeof value === "string")) {
      return { values: [], corrupt: true };
    }
    return { values, corrupt: false };
  } catch {
    return { values: [], corrupt: true };
  }
}

function isPrivacyOptInEnabled(prefName) {
  try { return Services.prefs.getBoolPref(prefName, false) === true; } catch { return false; }
}

function readAttendeeFreeEventsOptIn() {
  const prefName = PREF_ALLOW_SKIP_REVIEW_ATTENDEE_FREE_EVENTS;
  try {
    const type = Services.prefs.getPrefType(prefName);
    if (type === Ci.nsIPrefBranch.PREF_INVALID || type === Ci.nsIPrefBranch.PREF_BOOL) {
      const enabled = Services.prefs.getBoolPref(prefName, false);
      if (typeof enabled === "boolean") return { allowSkipReviewAttendeeFreeEvents: enabled };
    }
  } catch {
    // Keep review required when the preference cannot be read.
  }
  return {
    allowSkipReviewAttendeeFreeEvents: false,
    error: "The attendee-free event review preference is invalid or unreadable.",
  };
}
// BEGIN CONTACT WRITE GATE
// Contact writes are persistent, reach every writable address book and have no
// review step, so a prompt-injected client could repoint a trusted contact at an
// attacker address. They are refused unless the user opts in on the Options page.
const CONTACT_WRITE_OPTION = '"Allow contact writes" in GZX Mail Options';
const CONTACT_WRITE_TOOLS = new Set(["createContact", "updateContact", "deleteContact"]);

function isContactWriteAllowed() {
  return isPrivacyOptInEnabled(PREF_ALLOW_CONTACT_WRITES);
}

function getContactWriteBlockedResult(toolName) {
  if (!CONTACT_WRITE_TOOLS.has(toolName) || isContactWriteAllowed()) return null;
  return { error: `Contact writes are disabled. Enable ${CONTACT_WRITE_OPTION} to allow ${toolName}.` };
}
// END CONTACT WRITE GATE
// END PRIVACY PREFERENCE HELPERS

// BEGIN MCP TEXT SANITIZATION
function stripInvisibleCharacters(text) {
  return text.replace(/[\u200B\u2060\uFEFF\u202A-\u202E\u2066-\u2069\u{E0000}-\u{E007F}]/gu, "");
}

function sanitizeToolResultText(value, key = "") {
  if (typeof value === "string") {
    // Preserve identifiers, paths, URLs and encoded payloads for round trips.
    return !key || /^(body|bodyNote|preview|subject|author|recipients|ccList|name|displayName|firstName|lastName|accountName|calendarName|folderName|folder|title|description|note|organization|addressBook|location|categories|message|error)$/.test(key)
      ? stripInvisibleCharacters(value) : value;
  }
  if (Array.isArray(value)) return value.map(item => sanitizeToolResultText(item, key));
  if (!value || typeof value !== "object") return value;
  if (Array.isArray(value.columns) && Array.isArray(value.rows)) {
    value.rows = value.rows.map(row => row.map((cell, index) => sanitizeToolResultText(cell, value.columns[index])));
  }
  // Keep non-enumerable metadata (including extra MCP content blocks) intact.
  for (const [field, item] of Object.entries(value)) {
    if (typeof item === "string" && (field === "rawSource" || (field === "body" && value.bodyIsHtml))) continue;
    value[field] = sanitizeToolResultText(item, field);
  }
  return value;
}
// END MCP TEXT SANITIZATION

// BEGIN MESSAGE ID LOOKUP HELPERS
const INVALID_MESSAGE_ID_TEXT = /[\s\u0000-\u001f\u007f-\u009f]/;
const MESSAGE_ID_LINK_PREFIX = /^mid:/i;

// RFC 2392 uses percent escapes in mid: URLs. Decode at most once, only
// when the separator itself was encoded; literal %HH in a stored ID stays.
function normalizeRfcMessageId(value) {
  const invalid = { error: "Expected an RFC Message-ID (local@domain)" };
  if (typeof value !== "string" || INVALID_MESSAGE_ID_TEXT.test(value)) return invalid;
  let id = value;
  if (!id.includes("@") && /%40/i.test(id)) {
    try { id = decodeURIComponent(id); } catch { return invalid; }
  }
  if (id.includes("://")) return invalid;
  id = id.replace(MESSAGE_ID_LINK_PREFIX, "");
  if (id.startsWith("<") && id.endsWith(">")) id = id.slice(1, -1);
  if (INVALID_MESSAGE_ID_TEXT.test(id) || id.startsWith("//") ||
      /^(?:mailto|mid):/i.test(id) || !/^[^<>@]+@[^<>@]+$/.test(id)) return invalid;
  return { messageId: id };
}

function normalizeHeaderMessageId(value) {
  // Known-folder operations address stored IDs, which may contain a
  // literal percent escape or mid: prefix.
  const id = typeof value === "string" ? value.trim() : "";
  return id.replace(/^</, "").replace(/>$/, "");
}

function lookupHeaderInDatabase(db, id) {
  const hdr = db.getMsgHdrForMessageID(id);
  return hdr && hdr.messageId === id && !(hdr.flags & Ci.nsMsgMessageFlags.Expunged) ? hdr : null;
}
// END MESSAGE ID LOOKUP HELPERS

var mcpServer = class extends ExtensionCommon.ExtensionAPI {
  getAPI(context) {
    // BEGIN SERVER INSTANCE STATE
    const serverLifecycle = this._serverLifecycle ??= { shutdown: false };
    const SERVER_START_CANCELLED = "Server startup cancelled";
    // END SERVER INSTANCE STATE
    const extensionRoot = context.extension.rootURI;
    const resourceName = "gzx-mail-mcp";

    // Register before loading shared code: ESR 153+ rejects direct jar:/file:
    // subscripts. resource: is trusted on every supported Thunderbird version.
    resProto.setSubstitutionWithFlags(
      resourceName,
      extensionRoot,
      resProto.ALLOW_CONTENT_ACCESS
    );

    // BEGIN TOOL ACCESS IMPORT
    const toolAccessScope = {};
    Services.scriptloader.loadSubScript("resource://gzx-mail-mcp/tool-access.js", toolAccessScope);
    const toolAccess = toolAccessScope.ToolAccess;
    // END TOOL ACCESS IMPORT

    // BEGIN UNINSTALL LISTENER REGISTRATION
    if (!this._uninstallListener) {
      try {
        let AddonManager;
        try {
          ({ AddonManager } = ChromeUtils.importESModule("resource://gre/modules/AddonManager.sys.mjs"));
        } catch {
          ({ AddonManager } = ChromeUtils.import("resource://gre/modules/AddonManager.jsm"));
        }
        const addonId = context.extension.id;
        const listener = {
          onUninstalling(addon) {
            if (addon.id !== addonId) return;
            try { Services.prefs.clearUserPref(PREF_STABLE_AUTH_TOKEN); } catch { /* best effort */ }
          },
        };
        AddonManager.addAddonListener(listener);
        this._uninstallListener = listener;
        this._addonManager = AddonManager;
      } catch (e) {
        console.warn("gzx-mail-mcp: could not register token uninstall cleanup:", e);
      }
    }
    // END UNINSTALL LISTENER REGISTRATION

    function normalizeGetMessagesLimit(value) {
      const limit = Number(value);
      if (!Number.isInteger(limit)) return DEFAULT_GET_MESSAGES_LIMIT;
      if (limit < 1) return 1;
      if (limit > MAX_GET_MESSAGES_LIMIT) return MAX_GET_MESSAGES_LIMIT;
      return limit;
    }

    function getConfiguredGetMessagesLimit() {
      try {
        return normalizeGetMessagesLimit(
          Services.prefs.getIntPref(PREF_GET_MESSAGES_LIMIT, DEFAULT_GET_MESSAGES_LIMIT)
        );
      } catch {
        return DEFAULT_GET_MESSAGES_LIMIT;
      }
    }

    // BEGIN TOOL SCHEMA BUILDER
    // BEGIN ATTACHMENT SEARCH LIMITS
    const DEFAULT_ATTACHMENT_SCAN_CAP = 5000;
    const MAX_ATTACHMENT_SCAN_CAP = 50000;
    const ATTACHMENT_CANDIDATE_MULTIPLIER = 4;
    // Search bounds structure/decoding work before S24's synchronous classifier.
    // Explicit message reads retain their separate 50 MiB ceiling.
    const ATTACHMENT_SEARCH_MAX_RAW_BYTES = 16 * 1024 * 1024;
    const ATTACHMENT_SEARCH_MAX_PARTS = 256;
    const ATTACHMENT_SEARCH_MAX_DEPTH = 10;
    const ATTACHMENT_SEARCH_MAX_HEADER_BYTES = 64 * 1024;
    const ATTACHMENT_SEARCH_MAX_TOTAL_HEADER_BYTES = 256 * 1024;
    const ATTACHMENT_SEARCH_MAX_LINES = 300000;
    const ATTACHMENT_SEARCH_MAX_WORK_BYTES = 32 * 1024 * 1024;
    // END ATTACHMENT SEARCH LIMITS
    const MAX_REMINDERS = 10;
    // Four weeks; also catches seconds/milliseconds supplied as minutes.
    const MAX_REMINDER_MINUTES = 40320;
    // Searched for schema projection helpers: none preserves arbitrary nested
    // validation keywords. Strip descriptions while preserving every other keyword.
    function stripSchemaDescriptions(schema) {
      if (!schema || typeof schema !== "object") return schema;
      if (Array.isArray(schema)) return schema.map(stripSchemaDescriptions);
      const copy = { ...schema };
      delete copy.description;
      // Traverse schemas, not data in defaults/enums or names in property maps.
      for (const key of ["properties", "patternProperties", "$defs", "definitions", "dependentSchemas", "dependencies"]) {
        if (copy[key]) copy[key] = Object.fromEntries(Object.entries(copy[key])
          .map(([name, child]) => [name, stripSchemaDescriptions(child)]));
      }
      for (const key of ["items", "additionalItems", "prefixItems", "contains", "additionalProperties",
        "unevaluatedProperties", "unevaluatedItems", "propertyNames", "contentSchema", "allOf", "anyOf", "oneOf", "not", "if", "then", "else"]) {
        if (copy[key]) copy[key] = stripSchemaDescriptions(copy[key]);
      }
      return copy;
    }

// @include mcp_server/parts/tools.inc
    // END TOOL SCHEMA BUILDER

    const tools = buildTools();

    // Validate tool metadata: every tool must have valid group and crud fields.
    // This prevents tools from being silently hidden in the settings UI.
    const toolErrors = [];
    for (const tool of tools) {
      if (!tool.group || !VALID_GROUPS.includes(tool.group)) {
        toolErrors.push(`Tool "${tool.name}" has invalid or missing group: "${tool.group}" (valid: ${VALID_GROUPS.join(", ")})`);
      }
      if (!tool.crud || !VALID_CRUD.includes(tool.crud)) {
        toolErrors.push(`Tool "${tool.name}" has invalid or missing crud: "${tool.crud}" (valid: ${VALID_CRUD.join(", ")})`);
      }
    }
    if (toolErrors.length > 0) {
      console.error("gzx-mail-mcp: Tool metadata validation failed:\n  " + toolErrors.join("\n  "));
    }

    // Derive ALL_TOOL_NAMES from the tools array (single source of truth)
    const ALL_TOOL_NAMES = tools.map(t => t.name);

    // BEGIN TOOL ACCESS STATE
    const TOOL_ACCESS_ERROR = "Tool access preferences are corrupt, unreadable, or could not be saved. All non-infrastructure tools are blocked. Change tool selections explicitly to repair them.";
    const TOOL_ACCESS_POLICY = "Tool Access is managed by policy.";
    const TOOL_ACCESS_TRACKING_ERROR = "Tool Access history could not be saved. New tools stay disabled until the settings can be saved.";
    // Searched tracking readers/writers and boolean preference helpers. Reuse
    // parseState; the opt-in reader's false-on-error behavior is unsafe here.
    function readToolAccessState() {
      const type = Services.prefs.getPrefType(PREF_TOOL_ACCESS_STATE);
      if (type === Ci.nsIPrefBranch.PREF_INVALID) return null;
      if (type !== Ci.nsIPrefBranch.PREF_STRING) throw new Error("Invalid tracking preference type");
      return toolAccess.parseState(Services.prefs.getStringPref(PREF_TOOL_ACCESS_STATE));
    }

    function writeToolAccessState(state) {
      let saved = false;
      if (state.customized) globalThis.__tbMcpToolAccessCustomized = true;
      try {
        try {
          if (Services.prefs.prefIsLocked?.(PREF_TOOL_ACCESS_STATE)) return false;
          Services.prefs.setStringPref(PREF_TOOL_ACCESS_STATE, JSON.stringify(state));
        } catch { return false; }
        saved = JSON.stringify(readToolAccessState()) === JSON.stringify(state);
        return saved;
      } finally {
        if (!saved && state.customized) {
          // A policy may lock tracking false and later empty the deny-list.
          // Keep a permanent observation journal for that restart/unlock case;
          // it never contains or advances the considered-tool inventory.
          try {
            Services.prefs.setBoolPref(PREF_TOOL_ACCESS_CUSTOMIZED, true);
            const remembered = Services.prefs.getBoolPref(PREF_TOOL_ACCESS_CUSTOMIZED);
            globalThis.__tbMcpToolAccessCustomized = remembered || globalThis.__tbMcpToolAccessCustomized;
          } catch { /* Runtime evidence and the pending-tool guard remain active. */ }
        }
      }
    }

    function pendingToolAccessState(disabled, state) {
      const baseline = toolAccess.considerTools([], state, []).state;
      const pending = toolAccess.considerTools(disabled, { ...baseline, customized: true }, ALL_TOOL_NAMES);
      return { disabled: pending.disabled, state, error: "", note: TOOL_ACCESS_TRACKING_ERROR };
    }
    // Searched readAccessListPref/setToolAccess and migration/revision helpers.
    // Reuse the deny-list parser; there was no tracking record or stale-save guard.
    function ensureToolAccessState() {
      const { values: disabled, corrupt } = readAccessListPref(PREF_DISABLED_TOOLS);
      let state = null;
      let locked = false;
      try {
        locked = Services.prefs.prefIsLocked?.(PREF_DISABLED_TOOLS) || false;
        state = readToolAccessState();
        if (corrupt || disabled.includes("__all__")) throw new Error(TOOL_ACCESS_ERROR);
        let remembered = false;
        try {
          // Only true is ever written. Any present value is evidence, including
          // a locked false default hiding a user write or a malformed journal.
          remembered = Services.prefs.getPrefType(PREF_TOOL_ACCESS_CUSTOMIZED) !== Ci.nsIPrefBranch.PREF_INVALID;
        } catch { remembered = true; } // Uncertain history must not mean untouched.
        if (disabled.length || state?.customized || remembered) globalThis.__tbMcpToolAccessCustomized = true;
        if (globalThis.__tbMcpToolAccessCustomized && !state?.customized) {
          const observed = { ...toolAccess.considerTools([], state, []).state, customized: true };
          // Persist the observation before any denial can change. This write
          // deliberately retains the old considered release and tool names.
          if (!writeToolAccessState(observed)) return pendingToolAccessState(disabled, state);
          state = observed;
        }
        const next = toolAccess.considerTools(disabled, state, ALL_TOOL_NAMES);
        // No await between reading and committing. An interrupted migration may
        // repeat additions, but must never mark an unwritten denial considered.
        if (JSON.stringify(next.disabled) !== JSON.stringify(disabled)) {
          const additions = next.disabled.filter(name => !disabled.includes(name));
          let effective = disabled;
          if (!locked) {
            Services.prefs.setStringPref(PREF_DISABLED_TOOLS, JSON.stringify(next.disabled));
            // Gecko can accept a user write while a locked default still wins.
            // Verify effective reads even when prefIsLocked is unavailable/false.
            const readBack = readAccessListPref(PREF_DISABLED_TOOLS);
            if (readBack.corrupt || readBack.values.includes("__all__")) throw new Error(TOOL_ACCESS_ERROR);
            effective = readBack.values;
          }
          if (!next.disabled.every(name => effective.includes(name))) {
            return {
              disabled: [...new Set([...effective, ...additions])], state, error: "",
              note: `${TOOL_ACCESS_POLICY} New tools stay disabled until the settings can be saved.`,
            };
          }
          next.disabled = effective;
        }
        if (JSON.stringify(next.state) !== JSON.stringify(state)) {
          if (!writeToolAccessState(next.state)) return pendingToolAccessState(next.disabled, state);
        }
        return { ...next, error: "", note: locked ? TOOL_ACCESS_POLICY : "" };
      } catch {
        return { disabled, state, error: TOOL_ACCESS_ERROR, note: locked ? TOOL_ACCESS_POLICY : "" };
      }
    }

    function getToolAccessRevision(access) {
      const preferences = [PREF_DISABLED_TOOLS, PREF_TOOL_ACCESS_STATE, PREF_TOOL_ACCESS_CUSTOMIZED, PREF_GET_MESSAGES_LIMIT].map(name => {
        try {
          const type = Services.prefs.getPrefType(name);
          let value = null;
          if (type === Ci.nsIPrefBranch.PREF_STRING) value = Services.prefs.getStringPref(name);
          else if (type === Ci.nsIPrefBranch.PREF_BOOL) value = Services.prefs.getBoolPref(name);
          else if (type === Ci.nsIPrefBranch.PREF_INT) value = Services.prefs.getIntPref(name);
          return [type, value];
        } catch {
          return ["unreadable"];
        }
      });
      const snapshot = JSON.stringify([
        preferences, access.error, access.note, ALL_TOOL_NAMES,
      ]);
      // Shared by getAPI contexts; a new token after reload cannot accept a page
      // from an older catalog. UUIDs are opaque revisions, not auth credentials.
      if (globalThis.__tbMcpToolAccessRevision?.snapshot !== snapshot) {
        globalThis.__tbMcpToolAccessRevision = { snapshot, token: Services.uuid.generateUUID().toString() };
      }
      return globalThis.__tbMcpToolAccessRevision.token;
    }

    function writeDisabledTools(disabled) {
      if (disabled.length) Services.prefs.setStringPref(PREF_DISABLED_TOOLS, JSON.stringify(disabled));
      else Services.prefs.clearUserPref(PREF_DISABLED_TOOLS);
      // Explicit repairs must also prove their staging denials (including
      // __all__) are effective before replacing corrupt tracking information.
      const effective = readAccessListPref(PREF_DISABLED_TOOLS);
      if (effective.corrupt || !disabled.every(name => effective.values.includes(name))) {
        throw new Error("Disabled tools preference did not accept the requested denials");
      }
    }

    // Options can load before start(), or after a failed start(). Initialize in
    // getAPI's scope before returning either API, hence before any listener binds.
    ensureToolAccessState();
    // END TOOL ACCESS STATE

    // Group display order for settings UI
    const GROUP_ORDER = { system: 0, messages: 1, folders: 2, contacts: 3, calendar: 4, filters: 5 };
    // Group display labels
    const GROUP_LABELS = { system: "System", messages: "Messages", folders: "Folders", contacts: "Contacts", calendar: "Calendar", filters: "Filters" };

    /**
     * Generate a cryptographically random auth token (hex string).
     * Used to authenticate bridge requests to the HTTP server.
     */
    function generateAuthToken() {
      const bytes = new Uint8Array(32);
      // crypto.getRandomValues is not available in Thunderbird experiment API scope;
      // use the XPCOM random generator instead.
      const rng = Cc["@mozilla.org/security/random-generator;1"]
        .createInstance(Ci.nsIRandomGenerator);
      const randomBytes = rng.generateRandomBytes(32);
      for (let i = 0; i < 32; i++) bytes[i] = randomBytes[i];
      return Array.from(bytes, b => b.toString(16).padStart(2, "0")).join("");
    }

    function getStableAuthTokenPref() {
      try {
        const pref = Services.prefs.getStringPref(PREF_STABLE_AUTH_TOKEN, "");
        const token = pref.trim();
        if (!token) {
          if (pref) {
            console.warn("gzx-mail-mcp: stableAuthToken preference is malformed; expected 64 lowercase hex characters, ignoring stored value");
          }
          return "";
        }
        if (!AUTH_TOKEN_PATTERN.test(token)) {
          console.warn("gzx-mail-mcp: stableAuthToken preference is malformed; expected 64 lowercase hex characters, ignoring stored value");
          return "";
        }
        return token;
      } catch {
        return "";
      }
    }

    // BEGIN CONNECTION INFO READER
    function readConnectionInfo() {
      const tmpDir = Services.dirsvc.get("ProfD", Ci.nsIFile);
      tmpDir.append("gzx-mail-mcp");
      const connFile = tmpDir.clone();
      connFile.append("connection.json");
      if (!connFile.exists()) {
        return { path: connFile.path, data: null };
      }
      const fis = Cc["@mozilla.org/network/file-input-stream;1"]
        .createInstance(Ci.nsIFileInputStream);
      fis.init(connFile, 0x01, 0, 0);
      const sis = Cc["@mozilla.org/scriptableinputstream;1"]
        .createInstance(Ci.nsIScriptableInputStream);
      sis.init(fis);
      const raw = sis.read(sis.available());
      sis.close();
      const text = new TextDecoder("utf-8").decode(Uint8Array.from(raw, c => c.charCodeAt(0)));
      return { path: connFile.path, data: JSON.parse(text) };
    }
    // END CONNECTION INFO READER

    /**
     * Remove the connection info file during startup or shutdown cleanup.
     */
    function removeConnectionInfo() {
      try {
        const tmpDir = Services.dirsvc.get("ProfD", Ci.nsIFile);
        tmpDir.append("gzx-mail-mcp");
        const connFile = tmpDir.clone();
        connFile.append("connection.json");
        if (connFile.exists()) {
          connFile.remove(false);
        }
      } catch {
        // Best-effort cleanup
      }
    }

    // BEGIN LISTENER RESTART
    async function restartListener(applyPref, logMessage) {
      // Serialize settings changes through the entire restart, including
      // failure cleanup, so another setter cannot bypass a pending stop.
      const previousRestart = globalThis.__tbMcpRestartPromise;
      const restartPromise = (async () => {
        try { await previousRestart; } catch { /* previous restart failed */ }
        if (serverLifecycle.shutdown) return { success: false, error: SERVER_START_CANCELLED };
        // A failed start may still be stopping its listener. Follow any
        // newer attempt another caller installs while we are waiting.
        let startPromise;
        do {
          startPromise = globalThis.__tbMcpStartPromise;
          if (startPromise) {
            try { await startPromise; } catch { /* startup failed */ }
          }
          if (serverLifecycle.shutdown) return { success: false, error: SERVER_START_CANCELLED };
        } while (globalThis.__tbMcpStartPromise &&
                 globalThis.__tbMcpStartPromise !== startPromise);
        if (applyPref() === false) return { success: true };
        console.log(logMessage);

        // Remove stale info before yielding so this stop cannot remove a
        // newer attempt's connection file.
        removeConnectionInfo();
        if (globalThis.__tbMcpServer) {
          const stopServer = globalThis.__tbMcpServer;
          globalThis.__tbMcpServer = null;
          globalThis.__tbMcpAppliedStableToken = null;
          stopConnectionInfoRefreshTimer();
          // Wait for the socket close callback before rebinding the port.
          try {
            await new Promise((resolve) => {
              try { stopServer.stop(resolve); } catch { resolve(); }
            });
          } catch { /* ignore */ }
        }
        if (serverLifecycle.shutdown) return { success: false, error: SERVER_START_CANCELLED };
        // Only release the startup attempt this operation waited for.
        if (globalThis.__tbMcpStartPromise === startPromise) {
          globalThis.__tbMcpStartPromise = null;
        }

        console.log(`[MCP] Restarting server...`);
        return await this.start();
      })();
      globalThis.__tbMcpRestartPromise = restartPromise;
      try {
        return await restartPromise;
      } finally {
        if (globalThis.__tbMcpRestartPromise === restartPromise) {
          globalThis.__tbMcpRestartPromise = null;
        }
      }
    }
    // END LISTENER RESTART

    return {
      mcpServer: {
        // BEGIN SERVER LIFECYCLE
        start: async function() {
          if (serverLifecycle.shutdown) return { success: false, error: SERVER_START_CANCELLED };
          // Guard against double-start on extension reload (port conflict)
          if (globalThis.__tbMcpStartPromise) {
            return await globalThis.__tbMcpStartPromise;
          }
          const startup = { cancelled: false, cancelProbe: null };
          globalThis.__tbMcpStartup = startup;
          const startPromise = (async () => {
          let startedServer = null;
          try {
            // Stop any previously running server (e.g. extension reload)
            if (globalThis.__tbMcpServer) {
              try { globalThis.__tbMcpServer.stop(() => {}); } catch { /* ignore */ }
              globalThis.__tbMcpServer = null;
              globalThis.__tbMcpAppliedStableToken = null;
              stopConnectionInfoRefreshTimer();
            }
            const { HttpServer } = ChromeUtils.importESModule(
              "resource://gzx-mail-mcp/httpd.sys.mjs?" + Date.now()
            );
            const { NetUtil } = ChromeUtils.importESModule(
              "resource://gre/modules/NetUtil.sys.mjs"
            );
            const { MailServices } = ChromeUtils.importESModule(
              "resource:///modules/MailServices.sys.mjs"
            );
            // BEGIN CONTACT MODULE IMPORTS
            let VCardPropertyEntry;
            try {
              ({ VCardPropertyEntry } = ChromeUtils.importESModule(
                "resource:///modules/VCardUtils.sys.mjs"
              ));
            } catch {
              ({ VCardPropertyEntry } = ChromeUtils.import(
                "resource:///modules/VCardUtils.jsm"
              ));
            }
            let AddrBookCard;
            try {
              ({ AddrBookCard } = ChromeUtils.importESModule(
                "resource:///modules/AddrBookCard.sys.mjs"
              ));
            } catch {
              ({ AddrBookCard } = ChromeUtils.import(
                "resource:///modules/AddrBookCard.jsm"
              ));
            }
            // END CONTACT MODULE IMPORTS

            let cal = null;
            let CalEvent = null;
            let CalTodo = null;
            let CalAttendee = null;
            let CalAlarm = null;
            try {
              const calModule = ChromeUtils.importESModule(
                "resource:///modules/calendar/calUtils.sys.mjs"
              );
              cal = calModule.cal;
              const { CalEvent: CE } = ChromeUtils.importESModule(
                "resource:///modules/CalEvent.sys.mjs"
              );
              CalEvent = CE;
              const { CalTodo: CT } = ChromeUtils.importESModule(
                "resource:///modules/CalTodo.sys.mjs"
              );
              CalTodo = CT;
              const { CalAttendee: CA } = ChromeUtils.importESModule(
                "resource:///modules/CalAttendee.sys.mjs"
              );
              CalAttendee = CA;
              try {
                const { CalAlarm: CAl } = ChromeUtils.importESModule(
                  "resource:///modules/CalAlarm.sys.mjs"
                );
                CalAlarm = CAl;
              } catch {
                // Creating new reminders in createEvent/updateEvent is unavailable.
              }
            } catch {
              // Calendar not available
            }

            let GlodaMsgSearcher = null;
            try {
              const glodaModule = ChromeUtils.importESModule(
                "resource:///modules/gloda/GlodaMsgSearcher.sys.mjs"
              );
              GlodaMsgSearcher = glodaModule.GlodaMsgSearcher;
            } catch {
              // Gloda not available
            }

            /**
             * CRITICAL: Must specify { charset: "UTF-8" } or emojis/special chars
             * will be corrupted. NetUtil defaults to Latin-1.
             */
            function readRequestBody(request) {
              const stream = request.bodyInputStream;
              return NetUtil.readInputStreamToString(stream, stream.available(), { charset: "UTF-8" });
            }

            // BEGIN SEARCH RESULT HELPERS
            const LIST_ROW_ADDRESS_LIMIT = 3;

            /**
             * Shortens an address list for a search/list result row to its
             * first LIST_ROW_ADDRESS_LIMIT addresses plus "(+N more)". Rows
             * serve to decide which message to read; one newsletter search
             * answer weighed 44 KB because each row carried 60-80 recipients.
             * getMessage keeps the full lists; fullRecipients keeps them here.
             * Parse the original encoded header: decoding a display name can
             * introduce commas that must not become address separators. Short
             * lists and failures preserve the existing display value verbatim.
             */
            function capAddressList(encodedValue, value, fullRecipients) {
              if (fullRecipients === true || typeof value !== "string" || !value) return value;
              try {
                if (typeof encodedValue !== "string" || !encodedValue) return value;
                const addresses = MailServices.headerParser.parseEncodedHeaderW(encodedValue);
                if (!Array.isArray(addresses)) return value;
                // Empty groups, standalone comments and display names can
                // produce entries without an address. They do not occupy slots
                // in the summary, but short lists keep their original display.
                const mailboxes = addresses.filter(address => typeof address.email === "string" && address.email.trim());
                if (mailboxes.length <= LIST_ROW_ADDRESS_LIMIT) return value;
                const shown = MailServices.headerParser.makeMimeHeader(mailboxes.slice(0, LIST_ROW_ADDRESS_LIMIT));
                return typeof shown === "string" && shown
                  ? `${shown} (+${mailboxes.length - LIST_ROW_ADDRESS_LIMIT} more)` : value;
              } catch {
                // A display summary must never hide a message, including when
                // the emitter cannot render an unusually long address token.
                return value;
              }
            }

            /**
             * Apply offset-based pagination to a sorted results array.
             * Removes the internal _dateTs property from each result.
             *
             * Backward-compatible: when offset is undefined/null (not provided),
             * returns a plain array. When offset is explicitly provided (even 0),
             * returns structured { messages, totalMatches, offset, limit, hasMore }.
             * Completeness information can be added only to object responses.
             */
            function paginate(results, offset, effectiveLimit) {
              const offsetProvided = offset !== undefined && offset !== null;
              const effectiveOffset = (offset > 0) ? Math.floor(offset) : 0;
              const page = results.slice(effectiveOffset, effectiveOffset + effectiveLimit).map(r => {
                delete r._dateTs;
                return r;
              });
              if (!offsetProvided) {
                return page;
              }
              return {
                messages: page,
                totalMatches: results.length,
                offset: effectiveOffset,
                limit: effectiveLimit,
                hasMore: effectiveOffset + effectiveLimit < results.length
              };
            }

            function normalizeMessageIdForDedup(value) {
              // Compare RFC Message-IDs without surrounding angle brackets / whitespace.
              // Case is preserved on purpose: the local part of a Message-ID is
              // case-sensitive per RFC 5322, so lowercasing could collapse two
              // genuinely-distinct messages and hide one. Showing a duplicate is the
              // safe failure direction; hiding a message is not.
              if (value === undefined || value === null) return "";
              let normalized = String(value).trim();
              if (!normalized) return "";
              if (normalized.startsWith("<") && normalized.endsWith(">")) {
                normalized = normalized.slice(1, -1).trim();
              }
              return normalized;
            }

            function dedupeSearchMessageResults(results) {
              const seen = new Map();
              const deduped = [];

              function addDupLocation(survivor, folderPath) {
                if (!folderPath || folderPath === survivor.folderPath) return;
                if (!Array.isArray(survivor.dupLocations)) survivor.dupLocations = [];
                if (!survivor.dupLocations.includes(folderPath)) {
                  survivor.dupLocations.push(folderPath);
                }
              }

              function mergeDupLocations(survivor, row) {
                addDupLocation(survivor, row.folderPath);
                if (Array.isArray(row.dupLocations)) {
                  for (const folderPath of row.dupLocations) {
                    addDupLocation(survivor, folderPath);
                  }
                }
              }

              for (const row of results) {
                const normalizedId = normalizeMessageIdForDedup(row?.id);
                if (!normalizedId) {
                  deduped.push(row);
                  continue;
                }

                const survivor = seen.get(normalizedId);
                if (survivor) {
                  mergeDupLocations(survivor, row);
                  continue;
                }

                if (Array.isArray(row.dupLocations)) {
                  const existingDupLocations = row.dupLocations;
                  delete row.dupLocations;
                  for (const folderPath of existingDupLocations) {
                    addDupLocation(row, folderPath);
                  }
                }
                seen.set(normalizedId, row);
                deduped.push(row);
              }

              return deduped;
            }

            function searchTimeExpired(scan) {
              if (Date.now() < scan.deadline) return false;
              scan.truncated = true;
              scan.timedOut = true;
              return true;
            }

            function getSearchHeader(db, key) {
              // Older supported Thunderbird versions expose these with capitals.
              const containsKey = db.containsKey || db.ContainsKey;
              if (!containsKey.call(db, key)) return null;
              const getHeader = db.getMsgHdrForKey || db.GetMsgHdrForKey;
              return getHeader.call(db, key);
            }

            function getLiveMessageHeader(db, key, id) {
              const header = db && getSearchHeader(db, key);
              return header && header.messageId === id && !(header.flags & Ci.nsMsgMessageFlags.Expunged)
                ? header : null;
            }

            async function finishSearchResults(results, offset, effectiveLimit, sortOrder, countOnly, dedupByMessageId, scan, fullRecipients) {
              const disabled = { error: "Tool 'searchMessages' is disabled in extension options" };
              if (!isToolEnabled("searchMessages")) return disabled;
              searchTimeExpired(scan);
              // Recheck after cooperative yields, before dedup can expose locations
              // or a count from an account whose access was revoked during the scan.
              const folders = new Map();
              let allowEncrypted = isPrivacyOptInEnabled(PREF_ALLOW_ENCRYPTED_MESSAGES);
              function isCurrentResult(row) {
                if (!folders.has(row.folderPath)) {
                  try {
                    const resolved = getAccessibleFolder(row.folderPath);
                    folders.set(row.folderPath, resolved.error ? null : resolved.folder);
                  } catch {
                    folders.set(row.folderPath, null);
                  }
                }
                if (folders.get(row.folderPath) && (!row._requiresEncryptedAccess || allowEncrypted)) return true;
                scan.truncated = true;
                return false;
              }
              const accessibleResults = [];
              for (const row of results) {
                if (countOnly && searchTimeExpired(scan)) break;
                if (isCurrentResult(row)) accessibleResults.push(row);
              }
              const finalResults = dedupByMessageId !== false
                ? dedupeSearchMessageResults(accessibleResults) : accessibleResults;
              let response;
              if (countOnly) {
                // Validate only within the original search budget. Keep primitive
                // candidates across yields, never native databases or headers.
                const countsByAccount = new Map();
                // Block scope in an async frame can retain native handles while
                // suspended. Keep every database/header in a synchronous call.
                function validateCountChunk(index) {
                  const databases = new Map();
                  const end = Math.min(index + SEARCH_YIELD_EVERY, finalResults.length);
                  for (; index < end; index++) {
                    if (searchTimeExpired(scan)) break;
                    const row = finalResults[index];
                    if (!isCurrentResult(row)) continue;
                    if (searchTimeExpired(scan)) break;
                    if (!databases.has(row.folderPath)) {
                      try {
                        const folder = folders.get(row.folderPath);
                        const accountKey = MailServices.accounts.findAccountForServer(folder.server)?.key;
                        if (searchTimeExpired(scan)) break;
                        databases.set(row.folderPath, accountKey
                          ? { db: folder.msgDatabase, accountKey } : null);
                      }
                      catch { databases.set(row.folderPath, null); }
                    }
                    // Opening a native database may itself consume the budget.
                    if (searchTimeExpired(scan)) break;
                    try {
                      const entry = databases.get(row.folderPath);
                      if (getLiveMessageHeader(entry?.db, row._messageKey, row.id)) {
                        const counts = countsByAccount.get(entry.accountKey) || { public: 0, protected: 0 };
                        if (row._requiresEncryptedAccess) counts.protected++;
                        else counts.public++;
                        countsByAccount.set(entry.accountKey, counts);
                        continue;
                      }
                    } catch { /* gone with its database: not counted */ }
                    scan.truncated = true;
                  }
                  return index;
                }
                for (let index = 0; index < finalResults.length;) {
                  if (searchTimeExpired(scan)) break;
                  folders.clear();
                  allowEncrypted = isPrivacyOptInEnabled(PREF_ALLOW_ENCRYPTED_MESSAGES);
                  index = validateCountChunk(index);
                  if (index < finalResults.length && !searchTimeExpired(scan)) {
                    await new Promise(resolve => Services.tm.dispatchToMainThread(resolve));
                    if (!isToolEnabled("searchMessages")) return disabled;
                  }
                }
                // Apply current permission snapshots to primitive per-account
                // totals. Never reopen folders after the validation deadline.
                const allowedAccounts = new Set(getAllowedAccountIds());
                allowEncrypted = isPrivacyOptInEnabled(PREF_ALLOW_ENCRYPTED_MESSAGES);
                let count = 0;
                for (const [accountKey, counts] of countsByAccount) {
                  if (allowedAccounts.size && !allowedAccounts.has(accountKey)) {
                    scan.truncated = true;
                    continue;
                  }
                  count += counts.public + (allowEncrypted ? counts.protected : 0);
                  if (!allowEncrypted && counts.protected) scan.truncated = true;
                }
                response = { count };
              } else {
                finalResults.sort((a, b) => sortOrder === "asc" ? a._dateTs - b._dateTs : b._dateTs - a._dateTs);
                response = paginate(finalResults, offset, effectiveLimit);
                const page = Array.isArray(response) ? response : response.messages;
                const messages = [];
                for (const row of page) {
                  try {
                    const folder = folders.get(row.folderPath);
                    const msgHdr = getLiveMessageHeader(folder.msgDatabase, row._messageKey, row.id);
                    if (!msgHdr) {
                      scan.truncated = true;
                      continue;
                    }
                    const preview = msgHdr.getStringProperty("preview") || "";
                    const message = {
                      id: msgHdr.messageId,
                      threadId: msgHdr.threadId,
                      subject: msgHdr.mime2DecodedSubject || msgHdr.subject,
                      author: msgHdr.mime2DecodedAuthor || msgHdr.author,
                      recipients: msgHdr.mime2DecodedRecipients || msgHdr.recipients,
                      ccList: msgHdr.ccList,
                      date: msgHdr.date ? new Date(msgHdr.date / 1000).toISOString() : null,
                      folder: folder.prettyName,
                      folderPath: folder.URI,
                      read: msgHdr.isRead,
                      flagged: msgHdr.isFlagged,
                      tags: getUserTags(msgHdr),
                    };
                    if (fullRecipients !== true) {
                      try {
                        message.recipients = capAddressList(msgHdr.recipients, message.recipients, fullRecipients);
                      } catch { /* Optional raw-header access failed; keep the full display value. */ }
                      message.ccList = capAddressList(message.ccList, message.ccList, fullRecipients);
                    }
                    if (preview) message.preview = preview;
                    if (!allowEncrypted && hasRecordedEncryption(msgHdr)) withholdProtectedSubject(message, msgHdr);
                    if (row.dupLocations) message.dupLocations = row.dupLocations;
                    messages.push(message);
                  } catch {
                    // A message or database can disappear while the scan yields.
                    scan.truncated = true;
                  }
                }
                if (Array.isArray(response)) response = messages;
                else {
                  response.messages = messages;
                  // An empty page cannot advance a pagination loop.
                  response.hasMore = response.hasMore && messages.length > 0;
                }
              }
              searchTimeExpired(scan);
              if (Array.isArray(response)) return response;
              if (scan.folderRefresh) response.folderRefresh = scan.folderRefresh;
              if (!scan.truncated) return response;
              const message = scan.timedOut
                ? "Search reached its 20-second time budget; results, counts and date ordering are partial. Narrow the query with folderPath, includeSubfolders:false, or dates."
                : scan.glodaLimited
                  ? "Gloda returns a relevance-limited candidate set; completeness cannot be verified. Narrow the text query; use header search when header/preview matching is sufficient."
                  : "Some messages or folders became unavailable during the search; results and counts may be incomplete. Retry or narrow the query.";
              return { ...response, truncated: true, message };
            }
            // END SEARCH RESULT HELPERS

            // BEGIN CONNECTION INFO WRITER
            // Keep within the read limit of existing bridges.
            const MAX_CONNECTION_FILE_BYTES = 4096;

            function getConnectionInfoData(port, token) {
              const data = { product: "gzx-mail-mcp", version: getExtVersion(), port, token, pid: Services.appinfo.processID };
              const profileRoots = [];
              for (const root of getThunderbirdProfileRoots()) {
                if (!normalizeAttachmentProfileRoots([root], Services.appinfo.OS === "WINNT").length) continue;
                profileRoots.push(root);
                data.profileRoots = profileRoots;
                // Keep the roots that fit and continue after an oversized entry.
                if (new TextEncoder().encode(JSON.stringify(data)).length > MAX_CONNECTION_FILE_BYTES) {
                  profileRoots.pop();
                }
              }
              // Metadata is additive: old bridges ignore it, and new bridges
              // retain static rules when no usable metadata is available.
              if (!profileRoots.length) delete data.profileRoots;
              return data;
            }

            /**
             * Write connection info (port + auth token) to a well-known file
             * so the bridge can discover how to connect.
             * File: <ProfD>/gzx-mail-mcp/connection.json
             */
            function writeConnectionInfo(port, token) {
              const tmpDir = Services.dirsvc.get("ProfD", Ci.nsIFile);
              tmpDir.append("gzx-mail-mcp");
              if (!tmpDir.exists()) {
                tmpDir.create(Ci.nsIFile.DIRECTORY_TYPE, 0o700);
              } else if (tmpDir.isSymlink()) {
                throw new Error("gzx-mail-mcp tmp directory is a symlink — refusing to write connection info");
              } else if (Services.appinfo.OS !== "WINNT") {
                // POSIX hardening: on a shared /tmp another local user could
                // pre-create the directory with group/world bits set, then race
                // the connection file. The O_EXCL on the file itself blocks a
                // straight overwrite, but a permissive directory still lets the
                // attacker read or rename our file. Force perms back to 0o700.
                //
                // Skipped on Windows: nsIFile.permissions synthesises group/
                // other bits (0o666/0o777 have been observed) that assigning
                // 0o700 cannot clear. Access is governed by inherited ACLs;
                // these mode bits neither describe nor enforce ACL privacy.
                try {
                  const mode = tmpDir.permissions;
                  if (mode && (mode & 0o077) !== 0) {
                    try { tmpDir.permissions = 0o700; } catch { /* best-effort */ }
                    if ((tmpDir.permissions & 0o077) !== 0) {
                      throw new Error("gzx-mail-mcp tmp directory has group/world permissions — refusing to write connection info");
                    }
                  }
                } catch (e) {
                  if (e && e.message && e.message.startsWith("gzx-mail-mcp tmp directory")) throw e;
                  // ignore: permissions accessor unsupported on this platform
                }
              }
              const connFile = tmpDir.clone();
              connFile.append("connection.json");
              // Symlink defense: remove any existing file first, then create
              // with O_CREAT|O_EXCL (0x08|0x80) to fail if a symlink appeared
              // between remove and create.
              if (connFile.exists()) {
                connFile.remove(false);
              }
              const data = JSON.stringify(getConnectionInfoData(port, token));
              const ostream = Cc["@mozilla.org/network/file-output-stream;1"]
                .createInstance(Ci.nsIFileOutputStream);
              // 0x02 = O_WRONLY, 0x08 = O_CREAT, 0x80 = O_EXCL
              ostream.init(connFile, 0x02 | 0x08 | 0x80, 0o600, 0);
              const converter = Cc["@mozilla.org/intl/converter-output-stream;1"]
                .createInstance(Ci.nsIConverterOutputStream);
              converter.init(ostream, "UTF-8");
              converter.writeString(data);
              converter.close();
              return connFile.path;
            }
            // END CONNECTION INFO WRITER

            function ensureConnectionInfo(port, token) {
              return ensureFreshConnectionInfo({
                port,
                token,
                expectedPid: Services.appinfo.processID,
                expectedProfileRoots: getConnectionInfoData(port, token).profileRoots,
                readConnectionInfo,
                writeConnectionInfo,
                onCheckError: (e) => {
                  console.warn("gzx-mail-mcp: connection info check failed; rewriting:", e);
                },
              });
            }

            function startConnectionInfoRefresh(port, token) {
              stopConnectionInfoRefreshTimer();
              const timer = Cc["@mozilla.org/timer;1"].createInstance(Ci.nsITimer);
              // Track it before initialization so failed startup can cancel it.
              globalThis.__tbMcpConnectionInfoRefreshTimer = timer;
              timer.initWithCallback(() => {
                try {
                  ensureConnectionInfo(port, token);
                } catch (e) {
                  console.warn("gzx-mail-mcp: failed to refresh connection info:", e);
                }
              }, CONNECTION_FILE_REFRESH_MS, Ci.nsITimer.TYPE_REPEATING_SLACK);
            }

            const stableAuthToken = getStableAuthTokenPref();
            const authToken = stableAuthToken || generateAuthToken();

            /**
             * Constant-time string comparison to prevent timing side-channel attacks.
             */
            function timingSafeEqual(a, b) {
              const aStr = String(a);
              const bStr = String(b);
              const len = Math.max(aStr.length, bStr.length);
              let result = aStr.length ^ bStr.length;
              for (let i = 0; i < len; i++) {
                result |= (aStr.charCodeAt(i) || 0) ^ (bStr.charCodeAt(i) || 0);
              }
              return result === 0;
            }

            /**
             * Get the list of allowed account IDs from preferences.
             * Returns an empty array if no restriction is set (all accounts allowed).
             */
            // BEGIN SERVER ACCESS HELPERS
            function getAllowedAccountIds() {
              const { values, corrupt } = readAccessListPref(PREF_ALLOWED_ACCOUNTS);
              return corrupt ? ["__invalid__"] : values;
            }

            /**
             * Check if an account is accessible based on the allowed accounts list.
             * When the list is empty, all accounts are accessible (default).
             */
            function isAccountAllowed(accountKey) {
              const allowed = getAllowedAccountIds();
              if (allowed.length === 0) return true;
              return allowed.includes(accountKey);
            }

            /**
             * Check if the user has disabled the skipReview shortcut.
             * When true, direct sends and task creation without review are
             * blocked. Attendee-free event creation has a separate opt-in.
             * Scheduled saveDraft delivery (sendAt) is also blocked.
             * Adding calendar attendees is blocked, and meetings with other
             * attendees are read-only: any write can send without review.
             *
             * Default is true: an LLM that reads attacker-controlled email content
             * can be prompt-injected into invoking sendMail with skipReview, so the
             * safe default is to require human review. Users can explicitly opt
             * into silent sends from the options page.
             */
            function isSkipReviewBlocked() {
              try {
                return Services.prefs.getBoolPref(PREF_BLOCK_SKIPREVIEW, true);
              } catch {
                // Fail closed: if we can't read the pref, assume blocked so the
                // user retains ability to review before send.
                return true;
              }
            }

            /**
             * Get the list of disabled tool names from preferences.
             * Returns an empty array if no tools are disabled (all enabled).
             * Fails closed: corrupt pref disables all tools.
             */
            function getDisabledTools() {
              const access = ensureToolAccessState();
              return access.error ? ["__all__"] : access.disabled;
            }

            /**
             * Check if a tool is enabled.
             * Undisableable tools (listAccounts, listFolders, getAccountAccess) always return true.
             */
            function isToolEnabled(toolName) {
              if (toolName === "displayMessage") return false;
              return toolAccess.isEnabled(toolName, getDisabledTools(), UNDISABLEABLE_TOOLS);
            }

            /**
             * Calendars and address books are blocked while any account
             * restriction is active, unless the matching opt-in is enabled.
             */
            function isPrivacyScopeRestricted(pref) {
              return getAllowedAccountIds().length > 0 && !isPrivacyOptInEnabled(pref);
            }

            function isAddressBookAccessRestricted() {
              return isPrivacyScopeRestricted(PREF_ALLOW_ALL_ADDRESS_BOOKS);
            }

            // END SERVER ACCESS HELPERS

            /**
             * Check if a resolved folder belongs to an allowed account.
             * Returns true if the folder's account is accessible, false otherwise.
             */
            function isFolderAccessible(folder) {
              if (!folder || !folder.server) return false;
              const account = MailServices.accounts.findAccountForServer(folder.server);
              return account ? isAccountAllowed(account.key) : false;
            }

            /**
             * Lookup a folder by URI and verify it exists and is accessible.
             * Returns { folder } on success, or { error } if not found or restricted.
             */
            function getAccessibleFolder(folderPath) {
              const folder = MailServices.folderLookup.getFolderForURL(folderPath);
              if (!folder) return { error: `Folder not found: ${folderPath}` };
              if (!isFolderAccessible(folder)) return { error: `Account not accessible for folder: ${folderPath}` };
              return { folder };
            }

            /**
             * Get all accessible Thunderbird accounts, filtered by allowed list.
             */
            function getAccessibleAccounts() {
              const result = [];
              for (const account of MailServices.accounts.accounts) {
                if (isAccountAllowed(account.key)) {
                  result.push(account);
                }
              }
              return result;
            }

            /**
             * Best-effort refresh for IMAP folders. updateFolder starts async work
             * and may not complete before callers read from Thunderbird's cache.
             * refreshFolder observes FolderLoaded even when this call already
             * started the update and Thunderbird discards its new URL listener.
             */
            function refreshImapFolderSync(folder) {
              if (folder.server && folder.server.type === "imap") {
                try {
                  folder.updateFolder(null);
                } catch {
                  // updateFolder may fail, continue anyway
                }
              }
            }

            function toColumnarTable(items, keys) {
              const columns = Array.from(keys).sort();
              return {
                columns,
                rows: items.map(item => columns.map(column => item[column])),
              };
            }

// @include mcp_server/parts/accounts.inc
// @include mcp_server/parts/attachments.inc
// @include mcp_server/parts/compose.inc
// @include mcp_server/parts/search.inc
// @include mcp_server/parts/contacts.inc
// @include mcp_server/parts/calendar.inc
// @include mcp_server/parts/tasks.inc
// @include mcp_server/parts/events.inc
// @include mcp_server/parts/mime.inc
// @include mcp_server/parts/read.inc
// @include mcp_server/parts/outgoing.inc
// @include mcp_server/parts/messages.inc
// @include mcp_server/parts/folders.inc
// @include mcp_server/parts/filters.inc
// @include mcp_server/parts/validation.inc
// @include permissions.js
// @include exchange.js
            // BEGIN TOOL DISPATCH
            async function callTool(name, args) {
              // Refuse all interactive paths, including direct local HTTP calls.
              const sending = ["sendMail", "forwardMessage", "replyToMessage"].includes(name);
              if (sending || ["createEvent", "createTask", "dryRunCompose"].includes(name)) {
                if (args.skipReview !== true || args.saveAsDraft) return { error: "Headless mode required" };
              }
              if (sending) {
                const owners = Array.from(MailServices.accounts.accounts).filter(account =>
                  Array.from(account.identities).some(identity => identity.key === args.from));
                if (owners.length !== 1 || !isAccountAllowed(owners[0].key)) {
                  return { error: "Explicit unique identity ID required" };
                }
              }
              const definition = tools.find(t => t.name === name);
              if (!definition || !permitOperation(definition, args)) return {error:"Blocked by GZX operation policy"};
              const group = definition.group;
              if ((group === "calendar" || group === "contacts") &&
                  isPrivacyScopeRestricted(group === "calendar" ? PREF_ALLOW_ALL_CALENDARS : PREF_ALLOW_ALL_ADDRESS_BOOKS)) {
                const label = group === "calendar" ? "Allow all calendars" : "Allow all address books";
                return { error: `Account restrictions block this tool. Enable "${label}" in the extension options to grant access.` };
              }
              return sanitizeToolResultText(await dispatchTool(name, args));
            }

            async function dispatchTool(name, args) {
              switch (name) {
                case "listAccounts":
                  return listAccounts();
                case "listFolders":
                  return listFolders(args.accountId, args.folderPath, args.format, args.favoritesOnly);
                case "searchMessages":
                  return await searchMessages(args.query || "", args.folderPath, args.startDate, args.endDate, args.maxResults, args.offset, args.sortOrder, args.unreadOnly, args.flaggedOnly, args.tag, args.includeSubfolders, args.countOnly, args.searchBody, args.dedupByMessageId, args.fullRecipients);
                case "getMessage":
                  return await getMessage(args.messageId, args.folderPath, args.saveAttachments, args.bodyFormat, args.rawSource, args.includeInlineImages);
                case "getMessages":
                  return await getMessages(args.messages, args.saveAttachments, args.bodyFormat, args.rawSource);
                case "getMessageHeaders":
                  return await getMessageHeaders(args.messageId, args.folderPath);
                case "batchGetMessageHeaders":
                  return await batchGetMessageHeaders(args.messageIds, args.folderPath);
                case "searchByThread":
                  return await searchByThread(args.messageId, args.folderPath, args.maxResults);
                case "getUnsubscribeInfo":
                  return await getUnsubscribeInfo(args.messageId, args.folderPath);
                case "searchAttachments":
                  return await searchAttachments(args.nameContains, args.contentType, args.folderPath, args.maxResults, args.scanCap);
                case "searchContacts":
                  return searchContacts(args.query || "", args.maxResults);
                case "getContact":
                  return getContact(args.contactId);
                case "createContact":
                  return createContact(args.email, args.emails, args.displayName, args.firstName, args.lastName, args.phones, args.addresses, args.organization, args.title, args.note, args.birthday, args.addressBookId);
                case "updateContact":
                  return updateContact(args.contactId, args.email, args.emails, args.displayName, args.firstName, args.lastName, args.phones, args.addresses, args.organization, args.title, args.note, args.birthday);
                case "deleteContact":
                  return deleteContact(args.contactId);
                case "listCalendars":
                  return listCalendars();
                case "refreshCalendar":
                  return await refreshCalendar(args.calendarId, args.timeoutMs);
                case "createEvent":
                  return await createEvent(args.title, args.startDate, args.endDate, args.location, args.description, args.calendarId, args.allDay, args.skipReview, args.status, args.showAs, args.categories, args.onlineMeeting, args.recurrence, args.attendees, args.reminders);
// @include exchange-dispatch.inc
                case "getAvailability":
                  return await listEvents(args.calendarId, args.startDate, args.endDate, 500, true);
                case "respondToInvitation":
                  return await respondToInvitation(args);
                case "deleteTask":
                  return await deleteTask(args);
                case "listEvents":
                  return await listEvents(args.calendarId, args.startDate, args.endDate, args.maxResults);
                case "updateEvent":
                  return await updateEvent(args.eventId, args.calendarId, args.title, args.startDate, args.endDate, args.location, args.description, args.status, args.showAs, args.categories, args.onlineMeeting, args.recurrence, args.recurrenceId, args.attendees, args.reminders);
                case "deleteEvent":
                  return await deleteEvent(args.eventId, args.calendarId, args.recurrenceId);
                case "listCategories":
                  return listCategories();
                case "createTask":
                  return await createTask(args.title, args.dueDate, args.calendarId, args.description, args.priority, args.categories, args.skipReview);
                case "listTasks":
                  return await listTasks(args.calendarId, args.completed, args.dueBefore, args.maxResults);
                case "updateTask":
                  return await updateTask(args.taskId, args.calendarId, args.title, args.dueDate, args.description, args.completed, args.percentComplete, args.priority);
                case "sendMail":
                  return await composeMail(args);
                case "saveDraft":
                  return await saveDraft(args.to, args.subject, args.body, args.cc, args.bcc, args.isHtml, args.from, args.attachments, args.inReplyTo, args.references, args.replaceMessageId, args.replaceFolderPath, args.includeSignature, args.sendAt, args.headers, args.inlineImages);
                case "updateDraft":
                  return await updateDraft(args.messageId, args.folderPath, args);
                case "replyToMessage":
                  return await replyToMessage(args.messageId, args.folderPath, args.body, args.replyAll, args.isHtml, args.to, args.cc, args.bcc, args.from, args.attachments, args.skipReview, args.saveAsDraft, args.includeSignature, args.headers, args.inlineImages, args.expectedOriginalSha256);
                case "forwardMessage":
                  return await forwardMessage(args.messageId, args.folderPath, args.to, args.body, args.isHtml, args.cc, args.bcc, args.from, args.attachments, args.skipReview, args.includeSignature, args.headers, args.expectedOriginalAttachments, args.expectedOriginalSha256);
                case "getRecentMessages":
                  return getRecentMessages(args.folderPath, args.daysBack, args.maxResults, args.offset, args.unreadOnly, args.flaggedOnly, args.includeSubfolders, args.fullRecipients);
                case "displayMessage":
                  return displayMessage(args.messageId, args.folderPath, args.displayMode);
                case "deleteMessages":
                  return await deleteMessages(args.messageIds, args.folderPath);
                case "updateMessage":
                  return await updateMessage(args.messageId, args.messageIds, args.folderPath, args.read, args.flagged, args.addTags, args.removeTags, args.moveTo, args.trash, args.copyTo);
                case "refreshFolder":
                  return await refreshFolder(args.folderPath, args.timeoutMs);
                case "repairFolder":
                  return await repairFolder(args.folderPath, args.timeoutMs);
                case "createFolder":
                  return createFolder(args.parentFolderPath, args.name);
                case "createVirtualFolder":
                  return createVirtualFolder(args.name, args.parentFolderPath, args.searchFolderPaths, args.conditions, args.searchOnline);
                case "listVirtualFolders":
                  return listVirtualFolders(args.accountId);
                case "deleteVirtualFolder":
                  return deleteVirtualFolder(args.folderPath);
                case "renameFolder":
                  return renameFolder(args.folderPath, args.newName);
                case "deleteFolder":
                  return deleteFolder(args.folderPath);
                case "emptyTrash":
                  return emptyTrash(args.accountId);
                case "emptyJunk":
                  return emptyJunk(args.accountId);
                case "moveFolder":
                  return moveFolder(args.folderPath, args.newParentPath);
                case "listFilters":
                  return listFilters(args.accountId);
                case "createFilter":
                  return createFilter(args.accountId, args.name, args.enabled, args.type, args.conditions, args.actions, args.insertAtIndex);
                case "updateFilter":
                  return updateFilter(args.accountId, args.filterIndex, args.name, args.enabled, args.type, args.conditions, args.actions);
                case "deleteFilter":
                  return deleteFilter(args.accountId, args.filterIndex);
                case "reorderFilters":
                  return reorderFilters(args.accountId, args.fromIndex, args.toIndex);
                case "applyFilters":
                  return applyFilters(args.accountId, args.folderPath);
                case "getAccountAccess":
                  return getAccountAccess();
                case "dryRunCompose":
                  return dryRunCompose(args);
                default:
                  throw new Error(`Unknown tool: ${name}`);
              }
            }

            // END TOOL CALL DISPATCH
            // END TOOL DISPATCH

            const server = new HttpServer();

            // BEGIN MCP HTTP HANDLER
            server.registerPathHandler("/", (req, res) => {
              res.processAsync();

              // Verify auth token on ALL requests (including non-POST) to
              // prevent unauthenticated probing of the server.
              let reqToken = "";
              try {
                reqToken = req.getHeader("Authorization") || "";
              } catch {
                // getHeader throws if header is missing in httpd.sys.mjs
              }
              if (!timingSafeEqual(reqToken, `Bearer ${authToken}`)) {
                res.setStatusLine("1.1", 403, "Forbidden");
                res.setHeader("Content-Type", "application/json; charset=utf-8", false);
                res.write(JSON.stringify({
                  jsonrpc: "2.0",
                  id: null,
                  error: { code: -32600, message: "Invalid or missing auth token" }
                }));
                res.finish();
                return;
              }

              if (req.method !== "POST") {
                res.setStatusLine("1.1", 405, "Method Not Allowed");
                res.setHeader("Allow", "POST", false);
                res.setHeader("Content-Type", "application/json; charset=utf-8", false);
                res.write(JSON.stringify({
                  jsonrpc: "2.0",
                  id: null,
                  error: { code: -32600, message: "Method not allowed" }
                }));
                res.finish();
                return;
              }

              // Reject oversized request bodies to prevent memory exhaustion
              let contentLength = 0;
              try {
                contentLength = parseInt(req.getHeader("Content-Length"), 10) || 0;
              } catch {
                // Header missing — will be 0
              }
              if (contentLength > MAX_REQUEST_BODY) {
                res.setStatusLine("1.1", 413, "Payload Too Large");
                res.setHeader("Content-Type", "application/json; charset=utf-8", false);
                res.write(JSON.stringify({
                  jsonrpc: "2.0",
                  id: null,
                  error: { code: -32600, message: "Request body too large" }
                }));
                res.finish();
                return;
              }

              let message;
              try {
                message = JSON.parse(readRequestBody(req));
              } catch {
                res.setStatusLine("1.1", 200, "OK");
                res.setHeader("Content-Type", "application/json; charset=utf-8", false);
                res.write(JSON.stringify({
                  jsonrpc: "2.0",
                  id: null,
                  error: { code: -32700, message: "Parse error" }
                }));
                res.finish();
                return;
              }

              if (!message || typeof message !== "object" || Array.isArray(message)) {
                res.setStatusLine("1.1", 200, "OK");
                res.setHeader("Content-Type", "application/json; charset=utf-8", false);
                res.write(JSON.stringify({
                  jsonrpc: "2.0",
                  id: null,
                  error: { code: -32600, message: "Invalid Request" }
                }));
                res.finish();
                return;
              }

              const { id, method, params } = message;

              // Streamable HTTP notifications are accepted without a JSON-RPC body.
              // BEGIN MCP NOTIFICATION HTTP RESPONSE
              if (typeof method === "string" && method.startsWith("notifications/")) {
                res.setStatusLine("1.1", 202, "Accepted");
                res.finish();
                return;
              }
              // END MCP NOTIFICATION HTTP RESPONSE

              (async () => {
                try {
                  let result;
                  switch (method) {
                    case "initialize": {
                      // Per MCP lifecycle: respond with the requested version if
                      // we support it, otherwise the latest version we know.
                      // Behavior never depends on the version inside Thunderbird,
                      // so we accept any well-known protocol version.
                      const requested = params?.protocolVersion;
                      if (typeof requested !== "string") {
                        res.setStatusLine("1.1", 200, "OK");
                        res.setHeader("Content-Type", "application/json; charset=utf-8", false);
                        res.write(JSON.stringify({
                          jsonrpc: "2.0",
                          id: id ?? null,
                          error: { code: -32602, message: "Invalid params: protocolVersion must be a string" }
                        }));
                        res.finish();
                        return;
                      }
                      const negotiated = MCP_SUPPORTED_PROTOCOL_VERSIONS.has(requested)
                        ? requested
                        : MCP_LATEST_PROTOCOL_VERSION;
                      result = {
                        protocolVersion: negotiated,
                        capabilities: { tools: {} },
                        serverInfo: { name: "gzx-mail-mcp", version: getExtVersion() }
                      };
                      break;
                    }
                    case "resources/list":
                      result = { resources: [] };
                      break;
                    case "prompts/list":
                      result = { prompts: [] };
                      break;
                    case "tools/list":
                      // Strip internal metadata (group, crud, title) — only expose MCP-spec fields
                      result = { tools: buildTools().filter(t => isToolEnabled(t.name)).map(({ name, description, inputSchema }) => ({ name, description, inputSchema })) };
                      break;
                    case "tools/call":
                      if (!params?.name) {
                        throw new Error("Missing tool name");
                      }
                      if (!isToolEnabled(params.name)) {
                        throw new Error(`Tool is disabled: ${params.name}`);
                      }
                      {
                        const toolArgs = coerceToolArgs(params.name, params.arguments || {});
                        const blockers = [];
                        const validationErrors = validateToolArgs(params.name, toolArgs, blockers);
                        if (validationErrors.length > 0) {
                          throw new Error(`Invalid parameters for '${params.name}': ${validationErrors.join("; ")}`);
                        }
                        result = {
                          content: buildToolResultContent(blockers.length
                            ? dryRunCompose(toolArgs, blockers) : await callTool(params.name, toolArgs))
                        };
                      }
                      break;
                    default:
                      res.setStatusLine("1.1", 200, "OK");
                      res.setHeader("Content-Type", "application/json; charset=utf-8", false);
                      res.write(JSON.stringify({
                        jsonrpc: "2.0",
                        id: id ?? null,
                        error: { code: -32601, message: "Method not found" }
                      }));
                      res.finish();
                      return;
                  }
                  res.setStatusLine("1.1", 200, "OK");
                  // charset=utf-8 is critical for proper emoji handling in responses
                  res.setHeader("Content-Type", "application/json; charset=utf-8", false);
                  res.write(JSON.stringify({ jsonrpc: "2.0", id: id ?? null, result }));
                } catch (e) {
                  res.setStatusLine("1.1", 200, "OK");
                  res.setHeader("Content-Type", "application/json; charset=utf-8", false);
                  res.write(JSON.stringify({
                    jsonrpc: "2.0",
                    id: id ?? null,
                    error: { code: -32000, message: e.toString() }
                  }));
                }
                res.finish();
              })().catch((e) => {
                console.error("gzx-mail-mcp: unhandled dispatch error:", e);
                try { res.finish(); } catch {}
              });
            });

            // END MCP HTTP HANDLER

            // Probe each successful bind before publishing it. If every probe
            // rejects its port, repeat normal binding without the probe, starting
            // at the first port that bound. Only actual bind failures can exhaust
            // this fallback; uncertain ownership must not prevent startup.
            let boundPort = null;
            let firstBoundPort = null;
            let lastBindError = null;
            const lastPort = MCP_DEFAULT_PORT + MCP_MAX_PORT_ATTEMPTS - 1;
            const listenAll = false;
            for (let pass = 0; pass < 2 && boundPort === null; pass++) {
              if (pass === 1) {
                if (firstBoundPort === null) break;
                console.warn("gzx-mail-mcp: could not confirm a listener; starting with normal port fallback");
              }
              for (let tryPort = pass === 0 ? MCP_DEFAULT_PORT : firstBoundPort; tryPort <= lastPort; tryPort++) {
                if (startup.cancelled) throw new Error(SERVER_START_CANCELLED);
                try {
                  server.start(tryPort);
                } catch (portErr) {
                  lastBindError = portErr;
                  if (tryPort < lastPort) console.warn(`Port ${tryPort} in use, trying ${tryPort + 1}...`);
                  continue;
                }
                startedServer = server;
                boundPort = tryPort;
                firstBoundPort ??= tryPort;
                if (pass === 1) break;
                let ownership = "inconclusive";
                try {
                  ownership = await probeListenerOwnership({ server, port: tryPort, NetUtil, generateNonce: generateAuthToken, startup });
                } catch { /* A probe failure is never a bind failure. */ }
                if (startup.cancelled) throw new Error(SERVER_START_CANCELLED);
                if (ownership !== "foreign") {
                  if (ownership === "inconclusive") console.warn(`gzx-mail-mcp: listener check inconclusive on port ${tryPort}; keeping the port`);
                  break;
                }
                console.warn(`gzx-mail-mcp: port ${tryPort} is answered by another listener; trying another port`);
                try {
                  await server.stop();
                } catch {
                  console.warn(`gzx-mail-mcp: could not stop the listener on port ${tryPort}; keeping the port`);
                  break;
                }
                startedServer = null;
                boundPort = null;
              }
            }
            if (startup.cancelled) throw new Error(SERVER_START_CANCELLED);
            if (boundPort === null) {
              throw new Error(`Could not bind to any port in range ${MCP_DEFAULT_PORT}-${lastPort}: ${lastBindError}`, { cause: lastBindError });
            }

            // Write the connection file fresh on initial start so the secure
            // create path (0600 perms, directory checks) always runs. The
            // refresh timer self-heals it afterward via ensureConnectionInfo
            // if the OS deletes it while the server keeps running.
            const connFilePath = writeConnectionInfo(boundPort, authToken);
            startConnectionInfoRefresh(boundPort, authToken);
            console.log(`GZX Mail server listening on port ${boundPort}`);
            console.log(`Connection info written to ${connFilePath}`);
            if (listenAll) {
              console.error(`gzx-mail-mcp: WARNING - server is listening on all interfaces (0.0.0.0). This exposes the MCP server to your local network. Only enable on trusted networks.`);
            }
            // Publish running state only after startup has fully succeeded.
            globalThis.__tbMcpAppliedStableToken = stableAuthToken;
            globalThis.__tbMcpServer = server;
            return { success: true, port: boundPort };
          } catch (e) {
            console.error("Failed to start MCP server:", e);
            // Clean up before yielding: a reload may install a new connection
            // file while this listener is still draining.
            if (globalThis.__tbMcpStartup === startup) {
              stopConnectionInfoRefreshTimer();
              removeConnectionInfo();
            }
            // Keep this attempt cached until the listener has finished stopping,
            // so concurrent starts cannot rebind during failure cleanup.
            if (startedServer) {
              try { await startedServer.stop(); } catch (e) { console.error("gzx-mail-mcp: server.stop failed:", e); }
            }
            return { success: false, error: e.toString() };
          }
          })();
          // Set sentinel BEFORE awaiting to prevent race with concurrent start() calls
          globalThis.__tbMcpStartPromise = startPromise;
          let result;
          try {
            result = await startPromise;
            if (globalThis.__tbMcpStartPromise === startPromise) {
              globalThis.__tbMcpLastStartError = result.success ? null : result.error;
            }
            return result;
          } catch (e) {
            if (globalThis.__tbMcpStartPromise === startPromise) {
              globalThis.__tbMcpLastStartError = String(e);
            }
            throw e;
          } finally {
            if (globalThis.__tbMcpStartup === startup) globalThis.__tbMcpStartup = null;
            // The IIFE can fail synchronously before the assignment above.
            // Evict failures/rejections after settlement without clearing a
            // newer attempt installed by a restart or extension reload.
            if (!result?.success && globalThis.__tbMcpStartPromise === startPromise) {
              globalThis.__tbMcpStartPromise = null;
            }
          }
        },

        getServerInfo: async function() {
          let port = null;
          let connectionFile = null;
          let buildVersion = null;
          let buildDate = null;

          // Read build info from bundled file via resource: protocol
          try {
            const uri = Services.io.newURI("resource://gzx-mail-mcp/buildinfo.json");
            const channel = Services.io.newChannelFromURI(uri, null,
              Services.scriptSecurityManager.getSystemPrincipal(), null,
              Ci.nsILoadInfo.SEC_ALLOW_CROSS_ORIGIN_SEC_CONTEXT_IS_NULL,
              Ci.nsIContentPolicy.TYPE_OTHER);
            const sis = Cc["@mozilla.org/scriptableinputstream;1"]
              .createInstance(Ci.nsIScriptableInputStream);
            sis.init(channel.open());
            const text = sis.read(sis.available());
            sis.close();
            const bi = JSON.parse(text);
            buildVersion = bi.version || bi.commit || null;
            buildDate = bi.builtAt || null;
          } catch (e) {
            // buildinfo.json may legitimately be absent in dev builds; surface anything else.
            if (e?.name !== "NS_ERROR_FILE_NOT_FOUND") {
              console.warn("gzx-mail-mcp: read buildinfo failed:", e);
            }
          }

          // Read connection info from temp file using XPCOM file I/O
          try {
            const connInfo = readConnectionInfo();
            connectionFile = connInfo.path;
            if (connInfo.data) {
              port = connInfo.data.port || null;
            }
          } catch (e) {
            // Connection file is absent before the server first binds; log other faults.
            if (e?.name !== "NS_ERROR_FILE_NOT_FOUND") {
              console.warn("gzx-mail-mcp: read connection info failed:", e);
            }
          }

          return {
            running: !!globalThis.__tbMcpServer,
            lastError: globalThis.__tbMcpLastStartError || null,
            port,
            connectionFile,
            buildVersion,
            buildDate,
          };
        },

        // END SERVER LIFECYCLE

        // BEGIN CURRENT AUTH TOKEN API
        getCurrentAuthToken: async function() {
          let authToken = "";
          try {
            const connInfo = readConnectionInfo();
            if (connInfo.data && typeof connInfo.data.token === "string") {
              authToken = connInfo.data.token;
            }
          } catch (e) {
            if (e?.name !== "NS_ERROR_FILE_NOT_FOUND") {
              console.warn("gzx-mail-mcp: read auth token failed:", e);
            }
          }
          return { authToken };
        },
        // END CURRENT AUTH TOKEN API

        // BEGIN OPTIONS ACCESS API
        getAccountAccessConfig: async function() {
          const { MailServices } = ChromeUtils.importESModule(
            "resource:///modules/MailServices.sys.mjs"
          );
          const { values: allowed, corrupt } = readAccessListPref(PREF_ALLOWED_ACCOUNTS);

          const accounts = [];
          for (const account of MailServices.accounts.accounts) {
            const server = account.incomingServer;
            accounts.push({
              id: account.key,
              name: server.prettyName,
              type: server.type,
              allowed: !corrupt && (allowed.length === 0 || allowed.includes(account.key)),
            });
          }
          return {
            mode: corrupt ? "error" : (allowed.length === 0 ? "all" : "restricted"),
            ...(corrupt ? { error: "Account access preference is corrupt or unreadable. All accounts are blocked. Select accounts explicitly to repair it." } : {}),
            allowedAccountIds: allowed,
            accounts,
          };
        },

        getToolAccessConfig: async function() {
          const access = ensureToolAccessState();
          const { disabled } = access;
          const corrupt = !!access.error;

          // Build tool list with group/crud metadata, sorted by group then CRUD order
          const getMessagesLimit = getConfiguredGetMessagesLimit();
          const toolList = buildTools()
            .map(t => ({
              name: t.name,
              group: t.group,
              crud: t.crud,
              enabled: toolAccess.isEnabled(t.name, corrupt ? ["__all__"] : disabled, UNDISABLEABLE_TOOLS),
              configuredEnabled: UNDISABLEABLE_TOOLS.has(t.name) || (!corrupt && !disabled.includes(t.name)),
              dependencies: toolAccess.dependencies[t.name] || [],
              undisableable: UNDISABLEABLE_TOOLS.has(t.name),
              ...(t.name === "getMessages" ? {
                getMessagesLimit,
                getMessagesLimitMin: 1,
                getMessagesLimitMax: MAX_GET_MESSAGES_LIMIT,
              } : {}),
            }))
            .sort((a, b) => {
              const gA = GROUP_ORDER[a.group] ?? 99;
              const gB = GROUP_ORDER[b.group] ?? 99;
              if (gA !== gB) return gA - gB;
              return (CRUD_ORDER[a.crud] ?? 99) - (CRUD_ORDER[b.crud] ?? 99);
            });
          const result = {
            mode: corrupt ? "error" : (disabled.length === 0 ? "all" : "restricted"),
            revision: getToolAccessRevision(access),
            disabledTools: disabled,
            groups: GROUP_LABELS,
            getMessagesLimit,
            getMessagesLimitMin: 1,
            getMessagesLimitMax: MAX_GET_MESSAGES_LIMIT,
            tools: toolList,
          };
          if (corrupt) {
            result.error = access.error;
          }
          if (access.note) result.note = access.note;
          return result;
        },

        setToolAccess: async function(disabledTools, getMessagesLimit, revision) {
          if (!Array.isArray(disabledTools)) {
            return { error: "disabledTools must be an array" };
          }
          // Validate types first, then semantic checks
          if (!disabledTools.every(t => typeof t === "string")) {
            return { error: "All tool names must be strings" };
          }
          // Reject internal sentinel values
          if (disabledTools.includes("__all__")) {
            return { error: "Invalid tool name: __all__" };
          }
          // Validate: can't disable undisableable tools
          const blocked = disabledTools.filter(t => UNDISABLEABLE_TOOLS.has(t));
          if (blocked.length > 0) {
            return { error: `Cannot disable infrastructure tools: ${blocked.join(", ")}` };
          }

          let requestedLimit = null;
          if (getMessagesLimit !== undefined && getMessagesLimit !== null && getMessagesLimit !== "") {
            requestedLimit = Number(getMessagesLimit);
            if (!Number.isInteger(requestedLimit)) {
              return { error: "getMessagesLimit must be an integer" };
            }
            if (requestedLimit < 1 || requestedLimit > MAX_GET_MESSAGES_LIMIT) {
              return { error: `getMessagesLimit must be between 1 and ${MAX_GET_MESSAGES_LIMIT}` };
            }
          }

          const access = ensureToolAccessState();
          if (typeof revision !== "string" || revision !== getToolAccessRevision(access)) {
            return { error: "Tool Access changed. Reload the Options page before saving." };
          }
          // A pending policy migration must not be bypassed by an Options save
          // that would mark its temporary denials considered without storing them.
          if (access.note) return { error: access.note };
          if (access.error && ALL_TOOL_NAMES.every(name => UNDISABLEABLE_TOOLS.has(name) || disabledTools.includes(name))) {
            return { error: access.error };
          }
          // An older catalog cannot express choices for newer tools. Preserve
          // those denials even when its page saves all of its own tools enabled.
          disabledTools = [...new Set([
            ...access.disabled.filter(name => name !== "__all__" && !ALL_TOOL_NAMES.includes(name)),
            ...disabledTools,
          ])];
          try {
            // Explicit repair chooses the current tools itself; do not reapply
            // upgrade defaults over those choices. Retain valid future history.
            const { state } = toolAccess.considerTools([], access.state, ALL_TOOL_NAMES);
            state.customized ||= disabledTools.length > 0 || !!access.error;
            delete globalThis.__tbMcpToolAccessRevision;
            if (!access.error && state.customized && !access.state?.customized) {
              const observed = { ...toolAccess.considerTools([], access.state, []).state, customized: true };
              if (!writeToolAccessState(observed)) return { error: TOOL_ACCESS_TRACKING_ERROR };
              access.state = observed;
            }
            // During repair keep a durable fail-closed value until the tracking
            // write succeeds. A crash/write failure must not turn corruption into
            // an apparently untouched profile, especially for an enable-all save.
            // Retain absent-catalog denials in that staging value across restarts.
            writeDisabledTools(access.error ? ["__all__", ...disabledTools] : disabledTools);
            if (JSON.stringify(state) !== JSON.stringify(access.state)) {
              if (!writeToolAccessState(state)) return { error: TOOL_ACCESS_TRACKING_ERROR };
            }
            if (access.error) writeDisabledTools(disabledTools);
            if (requestedLimit !== null) {
              if (requestedLimit === DEFAULT_GET_MESSAGES_LIMIT) {
                Services.prefs.clearUserPref(PREF_GET_MESSAGES_LIMIT);
              } else {
                Services.prefs.setIntPref(PREF_GET_MESSAGES_LIMIT, requestedLimit);
              }
            }
          } catch {
            return { error: "Could not save Tool Access. Reload the Options page and check the selections before retrying." };
          }
          return {
            success: true,
            mode: disabledTools.length === 0 ? "all" : "restricted",
            disabledTools,
            getMessagesLimit: getConfiguredGetMessagesLimit(),
          };
        },

        setAccountAccess: async function(allowedAccountIds) {
          if (!Array.isArray(allowedAccountIds)) {
            return { error: "allowedAccountIds must be an array" };
          }
          const { MailServices } = ChromeUtils.importESModule(
            "resource:///modules/MailServices.sys.mjs"
          );
          const validIds = new Set();
          for (const account of MailServices.accounts.accounts) {
            validIds.add(account.key);
          }
          const invalid = allowedAccountIds.filter(id => !validIds.has(id));
          if (invalid.length > 0) {
            return { error: `Unknown account IDs: ${invalid.join(", ")}` };
          }

          if (allowedAccountIds.length === 0) {
            try { Services.prefs.clearUserPref(PREF_ALLOWED_ACCOUNTS); } catch { /* ignore */ }
          } else {
            Services.prefs.setStringPref(PREF_ALLOWED_ACCOUNTS, JSON.stringify(allowedAccountIds));
          }
          return {
            success: true,
            mode: allowedAccountIds.length === 0 ? "all" : "restricted",
            allowedAccountIds,
          };
        },

        // END OPTIONS ACCESS API

        // BEGIN SEND LATER INFO API
        // Called only by background.js; identifiers must survive header emission
        // unchanged. Accept historical formats, never trim or repair them.
        setSendLaterInfo: async function(info) {
          const uuid = info?.uuid;
          if (typeof uuid === "string" && uuid.length > 0 && uuid.length <= 64 &&
              !/[^\x21-\x7e]/.test(uuid) && Number.isFinite(info.checkedAt) && info.checkedAt <= Date.now()) {
            globalThis.__tbMcpSendLaterInfo = {
              uuid,
              checkedAt: info.checkedAt,
              sendDrafts: typeof info.sendDrafts === "boolean" ? info.sendDrafts : null,
              sendUnsentMsgs: typeof info.sendUnsentMsgs === "boolean" ? info.sendUnsentMsgs : null,
              checkTimePref: Number.isFinite(info.checkTimePref) ? info.checkTimePref : null,
            };
          } else {
            globalThis.__tbMcpSendLaterInfo = null;
          }
          return { success: true };
        },
        // END SEND LATER INFO API

        getBlockSkipReview: async function() {
          let blocked = true;
          try {
            blocked = Services.prefs.getBoolPref(PREF_BLOCK_SKIPREVIEW, true);
          } catch { /* ignore */ }
          return { blockSkipReview: blocked };
        },

        setBlockSkipReview: async function(blockSkipReview) {
          if (typeof blockSkipReview !== "boolean") {
            return { error: "blockSkipReview must be a boolean" };
          }
          // Default is true; persist the explicit value either way so the user's
          // choice survives independent of the default we ship.
          Services.prefs.setBoolPref(PREF_BLOCK_SKIPREVIEW, blockSkipReview);
          return { success: true, blockSkipReview };
        },

        // BEGIN ATTENDEE-FREE EVENT PREFERENCE METHODS
        getAllowSkipReviewAttendeeFreeEvents: async function() {
          return readAttendeeFreeEventsOptIn();
        },

        setAllowSkipReviewAttendeeFreeEvents: async function(allowSkipReviewAttendeeFreeEvents) {
          if (typeof allowSkipReviewAttendeeFreeEvents !== "boolean") {
            return { error: "allowSkipReviewAttendeeFreeEvents must be a boolean" };
          }
          Services.prefs.setBoolPref(PREF_ALLOW_SKIP_REVIEW_ATTENDEE_FREE_EVENTS, allowSkipReviewAttendeeFreeEvents);
          return { success: true, allowSkipReviewAttendeeFreeEvents };
        },
        // END ATTENDEE-FREE EVENT PREFERENCE METHODS

        // BEGIN FILTER SEND PREFERENCE METHODS
        getAllowFilterSendActions: async function() {
          return { allowFilterSendActions: isFilterSendAllowed() };
        },

        setAllowFilterSendActions: async function(allowFilterSendActions) {
          if (typeof allowFilterSendActions !== "boolean") {
            return { error: "allowFilterSendActions must be a boolean" };
          }
          Services.prefs.setBoolPref(PREF_ALLOW_FILTER_SEND_ACTIONS, allowFilterSendActions);
          return { success: true, allowFilterSendActions };
        },
        // END FILTER SEND PREFERENCE METHODS
        // BEGIN CONTACT WRITE PREFERENCE METHODS
        getAllowContactWrites: async function() {
          return { allowContactWrites: isContactWriteAllowed() };
        },

        setAllowContactWrites: async function(allowContactWrites) {
          if (typeof allowContactWrites !== "boolean") {
            return { error: "allowContactWrites must be a boolean" };
          }
          Services.prefs.setBoolPref(PREF_ALLOW_CONTACT_WRITES, allowContactWrites);
          return { success: true, allowContactWrites };
        },
        // END CONTACT WRITE PREFERENCE METHODS
        // BEGIN PRIVACY OPTIONS API
        getPrivacySettings: async function() {
          return {
            allowEncryptedMessages: isPrivacyOptInEnabled(PREF_ALLOW_ENCRYPTED_MESSAGES),
            allowAllCalendars: isPrivacyOptInEnabled(PREF_ALLOW_ALL_CALENDARS),
            allowAllAddressBooks: isPrivacyOptInEnabled(PREF_ALLOW_ALL_ADDRESS_BOOKS),
          };
        },

        setPrivacySettings: async function(allowEncryptedMessages, allowAllCalendars, allowAllAddressBooks) {
          if ([allowEncryptedMessages, allowAllCalendars, allowAllAddressBooks].some(value => typeof value !== "boolean")) {
            return { error: "Privacy settings must be booleans" };
          }
          Services.prefs.setBoolPref(PREF_ALLOW_ENCRYPTED_MESSAGES, allowEncryptedMessages);
          Services.prefs.setBoolPref(PREF_ALLOW_ALL_CALENDARS, allowAllCalendars);
          Services.prefs.setBoolPref(PREF_ALLOW_ALL_ADDRESS_BOOKS, allowAllAddressBooks);
          return { success: true };
        },
        // END PRIVACY OPTIONS API

        // BEGIN STABLE TOKEN OPTIONS
        getStableAuthToken: async function() {
          return { stableAuthToken: getStableAuthTokenPref() };
        },

        setStableAuthToken: async function(stableAuthToken) {
          if (typeof stableAuthToken !== "string") {
            return { error: "stableAuthToken must be a string" };
          }
          stableAuthToken = stableAuthToken.trim();
          if (stableAuthToken && !AUTH_TOKEN_PATTERN.test(stableAuthToken)) {
            return { error: "stableAuthToken must be empty or 64 lowercase hex characters" };
          }
          const restarted = await restartListener.call(this, () => {
            // Compare only after earlier restarts and startup settle. If
            // startup failed, saving the same setting can retry the bind.
            const alreadyApplied = globalThis.__tbMcpServer && stableAuthToken === globalThis.__tbMcpAppliedStableToken;
            if (alreadyApplied && stableAuthToken === getStableAuthTokenPref()) return false;
            if (stableAuthToken) {
              Services.prefs.setStringPref(PREF_STABLE_AUTH_TOKEN, stableAuthToken);
            } else {
              try { Services.prefs.clearUserPref(PREF_STABLE_AUTH_TOKEN); } catch { /* ignore */ }
            }
            return !alreadyApplied;
          }, "[MCP] Applying authentication token setting");
          return restarted.success ? { success: true, stableAuthToken } : restarted;
        },
        // END STABLE TOKEN OPTIONS

        generateAuthToken: async function() {
          return { authToken: generateAuthToken() };
        },

        getListenAll: async function() {
          let listenAll = false;
          try {
            listenAll = Services.prefs.getBoolPref(PREF_LISTEN_ALL, false);
          } catch { /* ignore */ }
          return { listenAll };
        },

        // BEGIN LISTEN ALL SETTER
        setListenAll: async function(listenAll) {
          if (typeof listenAll !== "boolean") {
            return { error: "listenAll must be a boolean" };
          }
          return await restartListener.call(this, () => {
            if (listenAll) {
              Services.prefs.setBoolPref(PREF_LISTEN_ALL, true);
            } else {
              try { Services.prefs.clearUserPref(PREF_LISTEN_ALL); } catch { /* ignore */ }
            }
          }, `[MCP] setListenAll called with: ${listenAll}`);
        },
        // END LISTEN ALL SETTER
      }
    };
  }

  onShutdown(isAppShutdown) {
    // BEGIN UNINSTALL LISTENER REMOVAL
    if (this._uninstallListener) {
      try { this._addonManager.removeAddonListener(this._uninstallListener); } catch { /* best effort */ }
      this._uninstallListener = null;
      this._addonManager = null;
    }
    // END UNINSTALL LISTENER REMOVAL
    // BEGIN SERVER SHUTDOWN
    if (this._serverLifecycle) this._serverLifecycle.shutdown = true;
    // A startup probe yields before publishing the running server. Cancel it
    // so its continuation stops its listener instead of publishing after unload.
    if (globalThis.__tbMcpStartup) {
      globalThis.__tbMcpStartup.cancelled = true;
      globalThis.__tbMcpStartup.cancelProbe?.();
      globalThis.__tbMcpStartup = null;
    }
    // Stop the HTTP server so the port is released
    if (globalThis.__tbMcpServer) {
      try { globalThis.__tbMcpServer.stop(() => {}); } catch { /* ignore */ }
      globalThis.__tbMcpServer = null;
      globalThis.__tbMcpAppliedStableToken = null;
    }
    stopConnectionInfoRefreshTimer();
    // Clear the start promise so a fresh start can occur on reload
    globalThis.__tbMcpStartPromise = null;
    // END SERVER SHUTDOWN

    // Always clean up the connection info file so stale tokens don't linger
    // (Inlined because getAPI() helpers are not in scope in onShutdown().)
    try {
      const tmpDir = Services.dirsvc.get("ProfD", Ci.nsIFile);
      tmpDir.append("gzx-mail-mcp");
      const connFile = tmpDir.clone();
      connFile.append("connection.json");
      if (connFile.exists()) {
        connFile.remove(false);
      }
    } catch {
      // Best-effort cleanup
    }

    // Always clean up temp attachment files (even on app shutdown) to avoid
    // leaving sensitive decoded attachments on disk.
    for (const tmpPath of _tempAttachFiles) {
      try {
        const f = Cc["@mozilla.org/file/local;1"].createInstance(Ci.nsIFile);
        f.initWithPath(tmpPath);
        if (f.exists()) f.remove(false);
      } catch {}
    }
    _tempAttachFiles.clear();
    if (isAppShutdown) return;
    resProto.setSubstitution("gzx-mail-mcp", null);
    Services.obs.notifyObservers(null, "startupcache-invalidate");
  }
};
