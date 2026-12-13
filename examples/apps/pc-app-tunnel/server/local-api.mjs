import { randomUUID } from 'node:crypto';
import { realpathSync } from 'node:fs';
import { createServer } from 'node:http';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const MAX_BODY_BYTES = 16 * 1024;

export function createTunnelNotesHandler() {
  const notes = new Map();

  return async function handleRequest(req, res) {
    const json = (status, body) => {
      res.writeHead(status, { 'content-type': 'application/json; charset=utf-8' });
      res.end(JSON.stringify(body));
    };
    const url = URL.parse(req.url || '/', 'http://127.0.0.1');
    if (!url) {
      json(400, { error: 'Invalid URL.' });
      return;
    }

    if (url.pathname === '/api/notes' && req.method === 'GET') {
      json(200, { notes: [...notes.values()] });
      return;
    }

    if (url.pathname === '/api/notes' && req.method === 'POST') {
      const chunks = [];
      let total = 0;
      try {
        for await (const chunk of req) {
          total += chunk.length;
          if (total > MAX_BODY_BYTES) {
            json(413, { error: 'Payload too large.' });
            return;
          }
          chunks.push(chunk);
        }
      } catch {
        if (!res.destroyed) json(400, { error: 'Incomplete request body.' });
        return;
      }
      let parsed;
      try {
        parsed = JSON.parse(Buffer.concat(chunks).toString('utf8'));
      } catch {
        json(400, { error: 'Request body must be valid JSON.' });
        return;
      }
      const text = typeof parsed?.text === 'string' ? parsed.text.trim() : '';
      if (!text) {
        json(400, { error: 'Field "text" is required.' });
        return;
      }
      const note = { id: randomUUID(), text, createdAt: new Date().toISOString() };
      notes.set(note.id, note);
      json(201, { note });
      return;
    }

    const match = /^\/api\/notes\/([^/]+)$/u.exec(url.pathname);
    if (match) {
      let id;
      try {
        id = decodeURIComponent(match[1]);
      } catch {
        json(400, { error: 'Invalid note ID.' });
        return;
      }
      if (req.method === 'GET') {
        const note = notes.get(id);
        if (!note) {
          json(404, { error: 'Note not found.' });
          return;
        }
        json(200, { note });
        return;
      }
      if (req.method === 'DELETE') {
        const removed = notes.delete(id);
        if (!removed) {
          json(404, { error: 'Note not found.' });
          return;
        }
        json(200, { deleted: true, id });
        return;
      }
    }

    json(404, { error: 'Route not found.' });
  };
}

function isEntrypointModule() {
  if (!process.argv[1]) return false;
  const entryPath = path.resolve(process.argv[1]);
  const modulePath = fileURLToPath(import.meta.url);
  if (entryPath === modulePath) return true;
  try {
    return realpathSync(entryPath) === realpathSync(modulePath);
  } catch {
    return false;
  }
}

if (isEntrypointModule()) {
  const rawPort = process.env.PORT;
  const port = rawPort !== undefined && rawPort !== '' ? Number(rawPort) : 4310;
  const server = createServer(createTunnelNotesHandler());
  server.listen(port, '127.0.0.1', () => {
    const address = server.address();
    const listeningPort = typeof address === 'object' && address ? address.port : port;
    process.stdout.write(`Tunnel Notes local API listening on http://127.0.0.1:${listeningPort}\n`);
  });
}
