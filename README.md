# Midnight Zero-DUST Notarization & Counter-Sign Receipt API (`midnight-notary`)

Open-source TypeScript REST API, library, and CLI for anchoring **SHA-256 document digests, software release checksums, dataset manifests, and bilateral counter-signatures** on **Midnight Mainnet & Preview** with **`0 DUST`** and zero wallet setup — powered by the **[DARIA Public Midnight Gateway](https://night.dariait.com)**.

- **Live interactive UI:** [https://night.dariait.com/#projects](https://night.dariait.com/#projects)
- **Live verification API:** `https://night.dariait.com/api/projects/notary/verify/<dealId>?sha256=<64-hex>`
- **Source repository:** [https://github.com/muhi-huki/midnight-notary](https://github.com/muhi-huki/midnight-notary)

## Privacy by Default (Zero Plaintext On-Chain or Over the Wire)

1. **Client-side SHA-256 hashing:** When you pass `--file ./contract.pdf` or `--text "..."` to `midnight-notary`, the file or text is hashed **locally** using SHA-256. **Only the 64-character hex digest** is transmitted to `https://night.dariait.com/api[/preview]/swap/agreements` and proven into Midnight's Compact v3 contract.
2. **Optional bilateral counter-signing:** Party A can generate a counter-signable notarization (`tradeSecret` gated). Party B hashes their approval or deliverable locally (`countersign <dealId>`) to write their 32-byte `settledPayload` SHA-256 onto the exact same Midnight deal record.
3. **Zero wallet, `0 DUST` cost to callers:** Network `DUST` fees are sponsored automatically by DARIA's DUST pool (`Preview` by default for unlimited risk-free CI/CD testing; `--network mainnet` for permanent Midnight Mainnet anchoring).

---

## Quickstart

Requires **Node.js 22+** (zero runtime npm dependencies).

```bash
npm install
npm test
```

### CLI Examples

```bash
# 1. Anchor a local file's SHA-256 on Midnight Preview and wait for block confirmation
npm run cli -- notarize --file ./README.md --network preview --wait

# 2. Verify any local file against its on-chain Midnight dealId
npm run cli -- verify <DEAL_ID> --file ./README.md --network preview

# 3. Optional Party B counter-signature
npm run cli -- countersign <DEAL_ID> --text "Counter-signed & accepted" --trade-secret <TRADE_SECRET> --network preview --wait

# 4. Permanent Midnight Mainnet notarization
npm run cli -- notarize --file ./release.tar.gz --network mainnet --wait
```

### Run the Public REST API Server

```bash
npm run dev
# Listening on http://0.0.0.0:8788 (default network: preview, upstream: https://night.dariait.com)
```

| Method & Path | Description |
| --- | --- |
| `GET /` | HTML quickstart page (or JSON directory with `Accept: application/json`) |
| `GET /openapi.json` | OpenAPI 3.1 specification |
| `GET /v1/health` | Service liveness check |
| `POST /v1/hash` | Compute local SHA-256 digest (`{"text":"..."}`) without submitting on-chain |
| `POST /v1/notarize` | Anchor a SHA-256 digest (`{"sha256":"..."}` or `{"text":"..."}`) on Midnight with `0 DUST` |
| `POST /v1/notarizations/:dealId/countersign` | Counter-sign an open Midnight notarization as Party B (`0 DUST`) |
| `GET /v1/verify/:dealId?sha256=...&replySha256=...&txId=...` | Verify document & counter-signature digests against Midnight on-chain contract state |

---

## Upstream Midnight Gateway (`https://night.dariait.com`)

Powered by **[https://night.dariait.com](https://night.dariait.com)**:
- **Zero-DUST Compact v3 M2M Agreements:** `/api/swap/agreements` & `/api/preview/swap/agreements`
- **On-Chain Deal & Finality Verification:** `/api/swap/deals/:dealId` & `/api/status/:txId`
- **Read-Only GraphQL v4 Indexer & Guarded Node RPC:** `/api/indexer` & `/api/rpc`
- **AI Agent Runbook:** [`https://night.dariait.com/SKILL.md`](https://night.dariait.com/SKILL.md)

## License

[MIT](./LICENSE)
