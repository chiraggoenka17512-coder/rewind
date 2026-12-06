export const GEMINI_KEY_STORAGE = 'rewind_byok_gemini_api_key';
export const NVIDIA_KEY_STORAGE = 'rewind_byok_nvidia_api_key';
export const OLOSTEP_KEY_STORAGE = 'rewind_byok_olostep_api_key';

export interface StoredByokKeys {
  geminiApiKey: string;
  nvidiaApiKey: string;
  olostepApiKey: string;
}

export function getStoredByokKeys(): StoredByokKeys {
  if (typeof window === 'undefined') {
    return { geminiApiKey: '', nvidiaApiKey: '', olostepApiKey: '' };
  }
  try {
    return {
      geminiApiKey: window.localStorage.getItem(GEMINI_KEY_STORAGE)?.trim() ?? '',
      nvidiaApiKey: window.localStorage.getItem(NVIDIA_KEY_STORAGE)?.trim() ?? '',
      olostepApiKey: window.localStorage.getItem(OLOSTEP_KEY_STORAGE)?.trim() ?? '',
    };
  } catch {
    return { geminiApiKey: '', nvidiaApiKey: '', olostepApiKey: '' };
  }
}

export function saveStoredByokKeys(keys: Partial<StoredByokKeys>): StoredByokKeys {
  const current = getStoredByokKeys();
  const next: StoredByokKeys = {
    geminiApiKey:
      keys.geminiApiKey !== undefined ? keys.geminiApiKey.trim() : current.geminiApiKey,
    nvidiaApiKey:
      keys.nvidiaApiKey !== undefined ? keys.nvidiaApiKey.trim() : current.nvidiaApiKey,
    olostepApiKey:
      keys.olostepApiKey !== undefined ? keys.olostepApiKey.trim() : current.olostepApiKey,
  };
  if (typeof window !== 'undefined') {
    try {
      if (next.geminiApiKey) {
        window.localStorage.setItem(GEMINI_KEY_STORAGE, next.geminiApiKey);
      } else {
        window.localStorage.removeItem(GEMINI_KEY_STORAGE);
      }
      if (next.nvidiaApiKey) {
        window.localStorage.setItem(NVIDIA_KEY_STORAGE, next.nvidiaApiKey);
      } else {
        window.localStorage.removeItem(NVIDIA_KEY_STORAGE);
      }
      if (next.olostepApiKey) {
        window.localStorage.setItem(OLOSTEP_KEY_STORAGE, next.olostepApiKey);
      } else {
        window.localStorage.removeItem(OLOSTEP_KEY_STORAGE);
      }
    } catch {
      // Ignore storage quota errors
    }
  }
  return next;
}

export function getByokHeaders(): Record<string, string> {
  const { geminiApiKey, nvidiaApiKey, olostepApiKey } = getStoredByokKeys();
  const headers: Record<string, string> = {};
  if (geminiApiKey) headers['X-Gemini-Api-Key'] = geminiApiKey;
  if (nvidiaApiKey) headers['X-Nvidia-Api-Key'] = nvidiaApiKey;
  if (olostepApiKey) headers['X-Olostep-Api-Key'] = olostepApiKey;
  return headers;
}

export async function apiFetchJson<T = Record<string, unknown>>(
  url: string,
  init?: RequestInit,
): Promise<T> {
  const headers: Record<string, string> = {
    ...(init?.body ? { 'Content-Type': 'application/json' } : {}),
    ...getByokHeaders(),
    ...((init?.headers as Record<string, string> | undefined) ?? {}),
  };

  const res = await fetch(url, {
    ...init,
    headers,
  });

  const data = (await res.json().catch(() => ({}))) as T & { error?: string };
  if (!res.ok) {
    throw new Error(data?.error || `Request failed (${res.status})`);
  }
  return data;
}
