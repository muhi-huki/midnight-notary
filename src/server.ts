import { createServer, type IncomingMessage, type ServerResponse } from 'node:http';
import { NotaryValidationError, resolveDigestInput } from './digest.js';
import {
  DariaNotaryClient,
  DariaNotaryUpstreamError,
  type MidnightNetwork,
} from './notary-client.js';

const MAX_BODY_BYTES = 300_000;

function parseNetwork(raw: unknown, fallback: MidnightNetwork): MidnightNetwork {
  if (raw === undefined || raw === null || raw === '') return fallback;
  const s = String(raw).trim().toLowerCase();
  if (s === 'preview' || s === 'mainnet') return s;
  throw new NotaryValidationError('network must be "preview" or "mainnet"');
}

function readJsonBody(req: IncomingMessage): Promise<Record<string, unknown>> {
  return new Promise((resolve, reject) => {
    const chunks: Buffer[] = [];
    let total = 0;
    req.on('data', (chunk: Buffer) => {
      total += chunk.byteLength;
      if (total > MAX_BODY_BYTES) {
        reject(new NotaryValidationError('Request body exceeds limit'));
        req.destroy();
        return;
      }
      chunks.push(chunk);
    });
    req.on('end', () => {
      try {
        const parsed: unknown = JSON.parse(Buffer.concat(chunks).toString('utf8'));
        if (typeof parsed !== 'object' || parsed === null || Array.isArray(parsed)) {
          reject(new NotaryValidationError('JSON object body is required'));
          return;
        }
        resolve(parsed as Record<string, unknown>);
      } catch {
        reject(new SyntaxError('Invalid JSON request body'));
      }
    });
    req.on('error', reject);
  });
}

function sendJson(res: ServerResponse, status: number, body: object, headOnly = false): void {
  const payload = Buffer.from(JSON.stringify(body, null, 2), 'utf8');
  res.writeHead(status, {
    'Content-Type': 'application/json; charset=utf-8',
    'Content-Length': payload.byteLength,
    'Cache-Control': 'no-store',
    'Access-Control-Allow-Origin': '*',
    'Access-Control-Allow-Methods': 'GET, HEAD, POST, OPTIONS',
    'Access-Control-Allow-Headers': 'Content-Type, Authorization',
    'X-Powered-By': 'DARIA Midnight Public Gateway (https://night.dariait.com)',
  });
  res.end(headOnly ? undefined : payload);
}

function extractBearerToken(authHeader: string | undefined): string | undefined {
  if (!authHeader) return undefined;
  const m = /^Bearer\s+(\S+)$/i.exec(authHeader.trim());
  return m?.[1];
}

function escapeHtml(raw: string): string {
  return raw
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#39;');
}

function buildLandingHtml(gatewayBaseUrl: string, defaultNetwork: MidnightNetwork): string {
  const safeGatewayUrl = escapeHtml(gatewayBaseUrl);
  const safeDefaultNet = escapeHtml(defaultNetwork);
  return `<!doctype html>
<html lang="en">
<head>
  <meta charset="utf-8">
  <meta name="viewport" content="width=device-width, initial-scale=1">
  <title>Midnight Zero-DUST Notary &amp; Receipt API · Powered by DARIA</title>
  <style>
    :root { color-scheme: dark; font-family: ui-sans-serif, system-ui, sans-serif; background: #0a0d13; color: #e8ecf3; }
    body { max-width: 880px; margin: 0 auto; padding: 36px 20px 60px; line-height: 1.55; }
    a { color: #b7ee76; }
    .tag { display: inline-block; font-size: 11px; font-weight: 700; letter-spacing: .08em; color: #b7ee76; background: #1d2f24; border: 1px solid #355442; border-radius: 6px; padding: 3px 9px; }
    h1 { margin: 10px 0 8px; font-size: clamp(24px, 4vw, 34px); letter-spacing: -.03em; }
    .card { background: #121721; border: 1px solid #27303d; border-radius: 12px; padding: 20px; margin-top: 18px; }
    pre { background: #0c1018; border: 1px solid #27303d; border-radius: 8px; padding: 13px; overflow-x: auto; font-size: 12.5px; color: #d7f4ba; }
    code { font-family: ui-monospace, monospace; }
  </style>
</head>
<body>
  <span class="tag">OPEN-SOURCE REFERENCE API · POWERED BY DARIA</span>
  <h1>Midnight Zero-DUST Notarization &amp; Counter-Sign Receipt API</h1>
  <p>Anchor SHA-256 document digests, software release checksums, or AI agent audit receipts on Midnight (default network: <code>${safeDefaultNet}</code>) with <code>0 DUST</code> and zero wallet setup — powered by <a href="${safeGatewayUrl}">${safeGatewayUrl}</a>.</p>

  <div class="card">
    <strong>Quickstart Endpoints</strong>
    <pre><code># 1. Anchor a SHA-256 digest on Midnight (hashes text locally; only 32-byte digest goes on-chain)
curl -sS -X POST http://localhost:8788/v1/notarize \\
  -H 'Content-Type: application/json' \\
  -d '{"text":"Release v1.0.0 artifact checksum verified","network":"${safeDefaultNet}"}'

# 2. Verify a notarization dealId against an expected SHA-256 digest
curl -sS "http://localhost:8788/v1/verify/&lt;DEAL_ID&gt;?sha256=&lt;64_HEX_SHA256&gt;&amp;network=${safeDefaultNet}"

# 3. Optional Party B counter-signature on Midnight
curl -sS -X POST http://localhost:8788/v1/notarizations/&lt;DEAL_ID&gt;/countersign \\
  -H 'Content-Type: application/json' \\
  -d '{"text":"Approved &amp; counter-signed by Party B","tradeSecret":"&lt;TRADE_SECRET&gt;","network":"${safeDefaultNet}"}'</code></pre>
    <p>OpenAPI 3.1 spec: <a href="/openapi.json"><code>/openapi.json</code></a> · Upstream gateway: <a href="${safeGatewayUrl}">${safeGatewayUrl}</a></p>
  </div>
</body>
</html>`;
}

