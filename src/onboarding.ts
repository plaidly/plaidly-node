import { type PlaidlyClient } from './client';
import {
  isSuccessStatus,
  type CreateDemoPaymentSessionRequest,
  type CreatePaymentSessionRequest,
  type PaymentSession,
  type PaymentSessionStatus,
} from './types';

export interface PollSessionOptions {
  attempts?: number;
  intervalMs?: number;
}

export interface SandboxOnboardingResult {
  demoSession: PaymentSession;
  terminalSession: PaymentSession;
  receipt?: Blob;
}

export interface SandboxOnboardingOptions extends PollSessionOptions {
  simulate?: boolean;
  includeReceipt?: boolean;
}

const DEFAULT_POLL_ATTEMPTS = 30;
const DEFAULT_POLL_INTERVAL_MS = 1_000;

export const TERMINAL_SESSION_STATUSES: ReadonlySet<PaymentSessionStatus> = new Set([
  'confirmed',
  'completed',
  'expired',
  'failed',
]);

export function isTerminalSessionStatus(status: string): boolean {
  return TERMINAL_SESSION_STATUSES.has(status as PaymentSessionStatus);
}

export async function waitForTerminalSession(
  client: PlaidlyClient,
  sessionId: string,
  options: PollSessionOptions = {},
): Promise<PaymentSession> {
  const attempts = options.attempts ?? DEFAULT_POLL_ATTEMPTS;
  const intervalMs = options.intervalMs ?? DEFAULT_POLL_INTERVAL_MS;

  if (attempts <= 0) {
    throw new Error('waitForTerminalSession: attempts must be greater than 0');
  }

  for (let attempt = 0; attempt < attempts; attempt += 1) {
    const session = await client.paymentSessions.get(sessionId);
    if (isTerminalSessionStatus(session.status)) {
      return session;
    }

    if (attempt + 1 >= attempts) {
      throw new Error(`payment session ${sessionId} did not reach terminal status in time`);
    }

    if (intervalMs > 0) {
      await new Promise((resolve) => setTimeout(resolve, intervalMs));
    }
  }

  throw new Error(`payment session ${sessionId} did not reach terminal status in time`);
}

export async function createPaymentSessionAndWait(
  client: PlaidlyClient,
  request: CreatePaymentSessionRequest,
  options: PollSessionOptions = {},
): Promise<PaymentSession> {
  const session = await client.paymentSessions.create(request);
  return waitForTerminalSession(client, session.session_id, options);
}

export async function createDemoPaymentSessionAndWait(
  client: PlaidlyClient,
  request: CreateDemoPaymentSessionRequest = {},
  options: PollSessionOptions = {},
): Promise<PaymentSession> {
  const session = await client.paymentSessions.createDemo(request);
  return waitForTerminalSession(client, session.session_id, options);
}

export async function onboardSandboxWithSimulation(
  client: PlaidlyClient,
  request: CreateDemoPaymentSessionRequest = {},
  options: SandboxOnboardingOptions = {},
): Promise<SandboxOnboardingResult> {
  // Endpoint assumption: API contract documents /v1/payment_sessions/demo as sandbox-only
  // and uses /v1/payment_sessions/{session_id}/simulate for synthetic settlement.
  const demoSession = await client.paymentSessions.createDemo(request);
  let settledSeed = demoSession;

  if (options.simulate !== false) {
    settledSeed = await client.paymentSessions.simulate(demoSession.session_id);
  }

  const terminalSession = await waitForTerminalSession(client, settledSeed.session_id, options);
  let receipt: Blob | undefined;
  if (options.includeReceipt !== false && isSuccessStatus(terminalSession.status)) {
    receipt = await client.paymentSessions.receipt(terminalSession.session_id);
  }

  return {
    demoSession,
    terminalSession,
    receipt,
  };
}

export async function getReceiptIfSettled(
  client: PlaidlyClient,
  sessionId: string,
): Promise<Blob> {
  const session = await client.paymentSessions.get(sessionId);
  if (!isSuccessStatus(session.status)) {
    throw new Error(`payment session ${sessionId} is not settled: ${session.status}`);
  }
  return client.paymentSessions.receipt(sessionId);
}
