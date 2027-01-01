import assert from "node:assert/strict";
import { createHmac } from "node:crypto";
import test, { describe, mock } from "node:test";
import { FRODO_KEY, FRODO_SECRET, FRODO_USER_AGENT, rfc3986Encode } from "@douban-bridge/contracts/frodo";
import { app } from "../src/app";
import { parseRexCallback, parseRexKvCallback } from "../src/libs/rex-callback";
import { DOUBAN_CALLBACK_SESSION_PARAM, DOUBAN_LOGIN_SESSION_KEY } from "../src/routes/rex-login";
import { withTestContext } from "./context";

const ORIGIN = "https://douban-bridge.baran.wang";
const CALLBACK = "rex://module-kv?id=douban.bridge";

describe("rex douban login", { concurrency: false }, () => {
  test("parseRexCallback allows Rex KV and action callback addresses only", () => {
    assert.equal(parseRexCallback("rex://module-kv?id=douban.bridge")?.kind, "kv");
    assert.equal(parseRexCallback("rexnow://widget-kv?id=douban.bridge")?.kind, "kv");
    assert.equal(parseRexCallback("https://rexnow.tv/module-kv?id=douban.bridge")?.kind, "kv");
    assert.equal(parseRexCallback("http://192.168.1.10:8080/kv?k=abc")?.kind, "kv");
    assert.equal(parseRexCallback("http://10.0.0.5:9000/kv")?.kind, "kv");
    assert.equal(parseRexCallback("rex://module-callback?id=douban.bridge&action=login")?.kind, "action");
    assert.equal(parseRexCallback("rexnow://widget-callback?id=douban.bridge&action=login")?.kind, "action");
    assert.equal(parseRexCallback("https://rexnow.tv/module-callback?id=douban.bridge&action=login")?.kind, "action");
    assert.equal(parseRexCallback("http://192.168.1.10:8080/callback?k=abc&action=login")?.kind, "action");
    assert.equal(parseRexCallback("https://evil.example/module-kv"), null);
    assert.equal(parseRexCallback("https://evil.example/module-callback"), null);
    assert.equal(parseRexCallback("http://8.8.8.8:8080/kv"), null);
    assert.equal(parseRexCallback("http://8.8.8.8:8080/callback"), null);
    assert.equal(parseRexCallback("rex://user:pass@module-kv"), null);
    assert.equal(parseRexCallback("rex://user:pass@module-callback"), null);
    assert.equal(parseRexCallback("javascript:alert(1)"), null);
    assert.equal(parseRexCallback(""), null);

    // Legacy helper remains KV-only
    assert.ok(parseRexKvCallback("rex://module-kv?id=douban.bridge"));
    assert.equal(parseRexKvCallback("rex://module-callback?id=douban.bridge&action=login"), null);
  });

  test("GET /rex/login SSR renders login form when callback is valid and fallback prompt otherwise", async () => {
    await withTestContext(async (env, ctx) => {
      const withCb = await app.fetch(
        new Request(`${ORIGIN}/rex/login?callback=${encodeURIComponent(CALLBACK)}`),
        env,
        ctx,
      );
      assert.equal(withCb.status, 200);
      assert.equal(withCb.headers.get("Cache-Control"), "private, no-store");
      assert.equal(withCb.headers.get("X-Robots-Tag"), "noindex");
      const htmlWithCb = await withCb.text();
      assert.match(htmlWithCb, /验证码登录/);
      assert.match(htmlWithCb, /密码登录/);
      assert.match(htmlWithCb, /"hasCallback":true/);

      const withoutCb = await app.fetch(new Request(`${ORIGIN}/rex/login`), env, ctx);
      assert.equal(withoutCb.status, 200);
      const htmlWithoutCb = await withoutCb.text();
      assert.match(htmlWithoutCb, /请在 Rex 的豆瓣插件设置里点「登录豆瓣」打开这个页面/);
      assert.match(htmlWithoutCb, /"hasCallback":false/);
    });
  });

  test("POST /rex/login/api/password signs Frodo auth request and redirects session to Rex callback", async () => {
    await withTestContext(async (env, ctx) => {
      try {
        const calls: Array<{ url: string; headers: Headers; form: URLSearchParams }> = [];
        mock.method(globalThis, "fetch", async (input: RequestInfo | URL, init?: RequestInit) => {
          const url = typeof input === "string" ? input : input instanceof URL ? input.href : input.url;
          calls.push({
            url,
            headers: new Headers(init?.headers),
            form: new URLSearchParams(String(init?.body ?? "")),
          });
          return Response.json({
            access_token: "at_pwd",
            refresh_token: "rt_pwd",
            expires_in: 1798646739,
            douban_user_id: 149027265,
            douban_user_name: "Baran",
          });
        });

        const res = await app.fetch(
          new Request(`${ORIGIN}/rex/login/api/password`, {
            method: "POST",
            headers: { "Content-Type": "application/json" },
            body: JSON.stringify({ username: "u@example.com", password: "secret", callback: CALLBACK }),
          }),
          env,
          ctx,
        );
        assert.equal(res.status, 200);
        const data = (await res.json()) as { status: string; redirect: string };
        assert.equal(data.status, "success");

        const stored = JSON.parse(new URL(data.redirect).searchParams.get(DOUBAN_LOGIN_SESSION_KEY) ?? "{}");
        assert.equal(stored.accessToken, "at_pwd");
        assert.equal(stored.refreshToken, "rt_pwd");
        assert.equal(stored.expiresAt, 1798646739000);
        assert.equal(stored.userId, "149027265");
        assert.equal(stored.userName, "Baran");
        assert.match(stored.udid, /^[0-9a-f]{32}$/);

        const call = calls[0];
        assert.equal(call.url, "https://frodo.douban.com/service/auth2/token");
        assert.equal(call.headers.get("user-agent"), FRODO_USER_AGENT);
        assert.equal(call.form.get("apikey"), FRODO_KEY);
        assert.equal(call.form.get("client_id"), FRODO_KEY);
        assert.equal(call.form.get("client_secret"), FRODO_SECRET);
        const ts = call.form.get("_ts") ?? "";
        const expectedSig = createHmac("sha1", FRODO_SECRET)
          .update(`POST&${rfc3986Encode("/service/auth2/token")}&${ts}`)
          .digest("base64");
        assert.equal(call.form.get("_sig"), expectedSig);
      } finally {
        mock.restoreAll();
      }
    });
  });

  test("POST /rex/login/api/password maps code 120 and code 1007 errors and rejects evil callback", async () => {
    await withTestContext(async (env, ctx) => {
      try {
        const badCb = await app.fetch(
          new Request(`${ORIGIN}/rex/login/api/password`, {
            method: "POST",
            headers: { "Content-Type": "application/json" },
            body: JSON.stringify({
              username: "u@example.com",
              password: "secret",
              callback: "https://evil.example/module-kv",
            }),
          }),
          env,
          ctx,
        );
        assert.equal(badCb.status, 400);

        mock.method(globalThis, "fetch", async () =>
          Response.json({ code: 120, msg: "username_password_mismatch" }, { status: 400 }),
        );
        const mismatch = await app.fetch(
          new Request(`${ORIGIN}/rex/login/api/password`, {
            method: "POST",
            headers: { "Content-Type": "application/json" },
            body: JSON.stringify({ username: "u@example.com", password: "wrong", callback: CALLBACK }),
          }),
          env,
          ctx,
        );
        assert.equal(mismatch.status, 400);
        assert.deepEqual(await mismatch.json(), { error: "账号或密码错误", code: 120 });

        mock.restoreAll();
        mock.method(globalThis, "fetch", async () =>
          Response.json({ code: 1007, msg: "need_captcha" }, { status: 400 }),
        );
        const captcha = await app.fetch(
          new Request(`${ORIGIN}/rex/login/api/password`, {
            method: "POST",
            headers: { "Content-Type": "application/json" },
            body: JSON.stringify({ username: "u@example.com", password: "pw", callback: CALLBACK }),
          }),
          env,
          ctx,
        );
        assert.equal(captcha.status, 400);
        assert.equal(((await captcha.json()) as { code: number }).code, 1007);
      } finally {
        mock.restoreAll();
      }
    });
  });

  test("phone code login completes registration when vtoken is returned", async () => {
    await withTestContext(async (env, ctx) => {
      try {
        const calls: Array<{ url: string; form: URLSearchParams }> = [];
        const responses = [
          { status: 200, body: { status: "success" } },
          { status: 200, body: { vtoken: "vtok_new_user", number: "13800138000" } },
          {
            status: 200,
            body: {
              access_token: "at_sms",
              refresh_token: "rt_sms",
              expires_in: 7776000,
              account_info: { id: "987654", name: "新用户" },
            },
          },
        ];
        let idx = 0;
        mock.method(globalThis, "fetch", async (input: RequestInfo | URL, init?: RequestInit) => {
          const url = typeof input === "string" ? input : input instanceof URL ? input.href : input.url;
          calls.push({ url, form: new URLSearchParams(String(init?.body ?? "")) });
          const next = responses[Math.min(idx++, responses.length - 1)];
          return Response.json(next.body, { status: next.status });
        });

        const sendRes = await app.fetch(
          new Request(`${ORIGIN}/rex/login/api/phone/code`, {
            method: "POST",
            headers: { "Content-Type": "application/json" },
            body: JSON.stringify({ number: "13800138000", areaCode: "+86" }),
          }),
          env,
          ctx,
        );
        assert.equal(sendRes.status, 200);
        const sendData = (await sendRes.json()) as { status: string; udid: string };
        assert.equal(sendData.status, "sent");

        const verifyRes = await app.fetch(
          new Request(`${ORIGIN}/rex/login/api/phone/verify`, {
            method: "POST",
            headers: { "Content-Type": "application/json" },
            body: JSON.stringify({
              number: "13800138000",
              areaCode: "+86",
              code: "1234",
              udid: sendData.udid,
              callback: CALLBACK,
            }),
          }),
          env,
          ctx,
        );
        assert.equal(verifyRes.status, 200);
        const verifyData = (await verifyRes.json()) as { status: string; redirect: string };
        const stored = JSON.parse(new URL(verifyData.redirect).searchParams.get(DOUBAN_LOGIN_SESSION_KEY) ?? "{}");
        assert.equal(stored.accessToken, "at_sms");
        assert.equal(stored.userId, "987654");
        assert.equal(stored.userName, "新用户");
        assert.equal(stored.udid, sendData.udid);

        assert.deepEqual(
          calls.map((c) => c.url),
          [
            "https://accounts.douban.com/j/app/login/request_phone_code",
            "https://accounts.douban.com/j/app/login/verify_phone_code",
            "https://accounts.douban.com/j/app/register/complete",
          ],
        );
        assert.equal(calls[2]?.form.get("vtoken"), "vtok_new_user");
      } finally {
        mock.restoreAll();
      }
    });
  });

  test("POST /rex/login/api/phone/code returns Tencent captcha payload on code 5031 and forwards ticket/randstr on retry", async () => {
    await withTestContext(async (env, ctx) => {
      try {
        const forms: URLSearchParams[] = [];
        let callIdx = 0;
        mock.method(globalThis, "fetch", async (_input: RequestInfo | URL, init?: RequestInit) => {
          forms.push(new URLSearchParams(String(init?.body ?? "")));
          callIdx += 1;
          if (callIdx === 1) {
            return Response.json({
              msg: "captcha_required",
              localized_message: "需要图形验证码",
              code: 5031,
              payload: {
                captcha_id: "phone:captcha:abc",
                captcha_image_url: "https://accounts.douban.com/j/captcha/show?vid=phone:captcha:abc&size=small",
                touch_cap_url: "https://turing.captcha.qcloud.com/TCaptcha.js",
                tc_app_id: "2044348370",
              },
            });
          }
          return Response.json({ status: "success" });
        });

        const first = await app.fetch(
          new Request(`${ORIGIN}/rex/login/api/phone/code`, {
            method: "POST",
            headers: { "Content-Type": "application/json" },
            body: JSON.stringify({ number: "13800138000", areaCode: "+86" }),
          }),
          env,
          ctx,
        );
        assert.equal(first.status, 200);
        const firstData = (await first.json()) as {
          status: string;
          tcAppId: string;
          touchCapUrl: string;
          captchaId: string;
          udid: string;
        };
        assert.equal(firstData.status, "captcha");
        assert.equal(firstData.tcAppId, "2044348370");
        assert.equal(firstData.touchCapUrl, "https://turing.captcha.qcloud.com/TCaptcha.js");
        assert.equal(firstData.captchaId, "phone:captcha:abc");

        const second = await app.fetch(
          new Request(`${ORIGIN}/rex/login/api/phone/code`, {
            method: "POST",
            headers: { "Content-Type": "application/json" },
            body: JSON.stringify({
              number: "13800138000",
              areaCode: "+86",
              udid: firstData.udid,
              ticket: "t03_ticket",
              randstr: "@abc",
              tcAppId: firstData.tcAppId,
            }),
          }),
          env,
          ctx,
        );
        assert.equal(second.status, 200);
        assert.equal(((await second.json()) as { status: string }).status, "sent");
        assert.equal(forms[1]?.get("ticket"), "t03_ticket");
        assert.equal(forms[1]?.get("randstr"), "@abc");
        assert.equal(forms[1]?.get("tc_app_id"), "2044348370");
        assert.equal(forms[1]?.get("udid"), firstData.udid);
      } finally {
        mock.restoreAll();
      }
    });
  });

  test("module-callback and tvOS /callback return session query param while preserving action and k", async () => {
    await withTestContext(async (env, ctx) => {
      try {
        mock.method(globalThis, "fetch", async () =>
          Response.json({
            access_token: "at_cb",
            refresh_token: "rt_cb",
            expires_in: 1798646739,
            douban_user_id: 149027265,
            douban_user_name: "Baran",
          }),
        );

        const actionCb = "rex://module-callback?id=douban.bridge&action=login";
        const ssr = await app.fetch(
          new Request(`${ORIGIN}/rex/login?callback=${encodeURIComponent(actionCb)}`),
          env,
          ctx,
        );
        assert.equal(ssr.status, 200);
        assert.match(await ssr.text(), /"hasCallback":true/);

        const res = await app.fetch(
          new Request(`${ORIGIN}/rex/login/api/password`, {
            method: "POST",
            headers: { "Content-Type": "application/json" },
            body: JSON.stringify({ username: "u@example.com", password: "secret", callback: actionCb }),
          }),
          env,
          ctx,
        );
        assert.equal(res.status, 200);
        const data = (await res.json()) as { status: string; redirect: string };
        const redirectUrl = new URL(data.redirect);
        assert.equal(redirectUrl.protocol, "rex:");
        assert.equal(redirectUrl.host, "module-callback");
        assert.equal(redirectUrl.searchParams.get("id"), "douban.bridge");
        assert.equal(redirectUrl.searchParams.get("action"), "login");
        assert.equal(redirectUrl.searchParams.get(DOUBAN_LOGIN_SESSION_KEY), null);
        const payload = JSON.parse(redirectUrl.searchParams.get(DOUBAN_CALLBACK_SESSION_PARAM) ?? "{}");
        assert.equal(payload.accessToken, "at_cb");
        assert.equal(payload.userId, "149027265");

        const tvCb = "http://192.168.50.10:12345/callback?k=tvtok&id=douban.bridge&action=login";
        const tvRes = await app.fetch(
          new Request(`${ORIGIN}/rex/login/api/password`, {
            method: "POST",
            headers: { "Content-Type": "application/json" },
            body: JSON.stringify({ username: "u@example.com", password: "secret", callback: tvCb }),
          }),
          env,
          ctx,
        );
        assert.equal(tvRes.status, 200);
        const tvRedirect = new URL(((await tvRes.json()) as { redirect: string }).redirect);
        assert.equal(tvRedirect.pathname, "/callback");
        assert.equal(tvRedirect.searchParams.get("k"), "tvtok");
        assert.equal(tvRedirect.searchParams.get("action"), "login");
        assert.equal(
          JSON.parse(tvRedirect.searchParams.get(DOUBAN_CALLBACK_SESSION_PARAM) ?? "{}").accessToken,
          "at_cb",
        );
      } finally {
        mock.restoreAll();
      }
    });
  });
});