function buildOpenApiSpec(gatewayBaseUrl: string, defaultNetwork: MidnightNetwork) {
  return {
    openapi: '3.1.0',
    info: {
      title: 'Midnight Zero-DUST Notarization & Counter-Sign Receipt API',
      version: '1.0.0',
      description: `Open-source SHA-256 document timestamping, bilateral counter-signing, and on-chain verification API on Midnight Mainnet & Preview, powered by DARIA (${gatewayBaseUrl}).`,
      license: { name: 'MIT', identifier: 'MIT' },
    },
    paths: {
      '/v1/health': { get: { summary: 'Service health and configured DARIA gateway URL' } },
      '/v1/hash': { post: { summary: 'Compute local SHA-256 digest without submitting on-chain' } },
      '/v1/notarize': {
        post: {
          summary: `Anchor a 64-hex SHA-256 digest on Midnight (default network: ${defaultNetwork}) with 0 DUST`,
        },
      },
      '/v1/notarizations/{dealId}/countersign': {
        post: { summary: 'Counter-sign an open Midnight notarization as Party B with 0 DUST' },
      },
      '/v1/verify/{dealId}': {
        get: {
          summary: 'Verify a Midnight notarization dealId against expected document & counter-signature SHA-256 digests',
        },
      },
    },
  };
}

