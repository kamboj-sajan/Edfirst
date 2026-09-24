/**
 * The API client.
 *
 * One place that knows how to talk to the backend: base URL, the session
 * token, and the error shape. Everything else calls `api.get` / `api.post`.
 */

export interface ApiErrorBody {
  error: { code: string; message: string; details?: unknown; requestId?: string };
}

export class ApiError extends Error {
  constructor(
    public readonly status: number,
    message: string,
    public readonly code: string,
    public readonly details?: unknown,
    public readonly requestId?: string,
  ) {
    super(message);
    this.name = 'ApiError';
  }

  /** True when signing in again is what the caller should do. */
  get isAuth(): boolean {
    return this.status === 401;
  }
}

const TOKEN_KEY = 'edfirst.session';

export const tokenStore = {
  get(): string | undefined {
    if (typeof window === 'undefined') return undefined;
    try {
      return window.localStorage.getItem(TOKEN_KEY) ?? undefined;
    } catch {
      return undefined;
    }
  },
  set(token: string): void {
    try {
      window.localStorage.setItem(TOKEN_KEY, token);
    } catch {
      // Private browsing; the session cookie still carries the session.
    }
  },
  clear(): void {
    try {
      window.localStorage.removeItem(TOKEN_KEY);
    } catch {
      // Nothing to clear.
    }
  },
};

/** Same-origin in the browser (Next rewrites `/api` to the API). */
export const apiBase = (): string => {
  if (typeof window === 'undefined') return process.env.NEXT_PUBLIC_API_URL ?? 'http://localhost:4000';
  return '/api';
};

/**
 * The bearer token for this request.
 *
 * When an external issuer owns the session, its token is short-lived and
 * refreshed on demand, so it has to be read per request rather than cached in
 * `localStorage` — a stored copy goes stale within minutes and every call
 * starts failing with a 401 that looks like a broken session. Local auth still
 * uses the stored token, which is why both paths live here.
 */
async function sessionToken(): Promise<string | undefined> {
  if (typeof window !== 'undefined') {
    const clerk = (window as unknown as {
      Clerk?: { session?: { getToken(): Promise<string | null> } };
    }).Clerk;

    // Once the issuer's script is present it owns the session outright. Do NOT
    // fall back to the stored token here: the only thing that can be in there
    // is a local-auth token from a previous demo-mode session, and it is
    // signed with a symmetric key. Sending it makes the API try to verify an
    // HS256 token against the issuer's JWKS, which fails with `Unsupported
    // "alg" value for a JSON Web Key Set` — an error that reads like a broken
    // Clerk setup and has nothing to do with Clerk.
    if (clerk) {
      if (!clerk.session) return undefined;
      try {
        return (await clerk.session.getToken()) ?? undefined;
      } catch {
        // A failed refresh is an unauthenticated request, which the API
        // answers with a 401 the interface already handles.
        return undefined;
      }
    }
  }
  return tokenStore.get();
}

async function request<T>(method: string, path: string, body?: unknown, signal?: AbortSignal): Promise<T> {
  const token = await sessionToken();
  const headers: Record<string, string> = { accept: 'application/json' };
  if (body !== undefined) headers['content-type'] = 'application/json';
  if (token) headers.authorization = `Bearer ${token}`;

  const response = await fetch(`${apiBase()}${path}`, {
    method,
    headers,
    credentials: 'include',
    body: body === undefined ? undefined : JSON.stringify(body),
    signal,
  });

  if (response.status === 204) return undefined as T;

  const text = await response.text();
  const payload = text ? (JSON.parse(text) as unknown) : {};

  if (!response.ok) {
    const error = (payload as ApiErrorBody).error;
    throw new ApiError(
      response.status,
      error?.message ?? `Request failed (${response.status}).`,
      error?.code ?? 'error',
      error?.details,
      error?.requestId,
    );
  }
  return payload as T;
}

export const api = {
  get: <T>(path: string, signal?: AbortSignal) => request<T>('GET', path, undefined, signal),
  post: <T>(path: string, body?: unknown) => request<T>('POST', path, body ?? {}),
  put: <T>(path: string, body?: unknown) => request<T>('PUT', path, body ?? {}),
  patch: <T>(path: string, body?: unknown) => request<T>('PATCH', path, body ?? {}),
  delete: <T>(path: string) => request<T>('DELETE', path),
};

/**
 * Uploads a file straight to storage with a signed URL.
 *
 * The bytes never pass through the API: the browser talks to the object store,
 * which is what keeps large uploads off the request path.
 */
export async function uploadToSignedUrl(
  upload: { url: string; method: string; headers: Record<string, string> },
  file: Blob,
  onProgress?: (fraction: number) => void,
): Promise<void> {
  await new Promise<void>((resolve, reject) => {
    const xhr = new XMLHttpRequest();
    xhr.open(upload.method, upload.url, true);
    for (const [key, value] of Object.entries(upload.headers ?? {})) xhr.setRequestHeader(key, value);

    xhr.upload.onprogress = (event) => {
      if (event.lengthComputable && onProgress) onProgress(event.loaded / event.total);
    };
    xhr.onload = () => {
      if (xhr.status >= 200 && xhr.status < 300) resolve();
      else reject(new ApiError(xhr.status, 'The upload was rejected by storage.', 'upload_failed'));
    };
    xhr.onerror = () => reject(new ApiError(0, 'The upload could not be sent. Check your connection.', 'network'));
    xhr.send(file);
  });
  onProgress?.(1);
}

/** SHA-256 of a file, so the server can make processing idempotent. */
export async function checksumOf(file: Blob): Promise<string | undefined> {
  try {
    if (!globalThis.crypto?.subtle) return undefined;
    const buffer = await file.arrayBuffer();
    const digest = await globalThis.crypto.subtle.digest('SHA-256', buffer);
    return Array.from(new Uint8Array(digest)).map((b) => b.toString(16).padStart(2, '0')).join('');
  } catch {
    return undefined;
  }
}
