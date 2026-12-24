            function listCalendars() {
              if (!cal) {
                return { error: "Calendar not available" };
              }
              try {
                return cal.manager.getCalendars().map(c => ({
                  id: c.id,
                  name: c.name,
                  type: c.type,
                  readOnly: c.readOnly,
                  disabled: !!c.getProperty("disabled"),
                  supportsEvents: c.getProperty("capabilities.events.supported") !== false,
                  supportsTasks: c.getProperty("capabilities.tasks.supported") !== false,
                }));
              } catch (e) {
                return { error: e.toString() };
              }
            }

            // BEGIN REFRESH CALENDAR TOOL
            const calendarRefreshInFlight = new Map();

            function startCalendarSync(calendar, { settle, reportError, addCleanup }) {
              const isThisCalendar = c => !c || c.id === calendar.id;
              const observer = {
                QueryInterface: ChromeUtils.generateQI(["calIObserver"]),
                onStartBatch() {},
                onEndBatch() {},
                onLoad(aCalendar) {
                  if (isThisCalendar(aCalendar)) settle({ status: "loaded" });
                },
                onAddItem() {},
                onModifyItem() {},
                onDeleteItem() {},
                onError(aCalendar, errNo, message) {
                  if (isThisCalendar(aCalendar)) {
                    // Errors may be nonfatal. A later load preserves the last
                    // error as a warning; no completion makes the wait an error.
                    reportError(message || `calendar error 0x${(Number(errNo) >>> 0).toString(16)}`);
                  }
                },
                onPropertyChanged() {},
                onPropertyDeleting() {},
              };
              addCleanup(() => calendar.removeObserver(observer));
              // Cached providers can load synchronously inside refresh().
              calendar.addObserver(observer);
              return calendar.refresh();
            }

            async function syncOneCalendar(calendar, timeoutMs) {
              const started = Date.now();
              const outcome = await waitForRefresh(calendarRefreshInFlight, calendar.id, timeoutMs,
                lifecycle => startCalendarSync(calendar, lifecycle));
              const result = {
                success: outcome.status === "loaded",
                calendarId: calendar.id,
                name: calendar.name,
                type: calendar.type,
                status: outcome.status,
                elapsedMs: Date.now() - started,
              };
              if (outcome.joinedInFlight) result.joinedInFlight = true;
              if (outcome.error) result.error = outcome.error;
              if (outcome.warning) result.warning = outcome.warning;
              return result;
            }

            async function refreshCalendar(calendarId, timeoutMs) {
              if (!cal) return { error: "Calendar not available" };
              try {
                if (Services.io.offline) return { success: false, status: "error", error: REFRESH_OFFLINE_ERROR };
                const timeout = clampRefreshTimeout(timeoutMs);
                const calendars = getEnabledCalendars(calendarId);
                if (calendarId) {
                  const calendar = calendars[0];
                  if (!calendar.canRefresh) {
                    return { success: true, calendarId: calendar.id, name: calendar.name, type: calendar.type, skipped: "calendar has no server to sync" };
                  }
                  return await syncOneCalendar(calendar, timeout);
                }
                const targets = calendars.filter(c => c.canRefresh);
                if (targets.length === 0) return { error: "No enabled calendars that support refresh" };
                const results = await Promise.all(targets.map(c => syncOneCalendar(c, timeout)));
                return { success: results.every(r => r.success), scope: "all", results };
              } catch (e) {
                return { error: e.toString() };
              }
            }
            // END REFRESH CALENDAR TOOL

            // BEGIN ENABLED CALENDARS HELPER
            function getEnabledCalendars(calendarId) {
              const calendars = cal.manager.getCalendars();
              if (calendarId) {
                const calendar = calendars.find(c => c.id === calendarId);
                if (!calendar) throw new Error(`Calendar not found: ${calendarId}`);
                if (calendar.getProperty("disabled")) {
                  throw new Error(`Calendar "${calendar.name}" is disabled. Enable it in Thunderbird's calendar properties and retry.`);
                }
                return [calendar];
              }
              // Thunderbird creates Home disabled. Storage getItems then returns
              // an empty stream even though addItem/getItem can still succeed.
              // Do not mistake that state for an empty calendar or enable it here.
              const enabled = calendars.filter(c => !c.getProperty("disabled"));
              if (calendars.length && !enabled.length) {
                throw new Error("All calendars are disabled. Enable a calendar in Thunderbird's calendar properties and retry.");
              }
              return enabled;
            }

            // END ENABLED CALENDARS HELPER

            // Calendar IDs are single cal-address values, unlike mail display
            // headers. Do not use extractAddressEmail or event-supplied identity hints.
            function normalizeCalendarEmail(value) {
              return typeof value === "string" ? value.replace(/^mailto:/i, "").toLowerCase() : "";
            }

            function getCalendarIdentity(calendar) {
              try {
                const identity = calendar.getProperty("imip.identity");
                if (MAILBOX_ADDRESS_PATTERN.test(normalizeCalendarEmail(identity?.email))) return identity;
                const key = calendar.getProperty("imip.identity.key");
                const configured = key ? MailServices.accounts.getIdentity(key) : null;
                if (MAILBOX_ADDRESS_PATTERN.test(normalizeCalendarEmail(configured?.email))) return configured;
                const email = normalizeCalendarEmail(calendar.getProperty("organizerId"));
                return MAILBOX_ADDRESS_PATTERN.test(email) ? { email } : null;
              } catch {
                return null;
              }
            }

            // One write guard for both update/delete paths. Inspect the stored
            // series before a replacement list or recurrence can erase attendees.
            function assertEventWriteAllowed(event, calendar, occurrence = null, attendees) {
              const blocked = isSkipReviewBlocked();
              if (!blocked && attendees == null) return;
              const items = [];
              const ownEmail = normalizeCalendarEmail(getCalendarIdentity(calendar)?.email);
              let existing;
              let hasOtherAttendees;
              try {
                // A provider lookup/scan may return a proxy or exception first.
                const series = event.parentItem || event;
                items.push(series);
                if (series !== event) items.push(event);
                if (occurrence) {
                  if (!items.includes(occurrence)) items.push(occurrence);
                } else if (series.recurrenceInfo) {
                  for (const id of series.recurrenceInfo.getExceptionIds()) {
                    const exception = series.recurrenceInfo.getExceptionFor(id);
                    if (!exception) throw new Error("Missing exception");
                    items.push(exception);
                  }
                }
                existing = items.flatMap(item => {
                  const values = item.getAttendees();
                  if (!Array.isArray(values)) throw new Error("Unreadable attendees");
                  return values;
                });
                hasOtherAttendees = existing.some(attendee =>
                  !ownEmail || normalizeCalendarEmail(attendee?.id) !== ownEmail);
              } catch {
                throw new Error(blocked
                  ? `${ATTENDEE_REVIEW_ERROR} Could not verify the event's attendees or exceptions.`
                  : "Cannot manage attendees: could not verify the event's attendees or exceptions.");
              }
              if (blocked && (attendees?.length > 0 || hasOtherAttendees)) {
                throw new Error(ATTENDEE_REVIEW_ERROR);
              }
              if (attendees != null) {
                for (const item of items) {
                  if (item.organizer && (!ownEmail || normalizeCalendarEmail(item.organizer.id) !== ownEmail)) {
                    throw new Error("Cannot manage attendees: the calendar identity is not the event organizer.");
                  }
                }
                if (!ownEmail && (attendees.length > 0 || existing.length > 0)) {
                  throw new Error("Cannot manage attendees without a calendar identity.");
                }
              }
            }

            function buildAttendee(entry, existing) {
              if (!entry || typeof entry.email !== "string" || /[\x00-\x1f\x7f-\x9f]/.test(entry.email)) {
                throw new Error("Attendee email must be an email address without control characters");
              }
              const email = entry.email.replace(/^mailto:/i, "");
              // One plain mailbox only: no display-address syntax, URI headers,
              // or arbitrary URI schemes. Keep the optional mailto: prefix.
              if (!MAILBOX_ADDRESS_PATTERN.test(email)) {
                throw new Error("Attendee email must be a single email address (optionally prefixed with mailto:)");
              }
              if (entry.name != null && (typeof entry.name !== "string" || /[\x00-\x1f\x7f-\x9f]/.test(entry.name))) {
                throw new Error("Attendee name must be a string without control characters");
              }
              if (entry.role != null && entry.role !== "required" && entry.role !== "optional") {
                throw new Error("Attendee role must be required or optional");
              }
              const attendee = existing ? existing.clone() : new CalAttendee();
              if (!existing) {
                attendee.id = `mailto:${email}`;
                attendee.role = "REQ-PARTICIPANT";
                attendee.participationStatus = "NEEDS-ACTION";
              }
              if (entry.name != null) attendee.commonName = entry.name;
              if (entry.role != null) attendee.role = entry.role === "optional" ? "OPT-PARTICIPANT" : "REQ-PARTICIPANT";
              return attendee;
            }

            // OWL's addItem/modifyItem strip attendees unless the event's
            // organizer.id matches the calendar's organizerId property (its
            // heuristic for "new meeting we organise" vs "moved invitation",
            // which Exchange doesn't support). Initialize missing organizers
            // from the calendar identity; never replace an existing organizer.
            function ensureOrganizer(event, targetCalendar) {
              if (event.organizer || event.getAttendees().length === 0) return;
              const identity = getCalendarIdentity(targetCalendar);
              if (!identity?.email) throw new Error("Cannot manage attendees without a calendar identity.");
              const organizerEmail = `mailto:${normalizeCalendarEmail(identity.email)}`;
              if (!targetCalendar.getProperty("organizerId")) {
                targetCalendar.setProperty("organizerId", organizerEmail);
              }
              const organizer = new CalAttendee();
              organizer.id = organizerEmail;
              organizer.commonName = identity.fullName || identity.email;
              organizer.isOrganizer = true;
              organizer.role = "CHAIR";
              organizer.participationStatus = "ACCEPTED";
              event.organizer = organizer;
            }

            async function createEvent(title, startDate, endDate, location, description, calendarId, allDay, skipReview, status, showAs, categories, onlineMeeting, recurrence, attendees, reminders) {
              if (!cal || !CalEvent) {
                return { error: "Calendar module not available" };
              }
              const reminderResult = normalizeReminders(reminders);
              if (reminderResult.error) return { error: reminderResult.error };
              if (reminderResult.minutes.length > 0 && !CalAlarm) {
                return { error: "Reminders are not available in this Thunderbird version" };
              }
              if (attendees != null && !Array.isArray(attendees)) return { error: "attendees must be an array" };
              const hasAttendees = attendees?.length > 0;
              if (isSkipReviewBlocked()) {
                if (hasAttendees) return { error: ATTENDEE_REVIEW_ERROR };
                if (skipReview && !readAttendeeFreeEventsOptIn().allowSkipReviewAttendeeFreeEvents) {
                  return { error: "User preference blocks skipReview. Retry with skipReview: false (or omitted) to open the review dialog instead." };
                }
              }
              try {
                const win = Services.wm.getMostRecentWindow("mail:3pane");
                if (!win && !skipReview) {
                  return { error: "No Thunderbird window found" };
                }
                if (!skipReview && hasAttendees && typeof win.doTransaction !== "function") {
                  return { error: EVENT_INVITATION_SAVE_ERROR };
                }

                const startJs = new Date(startDate);
                if (isNaN(startJs.getTime())) {
                  return { error: `Invalid startDate: ${startDate}` };
                }

                let endJs = endDate ? new Date(endDate) : null;
                if (endDate && (!endJs || isNaN(endJs.getTime()))) {
                  return { error: `Invalid endDate: ${endDate}` };
                }

                if (endJs) {
                  if (allDay) {
                    const startDay = new Date(startJs.getFullYear(), startJs.getMonth(), startJs.getDate());
                    const endDay = new Date(endJs.getFullYear(), endJs.getMonth(), endJs.getDate());
                    if (endDay.getTime() < startDay.getTime()) {
                      return { error: "endDate must not be before startDate" };
                    }
                  } else if (endJs.getTime() <= startJs.getTime()) {
                    return { error: "endDate must be after startDate" };
                  }
                }

                const event = new CalEvent();
                event.title = title;

                if (allDay) {
                  const startDt = cal.createDateTime();
                  startDt.resetTo(startJs.getFullYear(), startJs.getMonth(), startJs.getDate(), 0, 0, 0, cal.dtz.floating);
                  startDt.isDate = true;
                  event.startDate = startDt;

                  const endDt = cal.createDateTime();
                  if (endJs) {
                    endDt.resetTo(endJs.getFullYear(), endJs.getMonth(), endJs.getDate(), 0, 0, 0, cal.dtz.floating);
                    endDt.isDate = true;
                    // iCal DTEND is exclusive — bump if same as start
                    if (endDt.compare(startDt) <= 0) {
                      const bumpedEnd = new Date(endJs.getFullYear(), endJs.getMonth(), endJs.getDate());
                      bumpedEnd.setDate(bumpedEnd.getDate() + 1);
                      endDt.resetTo(
                        bumpedEnd.getFullYear(),
                        bumpedEnd.getMonth(),
                        bumpedEnd.getDate(),
                        0,
                        0,
                        0,
                        cal.dtz.floating
                      );
                      endDt.isDate = true;
                    }
                  } else {
                    const defaultEnd = new Date(startJs.getTime());
                    defaultEnd.setDate(defaultEnd.getDate() + 1);
                    endDt.resetTo(
                      defaultEnd.getFullYear(),
                      defaultEnd.getMonth(),
                      defaultEnd.getDate(),
                      0,
                      0,
                      0,
                      cal.dtz.floating
                    );
                    endDt.isDate = true;
                  }
                  event.endDate = endDt;
                } else {
                  event.startDate = cal.dtz.jsDateToDateTime(startJs, cal.dtz.defaultTimezone);
                  if (endJs) {
                    event.endDate = cal.dtz.jsDateToDateTime(endJs, cal.dtz.defaultTimezone);
                  } else {
                    const defaultEnd = new Date(startJs.getTime() + 3600000);
                    event.endDate = cal.dtz.jsDateToDateTime(defaultEnd, cal.dtz.defaultTimezone);
                  }
                }

                if (location) event.setProperty("LOCATION", location);
                if (description) event.setProperty("DESCRIPTION", description);
                if (showAs !== undefined && showAs !== null && showAs !== "busy" && showAs !== "free") {
                  return { error: `Invalid showAs: "${showAs}". Expected "busy" or "free".` };
                }
                // STATUS: explicit param wins; otherwise derive from showAs so Thunderbird renders busy=solid, free=hatched
                const effectiveStatus = (status !== undefined && status !== null && status !== "")
                  ? status
                  : (showAs === "free" ? "tentative" : "confirmed");
                const normalizedStatus = normalizeEventStatus(effectiveStatus);
                if (!normalizedStatus) {
                  return { error: `Invalid status: "${effectiveStatus}". Expected tentative, confirmed, or cancelled.` };
                }
                event.setProperty("STATUS", normalizedStatus);
                event.setProperty("TRANSP", showAs === "free" ? "TRANSPARENT" : "OPAQUE");
                if (categories && categories.length > 0) event.setCategories(categories);
                if (onlineMeeting) event.setProperty("X-ONLINE-MEETING-PROVIDER", "TeamsForBusiness");

                if (recurrence) {
                  try {
                    setRecurrenceOnItem(event, recurrence);
                  } catch (re) {
                    return { error: `Invalid recurrence rule: ${re.toString()}` };
                  }
                }
                if (hasAttendees) {
                  for (const entry of attendees) event.addAttendee(buildAttendee(entry));
                }
                // Find target calendar
                const calendars = getEnabledCalendars(calendarId);
                let targetCalendar = null;
                if (calendarId) {
                  targetCalendar = calendars[0];
                  if (targetCalendar.readOnly) {
                    return { error: `Calendar is read-only: ${targetCalendar.name}` };
                  }
                } else {
                  targetCalendar = calendars.find(c => !c.readOnly);
                  if (!targetCalendar) {
                    return { error: "No writable calendar found" };
                  }
                }

                event.calendar = targetCalendar;
                if (reminders != null) assertReminderCapabilities(targetCalendar, reminderResult.minutes);
                for (const minutes of reminderResult.minutes) {
                  event.addAlarm(buildReminderAlarm(minutes));
                }
                ensureOrganizer(event, targetCalendar);

                if (skipReview) {
                  await targetCalendar.addItem(event);
                  return { success: true, message: `Event "${title}" added to calendar "${targetCalendar.name}"` };
                }

                const args = {
                  calendarEvent: event,
                  calendar: targetCalendar,
                  mode: "new",
                  inTab: false,
                  onOk(item, calendar, originalItem, listener, extResponse = null) {
                    const isModification = !!item.id;
                    const previous = isModification ? originalItem : null;
                    if (typeof win.doTransaction === "function") {
                      return win.doTransaction(isModification ? "modify" : "add", item, calendar, previous, listener, extResponse);
                    }
                    if (item.getAttendees().length > 0 || previous?.getAttendees().length > 0) {
                      throw new Error(EVENT_INVITATION_SAVE_ERROR);
                    }
                    const save = isModification ? calendar.modifyItem(item, previous) : calendar.addItem(item);
                    return save.then(savedItem => listener?.onTransactionComplete?.(savedItem, previous));
                  },
                };

                win.openDialog(
                  "chrome://calendar/content/calendar-event-dialog.xhtml",
                  "_blank",
                  "centerscreen,chrome,titlebar,toolbar,resizable",
                  args
                );

                return { success: true, message: `Event dialog opened for "${title}" on calendar "${targetCalendar.name}"` };
              } catch (e) {
                return { error: e.toString() };
              }
            }

            async function getCalendarItems(calendar, rangeStart, rangeEnd) {
              const FILTER_EVENT = 1 << 3;
              if (typeof calendar.getItemsAsArray === "function") {
                return await calendar.getItemsAsArray(FILTER_EVENT, 0, rangeStart, rangeEnd);
              }
              // Fallback for older Thunderbird versions using ReadableStream
              const items = [];
              const stream = cal.iterate.streamValues(calendar.getItems(FILTER_EVENT, 0, rangeStart, rangeEnd));
              for await (const chunk of stream) {
                for (const i of chunk) items.push(i);
              }
              return items;
            }

            function calDateToISO(dt) {
              if (!dt) return null;
              try { return new Date(dt.nativeTime / 1000).toISOString(); }
              catch { return dt.icalString || null; }
            }

            // Validate `reminders` (minutes before start). Returns
            // { minutes } (unique, largest first) or { error }.
            function normalizeReminders(reminders) {
              if (reminders === undefined || reminders === null) return { minutes: [] };
              if (!Array.isArray(reminders)) {
                return { error: "reminders must be an array of whole minutes before the event start" };
              }
              if (reminders.length > MAX_REMINDERS) {
                return { error: `reminders accepts at most ${MAX_REMINDERS} entries` };
              }
              for (let i = 0; i < reminders.length; i++) {
                const m = reminders[i];
                if (typeof m !== "number" || !Number.isInteger(m) || m < 0 || m > MAX_REMINDER_MINUTES) {
                  return { error: `reminders[${i}] must be a whole number of minutes between 0 and ${MAX_REMINDER_MINUTES}` };
                }
              }
              return { minutes: [...new Set(reminders)].sort((a, b) => b - a) };
            }

            // One DISPLAY alarm firing `minutes` before the event start (0 = at start).
            function buildReminderAlarm(minutes) {
              const alarm = new CalAlarm();
              alarm.action = "DISPLAY";
              alarm.related = Ci.calIAlarm.ALARM_RELATED_START;
              const offset = cal.createDuration();
              offset.inSeconds = minutes === 0 ? 0 : -minutes * 60;
              alarm.offset = offset;
              return alarm;
            }

            // updateEvent's `reminders`, with the same convention as `categories` and
            // `attendees`: omitted/null keeps the existing alarms ({ minutes: null }),
            // an array replaces the managed subset, and [] clears that subset.
            function normalizeReminderUpdate(reminders) {
              if (reminders === undefined || reminders === null) return { minutes: null };
              return normalizeReminders(reminders);
            }

            // Listing and replacement must agree on exactly which alarms we manage.
            function isManagedReminder(alarm) {
              return alarm.action === "DISPLAY"
                && alarm.related === Ci.calIAlarm.ALARM_RELATED_START
                && Number.isFinite(alarm.offset?.inSeconds)
                && alarm.offset.inSeconds <= 0;
            }

            // Check only requested reminder changes, before replacing any alarms
            // or initializing an organizer (which can write calendar properties).
            function assertReminderCapabilities(calendar, minutes, retainedCount = 0) {
              const maxCount = calendar.getProperty("capabilities.alarms.maxCount");
              if (Number.isInteger(maxCount) && maxCount >= 0 && retainedCount + minutes.length > maxCount) {
                throw new Error(`Calendar "${calendar.name}" allows at most ${maxCount} alarms; ${retainedCount} retained alarms plus ${minutes.length} requested reminders exceed that limit.`);
              }
              if (minutes.length > 0) {
                const actions = calendar.getProperty("capabilities.alarms.actionValues");
                if (Array.isArray(actions) && !actions.includes("DISPLAY")) {
                  throw new Error(`Calendar "${calendar.name}" does not support DISPLAY reminders.`);
                }
              }
            }

            // Keep full alarm records from the item clone, including provider
            // metadata. A failed read must abort the update, never act like [].
            function applyReminderChanges(targetItem, minutes, changes, calendar) {
              if (minutes === null) return;
              const retained = targetItem.getAlarms().filter(alarm => !isManagedReminder(alarm));
              assertReminderCapabilities(calendar, minutes, retained.length);
              targetItem.clearAlarms();
              for (const alarm of retained) targetItem.addAlarm(alarm);
              for (const m of minutes) targetItem.addAlarm(buildReminderAlarm(m));
              changes.push("reminders");
            }

            // Only stored alarms in the managed subset are listed. Rounding here
            // never rewrites an existing alarm during an unrelated edit.
            function reminderMinutesOf(item) {
              const minutes = new Set();
              for (const alarm of item.getAlarms()) {
                if (isManagedReminder(alarm)) minutes.add(Math.round(-alarm.offset.inSeconds / 60) || 0);
              }
              return [...minutes].sort((a, b) => b - a);
            }

            // VEVENT STATUS values per iCal RFC 5545 § 3.8.1.11.
            const VEVENT_STATUS_MAP = {
              tentative: "TENTATIVE",
              confirmed: "CONFIRMED",
              cancelled: "CANCELLED",
              canceled: "CANCELLED",
            };
            function normalizeEventStatus(status) {
              if (status === undefined || status === null) return null;
              return VEVENT_STATUS_MAP[String(status).trim().toLowerCase()] || null;
            }

            function formatAttendee(att) {
              if (!att) return null;
              return {
                id: att.id || "",
                commonName: att.commonName || "",
                participationStatus: att.participationStatus || "",
                role: att.role || "",
              };
            }

            // The organizer is not an attendee: PARTSTAT and ROLE don't apply.
            function formatOrganizer(org) {
              if (!org) return null;
              return {
                id: org.id || "",
                commonName: org.commonName || "",
              };
            }

            // Normalize a user-supplied RRULE string: trim, accept an optional
            // case-insensitive "RRULE:" prefix, require a FREQ part (RFC 5545
            // makes it mandatory; without it libical fails opaquely or yields a
            // never-firing rule), and reject FREQ=SECONDLY / FREQ=MINUTELY
            // upfront -- Thunderbird's rrule engine parses them but generates
            // no occurrences, so accepting them would silently create a
            // never-firing recurrence. Returns the full "RRULE:..." line.
            // Throws on empty or unsupported rules.
            function normalizeRRule(recurrence) {
              // Check the original input: trim() would hide leading/trailing
              // CR/LF, and an RRULE must never introduce another iCal line.
              if (typeof recurrence !== "string" || /[\x00-\x1f\x7f-\x9f]/.test(recurrence)) {
                throw new Error("Recurrence rule must be a string without control characters");
              }
              const body = String(recurrence).trim().replace(/^rrule:/i, "").trim();
              if (!body) throw new Error("Empty recurrence rule");
              const parts = new Set();
              for (const part of body.split(";")) {
                const match = /^(FREQ|UNTIL|COUNT|INTERVAL|BYSECOND|BYMINUTE|BYHOUR|BYDAY|BYMONTHDAY|BYYEARDAY|BYWEEKNO|BYMONTH|BYSETPOS|WKST)=([A-Z0-9+-]+(?:,[A-Z0-9+-]+)*)$/i.exec(part);
                if (!match || parts.has(match[1].toUpperCase())) {
                  throw new Error("Invalid or duplicate recurrence rule part");
                }
                parts.add(match[1].toUpperCase());
              }
              if (parts.has("COUNT") && parts.has("UNTIL")) {
                throw new Error("Recurrence rule cannot combine COUNT and UNTIL");
              }
              const m = /(?:^|;)FREQ=([^;]*)/i.exec(body);
              if (!m) throw new Error("Recurrence rule must contain a FREQ part (e.g. FREQ=WEEKLY)");
              const freq = m[1].toUpperCase();
              if (freq === "SECONDLY" || freq === "MINUTELY") {
                throw new Error(`FREQ=${freq} is not supported: Thunderbird's recurrence engine generates no occurrences for it`);
              }
              if (!["HOURLY", "DAILY", "WEEKLY", "MONTHLY", "YEARLY"].includes(freq)) {
                throw new Error("Invalid recurrence FREQ");
              }
              return "RRULE:" + body.toUpperCase();
            }

            // Build a calIRecurrenceInfo from an iCal RRULE string and attach it
            // to `item`. Passing "" or null clears any existing recurrence. The
            // "RRULE:" prefix is optional. Throws on invalid rules. Note: this
            // replaces the whole calIRecurrenceInfo, so any existing EXDATEs or
            // modified occurrences (exceptions) on the item are discarded.
            function setRecurrenceOnItem(item, recurrence) {
              if (recurrence === "" || recurrence === null) {
                item.recurrenceInfo = null;
                return;
              }
              const line = normalizeRRule(recurrence);
              const fm = /(?:^|[:;])FREQ=([^;]*)/i.exec(line);
              if (item.startDate && item.startDate.isDate && fm && fm[1].toUpperCase() === "HOURLY") {
                throw new Error("FREQ=HOURLY cannot be applied to an all-day event: a date-only start cannot expand a sub-daily frequency");
              }
              // Both APIs parse through Thunderbird's recurrence engine. Do
              // not save the text if parsing throws or yields no valid rule.
              let ritem;
              if (typeof cal.createRecurrenceRule === "function") {
                ritem = cal.createRecurrenceRule(line);
              } else {
                ritem = Cc["@mozilla.org/calendar/recurrence-rule;1"]
                  .createInstance(Ci.calIRecurrenceRule);
                ritem.icalString = line;
              }
              if (!ritem || ritem.type !== fm[1]) {
                throw new Error("Thunderbird could not parse the recurrence rule");
              }
              const rinfo = Cc["@mozilla.org/calendar/recurrence-info;1"]
                .createInstance(Ci.calIRecurrenceInfo);
              rinfo.item = item;
              rinfo.appendRecurrenceItem(ritem);
              item.recurrenceInfo = rinfo;
            }

            // Return the first RRULE on `item` without its "RRULE:" prefix, or
            // null if the event is not recurring / has no RRULE among its items
            // (e.g. RDATE-only recurrences). Occurrence proxies produced by the
            // listEvents recurrence expansion carry the rule on their
            // parentItem, not on themselves.
            function extractRRuleFromItem(item) {
              const rinfo = (item.parentItem || item).recurrenceInfo;
              if (!rinfo) return null;
              try {
                const rules = rinfo.getRecurrenceItems();
                for (const r of rules) {
                  if (r && typeof r.icalString === "string") {
                    const line = r.icalString.replace(/\r?\n$/, "");
                    if (line.startsWith("RRULE:")) return line.slice("RRULE:".length);
                  }
                }
              } catch (e) {
                console.warn("gzx-mail-mcp: RRULE extraction failed for", item.id || item.title, e);
              }
              return null;
            }

            function exchangeBusyStatus(item) {
              return String(item.getProperty("X-MICROSOFT-CDO-BUSYSTATUS") || "").toUpperCase();
            }

            function eventIsFree(item) {
              const status = exchangeBusyStatus(item);
              return status !== "OOF" && status !== "OUTOFOFFICE" && item.getProperty("TRANSP") === "TRANSPARENT";
            }

            function formatEvent(item, calendar) {
              const allDay = item.startDate ? item.startDate.isDate : false;
              // For all-day events, iCal DTEND is exclusive. Convert to inclusive
              // (last day of event) so the API is intuitive and round-trips correctly.
              let endDateISO = calDateToISO(item.endDate);
              if (allDay && item.endDate) {
                try {
                  const raw = new Date(item.endDate.nativeTime / 1000);
                  raw.setUTCDate(raw.getUTCDate() - 1);
                  endDateISO = raw.toISOString();
                } catch { /* keep raw value */ }
              }
              const result = {
                id: item.id,
                calendarId: calendar.id,
                calendarName: calendar.name,
                title: item.title || "",
                startDate: calDateToISO(item.startDate),
                endDate: endDateISO,
                location: item.getProperty("LOCATION") || "",
                description: item.getProperty("DESCRIPTION") || "",
                // VEVENT STATUS (tentative/confirmed/cancelled). Empty string
                // when the event has no explicit status (iCal spec treats this
                // as implicit -- Thunderbird renders it like confirmed).
                status: (item.getProperty("STATUS") || "").toLowerCase(),
                showAs: eventIsFree(item) ? "free" : "busy",
                exchangeBusyStatus: exchangeBusyStatus(item),
                categories: item.getCategories(),
                onlineMeetingURL: item.getProperty("X-MICROSOFT-SKYPETEAMSMEETINGURL") || null,
                allDay,
                isRecurring: !!(item.parentItem || item).recurrenceInfo,
                recurrence: extractRRuleFromItem(item),
              };
              try {
                result.reminders = reminderMinutesOf(item);
              } catch { result.reminders = []; }
              // Occurrences of recurring events share the parent's id.
              // Include recurrenceId so callers can distinguish them.
              if (item.recurrenceId) {
                result.recurrenceId = calDateToISO(item.recurrenceId);
              }
              // Organizer + attendees + my own participation status, so callers
              // can filter out DECLINED invites (e.g. ghost events kept on the
              // server but no longer attended).
              try {
                result.organizer = formatOrganizer(item.organizer);
              } catch { result.organizer = null; }
              try {
                const atts = (typeof item.getAttendees === "function" ? item.getAttendees() : []) || [];
                result.attendeeCount = atts.length;
                result.attendees = atts.slice(0, MAX_EVENT_ATTENDEES).map(formatAttendee).filter(Boolean);
              } catch { result.attendees = []; result.attendeeCount = 0; }
              try {
                const me = cal.itip && typeof cal.itip.getInvitedAttendee === "function"
                  ? cal.itip.getInvitedAttendee(item, calendar)
                  : null;
                result.myParticipationStatus = me ? (me.participationStatus || "") : "";
              } catch (e) {
                console.warn("gzx-mail-mcp: getInvitedAttendee failed for", item.id || item.title, e);
                result.myParticipationStatus = "";
              }
              return result;
            }
