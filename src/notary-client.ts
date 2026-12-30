import {
  formatDustFromSpeck,
  normalizeHex32,
  NotaryValidationError,
  resolveDigestInput,
} from './digest.js';

export type MidnightNetwork = 'preview' | 'mainnet';

export class DariaNotaryUpstreamError extends Error {
  constructor(
    readonly statusCode: number,
    message: string,
  ) {
    super(message);
    this.name = 'DariaNotaryUpstreamError';
  }
}

export interface DariaNotaryClientOptions {
  gatewayBaseUrl?: string;
  apiToken?: string;
  defaultNetwork?: MidnightNetwork;
  timeoutMs?: number;
  fetchImpl?: typeof fetch;
}

export interface NotarizationReceipt {
  readonly receiptVersion: '1.0';
  readonly mode: 'private_countersign' | 'open_notarization';
  readonly network: MidnightNetwork;
  readonly contractAddress: string;
  readonly dealId: string;
  readonly transactionId: string;
  readonly documentSha256: string;
  readonly sourceKind: 'prehashed_sha256' | 'local_utf8_sha256';
  readonly expectedInfoCommitment: string;
  readonly cancelSecret: string | null;
  readonly tradeSecret: string | null;
  readonly userPaidDust: '0.0';
  readonly confirmation?: {
    readonly confirmed: boolean;
    readonly dealStatus: string | null;
    readonly blockHeight: number | null;
    readonly blockHash: string | null;
    readonly sponsoredFeeDust: string | null;
  };
  readonly links: {
    readonly portalInspectUrl: string;
    readonly counterpartySignUrl: string | null;
    readonly dealApiUrl: string;
    readonly txStatusApiUrl: string;
  };
  readonly createdAt: string;
}

export interface CounterSignReceipt {
  readonly receiptVersion: '1.0';
  readonly network: MidnightNetwork;
  readonly contractAddress: string;
  readonly dealId: string;
  readonly transactionId: string;
  readonly counterSignatureSha256: string;
  readonly sourceKind: 'prehashed_sha256' | 'local_utf8_sha256';
  readonly userPaidDust: '0.0';
  readonly confirmation?: {
    readonly confirmed: boolean;
    readonly dealStatus: string | null;
    readonly blockHeight: number | null;
    readonly blockHash: string | null;
    readonly sponsoredFeeDust: string | null;
  };
  readonly links: {
    readonly portalInspectUrl: string;
    readonly dealApiUrl: string;
    readonly txStatusApiUrl: string;
  };
  readonly settledAt: string;
}

export interface VerificationReport {
  readonly network: MidnightNetwork;
  readonly contractAddress: string;
  readonly dealId: string;
  readonly foundOnChain: boolean;
  readonly notarizationStatus: 'OPEN' | 'COMPLETED' | 'CANCELLED' | 'NOT_FOUND';
  readonly onChainDocumentSha256: string | null;
  readonly onChainCounterSignatureSha256: string | null;
  readonly requiresTradeSecretToCounterSign: boolean | null;
  readonly verification: {
    readonly expectedDocumentSha256: string | null;
    readonly documentMatchesOnChain: boolean | null;
    readonly expectedCounterSignatureSha256: string | null;
    readonly counterSignatureMatchesOnChain: boolean | null;
  };
  readonly transaction?: {
    readonly transactionId: string;
    readonly status: string;
    readonly executionStatus: string | null;
    readonly blockHeight: number | null;
    readonly blockHash: string | null;
    readonly sponsoredFeeDust: string | null;
  };
  readonly portalInspectUrl: string;
  readonly verifiedAt: string;
}

const ZERO_HEX_32 = '00'.repeat(32);

export class DariaNotaryClient {
  readonly gatewayBaseUrl: string;
  readonly defaultNetwork: MidnightNetwork;
  private readonly apiToken: string | undefined;
  private readonly timeoutMs: number;
  private readonly fetchImpl: typeof fetch;

