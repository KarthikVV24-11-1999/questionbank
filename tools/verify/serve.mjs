// A built app and `/v1/` of the API behind one address, as the app's nginx serves them (apps/*/nginx.conf). It has no TLS and adds no headers, so what the proxy does is the Compose run's to check.
import { createReadStream, statSync } from 'node:fs';
import { createServer, request as forward } from 'node:http';
import { extname, join, normalize } from 'node:path';

const TYPES = { '.html': 'text/html', '.js': 'text/javascript', '.css': 'text/css', '.json': 'application/json', '.svg': 'image/svg+xml', '.png': 'image/png', '.ico': 'image/x-icon', '.webmanifest': 'application/manifest+json', '.woff2': 'font/woff2' };
const isFile = (path) => {
  try {
    return statSync(path).isFile();
  } catch {
    return false;
  }
};

export function serveApp(dist, api) {
  return createServer((request, response) => {
    const { pathname } = new URL(request.url, 'http://app');
    if (pathname.startsWith('/v1/')) {
      const upstream = forward(new URL(request.url, api), { method: request.method, headers: request.headers }, (answer) => {
        response.writeHead(answer.statusCode, answer.headers);
        answer.pipe(response);
      });
      upstream.on('error', () => response.writeHead(502).end('the API is not answering'));
      request.pipe(upstream);
      return;
    }
    const wanted = join(dist, normalize(pathname));
    const file = isFile(wanted) ? wanted : join(dist, 'index.html');
    response.writeHead(200, { 'content-type': TYPES[extname(file)] ?? 'application/octet-stream', 'cache-control': pathname.startsWith('/assets/') ? 'public, max-age=31536000, immutable' : 'no-cache' });
    createReadStream(file).pipe(response);
  });
}
