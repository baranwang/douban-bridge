export const FRODO_KEY = "0dad551ec0f84ed02907ff5c42e8ec70";
export const FRODO_SECRET = "bf7dddc7c9cfe6f7";
export const FRODO_API_BASE = "https://frodo.douban.com/api/v2";
export const FRODO_AUTH_TOKEN_URL = "https://frodo.douban.com/service/auth2/token";
export const DOUBAN_PASSPORT_BASE = "https://accounts.douban.com";
export const FRODO_REDIRECT_URI = "frodo://app/oauth/callback/";
export const FRODO_APP_VERSION = "7.110.0";
export const FRODO_USER_AGENT =
  "api-client/1 com.douban.frodo/7.110.0(330) Android/34 product/oriole vendor/Google model/Pixel  rom/android network/wifi";

export const FRODO_SIGN_HOSTS = ["frodo.douban.com", "api.douban.com"] as const;

export const FRODO_ERROR_CODES = {
  INVALID_REQUEST_SCHEME: 100,
  INVALID_REQUEST_METHOD: 101,
  INVALID_ACCESS_TOKEN: 103,
  INVALID_APIKEY: 104,
  APIKEY_IS_BLOCKED: 105,
  ACCESS_TOKEN_HAS_EXPIRED: 106,
  INVALID_REFRESH_TOKEN: 119,
  USERNAME_PASSWORD_MISMATCH: 120,
  PASSWORD_CHANGED_TOKEN_EXPIRED: 123,
  NEED_CAPTCHA: 1007,
} as const;

export type FrodoErrorAction = "refresh" | "relogin" | "captcha" | "password_mismatch" | "other";

export function classifyFrodoError(code: number | undefined): FrodoErrorAction {
  switch (code) {
    case FRODO_ERROR_CODES.INVALID_ACCESS_TOKEN:
    case FRODO_ERROR_CODES.ACCESS_TOKEN_HAS_EXPIRED:
      return "refresh";
    case FRODO_ERROR_CODES.INVALID_REFRESH_TOKEN:
    case FRODO_ERROR_CODES.PASSWORD_CHANGED_TOKEN_EXPIRED:
      return "relogin";
    case FRODO_ERROR_CODES.NEED_CAPTCHA:
      return "captcha";
    case FRODO_ERROR_CODES.USERNAME_PASSWORD_MISMATCH:
      return "password_mismatch";
    default:
      return "other";
  }
}

export interface FrodoApiErrorPayload {
  code: number;
  msg?: string;
  localized_message?: string;
  request?: string;
}

export function extractFrodoError(data: unknown): FrodoApiErrorPayload | null {
  if (!data || typeof data !== "object") return null;
  const record = data as Record<string, unknown>;
  const code = typeof record.code === "number" ? record.code : Number(record.code);
  if (!Number.isFinite(code) || code <= 0) return null;
  return {
    code,
    msg: typeof record.msg === "string" ? record.msg : undefined,
    localized_message: typeof record.localized_message === "string" ? record.localized_message : undefined,
    request: typeof record.request === "string" ? record.request : undefined,
  };
}

export function isFrodoSignHost(hostname: string): boolean {
  const lower = hostname.toLowerCase();
  return lower === "frodo.douban.com" || lower === "api.douban.com";
}

/**
 * Pure-JS UTF-8 encoder (safe in Rex JS runtime without TextEncoder).
 */
export function utf8Bytes(text: string): Uint8Array {
  const bytes: number[] = [];
  for (let i = 0; i < text.length; i++) {
    let codePoint = text.charCodeAt(i);
    if (codePoint >= 0xd800 && codePoint <= 0xdbff && i + 1 < text.length) {
      const low = text.charCodeAt(i + 1);
      if (low >= 0xdc00 && low <= 0xdfff) {
        codePoint = 0x10000 + ((codePoint - 0xd800) << 10) + (low - 0xdc00);
        i++;
      }
    }
    if (codePoint < 0x80) {
      bytes.push(codePoint);
    } else if (codePoint < 0x800) {
      bytes.push(0xc0 | (codePoint >> 6), 0x80 | (codePoint & 0x3f));
    } else if (codePoint < 0x10000) {
      bytes.push(0xe0 | (codePoint >> 12), 0x80 | ((codePoint >> 6) & 0x3f), 0x80 | (codePoint & 0x3f));
    } else {
      bytes.push(
        0xf0 | (codePoint >> 18),
        0x80 | ((codePoint >> 12) & 0x3f),
        0x80 | ((codePoint >> 6) & 0x3f),
        0x80 | (codePoint & 0x3f),
      );
    }
  }
  return new Uint8Array(bytes);
}