export function createNotaryServer(client = new DariaNotaryClient()) {
  return createServer((req, res) => {
    const method = req.method ?? 'GET';
    const isRead = method === 'GET' || method === 'HEAD';
    const isHead = method === 'HEAD';

    if (method === 'OPTIONS') {
      res.writeHead(204, {
        'Access-Control-Allow-Origin': '*',
        'Access-Control-Allow-Methods': 'GET, HEAD, POST, OPTIONS',
        'Access-Control-Allow-Headers': 'Content-Type, Authorization',
        'Access-Control-Max-Age': '86400',
      });
      res.end();
      return;
    }

    const parsedUrl = new URL(req.url ?? '/', 'http://localhost');
    const cleanPath = parsedUrl.pathname.replace(/(?:\/|%20)+$/gi, '') || '/';

    void (async () => {
      try {
        if (isRead && cleanPath === '/') {
          const accept = (req.headers.accept ?? '').toLowerCase();
          if (accept.includes('text/html')) {
            const html = Buffer.from(
              buildLandingHtml(client.gatewayBaseUrl, client.defaultNetwork),
              'utf8',
            );
            res.writeHead(200, {
              'Content-Type': 'text/html; charset=utf-8',
              'Content-Length': html.byteLength,
            });
            res.end(isHead ? undefined : html);
            return;
          }
          sendJson(
            res,
            200,
            {
              service: 'midnight-notary',
              version: '1.0.0',
              defaultNetwork: client.defaultNetwork,
              poweredBy: client.gatewayBaseUrl,
              endpoints: [
                'GET /v1/health',
                'POST /v1/hash',
                'POST /v1/notarize',
                'POST /v1/notarizations/{dealId}/countersign',
                'GET /v1/verify/{dealId}?sha256=...&replySha256=...&txId=...&network=preview|mainnet',
                'GET /openapi.json',
              ],
            },
            isHead,
          );
          return;
        }

        if (isRead && cleanPath === '/openapi.json') {
          sendJson(res, 200, buildOpenApiSpec(client.gatewayBaseUrl, client.defaultNetwork), isHead);
          return;
        }

        if (isRead && cleanPath === '/v1/health') {
          sendJson(
            res,
            200,
            {
              ok: true,
              service: 'midnight-notary',
              defaultNetwork: client.defaultNetwork,
              upstreamGateway: client.gatewayBaseUrl,
              asOf: new Date().toISOString(),
            },
            isHead,
          );
          return;
        }

        if (method === 'POST' && cleanPath === '/v1/hash') {
          const body = await readJsonBody(req);
          const resolved = resolveDigestInput({
            sha256: typeof body.sha256 === 'string' ? body.sha256 : null,
            text: typeof body.text === 'string' ? body.text : null,
          });
          sendJson(res, 200, resolved);
          return;
        }

        if (method === 'POST' && cleanPath === '/v1/notarize') {
          const body = await readJsonBody(req);
          const network = parseNetwork(body.network, client.defaultNetwork);
          const receipt = await client.notarize({
            sha256: typeof body.sha256 === 'string' ? body.sha256 : null,
            text: typeof body.text === 'string' ? body.text : null,
            network,
            privateCounterparty:
              typeof body.privateCounterparty === 'boolean' ? body.privateCounterparty : true,
            expectedSecret: typeof body.expectedSecret === 'string' ? body.expectedSecret : null,
            expectedInfoCommitment:
              typeof body.expectedInfoCommitment === 'string' ? body.expectedInfoCommitment : null,
            contractAddress:
              typeof body.contractAddress === 'string' ? body.contractAddress : null,
            apiToken: extractBearerToken(req.headers.authorization),
            waitForConfirmation: body.waitForConfirmation === true,
          });
          sendJson(res, 201, { poweredBy: client.gatewayBaseUrl, receipt });
          return;
        }

        const counterMatch = /^\/v1\/notarizations\/([0-9a-fA-F]{64})\/countersign$/.exec(cleanPath);
        if (method === 'POST' && counterMatch) {
          const body = await readJsonBody(req);
          const network = parseNetwork(body.network, client.defaultNetwork);
          const receipt = await client.counterSign({
            dealId: counterMatch[1]!,
            sha256: typeof body.sha256 === 'string' ? body.sha256 : null,
            text: typeof body.text === 'string' ? body.text : null,
            rawSecretPreimage:
              typeof body.rawSecretPreimage === 'string' ? body.rawSecretPreimage : null,
            tradeSecret: typeof body.tradeSecret === 'string' ? body.tradeSecret : null,
            contractAddress:
              typeof body.contractAddress === 'string' ? body.contractAddress : null,
            network,
            apiToken: extractBearerToken(req.headers.authorization),
            waitForConfirmation: body.waitForConfirmation === true,
          });
          sendJson(res, 200, { poweredBy: client.gatewayBaseUrl, receipt });
          return;
        }

        if (isRead && cleanPath.startsWith('/v1/verify/')) {
          const dealId = decodeURIComponent(cleanPath.slice('/v1/verify/'.length));
          const network = parseNetwork(
            parsedUrl.searchParams.get('network'),
            client.defaultNetwork,
          );
          const report = await client.verify({
            dealId,
            expectedDocumentSha256: parsedUrl.searchParams.get('sha256'),
            expectedCounterSignatureSha256: parsedUrl.searchParams.get('replySha256'),
            transactionId: parsedUrl.searchParams.get('txId'),
            contractAddress: parsedUrl.searchParams.get('contract'),
            network,
          });
          sendJson(res, 200, { poweredBy: client.gatewayBaseUrl, report }, isHead);
          return;
        }

        sendJson(res, 404, { error: 'Not found' }, isHead);
      } catch (err) {
        if (err instanceof NotaryValidationError || err instanceof SyntaxError) {
          sendJson(res, 400, { error: err.message }, isHead);
          return;
        }
        if (err instanceof DariaNotaryUpstreamError) {
          sendJson(res, err.statusCode, { error: err.message, upstream: client.gatewayBaseUrl }, isHead);
          return;
        }
        sendJson(res, 500, { error: err instanceof Error ? err.message : 'Internal error' }, isHead);
      }
    })();
  });
}