  constructor(options?: DariaNotaryClientOptions) {
    const base = (options?.gatewayBaseUrl ?? 'https://night.dariait.com').trim().replace(/\/+$/, '');
    this.gatewayBaseUrl = base || 'https://night.dariait.com';
    this.defaultNetwork = options?.defaultNetwork ?? 'preview';
    this.apiToken = options?.apiToken?.trim() || undefined;
    this.timeoutMs = options?.timeoutMs ?? 90_000;
    this.fetchImpl = options?.fetchImpl ?? fetch;
  }

  private apiBase(network: MidnightNetwork): string {
    return network === 'preview'
      ? `${this.gatewayBaseUrl}/api/preview`
      : `${this.gatewayBaseUrl}/api`;
  }

  private headers(apiTokenOverride?: string, extra?: Record<string, string>): Record<string, string> {
    const tok = apiTokenOverride?.trim() || this.apiToken;
    return {
      'User-Agent': 'midnight-notary/1.0 (+https://night.dariait.com)',
      Accept: 'application/json',
      ...(tok ? { Authorization: `Bearer ${tok}` } : {}),
      ...extra,
    };
  }

  private buildPortalUrl(
    network: MidnightNetwork,
    contractAddress: string,
    dealId: string,
    tradeSecret?: string | null,
  ): string {
    const frag = new URLSearchParams({
      contract: contractAddress,
      deal: dealId,
      ...(tradeSecret ? { secret: tradeSecret } : {}),
    });
    return `${this.gatewayBaseUrl}/?network=${encodeURIComponent(network)}#${frag.toString()}`;
  }

  async notarize(params: {
    sha256?: string | null;
    text?: string | null;
    network?: MidnightNetwork;
    privateCounterparty?: boolean;
    expectedSecret?: string | null;
    expectedInfoCommitment?: string | null;
    contractAddress?: string | null;
    apiToken?: string;
    waitForConfirmation?: boolean;
    waitTimeoutMs?: number;
  }): Promise<NotarizationReceipt> {
    const network = params.network ?? this.defaultNetwork;
    const { sha256, sourceKind } = resolveDigestInput({
      sha256: params.sha256,
      text: params.text,
      fieldLabel: 'document',
    });
    const privateCounterparty = params.privateCounterparty ?? true;
    const expectedCommitment = params.expectedInfoCommitment
      ? normalizeHex32(params.expectedInfoCommitment, 'expectedInfoCommitment')
      : undefined;
    const contractAddr = params.contractAddress
      ? normalizeHex32(params.contractAddress, 'contractAddress')
      : undefined;

    const res = await this.fetchImpl(`${this.apiBase(network)}/swap/agreements`, {
      method: 'POST',
      headers: this.headers(params.apiToken, { 'Content-Type': 'application/json' }),
      body: JSON.stringify({
        // Always send ONLY the 64-hex SHA-256 digest so raw document content never leaves the client
        terms: sha256,
        privateCounterparty,
        ...(params.expectedSecret ? { expectedSecret: params.expectedSecret } : {}),
        ...(expectedCommitment ? { expectedInfoCommitment: expectedCommitment } : {}),
        ...(contractAddr ? { contractAddress: contractAddr } : {}),
      }),
      signal: AbortSignal.timeout(this.timeoutMs),
    });

    let body: unknown;
    try {
      body = await res.json();
    } catch {
      throw new DariaNotaryUpstreamError(502, `DARIA gateway returned non-JSON HTTP ${res.status}`);
    }
    const data = (typeof body === 'object' && body !== null ? body : {}) as Record<string, unknown>;
    if (!res.ok) {
      throw new DariaNotaryUpstreamError(
        res.status,
        typeof data.error === 'string' ? data.error : `DARIA gateway HTTP ${res.status}`,
      );
    }

    const contractAddress = String(data.contractAddress ?? '');
    const dealId = String(data.dealId ?? '');
    const transactionId = String(data.transactionId ?? '');
    const tradeSecret = typeof data.tradeSecret === 'string' && data.tradeSecret ? data.tradeSecret : null;
    const cancelSecret = typeof data.cancelSecret === 'string' && data.cancelSecret ? data.cancelSecret : null;

    let confirmation: NotarizationReceipt['confirmation'] | undefined;
    if (params.waitForConfirmation) {
      confirmation = await this.waitForConfirmation({
        network,
        dealId,
        transactionId,
        contractAddress,
        targetDealStatus: 'OPEN',
        timeoutMs: params.waitTimeoutMs ?? 60_000,
      });
    }

    return {
      receiptVersion: '1.0',
      mode: privateCounterparty ? 'private_countersign' : 'open_notarization',
      network,
      contractAddress,
      dealId,
      transactionId,
      documentSha256: sha256,
      sourceKind,
      expectedInfoCommitment: String(data.expectedInfoCommitment ?? ZERO_HEX_32),
      cancelSecret,
      tradeSecret,
      userPaidDust: '0.0',
      ...(confirmation ? { confirmation } : {}),
      links: {
        portalInspectUrl: this.buildPortalUrl(network, contractAddress, dealId),
        counterpartySignUrl: tradeSecret
          ? this.buildPortalUrl(network, contractAddress, dealId, tradeSecret)
          : this.buildPortalUrl(network, contractAddress, dealId),
        dealApiUrl: `${this.apiBase(network)}/swap/deals/${dealId}`,
        txStatusApiUrl: `${this.apiBase(network)}/status/${transactionId}`,
      },
      createdAt: new Date().toISOString(),
    };
  }

