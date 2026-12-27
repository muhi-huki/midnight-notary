import { createHash } from 'node:crypto';
import { readFile } from 'node:fs/promises';

export class NotaryValidationError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'NotaryValidationError';
  }
}

export function sha256Bytes(data: Uint8Array | Buffer | string): string {
  return createHash('sha256').update(data).digest('hex');
}

export async function sha256File(filePath: string): Promise<{ sha256: string; byteLength: number }> {
  const buf = await readFile(filePath);
  return { sha256: sha256Bytes(buf), byteLength: buf.byteLength };
}

export function normalizeHex32(raw: string, fieldName = 'sha256'): string {
  const trimmed = raw.trim();
  const clean = trimmed.startsWith('0x') || trimmed.startsWith('0X') ? trimmed.slice(2) : trimmed;
  if (!/^[0-9a-fA-F]{64}$/.test(clean)) {
    throw new NotaryValidationError(`${fieldName} must be a 64-character hexadecimal SHA-256 digest`);
  }
  return clean.toLowerCase();
}

/**
 * Resolves either a pre-computed 64-hex SHA-256 digest or arbitrary UTF-8 text
 * into a 64-hex SHA-256 digest locally, ensuring plaintext never needs to leave the client.
 */
export function resolveDigestInput(params: {
  sha256?: string | null;
  text?: string | null;
  fieldLabel?: string;
}): { sha256: string; sourceKind: 'prehashed_sha256' | 'local_utf8_sha256' } {
  const label = params.fieldLabel ?? 'document';
  if (params.sha256 && params.text) {
    throw new NotaryValidationError(`Provide either "${label} sha256" or "text", not both`);
  }
  if (params.sha256 && params.sha256.trim()) {
    return {
      sha256: normalizeHex32(params.sha256, `${label} sha256`),
      sourceKind: 'prehashed_sha256',
    };
  }
  if (typeof params.text === 'string' && params.text.length > 0) {
    if (Buffer.byteLength(params.text, 'utf8') > 262_144) {
      throw new NotaryValidationError(`${label} text exceeds 256 KB limit; hash large files locally first`);
    }
    return {
      sha256: sha256Bytes(Buffer.from(params.text, 'utf8')),
      sourceKind: 'local_utf8_sha256',
    };
  }
  throw new NotaryValidationError(`Either a 64-hex "sha256" digest or non-empty "text" is required for ${label}`);
}

export function formatDustFromSpeck(speckStr: string | null | undefined): string | null {
  if (!speckStr || !/^\d+$/.test(speckStr)) return null;
  const val = BigInt(speckStr);
  const base = 1_000_000_000_000_000n;
  const whole = val / base;
  const frac = (val % base).toString().padStart(15, '0').slice(0, 6).replace(/0+$/, '');
  return `${whole.toString()}.${frac || '0'}`;
}
