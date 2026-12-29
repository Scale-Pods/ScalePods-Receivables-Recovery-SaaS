/** Minimal in-memory PostgREST stand-in for tests that exercise Supabase queries. */
import http from 'node:http';

function parseFilters(params) {
  const filters = [];
  for (const [key, value] of params.entries()) {
    if (['select', 'limit', 'order', 'offset'].includes(key)) continue;
    const match = value.match(/^(eq|neq|ilike|like)\.(.+)$/);
    if (match) filters.push({ column: key, op: match[1], value: match[2] });
  }
  return filters;
}

function matches(row, filters) {
  return filters.every(({ column, op, value }) => {
    const actual = row?.[column];
    if (actual === null || actual === undefined) return false;
    if (op === 'eq') return String(actual) === value || actual === Number(value);
    if (op === 'neq') return String(actual) !== value;
    if (op === 'ilike' || op === 'like') {
      const pattern = String(value).replace(/%/g, '.*').replace(/_/g, '.');
      return new RegExp(`^${pattern}$`, 'i').test(String(actual));
    }
    return false;
  });
}

function project(row, select) {
  if (!select || select === '*') return { ...row };
  const out = {};
  for (const column of select.split(',').map((item) => item.trim())) {
    if (column && row[column] !== undefined) out[column] = row[column];
  }
  return out;
}

export async function startFakeSupabase({ rows = [], events = [] } = {}) {
  const state = {
    rows: new Map(rows.map((row) => [row.id, { ...row }])),
    events: new Map(events.map((event) => [event.event_id, { ...event }])),
    credentials: [],
    updates: [],
    insertedEvents: [],
  };

  const server = http.createServer(async (req, res) => {
    const url = new URL(req.url || '/', 'http://127.0.0.1');
    const table = url.pathname.split('/').pop() || '';
    const params = url.searchParams;
    const filters = parseFilters(params);
    const limit = Number(params.get('limit')) || 1000;
    const select = params.get('select');

    let body = '';
    for await (const chunk of req) body += chunk;
    const parsed = body ? JSON.parse(body) : null;

    const send = (status, data) => {
      res.statusCode = status;
      res.setHeader('Content-Type', 'application/json; charset=utf-8');
      if (data === undefined) {
        res.statusCode = 204;
        res.end();
        return;
      }
      res.end(JSON.stringify(data));
    };

    if (table === 'dialnexa_webhook_events') {
      if (req.method === 'POST') {
        const entries = Array.isArray(parsed) ? parsed : [parsed];
        const result = [];
        for (const entry of entries) {
          if (state.events.has(entry.event_id)) {
            send(409, {
              code: '23505',
              message: 'duplicate key value violates unique constraint "dialnexa_webhook_events_pkey"',
            });
            return;
          }
          state.events.set(entry.event_id, { ...entry });
          state.insertedEvents.push({ ...entry });
          result.push(project(entry, select));
        }
        send(201, result);
        return;
      }
      if (req.method === 'GET') {
        const found = [...state.events.values()].filter((row) => matches(row, filters)).slice(0, limit);
        send(200, found.map((row) => project(row, select)));
        return;
      }
    }

    if (table === 'Credentials') {
      if (req.method === 'POST') {
        const entries = Array.isArray(parsed) ? parsed : [parsed];
        state.credentials.push(...entries);
        send(201, entries.map((entry) => project(entry, select)));
        return;
      }
      if (req.method === 'GET') {
        send(200, state.credentials.filter((row) => matches(row, filters)).map((row) => project(row, select)));
        return;
      }
      if (req.method === 'PATCH') {
        state.updates.push({ filters, patch: parsed });
        const updated = [];
        for (let i = 0; i < state.credentials.length; i += 1) {
          if (matches(state.credentials[i], filters)) {
            state.credentials[i] = { ...state.credentials[i], ...parsed };
            updated.push(state.credentials[i]);
          }
        }
        send(200, updated.map((row) => project(row, select)));
        return;
      }
    }

    if (table === 'recovery_outreach') {
      if (req.method === 'GET') {
        const found = [...state.rows.values()].filter((row) => matches(row, filters)).slice(0, limit);
        send(200, found.map((row) => project(row, select)));
        return;
      }
      if (req.method === 'PATCH') {
        state.updates.push({ filters, patch: parsed });
        for (const [id, row] of state.rows.entries()) {
          if (matches(row, filters)) state.rows.set(id, { ...row, ...parsed });
        }
        send(204);
        return;
      }
    }

    send(200, []);
  });

  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
  const { port } = server.address();
  return {
    env: {
      SUPABASE_URL: `http://127.0.0.1:${port}`,
      SUPABASE_SERVICE_ROLE_KEY: 'fake-service-role-key',
    },
    state,
    close: () => new Promise((resolve) => server.close(resolve)),
  };
}