  async counterSign(params: {
    dealId: string;
    sha256?: string | null;
    text?: string | null;
    rawSecretPreimage?: string | null;
    tradeSecret?: string | null;
    contractAddress?: string | null;
    network?: MidnightNetwork;
    apiToken?: string;
    waitForConfirmation?: boolean;
    waitTimeoutMs?: number;
  }): Promise<CounterSignReceipt> {
    const network = params.network ?? this.defaultNetwork;
    const dealId = normalizeHex32(params.dealId, 'dealId');
    const tradeSecret = params.tradeSecret
      ? normalizeHex32(params.tradeSecret, 'tradeSecret')
      : undefined;
    const contractAddr = params.contractAddress
      ? normalizeHex32(params.contractAddress, 'contractAddress')
      : undefined;

    let payloadToSubmit: string;
    let counterSigSha256: string;
    let sourceKind: 'prehashed_sha256' | 'local_utf8_sha256';

    if (params.rawSecretPreimage && params.rawSecretPreimage.trim()) {
      // When the maker locked an expectedInfoCommitment against a secret preimage,
      // the ZK circuit proves knowledge of that preimage hash
      const resolved = resolveDigestInput({
        text: params.rawSecretPreimage,
        fieldLabel: 'rawSecretPreimage',
      });
      payloadToSubmit = resolved.sha256;
      counterSigSha256 = resolved.sha256;
      sourceKind = resolved.sourceKind;
    } else {
      const resolved = resolveDigestInput({
        sha256: params.sha256,
        text: params.text,
        fieldLabel: 'counterSignature',
      });
      payloadToSubmit = resolved.sha256;
      counterSigSha256 = resolved.sha256;
      sourceKind = resolved.sourceKind;
    }

    const res = await this.fetchImpl(
      `${this.apiBase(network)}/swap/agreements/${dealId}/settle`,
      {
        method: 'POST',
        headers: this.headers(params.apiToken, { 'Content-Type': 'application/json' }),
        body: JSON.stringify({
          payload: payloadToSubmit,
          ...(tradeSecret ? { tradeSecret } : {}),
          ...(contractAddr ? { contractAddress: contractAddr } : {}),
        }),
        signal: AbortSignal.timeout(this.timeoutMs),
      },
    );

    let body: unknown;
    try {
      body = await res.json();
    } catch {
      throw new DariaNotaryUpstreamError(502, `DARIA gateway returned non-JSON HTTP ${res.status}`);
    }
    const data = (typeof body === 'object' && body !== null ? body : {}) as Record<string, unknown>;
    if (!res.ok) {
      throw new DariaNotaryUpstreamError(
        res.status,
        typeof data.error === 'string' ? data.error : `DARIA gateway HTTP ${res.status}`,
      );
    }

    const contractAddress = String(data.contractAddress ?? contractAddr ?? '');
    const transactionId = String(data.transactionId ?? '');
    const settledDigest =
      typeof data.settledPayload === 'string' && data.settledPayload.length === 64
        ? data.settledPayload.toLowerCase()
        : counterSigSha256;

    let confirmation: CounterSignReceipt['confirmation'] | undefined;
    if (params.waitForConfirmation) {
      confirmation = await this.waitForConfirmation({
        network,
        dealId,
        transactionId,
        contractAddress,
        targetDealStatus: 'COMPLETED',
        timeoutMs: params.waitTimeoutMs ?? 60_000,
      });
    }

    return {
      receiptVersion: '1.0',
      network,
      contractAddress,
      dealId,
      transactionId,
      counterSignatureSha256: settledDigest,
      sourceKind,
      userPaidDust: '0.0',
      ...(confirmation ? { confirmation } : {}),
      links: {
        portalInspectUrl: this.buildPortalUrl(network, contractAddress, dealId),
        dealApiUrl: `${this.apiBase(network)}/swap/deals/${dealId}`,
        txStatusApiUrl: `${this.apiBase(network)}/status/${transactionId}`,
      },
      settledAt: new Date().toISOString(),
    };
  }

