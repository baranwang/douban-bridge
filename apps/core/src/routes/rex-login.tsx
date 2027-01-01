import { type Env, Hono } from "hono";
import { HTTPException } from "hono/http-exception";
import { Script } from "vite-ssr-components/react";
import { DoubanLogin, type DoubanLoginProps } from "@/components/rex/douban-login";
import {
  DoubanLoginError,
  loginWithPassword,
  refreshDoubanToken,
  requestPhoneCode,
  verifyPhoneCode,
} from "@/libs/douban-auth";
import { buildRexKvRedirect, type ParsedRexCallback, parseRexCallback } from "@/libs/rex-callback";
import { webRenderer } from "@/routes/web-renderer";

/** 旧版插件（module-kv）读取豆瓣登录会话的 Widget.storage 键 */
export const DOUBAN_LOGIN_SESSION_KEY = "douban:loginSession";
/** 新版插件（module-callback）回传给 globalAction 的 query 参数名 */
export const DOUBAN_CALLBACK_SESSION_PARAM = "session";

function buildSessionRedirect(callback: ParsedRexCallback, session: unknown): string {
  const paramKey = callback.kind === "action" ? DOUBAN_CALLBACK_SESSION_PARAM : DOUBAN_LOGIN_SESSION_KEY;
  return buildRexKvRedirect(callback.url, { [paramKey]: JSON.stringify(session) });
}

const AREA_CODE = /^\+\d{1,4}$/;
const PHONE_NUMBER = /^\d{5,15}$/;
const SMS_CODE = /^\d{4,8}$/;
const DEVICE_ID = /^[0-9a-f]{32}$/i;

interface JsonBody {
  username?: unknown;
  password?: unknown;
  number?: unknown;
  areaCode?: unknown;
  code?: unknown;
  udid?: unknown;
  ticket?: unknown;
  randstr?: unknown;
  tcAppId?: unknown;
  captchaId?: unknown;
  captchaSolution?: unknown;
  refreshToken?: unknown;
  callback?: unknown;
}

function str(value: unknown): string {
  return typeof value === "string" ? value.trim() : "";
}

function validUdid(value: unknown): string | undefined {
  const raw = str(value).toLowerCase();
  return DEVICE_ID.test(raw) ? raw : undefined;
}

export const rexLoginRoute = new Hono<Env>();

rexLoginRoute.use("*", async (c, next) => {
  c.header("Cache-Control", "private, no-store");
  c.header("X-Robots-Tag", "noindex");
  await next();
  c.header("Cache-Control", "private, no-store");
  c.header("X-Robots-Tag", "noindex");
});

rexLoginRoute.onError((error, c) => {
  c.header("Cache-Control", "private, no-store");
  if (error instanceof DoubanLoginError) {
    return c.json({ error: error.message, code: error.code }, error.status);
  }
  if (error instanceof HTTPException) {
    const response = error.getResponse();
    response.headers.set("Cache-Control", "private, no-store");
    return response;
  }
  console.error("douban_login_error");
  return c.json({ error: "登录服务出错，请稍后重试" }, 500);
});

rexLoginRoute.get("/", webRenderer, (c) => {
  const props: DoubanLoginProps = {
    hasCallback: parseRexCallback(c.req.query("callback")) !== null,
  };
  return c.render(
    <>
      <title>登录豆瓣 · Rex</title>
      <Script src="/src/client/rex-login.tsx" />
      <script
        id="__INITIAL_DATA__"
        type="application/json"
        // biome-ignore lint/security/noDangerouslySetInnerHtml: initialize data
        dangerouslySetInnerHTML={{ __html: JSON.stringify(props).replace(/</g, "\\u003c") }}
      />
      <div id="rex-login">
        <DoubanLogin {...props} />
      </div>
    </>,
  );
});

rexLoginRoute.post("/api/password", async (c) => {
  const body = await c.req.json<JsonBody>().catch(() => ({}) as JsonBody);
  const callback = parseRexCallback(str(body.callback));
  if (!callback) {
    return c.json({ error: "缺少有效的 Rex 回调地址" }, 400);
  }
  const username = str(body.username);
  const password = typeof body.password === "string" ? body.password : "";
  if (!username || !password) {
    return c.json({ error: "请输入账号和密码" }, 400);
  }
  const session = await loginWithPassword({ username, password, udid: validUdid(body.udid) });
  return c.json({
    status: "success",
    redirect: buildSessionRedirect(callback, session),
  });
});

rexLoginRoute.post("/api/phone/code", async (c) => {
  const body = await c.req.json<JsonBody>().catch(() => ({}) as JsonBody);
  const number = str(body.number);
  const areaCode = str(body.areaCode) || "+86";
  if (!PHONE_NUMBER.test(number)) {
    return c.json({ error: "请输入有效的手机号" }, 400);
  }
  if (!AREA_CODE.test(areaCode)) {
    return c.json({ error: "区号格式无效" }, 400);
  }
  const result = await requestPhoneCode({
    number,
    areaCode,
    udid: validUdid(body.udid),
    ticket: str(body.ticket) || undefined,
    randstr: str(body.randstr) || undefined,
    tcAppId: str(body.tcAppId) || undefined,
    captchaId: str(body.captchaId) || undefined,
    captchaSolution: str(body.captchaSolution) || undefined,
  });
  return c.json(result);
});

rexLoginRoute.post("/api/phone/verify", async (c) => {
  const body = await c.req.json<JsonBody>().catch(() => ({}) as JsonBody);
  const callback = parseRexCallback(str(body.callback));
  if (!callback) {
    return c.json({ error: "缺少有效的 Rex 回调地址" }, 400);
  }
  const number = str(body.number);
  const areaCode = str(body.areaCode) || "+86";
  const code = str(body.code);
  if (!PHONE_NUMBER.test(number)) {
    return c.json({ error: "请输入有效的手机号" }, 400);
  }
  if (!AREA_CODE.test(areaCode)) {
    return c.json({ error: "区号格式无效" }, 400);
  }
  if (!SMS_CODE.test(code)) {
    return c.json({ error: "请输入 4 位短信验证码" }, 400);
  }
  const session = await verifyPhoneCode({
    number,
    areaCode,
    code,
    udid: validUdid(body.udid),
  });
  return c.json({
    status: "success",
    redirect: buildSessionRedirect(callback, session),
  });
});

rexLoginRoute.post("/api/refresh", async (c) => {
  const body = await c.req.json<JsonBody>().catch(() => ({}) as JsonBody);
  const refreshToken = str(body.refreshToken);
  if (!refreshToken) {
    return c.json({ error: "refresh token 无效" }, 400);
  }
  return c.json(await refreshDoubanToken({ refreshToken, udid: validUdid(body.udid) }));
});
