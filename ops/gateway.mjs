import net from 'node:net';

// The fixture service has only an internal network. This transport exposes its UI
// on the Windows loopback port without giving the fixture a route to KIS or OpenAI.
const server = net.createServer(client => {
  const upstream = net.createConnection({host: 'app', port: 8080});
  client.on('error', () => upstream.destroy());
  upstream.on('error', () => client.destroy());
  client.on('close', () => upstream.destroy());
  upstream.on('close', () => client.destroy());
  client.pipe(upstream).pipe(client);
});
server.listen(8080, '0.0.0.0');
process.once('SIGTERM', () => server.close());
