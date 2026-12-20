import { create } from 'zustand';
import {
  type AccountErrorCode,
  type AccountEmailCodeRequest,
  type AccountEmailCodeResponse,
  type AccountLoginRequest,
  type AccountPasswordChangeRequest,
  type AccountPasswordResetRequest,
  type AccountProfile,
  type AccountRegisterRequest,
  type AccountStatusResponse,
  ACCOUNT_DEFAULT_API_BASE,
} from '@shared/accountContracts';
import {
  AccountRequestError,
  changeAccountPassword,
  fetchAccountStatus,
  loginAccount,
  logoutAccount,
  registerAccount,
  resetAccountPassword,
  sendAccountEmailCode,
} from '@/services/accountClient';

export type AccountPhase = 'idle' | 'loading' | 'ready' | 'error';

interface AccountState {
  phase: AccountPhase;
  status: AccountStatusResponse | null;
  error: AccountRequestError | null;
  busy: boolean;
  /** Initialize once (safe under React StrictMode / repeated mounts). */
  initialize: (force?: boolean) => Promise<void>;
  login: (input: AccountLoginRequest) => Promise<void>;
  register: (input: AccountRegisterRequest) => Promise<void>;
  logout: () => Promise<void>;
  changePassword: (input: AccountPasswordChangeRequest) => Promise<{ revokedSessions: number }>;
  sendEmailCode: (input: AccountEmailCodeRequest) => Promise<AccountEmailCodeResponse>;
  resetPassword: (input: AccountPasswordResetRequest) => Promise<void>;
  clearError: () => void;
}

let initializePromise: Promise<void> | null = null;

function errorCode(error: unknown): string {
  if (error instanceof AccountRequestError) return error.code;
  return 'internal-error';
}

export const useAccountStore = create<AccountState>((set, get) => ({
  phase: 'idle',
  status: null,
  error: null,
  busy: false,

  initialize: async (force = false) => {
    const current = get();
    if (!force && current.phase === 'ready') return;
    if (!force && initializePromise) return initializePromise;
    set({ phase: 'loading', error: null });
    initializePromise = (async () => {
      try {
        const status = await fetchAccountStatus();
        set({ phase: 'ready', status, error: null });
      } catch (error) {
        const err = error instanceof AccountRequestError ? error : new AccountRequestError('无法检查登录状态', 'internal-error', 0, true);
        set({ phase: 'error', error: err });
      } finally {
        initializePromise = null;
      }
    })();
    return initializePromise;
  },

  login: async (input) => {
    set({ busy: true, error: null });
    try {
      const res = await loginAccount(input);
      const prev = get().status;
      set({
        busy: false,
        error: null,
        phase: 'ready',
        status: {
          required: true,
          authenticated: true,
          apiBase: prev?.apiBase ?? ACCOUNT_DEFAULT_API_BASE,
          profile: res.profile,
          expiresAt: res.expiresAt,
          inviteRequired: prev?.inviteRequired ?? false,
          emailCodeRequired: prev?.emailCodeRequired ?? false,
          emailConfigured: prev?.emailConfigured ?? false,
          unreachable: false,
        },
      });
    } catch (error) {
      const err = error instanceof AccountRequestError ? error : new AccountRequestError('登录失败', 'internal-error', 0, true);
      set({ busy: false, error: err });
      throw err;
    }
  },

  register: async (input) => {
    set({ busy: true, error: null });
    try {
      const res = await registerAccount(input);
      const prev = get().status;
      set({
        busy: false,
        error: null,
        phase: 'ready',
        status: {
          required: true,
          authenticated: true,
          apiBase: prev?.apiBase ?? ACCOUNT_DEFAULT_API_BASE,
          profile: res.profile,
          expiresAt: res.expiresAt,
          inviteRequired: prev?.inviteRequired ?? false,
          emailCodeRequired: prev?.emailCodeRequired ?? false,
          emailConfigured: prev?.emailConfigured ?? false,
          unreachable: false,
        },
      });
    } catch (error) {
      const err = error instanceof AccountRequestError ? error : new AccountRequestError('注册失败', 'internal-error', 0, true);
      set({ busy: false, error: err });
      throw err;
    }
  },

  logout: async () => {
    set({ busy: true, error: null });
    try {
      await logoutAccount();
    } catch {
      /* Local proxy clears the local session even if the remote call fails. */
    }
    const prev = get().status;
    set({
      busy: false,
      error: null,
      phase: 'ready',
      status: {
        required: prev?.required ?? true,
        authenticated: false,
        apiBase: prev?.apiBase ?? ACCOUNT_DEFAULT_API_BASE,
        profile: null,
        inviteRequired: prev?.inviteRequired ?? false,
        emailCodeRequired: prev?.emailCodeRequired ?? false,
        emailConfigured: prev?.emailConfigured ?? false,
      },
    });
  },

  changePassword: async (input) => {
    const res = await changeAccountPassword(input);
    return { revokedSessions: res.revokedSessions };
  },

  sendEmailCode: async (input) => sendAccountEmailCode(input),

  resetPassword: async (input) => {
    await resetAccountPassword(input);
  },

  clearError: () => set({ error: null }),
}));

/** Map an account error code to a localized message (fallback to server text). */
export function accountErrorMessage(
  t: (key: string, vars?: Record<string, string | number>, fallback?: string) => string,
  error: { code?: string; message?: string } | null | undefined,
  fallbackKey = 'account.err.internal-error',
): string {
  if (!error) return '';
  const code = String(error.code || '') as AccountErrorCode | string;
  const mapped = t('account.err.' + code, undefined, '');
  if (mapped && mapped !== 'account.err.' + code) return mapped;
  if (error.message) return error.message;
  return t(fallbackKey);
}

/** Test hook: reset module-level initialization latch. */
export function resetAccountStoreForTests(): void {
  initializePromise = null;
  useAccountStore.setState({ phase: 'idle', status: null, error: null, busy: false });
}
