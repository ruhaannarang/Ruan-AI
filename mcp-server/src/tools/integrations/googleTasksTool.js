import { emitToolStep } from '../../toolHelpers.js';

const GTASKS_BASE = 'https://tasks.googleapis.com/tasks/v1';

function toDueRfc3339(value, isMax = false) {
  if (!value) return undefined;
  const s = String(value).trim();
  if (/^\d{4}-\d{2}-\d{2}$/.test(s)) {
    return isMax ? `${s}T23:59:59.000Z` : `${s}T00:00:00.000Z`;
  }
  const d = new Date(s);
  return isNaN(d.getTime()) ? s : d.toISOString();
}

async function gtasksFetch(accessToken, path, { method = 'GET', body, query } = {}) {
  const url = new URL(`${GTASKS_BASE}${path}`);
  if (query) {
    for (const [k, v] of Object.entries(query)) {
      if (v !== undefined && v !== null && v !== '') {
        url.searchParams.set(k, String(v));
      }
    }
  }

  await emitToolStep(`Sending ${method} request to Google Tasks API (${path})...`);
  const res = await fetch(url.toString(), {
    method,
    headers: {
      Authorization: `Bearer ${accessToken}`,
      Accept: 'application/json',
      ...(body ? { 'Content-Type': 'application/json' } : {})
    },
    body: body ? JSON.stringify(body) : undefined
  });
  await emitToolStep(`Received response from Google Tasks API (HTTP ${res.status}).`);

  if (res.status === 204) {
    return { deleted: true };
  }

  const data = await res.json().catch(() => null);
  if (!res.ok) {
    const msg = data?.error?.message || `Google Tasks API returned HTTP ${res.status}`;
    const err = new Error(msg);
    err.code = 'GTASKS_API_ERROR';
    throw err;
  }
  return data;
}

export async function listTaskLists(accessToken) {
  const data = await gtasksFetch(accessToken, '/users/@me/lists', { query: { maxResults: 50 } });
  return {
    taskLists: (data.items || []).map(l => ({
      id: l.id,
      title: l.title,
      updated: l.updated
    }))
  };
}

export async function listTasks(accessToken, {
  tasklistId = '@default',
  showCompleted = false,
  dueMin,
  dueMax,
  maxResults = 30
} = {}) {
  const data = await gtasksFetch(accessToken, `/lists/${encodeURIComponent(tasklistId)}/tasks`, {
    query: {
      showCompleted: showCompleted ? 'true' : 'false',
      showHidden: 'false',
      dueMin: toDueRfc3339(dueMin, false),
      dueMax: toDueRfc3339(dueMax, true),
      maxResults: Math.max(1, Math.min(Number(maxResults) || 30, 100))
    }
  });

  const tasks = (data.items || []).map(t => ({
    id: t.id,
    title: t.title || '(Untitled task)',
    notes: t.notes || null,
    status: t.status,
    due: t.due || null,
    completed: t.completed || null
  }));

  return {
    tasklistId,
    count: tasks.length,
    tasks
  };
}

export async function createTask(accessToken, {
  title,
  notes,
  due,
  tasklistId = '@default'
} = {}) {
  if (!title || !String(title).trim()) {
    throw new Error('Task title is required.');
  }

  const created = await gtasksFetch(accessToken, `/lists/${encodeURIComponent(tasklistId)}/tasks`, {
    method: 'POST',
    body: {
      title: String(title).trim(),
      notes: notes || undefined,
      due: toDueRfc3339(due, false)
    }
  });

  return {
    id: created.id,
    title: created.title,
    notes: created.notes || null,
    due: created.due || null,
    status: created.status
  };
}

export async function updateTask(accessToken, {
  taskId,
  title,
  notes,
  due,
  status,
  tasklistId = '@default'
} = {}) {
  if (!taskId) {
    throw new Error('taskId is required to update a task.');
  }

  const body = {};
  if (title !== undefined) body.title = title;
  if (notes !== undefined) body.notes = notes;
  if (due !== undefined) body.due = toDueRfc3339(due, false);
  if (status !== undefined) body.status = status;

  const updated = await gtasksFetch(
    accessToken,
    `/lists/${encodeURIComponent(tasklistId)}/tasks/${encodeURIComponent(taskId)}`,
    { method: 'PATCH', body }
  );

  return {
    id: updated.id,
    title: updated.title,
    status: updated.status,
    due: updated.due || null
  };
}

export async function completeTask(accessToken, { taskId, tasklistId = '@default' } = {}) {
  return await updateTask(accessToken, { taskId, tasklistId, status: 'completed' });
}

export async function deleteTask(accessToken, { taskId, tasklistId = '@default' } = {}) {
  if (!taskId) {
    throw new Error('taskId is required to delete a task.');
  }
  await gtasksFetch(
    accessToken,
    `/lists/${encodeURIComponent(tasklistId)}/tasks/${encodeURIComponent(taskId)}`,
    { method: 'DELETE' }
  );
  return { deleted: true, taskId, tasklistId };
}

