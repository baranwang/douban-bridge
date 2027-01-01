import {
  buildFrodoHeaders,
  buildFrodoSignedParams,
  DOUBAN_PASSPORT_BASE,
  encodeFormBody,
  extractFrodoError,
  FRODO_APP_VERSION,
  FRODO_AUTH_TOKEN_URL,
  FRODO_KEY,
  FRODO_REDIRECT_URI,
  FRODO_SECRET,
  generateFrodoDeviceId,
} from "@douban-bridge/contracts/frodo";

const REQUEST_PHONE_CODE_URL = `${DOUBAN_PASSPORT_BASE}/j/app/login/request_phone_code`;
const VERIFY_PHONE_CODE_URL = `${DOUBAN_PASSPORT_BASE}/j/app/login/verify_phone_code`;
const REGISTER_COMPLETE_URL = `${DOUBAN_PASSPORT_BASE}/j/app/register/complete`;
const DEFAULT_TOKEN_TTL_MS = 90 * 24 * 60 * 60 * 1000;

type JsonRecord = Record<string, unknown>;

export class DoubanLoginError extends Error {
  constructor(
    message: string,
    readonly code?: number,
    readonly status: 400 | 401 | 502 = 400,
  ) {
    super(message);
  }
}

/** 写进插件 Widget.storage 的豆瓣登录会话 */
export interface DoubanLoginSession {
  accessToken: string;
  refreshToken: string;
  /** 毫秒时间戳 */
  expiresAt: number;
  /** 最近登录或刷新时间戳（毫秒） */
  refreshedAt: number;
  userId: string;
  userName: string;
  udid: string;
}

function normalizeExpiresAt(raw: unknown, now = Date.now()): number {
  const value = Number(raw);
  if (!Number.isFinite(value) || value <= 0) {
    return now + DEFAULT_TOKEN_TTL_MS;
  }
  if (value > 1_000_000_000_000) {
    return value;
  }
  if (value > 1_000_000_000) {
    return value * 1000;
  }
  return now + value * 1000;
}

function friendlyErrorMessage(code: number | undefined, body: JsonRecord, fallback: string): string {
  switch (code) {
    case 120:
      return "账号或密码错误";
    case 1007:
      return "当前账号需要安全验证，请改用手机号验证码登录";
    case 103:
    case 106:
    case 119:
    case 123:
      return "登录状态已失效，请重新登录";
    case 104:
    case 105:
      return "豆瓣接口凭证不可用，请稍后重试";
    default: {
      const localized = typeof body.localized_message === "string" ? body.localized_message.trim() : "";
      if (localized) return localized;
      const description = typeof body.description === "string" ? body.description.trim() : "";
      if (description) return description;
      const msg = typeof body.msg === "string" ? body.msg.trim() : "";
      return msg || fallback;
    }
  }
}

async function postSignedForm(
  urlStr: string,
  fields: Record<string, string>,
  udid: string,
): Promise<{ status: number; body: JsonRecord }> {
  const url = new URL(urlStr);
  const signed = buildFrodoSignedParams({
    method: "POST",
    path: url.pathname,
    params: fields,
    udid,
    version: FRODO_APP_VERSION,
  });

  const response = await fetch(url, {
    method: "POST",
    headers: {
      ...buildFrodoHeaders(),
      "Content-Type": "application/x-www-form-urlencoded",
    },
    body: encodeFormBody(signed),
  });

  let body: JsonRecord;
  try {
    body = (await response.json()) as JsonRecord;
  } catch {
    throw new DoubanLoginError(`豆瓣返回了无法解析的响应（HTTP ${response.status}）`, undefined, 502);
  }
  return { status: response.status, body };
}

function parseSession(
  body: JsonRecord,
  udid: string,
  fallbackRefreshToken = "",
  now = Date.now(),
): DoubanLoginSession | null {
  const accessToken = typeof body.access_token === "string" ? body.access_token.trim() : "";
  if (!accessToken) {
    return null;
  }
  const accountInfo =
    body.account_info && typeof body.account_info === "object" ? (body.account_info as JsonRecord) : undefined;
  const userId = String(body.douban_user_id ?? accountInfo?.id ?? "").trim();
  if (!userId) {
    return null;
  }
  const userName = String(body.douban_user_name ?? accountInfo?.name ?? "").trim();
  const refreshToken =
    typeof body.refresh_token === "string" && body.refresh_token.trim()
      ? body.refresh_token.trim()
      : fallbackRefreshToken;

  return {
    accessToken,
    refreshToken,
    expiresAt: normalizeExpiresAt(body.expires_in, now),
    refreshedAt: now,
    userId,
    userName,
    udid,
  };
}

export async function loginWithPassword(params: {
  username: string;
  password: string;
  udid?: string;
}): Promise<DoubanLoginSession> {
  const udid = params.udid?.trim() || generateFrodoDeviceId();
  const { status, body } = await postSignedForm(
    FRODO_AUTH_TOKEN_URL,
    {
      client_id: FRODO_KEY,
      client_secret: FRODO_SECRET,
      redirect_uri: FRODO_REDIRECT_URI,
      disable_account_create: "false",
      grant_type: "password",
      username: params.username,
      password: params.password,
    },
    udid,
  );

  const err = extractFrodoError(body);
  if (err || status >= 400) {
    throw new DoubanLoginError(friendlyErrorMessage(err?.code, body, "登录失败，请检查账号和密码"), err?.code, 400);
  }

  const session = parseSession(body, udid);
  if (!session) {
    throw new DoubanLoginError("登录成功但未获取到令牌，请重试", undefined, 502);
  }
  return session;
}