  async verify(params: {
    dealId: string;
    expectedDocumentSha256?: string | null;
    expectedCounterSignatureSha256?: string | null;
    transactionId?: string | null;
    contractAddress?: string | null;
    network?: MidnightNetwork;
  }): Promise<VerificationReport> {
    const network = params.network ?? this.defaultNetwork;
    const dealId = normalizeHex32(params.dealId, 'dealId');
    const expectedDoc = params.expectedDocumentSha256
      ? normalizeHex32(params.expectedDocumentSha256, 'expectedDocumentSha256')
      : null;
    const expectedReply = params.expectedCounterSignatureSha256
      ? normalizeHex32(params.expectedCounterSignatureSha256, 'expectedCounterSignatureSha256')
      : null;
    const contractAddr = params.contractAddress
      ? normalizeHex32(params.contractAddress, 'contractAddress')
      : null;

    if (params.transactionId && !/^[0-9a-fA-F]{2,256}$/.test(params.transactionId.trim())) {
      throw new NotaryValidationError('transactionId must be a hexadecimal string');
    }
    const cleanTxId = params.transactionId?.trim().toLowerCase() || null;

    const dealQs = contractAddr ? `?contract=${encodeURIComponent(contractAddr)}` : '';
    const [dealRes, txRes] = await Promise.all([
      this.fetchImpl(`${this.apiBase(network)}/swap/deals/${dealId}${dealQs}`, {
        method: 'GET',
        headers: this.headers(),
        signal: AbortSignal.timeout(15_000),
      }),
      cleanTxId
        ? this.fetchImpl(`${this.apiBase(network)}/status/${cleanTxId}`, {
            method: 'GET',
            headers: this.headers(),
            signal: AbortSignal.timeout(15_000),
          }).catch(() => null)
        : Promise.resolve(null),
    ]);

    let dealBody: unknown;
    try {
      dealBody = await dealRes.json();
    } catch {
      throw new DariaNotaryUpstreamError(502, `DARIA deal lookup returned non-JSON HTTP ${dealRes.status}`);
    }
    const dealData = (typeof dealBody === 'object' && dealBody !== null ? dealBody : {}) as {
      error?: string;
      contractAddress?: string;
      found?: boolean;
      offer?: {
        status?: 'OPEN' | 'COMPLETED' | 'CANCELLED';
        offeredKind?: string;
        offeredColor?: string;
        settledPayload?: string | null;
        requiresTradeSecret?: boolean;
      } | null;
    };
    if (!dealRes.ok) {
      throw new DariaNotaryUpstreamError(
        dealRes.status,
        dealData.error || `DARIA deal lookup HTTP ${dealRes.status}`,
      );
    }

    const found = Boolean(dealData.found && dealData.offer);
    const offer = dealData.offer ?? null;
    const contractAddress = dealData.contractAddress ?? contractAddr ?? '';
    const onChainDoc = offer?.offeredColor ? offer.offeredColor.toLowerCase() : null;
    const onChainReply = offer?.settledPayload ? offer.settledPayload.toLowerCase() : null;

    let txReport: VerificationReport['transaction'] | undefined;
    if (cleanTxId && txRes && txRes.ok) {
      const txJson = (await txRes.json().catch(() => null)) as {
        status?: string;
        executionStatus?: string;
        blockHeight?: number;
        blockHash?: string;
        paidFeeSpecks?: string;
      } | null;
      if (txJson && typeof txJson.status === 'string') {
        txReport = {
          transactionId: cleanTxId,
          status: txJson.status,
          executionStatus: txJson.executionStatus ?? null,
          blockHeight: typeof txJson.blockHeight === 'number' ? txJson.blockHeight : null,
          blockHash: txJson.blockHash ?? null,
          sponsoredFeeDust: formatDustFromSpeck(txJson.paidFeeSpecks),
        };
      }
    }

    return {
      network,
      contractAddress,
      dealId,
      foundOnChain: found,
      notarizationStatus: found && offer?.status ? offer.status : 'NOT_FOUND',
      onChainDocumentSha256: onChainDoc,
      onChainCounterSignatureSha256: onChainReply,
      requiresTradeSecretToCounterSign: offer ? Boolean(offer.requiresTradeSecret) : null,
      verification: {
        expectedDocumentSha256: expectedDoc,
        documentMatchesOnChain: expectedDoc && onChainDoc ? expectedDoc === onChainDoc : null,
        expectedCounterSignatureSha256: expectedReply,
        counterSignatureMatchesOnChain:
          expectedReply !== null
            ? onChainReply !== null && expectedReply === onChainReply
            : null,
      },
      ...(txReport ? { transaction: txReport } : {}),
      portalInspectUrl: this.buildPortalUrl(network, contractAddress, dealId),
      verifiedAt: new Date().toISOString(),
    };
  }

