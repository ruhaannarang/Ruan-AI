import { emitToolStep } from '../../toolHelpers.js';

const GCAL_BASE = 'https://www.googleapis.com/calendar/v3';

function toRfc3339Bound(value, isEnd = false) {
  if (!value) return undefined;
  const s = String(value).trim();
  if (/^\d{4}-\d{2}-\d{2}$/.test(s)) {
    return isEnd ? `${s}T23:59:59Z` : `${s}T00:00:00Z`;
  }
  const d = new Date(s);
  if (!isNaN(d.getTime())) return d.toISOString();
  return s;
}

async function gcalFetch(accessToken, path, { method = 'GET', body, query } = {}) {
  const url = new URL(`${GCAL_BASE}${path}`);
  if (query) {
    for (const [k, v] of Object.entries(query)) {
      if (v !== undefined && v !== null && v !== '') {
        url.searchParams.set(k, String(v));
      }
    }
  }

  await emitToolStep(`Sending ${method} request to Google Calendar API (${path})...`);
  const res = await fetch(url.toString(), {
    method,
    headers: {
      Authorization: `Bearer ${accessToken}`,
      Accept: 'application/json',
      ...(body ? { 'Content-Type': 'application/json' } : {})
    },
    body: body ? JSON.stringify(body) : undefined
  });
  await emitToolStep(`Received response from Google Calendar API (HTTP ${res.status}).`);

  if (res.status === 204) {
    return { deleted: true };
  }

  const data = await res.json().catch(() => null);
  if (!res.ok) {
    const msg = data?.error?.message || `Google Calendar API returned HTTP ${res.status}`;
    const err = new Error(msg);
    err.code = 'GCAL_API_ERROR';
    throw err;
  }
  return data;
}

export async function listCalendarEvents(accessToken, {
  startDate,
  endDate,
  calendarId = 'primary',
  query,
  maxResults = 25
} = {}) {
  const now = new Date();
  const timeMin = toRfc3339Bound(startDate, false) || now.toISOString();
  const timeMax = endDate
    ? toRfc3339Bound(endDate, true)
    : new Date(new Date(timeMin).getTime() + 7 * 86400000).toISOString();

  const data = await gcalFetch(accessToken, `/calendars/${encodeURIComponent(calendarId)}/events`, {
    query: {
      timeMin,
      timeMax,
      singleEvents: 'true',
      orderBy: 'startTime',
      maxResults: Math.max(1, Math.min(Number(maxResults) || 25, 100)),
      q: query || undefined
    }
  });

  const events = (data.items || []).map(ev => ({
    id: ev.id,
    summary: ev.summary || '(No title)',
    start: ev.start?.dateTime || ev.start?.date || null,
    end: ev.end?.dateTime || ev.end?.date || null,
    location: ev.location || null,
    description: ev.description ? ev.description.slice(0, 300) : null,
    status: ev.status,
    htmlLink: ev.htmlLink || null
  }));

  return {
    calendarId,
    timeMin,
    timeMax,
    count: events.length,
    events
  };
}

export async function createCalendarEvent(accessToken, {
  summary,
  start,
  end,
  description,
  location,
  timezone,
  allDay = false,
  calendarId = 'primary'
} = {}) {
  if (!summary || !start) {
    throw new Error('Event summary and start time/date are required.');
  }

  const startStr = String(start).trim();
  const isDateOnly = allDay || /^\d{4}-\d{2}-\d{2}$/.test(startStr);

  let startObj;
  let endObj;

  if (isDateOnly) {
    const startDateOnly = startStr.slice(0, 10);
    let endDateOnly = end ? String(end).trim().slice(0, 10) : null;
    if (!endDateOnly || endDateOnly <= startDateOnly) {
      const nextDay = new Date(`${startDateOnly}T00:00:00Z`);
      nextDay.setUTCDate(nextDay.getUTCDate() + 1);
      endDateOnly = nextDay.toISOString().slice(0, 10);
    }
    startObj = { date: startDateOnly };
    endObj = { date: endDateOnly };
  } else {
    const startDt = new Date(startStr);
    if (isNaN(startDt.getTime())) {
      throw new Error(`Invalid start date/time '${startStr}'. Use ISO 8601 format.`);
    }
    let endDt = end ? new Date(String(end).trim()) : new Date(startDt.getTime() + 60 * 60 * 1000);
    if (isNaN(endDt.getTime()) || endDt <= startDt) {
      endDt = new Date(startDt.getTime() + 60 * 60 * 1000);
    }
    startObj = { dateTime: startDt.toISOString(), ...(timezone ? { timeZone: timezone } : {}) };
    endObj = { dateTime: endDt.toISOString(), ...(timezone ? { timeZone: timezone } : {}) };
  }

  const ev = await gcalFetch(accessToken, `/calendars/${encodeURIComponent(calendarId)}/events`, {
    method: 'POST',
    body: {
      summary: summary.trim(),
      description: description || undefined,
      location: location || undefined,
      start: startObj,
      end: endObj
    }
  });

  return {
    id: ev.id,
    summary: ev.summary,
    start: ev.start?.dateTime || ev.start?.date,
    end: ev.end?.dateTime || ev.end?.date,
    htmlLink: ev.htmlLink || null
  };
}

export async function updateCalendarEvent(accessToken, {
  eventId,
  summary,
  start,
  end,
  description,
  location,
  timezone,
  calendarId = 'primary'
} = {}) {
  if (!eventId) {
    throw new Error('eventId is required to update a calendar event.');
  }

  const patch = {};
  if (summary !== undefined) patch.summary = summary;
  if (description !== undefined) patch.description = description;
  if (location !== undefined) patch.location = location;
  if (start !== undefined) {
    patch.start = /^\d{4}-\d{2}-\d{2}$/.test(String(start).trim())
      ? { date: String(start).trim() }
      : { dateTime: new Date(start).toISOString(), ...(timezone ? { timeZone: timezone } : {}) };
  }
  if (end !== undefined) {
    patch.end = /^\d{4}-\d{2}-\d{2}$/.test(String(end).trim())
      ? { date: String(end).trim() }
      : { dateTime: new Date(end).toISOString(), ...(timezone ? { timeZone: timezone } : {}) };
  }

  const ev = await gcalFetch(
    accessToken,
    `/calendars/${encodeURIComponent(calendarId)}/events/${encodeURIComponent(eventId)}`,
    { method: 'PATCH', body: patch }
  );

  return {
    id: ev.id,
    summary: ev.summary,
    start: ev.start?.dateTime || ev.start?.date,
    end: ev.end?.dateTime || ev.end?.date,
    htmlLink: ev.htmlLink || null
  };
}

export async function deleteCalendarEvent(accessToken, { eventId, calendarId = 'primary' } = {}) {
  if (!eventId) {
    throw new Error('eventId is required to delete a calendar event.');
  }
  await gcalFetch(
    accessToken,
    `/calendars/${encodeURIComponent(calendarId)}/events/${encodeURIComponent(eventId)}`,
    { method: 'DELETE' }
  );
  return { deleted: true, eventId, calendarId };
}

