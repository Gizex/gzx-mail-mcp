"use strict";

// Thunderbird 162 has no calendar MailExtension API. Only convert native
// calendar objects to data here. The background script handles all MCP logic.
var gzxCalendar = class extends ExtensionCommon.ExtensionAPI {
  getAPI() {
    const { cal } = ChromeUtils.importESModule("resource:///modules/calendar/calUtils.sys.mjs");
    const toCal = ms => cal.dtz.jsDateToDateTime(new Date(ms), cal.dtz.defaultTimezone);
    function instant(date) {
      if (date.isDate) return Date.UTC(date.year, date.month, date.day);
      if (date.timezone.isFloating) {
        date = date.clone();
        date.timezone = cal.dtz.defaultTimezone;
      }
      return date.nativeTime / 1000;
    }
    return {
      gzxCalendar: {
        async listCalendars() {
          return cal.manager.getCalendars().map(c => ({
            id: c.id, name: c.name, type: c.type, readOnly: c.readOnly,
            disabled: !!c.getProperty("disabled"),
            supportsEvents: c.getProperty("capabilities.events.supported") !== false,
            supportsTasks: c.getProperty("capabilities.tasks.supported") !== false
          }));
        },
        async listEvents(calendarId, startMs, endMs) {
          const c = cal.manager.getCalendarById(calendarId);
          if (!c || c.getProperty("disabled") || c.getProperty("capabilities.events.supported") === false ||
              !(endMs > startMs && endMs - startMs <= 31 * 86400000)) {
            throw new Error("Invalid calendar or interval.");
          }
          const flags = Ci.calICalendar.ITEM_FILTER_TYPE_EVENT | Ci.calICalendar.ITEM_FILTER_CLASS_OCCURRENCES;
          const items = await c.getItemsAsArray(flags, 501, toCal(startMs), toCal(endMs));
          if (items.length > 500) throw new Error("Too many events.");
          return items.map(item => {
            if (item.calendar?.id !== calendarId || (item.recurrenceInfo && !item.recurrenceId)) {
              throw new Error("Unexpected calendar or unexpanded recurrence.");
            }
            return {
              id: item.id, title: (item.title || "").slice(0, 256),
              start: instant(item.startDate), end: instant(item.endDate),
              allDay: item.startDate.isDate,
              recurrence: item.recurrenceId ? instant(item.recurrenceId) : null,
              location: (item.getProperty("LOCATION") || "").slice(0, 256),
              status: item.getProperty("STATUS") || "",
              transparency: item.getProperty("TRANSP") || "",
              exchangeBusyStatus: item.getProperty("X-MICROSOFT-CDO-BUSYSTATUS") || "",
              myParticipationStatus: cal.itip.getInvitedAttendee(item, c)?.participationStatus || ""
            };
          });
        }
      }
    };
  }
};