  private async waitForConfirmation(params: {
    network: MidnightNetwork;
    dealId: string;
    transactionId: string;
    contractAddress: string;
    targetDealStatus: 'OPEN' | 'COMPLETED';
    timeoutMs: number;
  }) {
    const started = Date.now();
    while (Date.now() - started < params.timeoutMs) {
      await new Promise((r) => setTimeout(r, 2_500));
      const report = await this.verify({
        dealId: params.dealId,
        transactionId: params.transactionId,
        contractAddress: params.contractAddress,
        network: params.network,
      }).catch(() => null);

      const txConfirmed = report?.transaction?.status === 'confirmed';
      const statusReached = report?.notarizationStatus === params.targetDealStatus ||
        (params.targetDealStatus === 'OPEN' && report?.notarizationStatus === 'COMPLETED');

      if (report && (txConfirmed || statusReached) && report.foundOnChain) {
        return {
          confirmed: true,
          dealStatus: report.notarizationStatus,
          blockHeight: report.transaction?.blockHeight ?? null,
          blockHash: report.transaction?.blockHash ?? null,
          sponsoredFeeDust: report.transaction?.sponsoredFeeDust ?? null,
        };
      }
    }
    return {
      confirmed: false,
      dealStatus: null,
      blockHeight: null,
      blockHash: null,
      sponsoredFeeDust: null,
    };
  }
}