const BASE64_ALPHABET = "ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789+/";

/**
 * Pure-JS standard Base64 encoder with `=` padding (safe without btoa/Buffer).
 */
export function base64EncodeBytes(bytes: Uint8Array): string {
  let out = "";
  for (let i = 0; i < bytes.length; i += 3) {
    const b0 = bytes[i];
    const hasB1 = i + 1 < bytes.length;
    const hasB2 = i + 2 < bytes.length;
    const b1 = hasB1 ? bytes[i + 1] : 0;
    const b2 = hasB2 ? bytes[i + 2] : 0;
    const triple = (b0 << 16) | (b1 << 8) | b2;
    out += BASE64_ALPHABET[(triple >>> 18) & 0x3f];
    out += BASE64_ALPHABET[(triple >>> 12) & 0x3f];
    out += hasB1 ? BASE64_ALPHABET[(triple >>> 6) & 0x3f] : "=";
    out += hasB2 ? BASE64_ALPHABET[triple & 0x3f] : "=";
  }
  return out;
}

function rotl32(value: number, bits: number): number {
  return ((value << bits) | (value >>> (32 - bits))) >>> 0;
}

/**
 * Pure-JS SHA-1 digest returning 20 raw bytes.
 */
export function sha1Bytes(input: Uint8Array): Uint8Array {
  const bitLen = input.length * 8;
  const paddedLen = (((input.length + 8) >>> 6) + 1) * 64;
  const buf = new Uint8Array(paddedLen);
  buf.set(input);
  buf[input.length] = 0x80;

  const highBits = Math.floor(bitLen / 0x100000000) >>> 0;
  const lowBits = bitLen >>> 0;
  const lenOffset = paddedLen - 8;
  buf[lenOffset] = (highBits >>> 24) & 0xff;
  buf[lenOffset + 1] = (highBits >>> 16) & 0xff;
  buf[lenOffset + 2] = (highBits >>> 8) & 0xff;
  buf[lenOffset + 3] = highBits & 0xff;
  buf[lenOffset + 4] = (lowBits >>> 24) & 0xff;
  buf[lenOffset + 5] = (lowBits >>> 16) & 0xff;
  buf[lenOffset + 6] = (lowBits >>> 8) & 0xff;
  buf[lenOffset + 7] = lowBits & 0xff;

  let h0 = 0x67452301;
  let h1 = 0xefcdab89;
  let h2 = 0x98badcfe;
  let h3 = 0x10325476;
  let h4 = 0xc3d2e1f0;

  const w = new Uint32Array(80);
  for (let offset = 0; offset < paddedLen; offset += 64) {
    for (let i = 0; i < 16; i++) {
      const p = offset + i * 4;
      w[i] = ((buf[p] << 24) | (buf[p + 1] << 16) | (buf[p + 2] << 8) | buf[p + 3]) >>> 0;
    }
    for (let i = 16; i < 80; i++) {
      w[i] = rotl32(w[i - 3] ^ w[i - 8] ^ w[i - 14] ^ w[i - 16], 1);
    }

    let a = h0;
    let b = h1;
    let c = h2;
    let d = h3;
    let e = h4;

    for (let i = 0; i < 80; i++) {
      let f: number;
      let k: number;
      if (i < 20) {
        f = (b & c) | (~b & d);
        k = 0x5a827999;
      } else if (i < 40) {
        f = b ^ c ^ d;
        k = 0x6ed9eba1;
      } else if (i < 60) {
        f = (b & c) | (b & d) | (c & d);
        k = 0x8f1bbcdc;
      } else {
        f = b ^ c ^ d;
        k = 0xca62c1d6;
      }
      const temp = (rotl32(a, 5) + f + e + k + w[i]) >>> 0;
      e = d;
      d = c;
      c = rotl32(b, 30);
      b = a;
      a = temp;
    }

    h0 = (h0 + a) >>> 0;
    h1 = (h1 + b) >>> 0;
    h2 = (h2 + c) >>> 0;
    h3 = (h3 + d) >>> 0;
    h4 = (h4 + e) >>> 0;
  }

  const out = new Uint8Array(20);
  const words = [h0, h1, h2, h3, h4];
  for (let i = 0; i < 5; i++) {
    out[i * 4] = (words[i] >>> 24) & 0xff;
    out[i * 4 + 1] = (words[i] >>> 16) & 0xff;
    out[i * 4 + 2] = (words[i] >>> 8) & 0xff;
    out[i * 4 + 3] = words[i] & 0xff;
  }
  return out;
}

