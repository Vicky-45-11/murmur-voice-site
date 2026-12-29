import { defineConfig, type Plugin, type ViteDevServer } from 'vite';
import react from '@vitejs/plugin-react';
import type { IncomingMessage, ServerResponse } from 'node:http';

// Runs the Vercel functions in /api inside the Vite dev server, so the whole
// app works with `npm run dev`. Production uses Vercel's own runtime.
function localApi(): Plugin {
  return {
    name: 'murmur-local-api',
    configureServer(server: ViteDevServer) {
      server.middlewares.use(async (req: IncomingMessage, res: ServerResponse, next: () => void) => {
        const url = new URL(req.url ?? '/', 'http://localhost');
        const match = /^\/api\/([a-z-]+)$/.exec(url.pathname);
        if (!match) return next();
        try {
          const mod = (await server.ssrLoadModule(`/api/${match[1]}.ts`)) as Record<string, (r: Request) => Promise<Response> | Response>;
          const handler = mod[req.method ?? 'GET'];
          if (!handler) {
            res.statusCode = 405;
            res.end();
            return;
          }
          const chunks: Buffer[] = [];
          for await (const chunk of req) chunks.push(chunk as Buffer);
          const headers = new Headers();
          for (const [key, value] of Object.entries(req.headers)) if (typeof value === 'string') headers.set(key, value);
          const body = chunks.length && req.method !== 'GET' ? Buffer.concat(chunks) : undefined;
          const response = await handler(new Request(url, { method: req.method, headers, body }));
          res.statusCode = response.status;
          response.headers.forEach((value, key) => res.setHeader(key, value));
          res.end(Buffer.from(await response.arrayBuffer()));
        } catch (err) {
          server.config.logger.error(String(err));
          if (String(err).includes('Failed to load url')) return next();
          res.statusCode = 500;
          res.end(JSON.stringify({ error: { code: 'server-error', message: 'Local API failed.' } }));
        }
      });
    },
  };
}

export default defineConfig({
  plugins: [react(), localApi()],
});
