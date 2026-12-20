import {
  type AccountLoginRequest,
  type AccountEmailCodeRequest,
  type AccountEmailCodeResponse,
  type AccountPasswordChangeRequest,
  type AccountPasswordChangeResponse,
  type AccountPasswordResetRequest,
  type AccountPasswordResetResponse,
  type AccountProfile,
  type AccountRegisterRequest,
  type AccountStatusResponse,
} from '@shared/accountContracts';
import { getJson, postJson, LocalServiceError } from './localServiceClient';

export class AccountRequestError extends Error {
  code: string;
  status: number;
  unavailable: boolean;
  retryAfterSeconds?: number;
  constructor(message: string, code: string, status: number, unavailable = false, retryAfterSeconds?: number) {
    super(message);
    this.name = 'AccountRequestError';
    this.code = code;
    this.status = status;
    this.unavailable = unavailable;
    this.retryAfterSeconds = retryAfterSeconds;
  }
}

function toAccountError(error: unknown): AccountRequestError {
  if (error instanceof AccountRequestError) return error;
  if (error instanceof LocalServiceError) {
    return new AccountRequestError(error.message, error.code || 'internal-error', error.status, error.unavailable);
  }
  if (error && typeof error === 'object' && 'code' in error) {
    const candidate = error as { code?: string; message?: string; status?: number };
    return new AccountRequestError(candidate.message || '账号请求失败', candidate.code || 'internal-error', Number(candidate.status) || 0);
  }
  return new AccountRequestError(error instanceof Error ? error.message : '账号请求失败', 'internal-error', 0, true);
}

async function call<T>(fn: () => Promise<T>): Promise<T> {
  try {
    return await fn();
  } catch (error) {
    throw toAccountError(error);
  }
}

export interface AccountLoginResponse {
  profile: AccountProfile;
  expiresAt: string;
}

export function fetchAccountStatus(): Promise<AccountStatusResponse> {
  return call(() => getJson<AccountStatusResponse>('/api/account/status'));
}

export function loginAccount(input: AccountLoginRequest): Promise<AccountLoginResponse> {
  return call(() => postJson<AccountLoginResponse>('/api/account/login', input));
}

export function registerAccount(input: AccountRegisterRequest): Promise<AccountLoginResponse> {
  return call(() => postJson<AccountLoginResponse>('/api/account/register', input));
}

export function logoutAccount(): Promise<{ ok: true }> {
  return call(() => postJson<{ ok: true }>('/api/account/logout', {}));
}

export function changeAccountPassword(input: AccountPasswordChangeRequest): Promise<AccountPasswordChangeResponse> {
  return call(() => postJson<AccountPasswordChangeResponse>('/api/account/password', input));
}

export function sendAccountEmailCode(input: AccountEmailCodeRequest): Promise<AccountEmailCodeResponse> {
  return call(() => postJson<AccountEmailCodeResponse>('/api/account/email-code', input));
}

export function resetAccountPassword(input: AccountPasswordResetRequest): Promise<AccountPasswordResetResponse> {
  return call(() => postJson<AccountPasswordResetResponse>('/api/account/password/reset', input));
}
