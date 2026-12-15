export function safeRead<T>(key: string): T | null {
  try {
    const raw = localStorage.getItem(key);
    if (!raw) return null;
    return JSON.parse(raw) as T;
  } catch {
    return null;
  }
}

export function safeWrite(key: string, value: unknown): void {
  try {
    localStorage.setItem(key, JSON.stringify(value));
  } catch {
    /* prototype: storage quota or private mode — fail quietly */
  }
}

/** Read the persisted theme before first paint to avoid a flash. */
export function readInitialTheme(): 'dark' | 'light' {
  try {
    const raw = localStorage.getItem('eastex.app.v1');
    if (raw) {
      const parsed = JSON.parse(raw) as { state?: { settings?: { theme?: string } } };
      if (parsed?.state?.settings?.theme === 'light') return 'light';
    }
  } catch {
    /* ignore */
  }
  return 'dark';
}

export function readInitialLocale(): 'zh' | 'en' {
  try {
    const raw = localStorage.getItem('eastex.app.v1');
    if (raw) {
      const parsed = JSON.parse(raw) as { state?: { settings?: { locale?: string } } };
      if (parsed?.state?.settings?.locale === 'en') return 'en';
    }
  } catch {
    /* ignore */
  }
  return 'zh';
}
