"use strict";

globalThis.GzxCalendar = (() => {
  const day = 86400000;
  const iso = ms => new Date(ms).toISOString();
  function parse(value, fallback) {
    if (value === undefined) return fallback;
    const ms = typeof value === "string" ? Date.parse(value) : NaN;
    if (!Number.isFinite(ms) || !/^\d{4}-\d\d-\d\dT(?:[01]\d|2[0-3]):\d\d(?::\d\d(?:\.\d{1,3})?)?(?:Z|[+-]\d\d:\d\d)$/.test(value) ||
        iso(Date.parse(value.slice(0, 10))).slice(0, 10) !== value.slice(0, 10)) {
      throw new Error("Use an ISO date-time with a UTC offset.");
    }
    return ms;
  }
  async function call(name, args, grants) {
    const ids = new Set(Array.isArray(grants?.calendarIds) ? grants.calendarIds : []);
    if (!ids.size) throw new Error("No calendars shared.");
    const api = browser.gzxCalendar;
    const calendars = (await api.listCalendars()).filter(c => ids.has(c.id));
    if (name === "listCalendars") return calendars;
    if (name !== "listEvents") throw new Error("Unknown calendar tool.");
    const targets = calendars.filter(c => !c.disabled && c.supportsEvents &&
      (args.calendarId === undefined || args.calendarId === c.id));
    if (!targets.length || targets.length > 20) throw new Error("Select an enabled shared event calendar.");
    const start = parse(args.startDate, Date.now());
    const end = parse(args.endDate, start + 30 * day);
    const limit = args.maxResults === undefined ? 100 : args.maxResults;
    if (!(end > start && end - start <= 31 * day) || !Number.isInteger(limit) || limit < 1 || limit > 500) {
      throw new Error("Use a positive range up to 31 days and 1–500 results.");
    }
    const events = [];
    for (const calendar of targets) {
      let rows;
      try {
        rows = await api.listEvents(calendar.id, start, end);
      } catch {
        throw new Error("Calendar query failed. Check provider availability or shorten the interval.");
      }
      for (const row of rows) {
        events.push({
          id: row.id, calendarId: calendar.id, calendarName: calendar.name,
          title: row.title, location: row.location, allDay: row.allDay,
          startDate: iso(row.start),
          // calendar_agenda represents the last all-day date as inclusive.
          endDate: iso(row.allDay ? Math.max(row.start, row.end - day) : row.end),
          recurrenceId: row.recurrence === null ? null : iso(row.recurrence),
          status: row.status.toLowerCase(), myParticipationStatus: row.myParticipationStatus,
          exchangeBusyStatus: row.exchangeBusyStatus.toUpperCase(),
          showAs: row.transparency === "TRANSPARENT" || row.exchangeBusyStatus === "FREE" ? "free" : "busy"
        });
      }
    }
    return events.sort((a, b) => Date.parse(a.startDate) - Date.parse(b.startDate)).slice(0, limit);
  }
  return { names: ["listCalendars", "listEvents"], call };
})();
