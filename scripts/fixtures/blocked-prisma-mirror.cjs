'use strict';

// Run in a child so it can answer while the rehearsal waits for npm synchronously.
const { createServer } = require('node:http');
const { appendFileSync } = require('node:fs');

const server = createServer((request, response) => {
  appendFileSync(process.argv[2], `${request.url}\n`);
  response.writeHead(503, { 'content-type': 'text/plain' });
  response.end('Engine download blocked by the clean-install fixture.');
});
server.listen(0, '127.0.0.1', () => {
  process.send({ url: `http://127.0.0.1:${server.address().port}` });
});
process.on('disconnect', () => server.close());