export interface RequestPhoneCodeResult {
  status: "sent" | "captcha";
  message?: string;
  tcAppId?: string;
  touchCapUrl?: string;
  captchaId?: string;
  captchaImageUrl?: string;
  udid: string;
}

function readString(value: unknown): string | undefined {
  if (typeof value !== "string") return undefined;
  const trimmed = value.trim();
  return trimmed || undefined;
}

export async function requestPhoneCode(params: {
  number: string;
  areaCode: string;
  udid?: string;
  ticket?: string;
  randstr?: string;
  tcAppId?: string;
  captchaId?: string;
  captchaSolution?: string;
}): Promise<RequestPhoneCodeResult> {
  const udid = params.udid?.trim() || generateFrodoDeviceId();
  const fields: Record<string, string> = {
    number: params.number,
    area_code: params.areaCode,
  };
  if (params.ticket) fields.ticket = params.ticket;
  if (params.randstr) fields.randstr = params.randstr;
  if (params.tcAppId) fields.tc_app_id = params.tcAppId;
  if (params.captchaId) fields.captcha_id = params.captchaId;
  if (params.captchaSolution) fields.captcha_solution = params.captchaSolution;

  const { status, body } = await postSignedForm(REQUEST_PHONE_CODE_URL, fields, udid);
  const err = extractFrodoError(body);
  const payloadStatus = typeof body.status === "string" ? body.status : "";
  const payload = body.payload && typeof body.payload === "object" ? (body.payload as JsonRecord) : undefined;
  const tcAppId = readString(payload?.tc_app_id) ?? readString(body.tc_app_id);
  const touchCapUrl = readString(payload?.touch_cap_url) ?? readString(body.touch_cap_url);
  const captchaId = readString(payload?.captcha_id) ?? readString(body.captcha_id);
  const captchaImageUrl = readString(payload?.captcha_image_url) ?? readString(body.captcha_image_url);

  if (
    err?.code === 5031 ||
    err?.code === 1007 ||
    body.msg === "captcha_required" ||
    payloadStatus === "captcha" ||
    tcAppId ||
    captchaId
  ) {
    return {
      status: "captcha",
      message: friendlyErrorMessage(err?.code, body, "请完成安全验证后重新获取验证码"),
      tcAppId,
      touchCapUrl,
      captchaId,
      captchaImageUrl,
      udid,
    };
  }

  if (err || status >= 400 || payloadStatus === "failed") {
    throw new DoubanLoginError(friendlyErrorMessage(err?.code, body, "发送验证码失败，请稍后重试"), err?.code, 400);
  }

  return {
    status: "sent",
    message: typeof body.message === "string" ? body.message : undefined,
    udid,
  };
}

export async function verifyPhoneCode(params: {
  number: string;
  areaCode: string;
  code: string;
  udid?: string;
}): Promise<DoubanLoginSession> {
  const udid = params.udid?.trim() || generateFrodoDeviceId();
  const { status, body } = await postSignedForm(
    VERIFY_PHONE_CODE_URL,
    {
      number: params.number,
      area_code: params.areaCode,
      code: params.code,
    },
    udid,
  );

  const err = extractFrodoError(body);
  if (err || status >= 400) {
    throw new DoubanLoginError(friendlyErrorMessage(err?.code, body, "验证码错误或已过期"), err?.code, 400);
  }

  const vtoken = typeof body.vtoken === "string" ? body.vtoken.trim() : "";
  let finalBody = body;

  if (vtoken) {
    const complete = await postSignedForm(
      REGISTER_COMPLETE_URL,
      {
        number: params.number,
        area_code: params.areaCode,
        vtoken,
      },
      udid,
    );
    const completeErr = extractFrodoError(complete.body);
    if (completeErr || complete.status >= 400) {
      throw new DoubanLoginError(
        friendlyErrorMessage(completeErr?.code, complete.body, "完成注册失败，请重试"),
        completeErr?.code,
        400,
      );
    }
    finalBody = complete.body;
  }

  const session = parseSession(finalBody, udid);
  if (!session) {
    throw new DoubanLoginError("验证成功但未获取到登录令牌，请重试", undefined, 502);
  }
  return session;
}

export async function refreshDoubanToken(params: { refreshToken: string; udid?: string }): Promise<DoubanLoginSession> {
  const udid = params.udid?.trim() || generateFrodoDeviceId();
  const { status, body } = await postSignedForm(
    FRODO_AUTH_TOKEN_URL,
    {
      client_id: FRODO_KEY,
      client_secret: FRODO_SECRET,
      redirect_uri: FRODO_REDIRECT_URI,
      disable_account_create: "false",
      grant_type: "refresh_token",
      refresh_token: params.refreshToken,
    },
    udid,
  );

  const err = extractFrodoError(body);
  if (err || status >= 400) {
    const httpStatus = err?.code === 119 || err?.code === 123 || err?.code === 103 || err?.code === 106 ? 401 : 502;
    throw new DoubanLoginError(friendlyErrorMessage(err?.code, body, "续期登录失败"), err?.code, httpStatus);
  }

  const session = parseSession(body, udid, params.refreshToken);
  if (!session) {
    throw new DoubanLoginError("续期登录失败", undefined, 502);
  }
  return session;
}
