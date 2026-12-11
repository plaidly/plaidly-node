export const PAYMENT_REQUIRED_HEADER = 'PAYMENT-REQUIRED';
export const PAYMENT_SIGNATURE_HEADER = 'PAYMENT-SIGNATURE';
export const X_PAYMENT_REQUIRED_HEADER = 'X-PAYMENT-REQUIRED';
export const PLAIDLY_PAYMENT_HEADER = 'X-Plaidly-Payment';

const PAYMENT_REQUIRED_HEADER_FALLBACKS = [
  X_PAYMENT_REQUIRED_HEADER,
] as const;

export interface X402Challenge {
  version?: string;
  scheme?: string;
  network?: string;
  maxAmountRequired?: string;
  amount?: string;
  asset?: string;
  payTo?: string;
  recipient?: string;
  memo?: string;
  resource?: string;
  description?: string;
  extra?: Record<string, unknown>;
}

export interface X402ProofProvider {
  createProof(challenge: X402Challenge): Promise<string>;
  verifyProof?: (challenge: X402Challenge, proof: string) => Promise<boolean>;
}

export interface X402Facilitator {
  createProof(challenge: X402Challenge): Promise<string>;
  verifyProof?: (challenge: X402Challenge, proof: string) => Promise<boolean>;
}

export interface X402RequestExecutor {
  (proof: string, paymentHeader: string): Promise<Response>;
}

export const ErrMissingX402Challenge = 'plaidly: missing x402 challenge';
export const ErrInvalidX402Challenge = 'plaidly: invalid x402 challenge';
export const ErrX402ProofUnavailable = 'plaidly: no x402 proof provider or facilitator provided';

export async function parseX402Challenge(response: Response): Promise<X402Challenge> {
  const headerVal = firstNonEmpty(
    response.headers.get(PAYMENT_REQUIRED_HEADER)?.trim(),
    ...PAYMENT_REQUIRED_HEADER_FALLBACKS.map((name) => response.headers.get(name)?.trim()),
  );
  if (headerVal) {
    try {
      return parseX402ChallengeFromHeader(headerVal);
    } catch {
      // continue to body-based fallback
    }
  }

  if (!response.bodyUsed) {
    const text = (await response.text()).trim();
    if (!text) {
      throw new Error(ErrMissingX402Challenge);
    }
    return parseX402ChallengeFromJSON(text);
  }

  throw new Error(ErrMissingX402Challenge);
}

export function parseX402ChallengeFromHeader(headerVal: string): X402Challenge {
  const payload = decodeX402Payload(headerVal.trim());
  return parseX402ChallengeFromJSON(payload);
}

export async function retryRequestWithX402Proof(
  doRequest: X402RequestExecutor,
  options?: {
    proofProvider?: X402ProofProvider | null;
    facilitator?: X402Facilitator | null;
    paymentHeader?: string;
  },
): Promise<Response> {
  const paymentHeader = options?.paymentHeader ?? PLAIDLY_PAYMENT_HEADER;
  const proofProvider = options?.proofProvider;
  const facilitator = options?.facilitator;

  const first = await doRequest('', PLAIDLY_PAYMENT_HEADER);
  if (first.status !== 402) {
    return first;
  }

  const challenge = await parseX402Challenge(first);
  const proof = await resolveX402Proof(challenge, proofProvider, facilitator);
  return doRequest(proof, paymentHeader);
}

export async function resolveX402Proof(
  challenge: X402Challenge,
  proofProvider?: X402ProofProvider | null,
  facilitator?: X402Facilitator | null,
): Promise<string> {
  if (proofProvider) {
    try {
      const proof = await proofProvider.createProof(challenge);
      if (await shouldUseProof(challenge, proof, proofProvider)) {
        return proof;
      }
    } catch (error) {
      if (!facilitator) throw error;
    }
  }
  if (facilitator) {
    const proof = await facilitator.createProof(challenge);
    if (await shouldUseProof(challenge, proof, facilitator)) {
      return proof;
    }
  }
  if (proofProvider) {
    throw new Error(ErrInvalidX402Challenge);
  }
  throw new Error(ErrX402ProofUnavailable);
}

async function shouldUseProof(
  challenge: X402Challenge,
  proof: string,
  signer:
    | Pick<X402ProofProvider, 'verifyProof'>
    | Pick<X402Facilitator, 'verifyProof'>,
): Promise<boolean> {
  if (!signer.verifyProof) {
    return proof.length > 0;
  }
  return signer.verifyProof(challenge, proof);
}

function parseX402ChallengeFromJSON(payload: string): X402Challenge {
  let raw: Record<string, unknown>;
  try {
    raw = JSON.parse(payload) as Record<string, unknown>;
  } catch (error) {
    throw new Error(
      `${ErrInvalidX402Challenge}: ${error instanceof Error ? error.message : 'invalid JSON payload'}`,
    );
  }

  if (!raw || typeof raw !== 'object' || Array.isArray(raw) || Object.keys(raw).length === 0) {
    throw new Error(ErrMissingX402Challenge);
  }

  const challenge: X402Challenge = {
    version: stringField(raw.version),
    scheme: stringField(raw.scheme),
    network: stringField(raw.network),
    maxAmountRequired: stringField(raw.maxAmountRequired),
    amount: stringField(raw.amount),
    asset: stringField(raw.asset),
    payTo: stringField(raw.payTo),
    recipient: stringField(raw.recipient),
    memo: stringField(raw.memo),
    resource: stringField(raw.resource),
    description: stringField(raw.description),
    extra: {},
  };

  for (const [key, value] of Object.entries(raw)) {
    if (isKnownX402Field(key)) continue;
    challenge.extra![key] = value;
  }

  return challenge;
}

function decodeX402Payload(value: string): string {
  const trimmed = stripWrappers(value);
  if (trimmed.startsWith('{') || trimmed.startsWith('[')) return trimmed;

  const attempts = [
    trimmed,
    normalizeBase64Url(trimmed),
  ];

  for (const candidate of attempts) {
    const withNoPadding = normalizeBase64Padding(candidate);
    try {
      const decoded = Buffer.from(withNoPadding, 'base64').toString('utf8');
      if (decoded.startsWith('{') || decoded.startsWith('[')) return decoded;
    } catch {
      // ignored, try next decoder
    }
  }

  throw new Error(ErrInvalidX402Challenge);
}

function normalizeBase64Url(value: string): string {
  return value.replace(/-/g, '+').replace(/_/g, '/');
}

function normalizeBase64Padding(value: string): string {
  const mod = value.length % 4;
  if (mod === 0) return value;
  if (mod === 2) return `${value}==`;
  if (mod === 3) return `${value}=`;
  return `${value}===`;
}

function stripWrappers(value: string): string {
  if (value.length >= 2 && value[0] === '"' && value[value.length - 1] === '"') {
    return value.slice(1, -1);
  }
  return value;
}

function stringField(value: unknown): string | undefined {
  return typeof value === 'string' ? value : undefined;
}

function firstNonEmpty(...values: Array<string | undefined | null>): string | undefined {
  return values.find((v): v is string => typeof v === 'string' && v.length > 0);
}

function isKnownX402Field(field: string): boolean {
  switch (field) {
    case 'version':
    case 'scheme':
    case 'network':
    case 'maxAmountRequired':
    case 'amount':
    case 'asset':
    case 'payTo':
    case 'recipient':
    case 'memo':
    case 'resource':
    case 'description':
      return true;
    default:
      return false;
  }
}
