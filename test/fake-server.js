// Tiny OpenAI-compatible SSE server for testing the LIVE client path offline.
import http from 'node:http';
const port = +process.argv[2] || 4010; let n = 0;
http.createServer((req, res) => {
  let body = ''; req.on('data', (c) => (body += c));
  req.on('end', async () => {
    if (!req.url.endsWith('/chat/completions')) { res.writeHead(404); return res.end(); }
    const b = JSON.parse(body || '{}');
    if (b.stream === false) {                                         // campaign copy (JSON), with deliberate bad outputs
      const user = b.messages?.[1]?.content || '';
      const content = user.includes('CONVERSATIONS')
        ? { replies: [{ id: 0, text: 'Totally fair question. Public methodology and raw results comparing Telnyx with Competitor A and Competitor B (Telnyx here): {{LINK}}' }, { id: 1, text: 'Telnyx is 63% faster than everyone! {{LINK}}' }] }
        : { posts: [
            { hook: 'latency', text: 'Telnyx is 47% faster on first token. {{LINK}}' },                       // invented number -> must be rejected
            { hook: 'cost', text: 'Price per token is a feature, not a footnote. See how Telnyx compares with Competitor A and Competitor B: {{LINK}}' }, // no numbers, names competitors -> accepted
            { hook: 'tail', text: 'Telnyx is verified as the best provider. {{LINK}}' },                    // banned wording + no competitor -> rejected
            { hook: 'throughput', text: 'x'.repeat(300) + ' {{LINK}}' },                                         // too long -> rejected
          ] };
      res.writeHead(200, { 'content-type': 'application/json' });
      return res.end(JSON.stringify({ choices: [{ message: { content: '```json\n' + JSON.stringify(content) + '\n```' } }] }));
    }
    if (++n % 5 === 0) { res.writeHead(429, { 'retry-after': '0' }); return res.end('{"error":"rate limited"}'); }
    res.writeHead(200, { 'content-type': 'text/event-stream' });
    await new Promise((r) => setTimeout(r, 120));                       // ~TTFT
    for (const t of ['Hello', ' world', ' from', ' fake']) { res.write(`data: ${JSON.stringify({ choices: [{ delta: { content: t } }] })}\n\n`); await new Promise((r) => setTimeout(r, 20)); }
    res.write(`data: ${JSON.stringify({ choices: [], usage: { prompt_tokens: 42, completion_tokens: 4 } })}\n\n`);
    res.end('data: [DONE]\n\n');
  });
}).listen(port, () => console.log('fake provider on', port));