/**
 * Pure-JS HMAC-SHA1 returning standard Base64 string.
 */
export function hmacSha1Base64(secret: string, message: string): string {
  const blockSize = 64;
  let keyBytes = utf8Bytes(secret);
  if (keyBytes.length > blockSize) {
    keyBytes = sha1Bytes(keyBytes);
  }
  const paddedKey = new Uint8Array(blockSize);
  paddedKey.set(keyBytes);

  const oKeyPad = new Uint8Array(blockSize);
  const iKeyPad = new Uint8Array(blockSize);
  for (let i = 0; i < blockSize; i++) {
    oKeyPad[i] = paddedKey[i] ^ 0x5c;
    iKeyPad[i] = paddedKey[i] ^ 0x36;
  }

  const msgBytes = utf8Bytes(message);
  const inner = new Uint8Array(blockSize + msgBytes.length);
  inner.set(iKeyPad);
  inner.set(msgBytes, blockSize);
  const innerHash = sha1Bytes(inner);

  const outer = new Uint8Array(blockSize + innerHash.length);
  outer.set(oKeyPad);
  outer.set(innerHash, blockSize);
  return base64EncodeBytes(sha1Bytes(outer));
}

/**
 * RFC 3986 percent-encoding: unreserved characters A-Za-z0-9-._~ remain untouched.
 */
export function rfc3986Encode(value: string): string {
  return encodeURIComponent(value).replace(/[!'()*]/g, (ch) => `%${ch.charCodeAt(0).toString(16).toUpperCase()}`);
}

export function normalizeFrodoPath(pathname: string): string {
  const withLeading = pathname.startsWith("/") ? pathname : `/${pathname}`;
  return withLeading.length > 1 && withLeading.endsWith("/") ? withLeading.slice(0, -1) : withLeading;
}

export interface SignFrodoOptions {
  method: string;
  path: string;
  ts?: number;
  accessToken?: string;
  secret?: string;
}

export function signFrodoRequest(options: SignFrodoOptions): { ts: number; sig: string } {
  const ts = options.ts ?? Math.floor(Date.now() / 1000);
  const method = options.method.toUpperCase();
  const encodedPath = rfc3986Encode(normalizeFrodoPath(options.path));
  const token = options.accessToken?.trim();
  const msg = token ? `${method}&${encodedPath}&${token}&${ts}` : `${method}&${encodedPath}&${ts}`;
  const sig = hmacSha1Base64(options.secret ?? FRODO_SECRET, msg);
  return { ts, sig };
}

export function generateFrodoDeviceId(): string {
  let out = "";
  for (let i = 0; i < 32; i++) {
    out += Math.floor(Math.random() * 16).toString(16);
  }
  return out;
}

export function buildFrodoSignedParams(options: {
  method: string;
  path: string;
  params?: Record<string, string | number | boolean | undefined>;
  ts?: number;
  accessToken?: string;
  udid?: string;
  apiKey?: string;
  secret?: string;
  version?: string;
}): Record<string, string> {
  const { ts, sig } = signFrodoRequest({
    method: options.method,
    path: options.path,
    ts: options.ts,
    accessToken: options.accessToken,
    secret: options.secret,
  });
  const result: Record<string, string> = {};
  if (options.params) {
    for (const [key, value] of Object.entries(options.params)) {
      if (value !== undefined) {
        result[key] = String(value);
      }
    }
  }
  result.apikey = options.apiKey ?? FRODO_KEY;
  result.alt = "json";
  result._ts = String(ts);
  result._sig = sig;
  if (options.udid) {
    result.udid = options.udid;
    result.douban_udid = options.udid;
  }
  if (options.version) {
    result.version = options.version;
  }
  return result;
}

export function encodeFormBody(params: Record<string, string | number | boolean | undefined>): string {
  const pairs: string[] = [];
  for (const [key, value] of Object.entries(params)) {
    if (value === undefined) continue;
    pairs.push(`${encodeURIComponent(key)}=${encodeURIComponent(String(value))}`);
  }
  return pairs.join("&");
}

export function buildFrodoHeaders(accessToken?: string): Record<string, string> {
  const headers: Record<string, string> = {
    Accept: "application/json",
    "User-Agent": FRODO_USER_AGENT,
  };
  const token = accessToken?.trim();
  if (token) {
    headers.Authorization = `Bearer ${token}`;
  }
  return headers;
}
