#!/usr/bin/env node
import { sha256File } from './digest.js';
import { DariaNotaryClient, type MidnightNetwork } from './notary-client.js';

function usage(): void {
  console.log(`Midnight Zero-DUST On-Chain Notary & Counter-Sign CLI (powered by https://night.dariait.com)

Usage:
  midnight-notary hash (--file <path> | --text <string>)
  midnight-notary notarize (--file <path> | --text <string> | --sha256 <64-hex>) [--network preview|mainnet] [--open] [--wait]
  midnight-notary countersign <dealId> (--file <path> | --text <string> | --sha256 <64-hex>) [--trade-secret <64-hex>] [--network preview|mainnet] [--wait]
  midnight-notary verify <dealId> [--file <path> | --text <string> | --sha256 <64-hex>] [--reply-sha256 <64-hex>] [--tx <txId>] [--network preview|mainnet]

Environment:
  DARIA_GATEWAY_URL   Upstream DARIA gateway (default: https://night.dariait.com)
  DARIA_API_TOKEN     Optional Bearer token for higher daily submission quotas`);
}

function readFlag(args: readonly string[], name: string): string | undefined {
  const idx = args.indexOf(name);
  if (idx !== -1 && args[idx + 1] && !args[idx + 1]!.startsWith('--')) {
    return args[idx + 1]!;
  }
  return undefined;
}

async function resolveCliDigest(args: readonly string[]): Promise<{ sha256?: string; text?: string }> {
  const filePath = readFlag(args, '--file');
  if (filePath) {
    const { sha256 } = await sha256File(filePath);
    return { sha256 };
  }
  const sha256 = readFlag(args, '--sha256');
  if (sha256) return { sha256 };
  const text = readFlag(args, '--text');
  if (text !== undefined) return { text };
  return {};
}

async function main(): Promise<void> {
  const args = process.argv.slice(2);
  const cmd = args[0];
  if (!cmd || cmd === '--help' || cmd === '-h') {
    usage();
    return;
  }

  const rawNet = (readFlag(args, '--network') ?? 'preview').toLowerCase();
  if (rawNet !== 'preview' && rawNet !== 'mainnet') {
    throw new Error('--network must be preview or mainnet');
  }
  const network: MidnightNetwork = rawNet;
  const wait = args.includes('--wait');

  const client = new DariaNotaryClient({
    gatewayBaseUrl: process.env.DARIA_GATEWAY_URL || 'https://night.dariait.com',
    apiToken: process.env.DARIA_API_TOKEN,
    defaultNetwork: network,
  });

  if (cmd === 'hash') {
    const filePath = readFlag(args, '--file');
    if (filePath) {
      console.log(JSON.stringify({ file: filePath, ...(await sha256File(filePath)) }, null, 2));
      return;
    }
    const text = readFlag(args, '--text');
    if (text === undefined) throw new Error('Pass --file <path> or --text <string>');
    const { resolveDigestInput } = await import('./digest.js');
    console.log(JSON.stringify(resolveDigestInput({ text }), null, 2));
    return;
  }

  if (cmd === 'notarize') {
    const input = await resolveCliDigest(args);
    const receipt = await client.notarize({
      ...input,
      network,
      privateCounterparty: !args.includes('--open'),
      waitForConfirmation: wait,
    });
    console.log(JSON.stringify(receipt, null, 2));
    return;
  }

  if (cmd === 'countersign') {
    const dealId = args[1];
    if (!dealId || dealId.startsWith('--')) throw new Error('Pass <dealId> as first argument');
    const input = await resolveCliDigest(args);
    const receipt = await client.counterSign({
      dealId,
      ...input,
      tradeSecret: readFlag(args, '--trade-secret') ?? null,
      network,
      waitForConfirmation: wait,
    });
    console.log(JSON.stringify(receipt, null, 2));
    return;
  }

  if (cmd === 'verify') {
    const dealId = args[1];
    if (!dealId || dealId.startsWith('--')) throw new Error('Pass <dealId> as first argument');
    const input = await resolveCliDigest(args);
    let expectedDoc = input.sha256 ?? null;
    if (!expectedDoc && input.text !== undefined) {
      const { resolveDigestInput } = await import('./digest.js');
      expectedDoc = resolveDigestInput({ text: input.text }).sha256;
    }
    const report = await client.verify({
      dealId,
      expectedDocumentSha256: expectedDoc,
      expectedCounterSignatureSha256: readFlag(args, '--reply-sha256') ?? null,
      transactionId: readFlag(args, '--tx') ?? null,
      network,
    });
    console.log(JSON.stringify(report, null, 2));
    return;
  }

  throw new Error(`Unknown command "${cmd}". Run with --help for usage.`);
}

main().catch((err: unknown) => {
  console.error('Error:', err instanceof Error ? err.message : String(err));
  process.exit(1);
});
