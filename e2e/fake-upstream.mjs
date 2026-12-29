// Test-only stand-in for the provider API, so the server route can be exercised end to end.
import http from 'node:http';
let calls = 0;
http.createServer((req, res) => {
  let size = 0;
  req.on('data', (c) => (size += c.length));
  req.on('end', () => {
    calls += 1;
    res.setHeader('content-type', 'application/json');
    if (req.url.endsWith('/audio/transcriptions')) {
      res.end(JSON.stringify({ text: `fake provider transcript ${calls}`, language: 'english', segments: [{ start: 0.4, end: 2.1, text: `fake provider transcript ${calls}` }] }));
    } else if (req.url.endsWith('/chat/completions')) {
      res.end(JSON.stringify({ choices: [{ message: { content: 'TRADUCCIÓN DE PRUEBA' } }] }));
    } else { res.statusCode = 404; res.end('{}'); }
    console.log(req.method, req.url, size, 'bytes');
  });
}).listen(8787, () => console.log('fake upstream on 8787'));
