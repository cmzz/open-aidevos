import http from 'node:http';

const port = Number(process.env.DEMO_GATEWAY_PORT ?? 4199);

const server = http.createServer((req, res) => {
  if (req.url === '/healthz') {
    res.writeHead(200, { 'content-type': 'application/json' });
    res.end(JSON.stringify({ status: 'ok', service: 'aidevos-open-demo-gateway' }));
    return;
  }

  if (req.method === 'POST' && (req.url === '/v1/chat/completions' || req.url === '/v1/messages')) {
    const chunks = [];
    req.on('data', (chunk) => chunks.push(chunk));
    req.on('end', () => {
      res.writeHead(200, { 'content-type': 'application/json' });
      res.end(
        JSON.stringify({
          id: 'demo-completion-1',
          model: 'demo-deterministic-v1',
          choices: [
            {
              index: 0,
              finish_reason: 'stop',
              message: {
                role: 'assistant',
                content: 'Demo deterministic patch ready for offline verification.',
              },
            },
          ],
          usage: { prompt_tokens: 120, completion_tokens: 48, total_tokens: 168 },
        }),
      );
    });
    return;
  }

  res.writeHead(404, { 'content-type': 'application/json' });
  res.end(JSON.stringify({ error: 'not_found' }));
});

server.listen(port, '0.0.0.0', () => {
  console.log(`[demo-gateway] listening on 0.0.0.0:${port}`);
});
