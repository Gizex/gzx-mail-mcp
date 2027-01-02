            async function listEvents(calendarId, startDate, endDate, maxResults, availability = false) {
              if (!cal) {
                return { error: "Calendar not available" };
              }
              try {
                const targets = getEnabledCalendars(calendarId).filter(c =>
                  !availability || c.getProperty("capabilities.events.supported") !== false);
                if (availability) {
                  if (!targets.length) return { error: "No enabled event calendars" };
                  for (const date of [startDate, endDate]) {
                    if (!/^\d{4}-\d{2}-\d{2}T(?:[01]\d|2[0-3]):\d{2}(?::\d{2}(?:\.\d{1,3})?)?(?:Z|[+-]\d{2}:\d{2})$/.test(date) ||
                        new Date(date.slice(0, 10)).toISOString().slice(0, 10) !== date.slice(0, 10)) {
                      return { error: "Expected ISO date-time with Z or UTC offset" };
                    }
                  }
                }
                const startJs = startDate ? new Date(startDate) : new Date();
                if (isNaN(startJs.getTime())) return { error: `Invalid startDate: ${startDate}` };
                const endJs = endDate ? new Date(endDate) : new Date(startJs.getTime() + 30 * 86400000);
                if (isNaN(endJs.getTime())) return { error: `Invalid endDate: ${endDate}` };

                if (availability && (endJs <= startJs || endJs - startJs > 31 * 86400000)) {
                  return { error: "Availability requires a positive range up to 31 days" };
                }
                const rangeStart = cal.dtz.jsDateToDateTime(startJs, cal.dtz.defaultTimezone);
                const rangeEnd = cal.dtz.jsDateToDateTime(endJs, cal.dtz.defaultTimezone);
                const limit = Math.min(Math.max(Math.floor(maxResults || 100), 1), 500);

                // Two-phase query to correctly handle recurring events.
                //
                // The FILTER_OCCURRENCES flag is intended to make the storage layer
                // expand recurring masters and return individual occurrences within the
                // date range. In practice this does not work for offline-backed calendars
                // (e.g. OWL/Exchange): recurring masters are stored with event_start set
                // to their original first occurrence date, which is typically outside the
                // queried range, so a date-range query never returns them and the manual
                // expansion at the call site never runs.
                //
                // Fix — Phase 1: fetch non-recurring events and modified-occurrence
                // exceptions within the date range (their event_start is inside the
                // range). Phase 2: fetch ALL recurring masters without a date filter,
                // then expand each with recurrenceInfo.getOccurrences() and keep only
                // occurrences that fall within the queried range.
                const FILTER_EVENT = 1 << 3;
                const results = [];
                const collect = (item, calendar) => {
                  if (!availability) return results.push(formatEvent(item, calendar));
                  if (item.getProperty("STATUS") === "CANCELLED" || eventIsFree(item) ||
                      cal.itip.getInvitedAttendee(item, calendar)?.participationStatus === "DECLINED") return;
                  const start = Math.max(+startJs, calendarInstant(item.startDate));
                  const end = Math.min(+endJs, calendarInstant(item.endDate));
                  if (start < end) results.push({ start, end });
                  if (results.length > limit) throw new Error("Too many busy intervals. Request a shorter range.");
                };
                let generated = 0;
                for (const calendar of targets) {
                  // Phase 1: non-recurring events + modified-occurrence exceptions.
                  // Bounded by the date range so no expansion cap is needed here --
                  // applying one would risk starving Phase 2 on wide ranges.
                  const rangeItems = await getCalendarItems(calendar, rangeStart, rangeEnd);
                  for (const item of rangeItems) {
                    if (!item.recurrenceInfo) collect(item, calendar);
                  }

                  // Phase 2: all recurring masters (no date filter) → manual expansion.
                  let allItems = [];
                  try {
                    if (typeof calendar.getItemsAsArray === "function") {
                      allItems = await calendar.getItemsAsArray(FILTER_EVENT, 0, null, null);
                    } else {
                      const stream = cal.iterate.streamValues(calendar.getItems(FILTER_EVENT, 0, null, null));
                      for await (const chunk of stream) {
                        for (const i of chunk) allItems.push(i);
                      }
                    }
                  } catch {
                    // A range-only snapshot could report existing occurrences as removed.
                    return { error: "Cannot load recurring events. Calendar data incomplete." };
                  }

                  const seenSeries = new Set();
                  for (const item of allItems) {
                    if (!item.recurrenceInfo || seenSeries.has(item.id)) continue;
                    seenSeries.add(item.id);
                    const count = Math.min(limit + 1, MAX_EVENT_OCCURRENCES, MAX_EVENT_EXPANSION - generated);
                    let occurrences = null;
                    if (count > 0) {
                      // Reserve the attempt: a failure may already have generated dates.
                      generated += count;
                      try {
                        const expansion = getBoundedEventOccurrences(item, rangeStart, rangeEnd, count);
                        generated -= count - expansion.generated;
                        occurrences = availability && (expansion.generated >= count || expansion.occurrences?.length >= count)
                          ? null : expansion.occurrences;
                      } catch (e) {
                        console.warn("gzx-mail-mcp: recurrence expansion failed for", item.id || item.title, e);
                      }
                    }
                    if (occurrences === null) {
                      if (availability) return { error: "Cannot safely expand recurring events. Availability unknown." };
                      // The original dates may be outside the requested range;
                      // explicitly mark this as a master, not an occurrence.
                      results.push({ ...formatEvent(item, calendar), recurrenceNotExpanded: true });
                    } else {
                      for (const occ of occurrences) {
                        collect(occ, calendar);
                      }
                    }
                  }
                }

                if (availability) return mergeAvailability(results, +startJs, +endJs);
                results.sort((a, b) => new Date(a.startDate) - new Date(b.startDate));
                return results.slice(0, limit);
              } catch (e) {
                return { error: e.toString() };
              }
            }

            function listCategories() {
              try {
                return cal.category.fromPrefs().sort((a, b) => a.localeCompare(b));
              } catch (e) {
                return { error: e.toString() };
              }
            }

            async function listTasks(calendarId, completed, dueBefore, maxResults) {
              if (!cal) return { error: "Calendar not available" };
              try {
                const calendars = getEnabledCalendars(calendarId);
                let targets = calendars.filter(c =>
                  c.getProperty("capabilities.tasks.supported") !== false
                );
                if (calendarId) {
                  const found = calendars[0];
                  if (found.getProperty("capabilities.tasks.supported") === false) {
                    return { error: `Calendar "${found.name}" does not support tasks` };
                  }
                  targets = [found];
                }

                let dueBeforeDt = null;
                if (dueBefore) {
                  const js = new Date(dueBefore);
                  if (isNaN(js.getTime())) return { error: `Invalid dueBefore: ${dueBefore}` };
                  dueBeforeDt = js;
                }

                const limit = Math.min(Math.max(maxResults || 100, 1), 500);
                // Thunderbird calICalendar filter bits:
                // TYPE_TODO = 1<<2, COMPLETED_YES = 1<<0, COMPLETED_NO = 1<<1
                const FILTER_TODO = 1 << 2;
                const COMPLETED_YES = 1 << 0;
                const COMPLETED_NO = 1 << 1;
                let itemFilter = FILTER_TODO;
                if (completed === true) {
                  itemFilter |= COMPLETED_YES;
                } else if (completed === false) {
                  itemFilter |= COMPLETED_NO;
                } else {
                  itemFilter |= COMPLETED_YES | COMPLETED_NO;
                }
                const TASK_COLLECTION_CAP = limit * 10;
                const results = [];

                for (const calendar of targets) {
                  let items;
                  try {
                    if (typeof calendar.getItemsAsArray === "function") {
                      items = await calendar.getItemsAsArray(itemFilter, 0, null, null);
                    } else {
                      items = [];
                      const stream = cal.iterate.streamValues(calendar.getItems(itemFilter, 0, null, null));
                      for await (const chunk of stream) {
                        for (const i of chunk) items.push(i);
                      }
                    }
                  } catch {
                    continue; // Skip calendars that fail to query
                  }

                  for (const item of items) {
                    if (results.length >= TASK_COLLECTION_CAP) break;
                    // Filter by due date -- exclude undated tasks when dueBefore is set
                    if (dueBeforeDt) {
                      if (!item.dueDate) continue;
                      try {
                        const due = new Date(item.dueDate.nativeTime / 1000);
                        if (due >= dueBeforeDt) continue;
                      } catch { /* include if we can't parse */ }
                    }
                    results.push(formatTask(item, calendar));
                  }
                }

                // Sort by dueDate (nulls last), then title
                results.sort((a, b) => {
                  if (a.dueDate && b.dueDate) return new Date(a.dueDate) - new Date(b.dueDate);
                  if (a.dueDate) return -1;
                  if (b.dueDate) return 1;
                  return (a.title || "").localeCompare(b.title || "");
                });
                return results.slice(0, limit);
              } catch (e) {
                return { error: e.toString() };
              }
            }

            // Leading calendar-date digits of an ISO 8601 string. For date-only
            // values, read the date straight from these digits -- round-tripping
            // through new Date() getters can shift the day by one depending on
            // the host timezone (listEvents serializes all-day ids as UTC
            // midnight, which local getters render as the previous day west of
            // UTC).
            const DATE_ONLY_RE = /^(\d{4})-(\d{2})-(\d{2})/;

            // Parse an ISO 8601 recurrenceId into a calIDateTime matching what
            // the rrule engine generates for RECURRENCE-ID. Uses the master's
            // own timezone so EXDATE / occurrence-lookup comparisons succeed --
            // parsing as UTC silently no-ops on tz'd events. Returns { recDt }
            // on success or { error } on an unparseable input.
            function recurrenceIdToCalDateTime(masterItem, recurrenceId) {
              const js = new Date(recurrenceId);
              if (isNaN(js.getTime())) {
                return { error: `Invalid recurrenceId: ${recurrenceId}` };
              }
              if (masterItem.startDate && masterItem.startDate.isDate) {
                const dm = DATE_ONLY_RE.exec(String(recurrenceId).trim());
                if (!dm) return { error: `Invalid recurrenceId: ${recurrenceId}` };
                const recDt = cal.createDateTime();
                recDt.resetTo(Number(dm[1]), Number(dm[2]) - 1, Number(dm[3]), 0, 0, 0, cal.dtz.floating);
                recDt.isDate = true;
                if (recDt.year !== Number(dm[1]) || recDt.month !== Number(dm[2]) - 1 || recDt.day !== Number(dm[3])) {
                  return { error: `Invalid recurrenceId: ${recurrenceId}` };
                }
                return { recDt };
              }
              const tz = (masterItem.startDate && masterItem.startDate.timezone) || cal.dtz.defaultTimezone;
              return { recDt: cal.dtz.jsDateToDateTime(js, tz) };
            }

            function findEventOccurrence(masterItem, recurrenceId) {
              const rinfo = masterItem.recurrenceInfo;
              // getOccurrenceFor can manufacture an off-schedule proxy. Use
              // its actual start (which may be a moved exception) only to bound
              // expansion; the generated set proves membership and honors EXDATE.
              const candidate = rinfo.getOccurrenceFor(recurrenceId);
              if (!candidate?.startDate) return null;
              const rangeStart = candidate.startDate;
              const rangeEnd = rangeStart.clone();
              if (rangeEnd.isDate) rangeEnd.day += 1;
              else rangeEnd.second += 1;
              return rinfo.getOccurrences(rangeStart, rangeEnd, 0)
                .find(item => item.recurrenceId?.compare(recurrenceId) === 0) || null;
            }

            // Apply title/dates/location/description on a target item (master clone or
            // occurrence clone). Returns { changes } on success or { error } on failure.
            // Used by both the master-update and the single-occurrence-update paths.
            function applyEventChanges(targetItem, title, startDate, endDate, location, description) {
              const changes = [];
              if (title !== undefined) { targetItem.title = title; changes.push("title"); }

              if (startDate !== undefined) {
                const js = new Date(startDate);
                if (isNaN(js.getTime())) return { error: `Invalid startDate: ${startDate}` };
                if (targetItem.startDate && targetItem.startDate.isDate) {
                  const dm = DATE_ONLY_RE.exec(String(startDate).trim());
                  const dt = cal.createDateTime();
                  // Preserve ISO calendar digits, but keep the pre-existing
                  // Date-compatible inputs (e.g. RFC 2822) working as before.
                  dt.resetTo(dm ? Number(dm[1]) : js.getFullYear(), dm ? Number(dm[2]) - 1 : js.getMonth(), dm ? Number(dm[3]) : js.getDate(), 0, 0, 0, cal.dtz.floating);
                  dt.isDate = true;
                  targetItem.startDate = dt;
                } else {
                  targetItem.startDate = cal.dtz.jsDateToDateTime(js, cal.dtz.defaultTimezone);
                }
                changes.push("startDate");
              }

              if (endDate !== undefined) {
                const js = new Date(endDate);
                if (isNaN(js.getTime())) return { error: `Invalid endDate: ${endDate}` };
                if (targetItem.endDate && targetItem.endDate.isDate) {
                  const dm = DATE_ONLY_RE.exec(String(endDate).trim());
                  const dt = cal.createDateTime();
                  // iCal DTEND is exclusive for all-day -- bump by 1 day
                  // (Date.UTC handles month/year rollover on the +1).
                  const next = new Date(Date.UTC(dm ? Number(dm[1]) : js.getFullYear(), dm ? Number(dm[2]) - 1 : js.getMonth(), (dm ? Number(dm[3]) : js.getDate()) + 1));
                  dt.resetTo(next.getUTCFullYear(), next.getUTCMonth(), next.getUTCDate(), 0, 0, 0, cal.dtz.floating);
                  dt.isDate = true;
                  targetItem.endDate = dt;
                } else {
                  targetItem.endDate = cal.dtz.jsDateToDateTime(js, cal.dtz.defaultTimezone);
                }
                changes.push("endDate");
              }

              if (location !== undefined) { targetItem.setProperty("LOCATION", location); changes.push("location"); }
              if (description !== undefined) { targetItem.setProperty("DESCRIPTION", description); changes.push("description"); }

              return { changes };
            }

            // Apply status/showAs/categories/onlineMeeting/attendees on a target item
            // (master clone or occurrence clone). Appends to `changes`.
            // Returns { error } on invalid input, {} otherwise. Used by both
            // the master-update and the single-occurrence-update paths.
            function applyEventMetaChanges(targetItem, status, showAs, categories, onlineMeeting, changes, attendees) {
              if (status !== undefined) {
                if (status === null || status === "") {
                  targetItem.deleteProperty("STATUS");
                } else {
                  const normalized = normalizeEventStatus(status);
                  if (!normalized) {
                    return { error: `Invalid status: "${status}". Expected tentative, confirmed, or cancelled.` };
                  }
                  targetItem.setProperty("STATUS", normalized);
                }
                changes.push("status");
              }
              if (showAs !== undefined) {
                if (showAs === null || showAs === "") {
                  targetItem.deleteProperty("TRANSP");
                } else if (showAs === "free") {
                  targetItem.setProperty("TRANSP", "TRANSPARENT");
                  // Also set STATUS:TENTATIVE for Thunderbird visual display unless caller overrides
                  if (status === undefined) { targetItem.setProperty("STATUS", "TENTATIVE"); changes.push("status"); }
                } else if (showAs === "busy") {
                  targetItem.setProperty("TRANSP", "OPAQUE");
                  // Also set STATUS:CONFIRMED for Thunderbird visual display unless caller overrides
                  if (status === undefined) { targetItem.setProperty("STATUS", "CONFIRMED"); changes.push("status"); }
                } else {
                  return { error: `Invalid showAs: "${showAs}". Expected "busy" or "free".` };
                }
                changes.push("showAs");
              }
              // null/undefined preserves existing categories; empty array clears them.
              if (Array.isArray(categories)) {
                targetItem.setCategories(categories);
                changes.push("categories");
              }
              if (onlineMeeting !== undefined) {
                if (onlineMeeting) {
                  targetItem.setProperty("X-ONLINE-MEETING-PROVIDER", "TeamsForBusiness");
                } else {
                  targetItem.deleteProperty("X-ONLINE-MEETING-PROVIDER");
                  targetItem.deleteProperty("X-MICROSOFT-SKYPETEAMSMEETINGURL");
                }
                changes.push("onlineMeeting");
              }
              // null/undefined is a no-op; [] explicitly removes everyone.
              if (attendees != null) {
                const current = targetItem.getAttendees();
                const byEmail = new Map(current.map(attendee => [normalizeCalendarEmail(attendee.id), attendee]));
                const built = attendees.map(entry => buildAttendee(entry, byEmail.get(normalizeCalendarEmail(entry?.email))));
                for (const a of current) targetItem.removeAttendee(a);
                for (const a of built) targetItem.addAttendee(a);
                changes.push("attendees");
              }
              return {};
            }

            async function updateEvent(eventId, calendarId, title, startDate, endDate, location, description, status, showAs, categories, onlineMeeting, recurrence, recurrenceId, attendees, reminders) {
              if (!cal) return { error: "Calendar not available" };
              try {
                if (attendees != null) {
                  if (!Array.isArray(attendees)) return { error: "attendees must be an array" };
                }
                const reminderUpdate = normalizeReminderUpdate(reminders);
                if (reminderUpdate.error) return { error: reminderUpdate.error };
                if (reminderUpdate.minutes && reminderUpdate.minutes.length > 0 && !CalAlarm) {
                  return { error: "Reminders are not available in this Thunderbird version" };
                }
                if (!eventId) return { error: "eventId is required" };
                if (!calendarId) return { error: "calendarId is required" };
                if (recurrenceId != null && recurrence !== undefined) {
                  return { error: "Cannot combine recurrence and recurrenceId: recurrence rules apply to the master event only." };
                }

                const calendar = getEnabledCalendars(calendarId)[0];
                if (calendar.readOnly) return { error: `Calendar is read-only: ${calendar.name}` };

                // Use getItem API if available, else scan
                let oldItem = null;
                if (typeof calendar.getItem === "function") {
                  try { oldItem = await calendar.getItem(eventId); } catch {}
                }
                if (!oldItem) {
                  // Fallback: scan all events
                  const all = await getCalendarItems(calendar, null, null);
                  oldItem = all.find(i => i.id === eventId) || null;
                }
                if (!oldItem) return { error: `Event not found: ${eventId}` };

                // ---- Single-occurrence path ----
                if (recurrenceId != null) {
                  if (!oldItem.recurrenceInfo) {
                    return { error: "Event is not recurring; recurrenceId cannot be applied" };
                  }
                  const rid = recurrenceIdToCalDateTime(oldItem, recurrenceId);
                  if (rid.error) return { error: rid.error };
                  const occurrence = findEventOccurrence(oldItem, rid.recDt);
                  if (!occurrence) {
                    return { error: `No occurrence found at recurrenceId: ${recurrenceId}` };
                  }
                  assertEventWriteAllowed(oldItem, calendar, occurrence, attendees);

                  const modOcc = occurrence.clone();
                  const r = applyEventChanges(modOcc, title, startDate, endDate, location, description);
                  if (r.error) return { error: r.error };
                  const meta = applyEventMetaChanges(modOcc, status, showAs, categories, onlineMeeting, r.changes, attendees);
                  if (meta.error) return { error: meta.error };
                  applyReminderChanges(modOcc, reminderUpdate.minutes, r.changes, calendar);
                  if (r.changes.length === 0) return { error: "No changes specified" };
                  if (modOcc.startDate && modOcc.endDate && modOcc.endDate.compare(modOcc.startDate) <= 0) {
                    return { error: "endDate must be after startDate" };
                  }

                  // Pass the modified occurrence itself, not a master clone:
                  // providers detect parentItem and register the exception on
                  // the series. Sending the master would make OWL/Exchange
                  // target the whole series and overwrite every occurrence on
                  // the next sync.
                  if (attendees != null) ensureOrganizer(modOcc, calendar);
                  await calendar.modifyItem(modOcc, occurrence);
                  return { success: true, updated: r.changes, mode: "occurrence", recurrenceId };
                }

                // ---- Master / series path (default) ----
                assertEventWriteAllowed(oldItem, calendar, null, attendees);
                const newItem = oldItem.clone();
                const r = applyEventChanges(newItem, title, startDate, endDate, location, description);
                if (r.error) return { error: r.error };
                const changes = r.changes;
                const meta = applyEventMetaChanges(newItem, status, showAs, categories, onlineMeeting, changes, attendees);
                if (meta.error) return { error: meta.error };
                applyReminderChanges(newItem, reminderUpdate.minutes, changes, calendar);

                if (recurrence !== undefined) {
                  try {
                    setRecurrenceOnItem(newItem, recurrence);
                    changes.push("recurrence");
                  } catch (re) {
                    return { error: `Invalid recurrence rule: ${re.toString()}` };
                  }
                }
                if (changes.length === 0) return { error: "No changes specified" };

                // Validate end > start after all changes
                if (newItem.startDate && newItem.endDate && newItem.endDate.compare(newItem.startDate) <= 0) {
                  return { error: "endDate must be after startDate" };
                }

                if (attendees != null) ensureOrganizer(newItem, calendar);
                await calendar.modifyItem(newItem, oldItem);
                const result = { success: true, updated: changes };
                // Read the post-update state: after clearing the recurrence
                // (recurrence: "" / null) the event is no longer a series and
                // the warning would state the opposite of what happened.
                if (newItem.recurrenceInfo) {
                  result.warning = "This is a recurring event -- changes apply to the entire series.";
                }
                return result;
              } catch (e) {
                return { error: e.toString() };
              }
            }

            async function deleteEvent(eventId, calendarId, recurrenceId) {
              if (!cal) return { error: "Calendar not available" };
              try {
                if (!eventId) return { error: "eventId is required" };
                if (!calendarId) return { error: "calendarId is required" };

                const calendar = getEnabledCalendars(calendarId)[0];
                if (calendar.readOnly) return { error: `Calendar is read-only: ${calendar.name}` };

                let item = null;
                if (typeof calendar.getItem === "function") {
                  try { item = await calendar.getItem(eventId); } catch {}
                }
                if (!item) {
                  const all = await getCalendarItems(calendar, null, null);
                  item = all.find(i => i.id === eventId) || null;
                }
                if (!item) return { error: `Event not found: ${eventId}` };
                if (!item.isEvent?.()) return { error: `Calendar item is not an event: ${eventId}` };

                if (recurrenceId != null) {
                  if (!item.recurrenceInfo) {
                    return { error: "Event is not recurring; recurrenceId cannot be applied" };
                  }
                  const rid = recurrenceIdToCalDateTime(item, recurrenceId);
                  if (rid.error) return { error: rid.error };
                  // removeOccurrenceAt happily EXDATEs a date with no
                  // occurrence; validate first so a miss is an error, not a
                  // silent success that leaves the real occurrence in place.
                  const occurrence = findEventOccurrence(item, rid.recDt);
                  if (!occurrence) {
                    return { error: `No occurrence found at recurrenceId: ${recurrenceId}` };
                  }
                  assertEventWriteAllowed(item, calendar, occurrence);
                  const newItem = item.clone();
                  newItem.recurrenceInfo.removeOccurrenceAt(rid.recDt);
                  await calendar.modifyItem(newItem, item);
                  return { success: true, deleted: eventId, recurrenceId, mode: "occurrence" };
                }

                assertEventWriteAllowed(item, calendar);
                const isRecurring = !!item.recurrenceInfo;
                await calendar.deleteItem(item);
                const result = { success: true, deleted: eventId };
                if (isRecurring) {
                  result.warning = "This was a recurring event -- the entire series was deleted.";
                }
                return result;
              } catch (e) {
                return { error: e.toString() };
              }
            }

            function descriptionToHTML(text) {
              if (text == null || text === "") return "";
              // Strip null bytes so the sentinel below can't collide with user input.
              const input = String(text).replace(/\x00/g, "");
              const escapeText = s => s.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;");
              const escapeAttr = s => escapeText(s).replace(/"/g, "&quot;");
              const SAFE_HREF = /^(?:https?:|mailto:)/i;

              // Stash sanitized anchors so the global HTML-escape doesn't double-escape
              // them. Anchors with unsafe (e.g. javascript:, data:) or missing href are
              // dropped to plain text -- TB's task UI sanitizes on render but the raw
              // markup is persisted in ALTREP and may be consumed by other clients.
              const anchors = [];
              let processed = input.replace(/<a\b[^>]*>([\s\S]*?)<\/a>/gi, (whole, inner) => {
                const hrefMatch = whole.match(/href\s*=\s*(['"])([^'"]*)\1/i);
                const innerText = escapeText(inner.replace(/<[^>]+>/g, ""));
                if (!hrefMatch || !SAFE_HREF.test(hrefMatch[2].trim())) {
                  return innerText;
                }
                anchors.push(`<a href="${escapeAttr(hrefMatch[2].trim())}">${innerText}</a>`);
                return `\x00ANCHOR${anchors.length - 1}\x00`;
              });

              // Escape remaining plain text, then auto-link bare URLs.
              processed = escapeText(processed).replace(
                /https?:\/\/[^\s<>"]+/g,
                url => `<a href="${escapeAttr(url)}">${url}</a>`
              );

              // Restore sanitized anchors and convert newlines.
              processed = processed.replace(/\x00ANCHOR(\d+)\x00/g, (_, i) => anchors[i]);
              return `<html><body><div>${processed.replace(/\n/g, "<br>")}</div></body></html>`;
            }

            async function createTask(title, dueDate, calendarId, description, priority, categories, skipReview) {
              if (!cal || !CalTodo) return { error: "Calendar module not available" };
              if (skipReview && isSkipReviewBlocked()) {
                return { error: "User preference blocks skipReview. Retry with skipReview: false (or omitted) to open the review dialog instead." };
              }
              try {
                let dueDt = null;
                if (dueDate) {
                  const js = new Date(dueDate);
                  if (isNaN(js.getTime())) return { error: `Invalid dueDate: ${dueDate}` };
                  // Date-only string (YYYY-MM-DD) means all-day
                  if (/^\d{4}-\d{2}-\d{2}$/.test(dueDate.trim())) {
                    dueDt = cal.createDateTime();
                    dueDt.resetTo(js.getFullYear(), js.getMonth(), js.getDate(), 0, 0, 0, cal.dtz.floating);
                    dueDt.isDate = true;
                  } else {
                    dueDt = cal.dtz.jsDateToDateTime(js, cal.dtz.defaultTimezone);
                  }
                }

                // Find target calendar (must support tasks)
                let targetCalendar = null;
                if (calendarId) {
                  targetCalendar = getEnabledCalendars(calendarId)[0];
                  if (targetCalendar.readOnly) return { error: `Calendar is read-only: ${targetCalendar.name}` };
                  if (targetCalendar.getProperty("capabilities.tasks.supported") === false) {
                    return { error: `Calendar "${targetCalendar.name}" does not support tasks. Use listCalendars to find one with supportsTasks=true.` };
                  }
                }

                // Build a fully-populated CalTodo. The extension runs in addon_parent
                // (main-process privileged context) and imports CalTodo from the same
                // resource:/// ESModule singleton as the chrome, so the object is fully
                // interoperable with createTodoWithDialog and the task edit dialog.
                if (priority !== undefined && priority !== null) {
                  if (!Number.isInteger(priority) || priority < 0 || priority > 9) {
                    return { error: "priority must be an integer between 0 and 9 (0=unset, 1=high, 5=normal, 9=low)" };
                  }
                }

                const todo = new CalTodo();
                todo.title = title;
                if (dueDt) todo.dueDate = dueDt;
                if (description) todo.descriptionHTML = descriptionToHTML(description);
                if (priority !== undefined && priority !== null) todo.priority = priority;
                if (categories && categories.length > 0) todo.setCategories(categories);
                if (targetCalendar) todo.calendar = targetCalendar;

                if (skipReview) {
                  if (!targetCalendar) {
                    targetCalendar = getEnabledCalendars().find(
                      c => !c.readOnly && c.getProperty("capabilities.tasks.supported") !== false
                    );
                    if (!targetCalendar) return { error: "No writable task-capable calendar found" };
                    todo.calendar = targetCalendar;
                  }
                  await targetCalendar.addItem(todo);
                  return { success: true, message: `Task "${title}" created in calendar "${targetCalendar.name}"` };
                }

                const win = Services.wm.getMostRecentWindow("mail:3pane");
                if (!win) return { error: "No Thunderbird window found" };

                // Pass the pre-populated CalTodo to the dialog. createTodoWithDialog
                // clones it (clearing the id) before opening, so all fields are
                // pre-filled and the user can review or cancel without side effects.
                win.createTodoWithDialog(targetCalendar, dueDt, null, todo);

                return { success: true, message: `Task dialog opened for "${title}"` };
              } catch (e) {
                return { error: e.toString() };
              }
            }

            // END CALENDAR TOOLS

            // BEGIN RAW MIME PARSING HELPERS
