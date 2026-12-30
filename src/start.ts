import { DariaNotaryClient, type MidnightNetwork } from './notary-client.js';
import { createNotaryServer } from './server.js';

const host = process.env.HOST?.trim() || '0.0.0.0';
const port = Number(process.env.PORT || '8788');
const rawDefaultNet = (process.env.DEFAULT_NETWORK || 'preview').trim().toLowerCase();
const defaultNetwork: MidnightNetwork = rawDefaultNet === 'mainnet' ? 'mainnet' : 'preview';

if (!Number.isInteger(port) || port <= 0 || port > 65535) {
  throw new Error('PORT must be an integer between 1 and 65535');
}

const client = new DariaNotaryClient({
  gatewayBaseUrl: process.env.DARIA_GATEWAY_URL || 'https://night.dariait.com',
  apiToken: process.env.DARIA_API_TOKEN,
  defaultNetwork,
});

const server = createNotaryServer(client);

server.listen(port, host, () => {
  console.log(
    `midnight-notary listening on http://${host}:${port} (default network: ${defaultNetwork}, upstream: ${client.gatewayBaseUrl})`,
  );
});

for (const sig of ['SIGINT', 'SIGTERM'] as const) {
  process.once(sig, () => {
    server.close(() => process.exit(0));
  });
}
