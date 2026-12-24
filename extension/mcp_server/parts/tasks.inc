            function formatTask(item, calendar) {
              const completed = item.isCompleted || (item.percentComplete === 100);
              const priority = item.priority || 0; // 0=undefined, 1=high, 5=normal, 9=low per iCal
              return {
                id: item.id,
                calendarId: calendar.id,
                calendarName: calendar.name,
                title: item.title || "",
                dueDate: calDateToISO(item.dueDate),
                startDate: calDateToISO(item.entryDate),
                completedDate: calDateToISO(item.completedDate),
                completed,
                percentComplete: item.percentComplete || 0,
                priority,
                description: item.getProperty("DESCRIPTION") || "",
              };
            }

            async function deleteTask({ calendarId, taskId, confirmDelete }) {
              if (!cal || !calendarId || !taskId || confirmDelete !== true) {
                return { error: "A calendar, taskId and confirmDelete: true are required" };
              }
              try {
                const calendar = getEnabledCalendars(calendarId)[0];
                if (calendar.readOnly || calendar.getProperty("capabilities.tasks.supported") === false) {
                  return { error: "Calendar does not support writable tasks" };
                }
                const item = await calendar.getItem(taskId);
                if (!item?.isTodo?.() || item.id !== taskId || item.calendar?.id !== calendarId) {
                  return { error: "Task not found in this calendar" };
                }
                if (item.recurrenceInfo || item.recurrenceId || item.organizer || item.getAttendees().length) {
                  return { error: "Deletion of recurring or assigned tasks is unsupported" };
                }
                if (!cal.acl.userCanDeleteItemsFromCalendar(calendar)) return { error: "Calendar ACL denies deletion" };
                await calendar.deleteItem(item);
                return { success: true, calendarId, taskId };
              } catch (e) {
                return { error: e.toString() };
              }
            }

            async function respondToInvitation({ calendarId, eventId, organizerEmail, response, confirmSend, wholeSeries }) {
              if (!cal || !calendarId || !eventId || !MAILBOX_ADDRESS_PATTERN.test(organizerEmail) ||
                  !["ACCEPTED", "TENTATIVE", "DECLINED"].includes(response) || confirmSend !== true) {
                return { error: "Specify calendarId, eventId, organizerEmail, response and confirmSend: true" };
              }
              if (isSkipReviewBlocked() || !isToolEnabled("sendMail") || !isToolEnabled("updateEvent")) {
                return { error: "Automatic invitation responses are blocked by tool or review settings" };
              }
              let submitted = false;
              try {
                const calendar = getEnabledCalendars(calendarId)[0];
                const item = await calendar.getItem(eventId);
                if (calendar.readOnly || !item?.isEvent?.() || item.id !== eventId || item.calendar?.id !== calendarId ||
                    item.recurrenceId || item.status === "CANCELLED" || !cal.itip.isInvitation(item) ||
                    !cal.acl.userCanRespondToInvitation(item)) {
                  return { error: "No actionable invitation found in this calendar" };
                }
                if (item.recurrenceInfo && wholeSeries !== true) return { error: "Recurring invitation requires wholeSeries: true" };
                const organizer = normalizeCalendarEmail(item.organizer?.id);
                const identity = getCalendarIdentity(calendar);
                const me = cal.itip.getInvitedAttendee(item, calendar);
                if (organizer !== normalizeCalendarEmail(organizerEmail) || !organizer || !identity?.key ||
                    !me || me.isOrganizer || normalizeCalendarEmail(me.id) !== normalizeCalendarEmail(identity.email) ||
                    organizer === normalizeCalendarEmail(identity.email) || !isAccountAllowed(getComposeAccountKey(identity))) {
                  return { error: "Organizer, attendee or authorized sender identity mismatch" };
                }
                const error = getDirectSendIdentityError(identity, "Review the invitation in Thunderbird.");
                if (error) return { error };
                if (me.participationStatus === response) return { success: true, changed: false, response };

                // Follow Thunderbird's attendance menu, without showing the calendar or opening a dialog.
                const { CalModifyTransaction, CalTransactionManager } =
                  ChromeUtils.importESModule("resource:///modules/CalTransactionManager.sys.mjs");
                const updated = item.clone();
                const attendee = me.clone();
                attendee.participationStatus = response;
                updated.removeAttendee(me);
                updated.addAttendee(attendee);
                cal.itip.adaptScheduleAgent(updated);
                const transaction = new CalModifyTransaction(updated, calendar, item, { responseMode: Ci.calIItipItem.AUTO });
                submitted = true;
                await CalTransactionManager.getInstance().commit(transaction);
                const saved = await calendar.getItem(eventId);
                if (cal.itip.getInvitedAttendee(saved, calendar)?.participationStatus !== response) {
                  throw new Error("Stored participation status could not be verified");
                }
                return { success: true, changed: true, response, organizer, deliveryConfirmed: false };
              } catch (e) {
                return { error: submitted ? "Response may have been applied or sent. Check before retrying. " + e : e.toString() };
              }
            }

            async function updateTask(taskId, calendarId, title, dueDate, description, completed, percentComplete, priority) {
              if (!cal) return { error: "Calendar not available" };
              try {
                if (!taskId) return { error: "taskId is required" };
                if (!calendarId) return { error: "calendarId is required" };

                const calendar = getEnabledCalendars(calendarId)[0];
                if (calendar.readOnly) return { error: `Calendar is read-only: ${calendar.name}` };
                if (calendar.getProperty("capabilities.tasks.supported") === false) {
                  return { error: `Calendar "${calendar.name}" does not support tasks. Use listCalendars to find one with supportsTasks=true.` };
                }

                // Try direct lookup first, then fall back to scanning all tasks
                let oldItem = null;
                if (typeof calendar.getItem === "function") {
                  try { oldItem = await calendar.getItem(taskId); } catch {}
                }
                if (!oldItem) {
                  const FILTER_TODO = 1 << 2;
                  const COMPLETED_YES = 1 << 0;
                  const COMPLETED_NO = 1 << 1;
                  let items;
                  if (typeof calendar.getItemsAsArray === "function") {
                    items = await calendar.getItemsAsArray(FILTER_TODO | COMPLETED_YES | COMPLETED_NO, 0, null, null);
                  } else {
                    items = [];
                    const stream = cal.iterate.streamValues(calendar.getItems(FILTER_TODO | COMPLETED_YES | COMPLETED_NO, 0, null, null));
                    for await (const chunk of stream) {
                      for (const i of chunk) items.push(i);
                    }
                  }
                  oldItem = items.find(i => i.id === taskId) || null;
                }
                if (!oldItem?.isTodo?.()) return { error: "Task not found in this calendar" };
                if (oldItem.organizer || oldItem.getAttendees().length || oldItem.recurrenceInfo || oldItem.recurrenceId)
                  return { error: "Only unassigned, non-recurring tasks can be updated" };
                assertEventWriteAllowed(oldItem, calendar);

                const newItem = oldItem.clone();
                const changes = [];

                if (title !== undefined) { newItem.title = title; changes.push("title"); }
                if (description !== undefined) { newItem.descriptionHTML = descriptionToHTML(description); changes.push("description"); }
                if (priority !== undefined) {
                  if (priority !== null && (!Number.isInteger(priority) || priority < 0 || priority > 9)) {
                    return { error: "priority must be an integer between 0 and 9 (0=unset, 1=high, 5=normal, 9=low)" };
                  }
                  newItem.priority = priority ?? 0;
                  changes.push("priority");
                }

                if (dueDate !== undefined) {
                  // Explicit null or empty string clears the due date.
                  // Without this, `new Date(null).getTime() === 0` would
                  // silently write Unix epoch (1970-01-01) instead.
                  if (dueDate === null || dueDate === "") {
                    newItem.dueDate = null;
                  } else {
                    const js = new Date(dueDate);
                    if (isNaN(js.getTime())) return { error: `Invalid dueDate: ${dueDate}` };
                    if (/^\d{4}-\d{2}-\d{2}$/.test(dueDate.trim())) {
                      const dt = cal.createDateTime();
                      dt.resetTo(js.getFullYear(), js.getMonth(), js.getDate(), 0, 0, 0, cal.dtz.floating);
                      dt.isDate = true;
                      newItem.dueDate = dt;
                    } else {
                      newItem.dueDate = cal.dtz.jsDateToDateTime(js, cal.dtz.defaultTimezone);
                    }
                  }
                  changes.push("dueDate");
                }

                // 'completed' and 'percentComplete' both control completion state.
                // Reject ambiguous input rather than guessing precedence.
                if (completed !== undefined && percentComplete !== undefined) {
                  return { error: "Specify either 'completed' or 'percentComplete', not both" };
                }

                // Apply completion state keeping STATUS, PERCENT-COMPLETE, and
                // COMPLETED consistent per iCal RFC 5545 VTODO rules -- so
                // Thunderbird's UI and other consumers see a valid task state.
                function applyCompletionState(pct) {
                  const clamped = Math.min(100, Math.max(0, pct));
                  newItem.percentComplete = clamped;
                  if (clamped === 100) {
                    newItem.setProperty("STATUS", "COMPLETED");
                    newItem.completedDate = cal.dtz.jsDateToDateTime(new Date(), cal.dtz.defaultTimezone);
                  } else if (clamped === 0) {
                    newItem.setProperty("STATUS", "NEEDS-ACTION");
                    newItem.completedDate = null;
                  } else {
                    newItem.setProperty("STATUS", "IN-PROCESS");
                    newItem.completedDate = null;
                  }
                }

                if (percentComplete !== undefined) {
                  applyCompletionState(percentComplete);
                  changes.push("percentComplete");
                }

                if (completed !== undefined) {
                  applyCompletionState(completed ? 100 : 0);
                  changes.push("completed");
                }

                if (changes.length === 0) return { error: "No changes specified" };

                await calendar.modifyItem(newItem, oldItem);
                const result = { success: true, updated: changes, task: formatTask(newItem, calendar) };
                if (newItem.recurrenceInfo) {
                  result.warning = "This is a recurring task -- changes apply to the entire series.";
                }
                return result;
              } catch (e) {
                return { error: e.toString() };
              }
            }

            function getBoundedEventOccurrences(item, rangeStart, rangeEnd, maxCount) {
              const info = item.recurrenceInfo.clone();
              const parts = info.getRecurrenceItems();
              // EXDATEs are finite. EXRULEs cannot be safely shortened: doing so
              // could turn excluded dates into apparent occurrences.
              if (parts.some(part => part.isNegative && !part.date)) {
                return { occurrences: null, generated: 0 };
              }
              const dates = parts.filter(part => part.date);
              const searchStart = rangeStart.clone();
              if (item.duration) {
                const duration = item.duration.clone();
                duration.isNegative = true;
                searchStart.addDuration(duration);
              }
              let generated = 0;
              for (const part of parts) {
                if (part.date) continue;
                const remaining = maxCount - generated;
                if (remaining <= 0) break;
                // RecurrenceInfo ignores its count while generating RRULEs for
                // bounded ranges. Bound the rule itself, then replace it with
                // finite RDATEs on a clone so native EXDATE/exception handling,
                // DTSTART, overlap checks, and ordering remain intact.
                const occurrences = part.getOccurrences(
                  item.recurrenceStartDate || item.startDate, searchStart, rangeEnd, remaining
                );
                generated += occurrences.length;
                for (const date of occurrences) {
                  const recurrenceDate = cal.createRecurrenceDate();
                  recurrenceDate.date = date.clone();
                  dates.push(recurrenceDate);
                }
              }
              info.setRecurrenceItems(dates);
              const occurrences = info.getOccurrences(rangeStart, rangeEnd, maxCount);
              return { occurrences, generated };
            }

            function calendarInstant(date) {
              if (!date) throw new Error("Missing event boundary");
              if (date.isDate || date.timezone.isFloating) {
                // Preserve wall time, including exclusive all-day DTEND across DST transitions.
                date = date.clone();
                date.isDate = false;
                date.timezone = cal.dtz.defaultTimezone;
              }
              const value = date.nativeTime / 1000;
              if (!Number.isFinite(value)) throw new Error("Invalid event boundary");
              return value;
            }

            function mergeAvailability(intervals, start, end) {
              intervals.sort((a, b) => a.start - b.start);
              const busy = [], free = [];
              let cursor = start;
              for (const interval of intervals) {
                if (interval.start > cursor) free.push({ start: cursor, end: interval.start });
                const last = busy[busy.length - 1];
                if (last && interval.start <= last.end) last.end = Math.max(last.end, interval.end);
                else busy.push(interval);
                cursor = Math.max(cursor, interval.end);
              }
              if (cursor < end) free.push({ start: cursor, end });
              const format = i => ({ startDate: new Date(i.start).toISOString(), endDate: new Date(i.end).toISOString() });
              return { busy: busy.map(format), free: free.map(format) };
            }
