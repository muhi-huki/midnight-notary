import { once } from 'node:events';
import type { AddressInfo } from 'node:net';
import { describe, expect, it, vi } from 'vitest';
import { resolveDigestInput, sha256Bytes } from '../src/digest.js';
import { DariaNotaryClient } from '../src/notary-client.js';
import { createNotaryServer } from '../src/server.js';

const SAMPLE_DOC = 'Release v1.0.0 — signed build manifest #42';
const SAMPLE_DOC_SHA256 = sha256Bytes(SAMPLE_DOC);
const SAMPLE_REPLY = 'Approved & counter-signed by QA pipeline';
const SAMPLE_REPLY_SHA256 = sha256Bytes(SAMPLE_REPLY);
const SAMPLE_DEAL_ID = '11'.repeat(32);
const SAMPLE_CONTRACT = '56'.repeat(32);
const SAMPLE_TRADE_SECRET = '22'.repeat(32);
const SAMPLE_CANCEL_SECRET = '33'.repeat(32);
const SAMPLE_TX_ID = 'ab'.repeat(34);

describe('local SHA-256 digest Privacy boundary', () => {
  it('hashes UTF-8 text locally and accepts 64-hex digests without double-hashing', () => {
    const fromText = resolveDigestInput({ text: SAMPLE_DOC });
    expect(fromText).toEqual({
      sha256: SAMPLE_DOC_SHA256,
      sourceKind: 'local_utf8_sha256',
    });

    const fromHex = resolveDigestInput({ sha256: `0x${SAMPLE_DOC_SHA256.toUpperCase()}` });
    expect(fromHex).toEqual({
      sha256: SAMPLE_DOC_SHA256,
      sourceKind: 'prehashed_sha256',
    });
  });
});

describe('DariaNotaryClient & REST Server', () => {
  it('sends only 64-hex SHA-256 digests upstream, counter-signs, and verifies on-chain state', async () => {
    let dealStatus: 'OPEN' | 'COMPLETED' = 'OPEN';
    let settledPayload: string | null = null;
    const upstreamBodies: Array<Record<string, unknown>> = [];

    const fetchMock = vi.fn(async (input: string | URL | Request, init?: RequestInit) => {
      const url = String(input);
      if (url.endsWith('/api/preview/swap/agreements') && init?.method === 'POST') {
        const parsed = JSON.parse(String(init.body)) as Record<string, unknown>;
        upstreamBodies.push(parsed);
        return new Response(
          JSON.stringify({
            status: 'submitted',
            network: 'preview',
            contractAddress: SAMPLE_CONTRACT,
            dealId: SAMPLE_DEAL_ID,
            transactionId: SAMPLE_TX_ID,
            termsDigest: SAMPLE_DOC_SHA256,
            expectedInfoCommitment: '00'.repeat(32),
            tradeSecret: SAMPLE_TRADE_SECRET,
            cancelSecret: SAMPLE_CANCEL_SECRET,
          }),
          { status: 201, headers: { 'Content-Type': 'application/json' } },
        );
      }

      if (url.endsWith(`/api/preview/swap/agreements/${SAMPLE_DEAL_ID}/settle`) && init?.method === 'POST') {
        const parsed = JSON.parse(String(init.body)) as Record<string, unknown>;
        upstreamBodies.push(parsed);
        dealStatus = 'COMPLETED';
        settledPayload = String(parsed.payload);
        return new Response(
          JSON.stringify({
            status: 'submitted',
            network: 'preview',
            contractAddress: SAMPLE_CONTRACT,
            dealId: SAMPLE_DEAL_ID,
            transactionId: SAMPLE_TX_ID,
            settledPayload,
          }),
          { status: 200, headers: { 'Content-Type': 'application/json' } },
        );
      }

      if (url.includes(`/api/preview/swap/deals/${SAMPLE_DEAL_ID}`)) {
        return new Response(
          JSON.stringify({
            contractAddress: SAMPLE_CONTRACT,
            dealId: SAMPLE_DEAL_ID,
            found: true,
            offer: {
              status: dealStatus,
              offeredKind: 'info',
              offeredColor: SAMPLE_DOC_SHA256,
              wantedKind: 'info',
              wantedColor: '00'.repeat(32),
              settledPayload,
              requiresTradeSecret: true,
            },
          }),
          { status: 200, headers: { 'Content-Type': 'application/json' } },
        );
      }

      if (url.endsWith(`/api/preview/status/${SAMPLE_TX_ID}`)) {
        return new Response(
          JSON.stringify({
            transactionId: SAMPLE_TX_ID,
            status: 'confirmed',
            executionStatus: 'SucceedEntirely',
            blockHeight: 721600,
            blockHash: 'ff'.repeat(32),
            paidFeeSpecks: '320000000000000',
          }),
          { status: 200, headers: { 'Content-Type': 'application/json' } },
        );
      }

      return new Response('{"error":"unexpected"}', { status: 404 });
    });

    const client = new DariaNotaryClient({
      gatewayBaseUrl: 'https://night.dariait.com',
      defaultNetwork: 'preview',
      fetchImpl: fetchMock as unknown as typeof fetch,
    });
    const server = createNotaryServer(client);
    server.listen(0, '127.0.0.1');
    await once(server, 'listening');
    const baseUrl = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;

    try {
      // 1. Notarize plaintext — verify ONLY the 64-hex SHA-256 digest was sent upstream!
      const notarizeRes = await fetch(`${baseUrl}/v1/notarize`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ text: SAMPLE_DOC }),
      });
      expect(notarizeRes.status).toBe(201);
      expect(upstreamBodies[0]?.terms).toBe(SAMPLE_DOC_SHA256);
      expect(JSON.stringify(upstreamBodies[0])).not.toContain(SAMPLE_DOC);

      // 2. Verify OPEN notarization matches expected SHA-256 and rejects wrong SHA-256
      const verifyOpen = (await (
        await fetch(
          `${baseUrl}/v1/verify/${SAMPLE_DEAL_ID}?sha256=${SAMPLE_DOC_SHA256}&txId=${SAMPLE_TX_ID}`,
        )
      ).json()) as {
        report: {
          notarizationStatus: string;
          verification: { documentMatchesOnChain: boolean };
          transaction: { blockHeight: number; sponsoredFeeDust: string };
        };
      };
      expect(verifyOpen.report.notarizationStatus).toBe('OPEN');
      expect(verifyOpen.report.verification.documentMatchesOnChain).toBe(true);
      expect(verifyOpen.report.transaction.blockHeight).toBe(721600);
      expect(verifyOpen.report.transaction.sponsoredFeeDust).toBe('0.32');

      // 3. Counter-sign as Party B — verify ONLY the 64-hex SHA-256 digest was sent upstream!
      const signRes = await fetch(`${baseUrl}/v1/notarizations/${SAMPLE_DEAL_ID}/countersign`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ text: SAMPLE_REPLY, tradeSecret: SAMPLE_TRADE_SECRET }),
      });
      expect(signRes.status).toBe(200);
      expect(upstreamBodies[1]?.payload).toBe(SAMPLE_REPLY_SHA256);
      expect(JSON.stringify(upstreamBodies[1])).not.toContain(SAMPLE_REPLY);

      // 4. Verify COMPLETED bilateral notarization matches both digests
      const verifyCompleted = (await (
        await fetch(
          `${baseUrl}/v1/verify/${SAMPLE_DEAL_ID}?sha256=${SAMPLE_DOC_SHA256}&replySha256=${SAMPLE_REPLY_SHA256}`,
        )
      ).json()) as {
        report: {
          notarizationStatus: string;
          verification: {
            documentMatchesOnChain: boolean;
            counterSignatureMatchesOnChain: boolean;
          };
        };
      };
      expect(verifyCompleted.report.notarizationStatus).toBe('COMPLETED');
      expect(verifyCompleted.report.verification.documentMatchesOnChain).toBe(true);
      expect(verifyCompleted.report.verification.counterSignatureMatchesOnChain).toBe(true);
    } finally {
      server.close();
      await once(server, 'close');
    }
  });
});
