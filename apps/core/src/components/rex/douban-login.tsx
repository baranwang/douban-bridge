import { Button } from "@douban-bridge/ui/components/button";
import { Input } from "@douban-bridge/ui/components/input";
import { NativeSelect, NativeSelectOption } from "@douban-bridge/ui/components/native-select";
import { Spinner } from "@douban-bridge/ui/components/spinner";
import { Lock } from "lucide-react";
import { type FormEvent, useEffect, useState } from "react";

export interface DoubanLoginProps {
  hasCallback: boolean;
}

type LoginTab = "phone" | "password";

interface ApiError extends Error {
  code?: number;
}

interface PhoneCodeResponse {
  status: "sent" | "captcha";
  message?: string;
  tcAppId?: string;
  touchCapUrl?: string;
  captchaId?: string;
  captchaImageUrl?: string;
  udid?: string;
}

interface TencentCaptchaResult {
  ret: number;
  ticket?: string;
  randstr?: string;
  appid?: string;
}

interface TencentCaptchaInstance {
  show(): void;
}

type TencentCaptchaConstructor = new (
  appId: string,
  callback: (result: TencentCaptchaResult) => void,
) => TencentCaptchaInstance;

declare global {
  interface Window {
    TencentCaptcha?: TencentCaptchaConstructor;
  }
}

const AREA_CODES = ["+86", "+852", "+853", "+886", "+1", "+44", "+81"] as const;
const DEFAULT_TCAPTCHA_URL = "https://turing.captcha.qcloud.com/TCaptcha.js";
const ALLOWED_TCAPTCHA_HOSTS = new Set(["turing.captcha.qcloud.com", "ssl.captcha.qq.com"]);

let tcaptchaScriptPromise: Promise<TencentCaptchaConstructor> | null = null;

function resolveCaptchaScriptUrl(raw?: string): string {
  if (!raw) return DEFAULT_TCAPTCHA_URL;
  try {
    const parsed = new URL(raw);
    if (parsed.protocol === "https:" && ALLOWED_TCAPTCHA_HOSTS.has(parsed.hostname)) {
      return parsed.href;
    }
  } catch {
    /* fall through */
  }
  return DEFAULT_TCAPTCHA_URL;
}

function loadTencentCaptcha(scriptUrl?: string): Promise<TencentCaptchaConstructor> {
  if (typeof window !== "undefined" && typeof window.TencentCaptcha === "function") {
    return Promise.resolve(window.TencentCaptcha);
  }
  if (!tcaptchaScriptPromise) {
    tcaptchaScriptPromise = new Promise((resolve, reject) => {
      const script = document.createElement("script");
      script.src = resolveCaptchaScriptUrl(scriptUrl);
      script.async = true;
      script.onload = () => {
        if (typeof window.TencentCaptcha === "function") {
          resolve(window.TencentCaptcha);
        } else {
          tcaptchaScriptPromise = null;
          reject(new Error("安全验证组件初始化失败"));
        }
      };
      script.onerror = () => {
        tcaptchaScriptPromise = null;
        reject(new Error("安全验证组件加载失败"));
      };
      document.head.appendChild(script);
    });
  }
  return tcaptchaScriptPromise;
}

async function postJson<T>(path: string, body: Record<string, unknown>): Promise<T> {
  const res = await fetch(`/rex/login/api${path}`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify(body),
  });
  const data = (await res.json().catch(() => ({}))) as { error?: string; code?: number };
  if (!res.ok) {
    const err = new Error(data.error || `请求失败（${res.status}）`) as ApiError;
    err.code = data.code;
    throw err;
  }
  return data as T;
}

export function DoubanLogin({ hasCallback }: DoubanLoginProps) {
  const [tab, setTab] = useState<LoginTab>("phone");
  const [areaCode, setAreaCode] = useState("+86");
  const [phone, setPhone] = useState("");
  const [smsCode, setSmsCode] = useState("");
  const [username, setUsername] = useState("");
  const [password, setPassword] = useState("");
  const [udid, setUdid] = useState("");
  const [countdown, setCountdown] = useState(0);
  const [sendingCode, setSendingCode] = useState(false);
  const [submitting, setSubmitting] = useState(false);
  const [imageCaptcha, setImageCaptcha] = useState<{ id: string; url: string } | null>(null);
  const [captchaSolution, setCaptchaSolution] = useState("");
  const [status, setStatus] = useState<{ text: string; error?: boolean } | null>(null);

  useEffect(() => {
    if (countdown <= 0) return;
    const timer = window.setInterval(() => {
      setCountdown((prev) => (prev <= 1 ? 0 : prev - 1));
    }, 1000);
    return () => window.clearInterval(timer);
  }, [countdown]);

  const getCallback = () => {
    if (typeof window === "undefined") return "";
    return new URLSearchParams(window.location.search).get("callback") ?? "";
  };

  const requestCode = async (extra?: {
    udid?: string;
    ticket?: string;
    randstr?: string;
    tcAppId?: string;
    captchaId?: string;
    captchaSolution?: string;
  }) => {
    const number = phone.trim();
    if (!number) {
      setStatus({ text: "请先输入手机号", error: true });
      return;
    }
    setSendingCode(true);
    setStatus({ text: "正在发送验证码…" });
    try {
      const activeUdid = extra?.udid || udid || undefined;
      const data = await postJson<PhoneCodeResponse>("/phone/code", {
        number,
        areaCode,
        udid: activeUdid,
        ticket: extra?.ticket,
        randstr: extra?.randstr,
        tcAppId: extra?.tcAppId,
        captchaId: extra?.captchaId,
        captchaSolution: extra?.captchaSolution,
      });
      const nextUdid = data.udid || activeUdid || "";
      if (nextUdid) setUdid(nextUdid);

      if (data.status === "captcha") {
        // 优先弹出豆瓣官方返回的腾讯防水墙交互式验证，由用户本人完成
        if (data.tcAppId) {
          setStatus({ text: "请完成安全验证…" });
          try {
            const TencentCaptcha = await loadTencentCaptcha(data.touchCapUrl);
            const result = await new Promise<TencentCaptchaResult>((resolve) => {
              const instance = new TencentCaptcha(data.tcAppId as string, resolve);
              instance.show();
            });
            if (result.ret === 0 && result.ticket && result.randstr) {
              setImageCaptcha(null);
              setCaptchaSolution("");
              await requestCode({
                udid: nextUdid,
                ticket: result.ticket,
                randstr: result.randstr,
                tcAppId: data.tcAppId,
              });
              return;
            }
            setStatus({ text: "已取消安全验证，请重试", error: true });
            return;
          } catch {
            // 腾讯验证脚本加载失败时降级到图形验证码输入
            if (data.captchaId && data.captchaImageUrl) {
              setImageCaptcha({ id: data.captchaId, url: data.captchaImageUrl });
              setCaptchaSolution("");
              setStatus({ text: "请输入下方图形验证码后重新获取", error: true });
              return;
            }
            setStatus({ text: "安全验证加载失败，请稍后重试或改用密码登录", error: true });
            return;
          }
        }

        if (data.captchaId && data.captchaImageUrl) {
          setImageCaptcha({ id: data.captchaId, url: data.captchaImageUrl });
          setCaptchaSolution("");
          setStatus({ text: "请输入下方图形验证码后重新获取", error: true });
          return;
        }

        setStatus({ text: data.message || "豆瓣要求安全验证，请改用密码登录或稍后重试", error: true });
        return;
      }

      setImageCaptcha(null);
      setCaptchaSolution("");
      setCountdown(60);
      setStatus({ text: "验证码已发送，请查收短信" });
    } catch (error) {
      setStatus({ text: error instanceof Error ? error.message : String(error), error: true });
    } finally {
      setSendingCode(false);
    }
  };

  const handleSendCode = () => {
    if (imageCaptcha && captchaSolution.trim()) {
      void requestCode({ captchaId: imageCaptcha.id, captchaSolution: captchaSolution.trim() });
      return;
    }
    void requestCode();
  };

  const handlePhoneSubmit = async (event: FormEvent<HTMLFormElement>) => {
    event.preventDefault();
    const number = phone.trim();
    const code = smsCode.trim();
    if (!number || !code) {
      setStatus({ text: "请输入手机号和验证码", error: true });
      return;
    }
    setSubmitting(true);
    setStatus({ text: "正在登录…" });
    try {
      const data = await postJson<{ status: "success"; redirect: string }>("/phone/verify", {
        number,
        areaCode,
        code,
        udid: udid || undefined,
        callback: getCallback(),
      });
      setStatus({ text: "登录成功，正在返回 Rex…" });
      window.location.href = data.redirect;
    } catch (error) {
      setSubmitting(false);
      setStatus({ text: error instanceof Error ? error.message : String(error), error: true });
    }
  };

  const handlePasswordSubmit = async (event: FormEvent<HTMLFormElement>) => {
    event.preventDefault();
    const user = username.trim();
    if (!user || !password) {
      setStatus({ text: "请输入账号和密码", error: true });
      return;
    }
    setSubmitting(true);
    setStatus({ text: "正在登录…" });
    try {
      const data = await postJson<{ status: "success"; redirect: string }>("/password", {
        username: user,
        password,
        udid: udid || undefined,
        callback: getCallback(),
      });
      setStatus({ text: "登录成功，正在返回 Rex…" });
      window.location.href = data.redirect;
    } catch (error) {
      setSubmitting(false);
      const apiErr = error as ApiError;
      if (apiErr.code === 1007) {
        setTab("phone");
        setStatus({ text: "该账号需要安全验证，请使用手机号验证码登录", error: true });
        return;
      }
      setStatus({ text: error instanceof Error ? error.message : String(error), error: true });
    }
  };

  const switchTab = (next: LoginTab) => {
    setTab(next);
    setStatus(null);
  };

  return (
    <div className="min-h-dvh bg-background">
      <main className="mx-auto flex min-h-dvh w-full max-w-sm flex-col justify-center px-6 py-10">
        <header className="mb-8 text-center">
          <img src="/icon.png" alt="豆瓣" width={56} height={56} className="mx-auto mb-4 size-14" />
          <h1 className="font-semibold text-foreground text-xl tracking-tight">登录豆瓣</h1>
          <p className="mt-1.5 text-muted-foreground text-sm">登录后可查看我的收藏、我的豆列与标记想看</p>
        </header>

        {hasCallback ? (
          <>
            <div
              className="mb-6 grid h-10 grid-cols-2 gap-1 rounded-lg bg-muted p-1"
              role="tablist"
              aria-label="登录方式"
            >
              <Button
                type="button"
                role="tab"
                variant="ghost"
                aria-selected={tab === "phone"}
                onClick={() => switchTab("phone")}
                className={`h-full w-full rounded-md font-medium text-sm ${
                  tab === "phone"
                    ? "bg-background text-foreground shadow-xs hover:bg-background"
                    : "text-muted-foreground hover:bg-transparent hover:text-foreground"
                }`}
              >
                验证码登录
              </Button>
              <Button
                type="button"
                role="tab"
                variant="ghost"
                aria-selected={tab === "password"}
                onClick={() => switchTab("password")}
                className={`h-full w-full rounded-md font-medium text-sm ${
                  tab === "password"
                    ? "bg-background text-foreground shadow-xs hover:bg-background"
                    : "text-muted-foreground hover:bg-transparent hover:text-foreground"
                }`}
              >
                密码登录
              </Button>
            </div>

            {tab === "phone" ? (
              <form className="flex flex-col gap-4" onSubmit={handlePhoneSubmit}>
                <label className="flex flex-col gap-1.5">
                  <span className="font-medium text-muted-foreground text-xs">手机号</span>
                  <div className="grid grid-cols-[88px_1fr] gap-2">
                    <NativeSelect
                      className="w-full [&>select]:h-10 [&>select]:text-base md:[&>select]:text-sm"
                      aria-label="区号"
                      value={areaCode}
                      onChange={(e) => setAreaCode(e.target.value)}
                    >
                      {AREA_CODES.map((code) => (
                        <NativeSelectOption key={code} value={code}>
                          {code}
                        </NativeSelectOption>
                      ))}
                    </NativeSelect>
                    <Input
                      className="h-10"
                      type="tel"
                      inputMode="numeric"
                      autoComplete="tel-national"
                      placeholder="请输入手机号"
                      value={phone}
                      onChange={(e) => setPhone(e.target.value)}
                      required
                    />
                  </div>
                </label>

                {imageCaptcha ? (
                  <label className="flex flex-col gap-1.5">
                    <span className="font-medium text-muted-foreground text-xs">图形验证码</span>
                    <div className="grid grid-cols-[1fr_auto] items-center gap-2">
                      <Input
                        className="h-10"
                        type="text"
                        placeholder="请输入图中字符"
                        value={captchaSolution}
                        onChange={(e) => setCaptchaSolution(e.target.value)}
                      />
                      <img
                        src={imageCaptcha.url}
                        alt="图形验证码"
                        className="h-10 rounded-lg border border-border bg-muted object-contain"
                      />
                    </div>
                  </label>
                ) : null}

                <label className="flex flex-col gap-1.5">
                  <span className="font-medium text-muted-foreground text-xs">短信验证码</span>
                  <div className="grid grid-cols-[1fr_auto] gap-2">
                    <Input
                      className="h-10"
                      type="text"
                      inputMode="numeric"
                      maxLength={8}
                      autoComplete="one-time-code"
                      placeholder="4 位验证码"
                      value={smsCode}
                      onChange={(e) => setSmsCode(e.target.value)}
                      required
                    />
                    <Button
                      type="button"
                      variant="outline"
                      className="h-10 px-3.5"
                      disabled={sendingCode || countdown > 0}
                      onClick={handleSendCode}
                    >
                      {countdown > 0 ? `${countdown}s 后重发` : sendingCode ? "发送中…" : "获取验证码"}
                    </Button>
                  </div>
                </label>

                <Button type="submit" className="mt-1 h-10 w-full" disabled={submitting}>
                  {submitting ? (
                    <>
                      <Spinner />
                      登录中…
                    </>
                  ) : (
                    "登录豆瓣"
                  )}
                </Button>
              </form>
            ) : (
              <form className="flex flex-col gap-4" onSubmit={handlePasswordSubmit}>
                <label className="flex flex-col gap-1.5">
                  <span className="font-medium text-muted-foreground text-xs">邮箱 / 手机号</span>
                  <Input
                    className="h-10"
                    type="text"
                    autoComplete="username"
                    placeholder="请输入豆瓣邮箱或手机号"
                    value={username}
                    onChange={(e) => setUsername(e.target.value)}
                    required
                  />
                </label>

                <label className="flex flex-col gap-1.5">
                  <span className="font-medium text-muted-foreground text-xs">密码</span>
                  <Input
                    className="h-10"
                    type="password"
                    autoComplete="current-password"
                    placeholder="请输入登录密码"
                    value={password}
                    onChange={(e) => setPassword(e.target.value)}
                    required
                  />
                </label>

                <Button type="submit" className="mt-1 h-10 w-full" disabled={submitting}>
                  {submitting ? (
                    <>
                      <Spinner />
                      登录中…
                    </>
                  ) : (
                    "登录豆瓣"
                  )}
                </Button>
              </form>
            )}

            <p
              className={`mt-4 min-h-5 text-center text-xs ${
                status?.error ? "text-destructive" : "text-muted-foreground"
              }`}
              role="status"
            >
              {status?.text ?? ""}
            </p>
          </>
        ) : (
          <p className="py-2 text-center text-muted-foreground text-sm">
            请在 Rex 的豆瓣插件设置里点「登录豆瓣」打开这个页面。
          </p>
        )}

        <footer className="mt-6 flex items-center justify-center gap-1.5 text-muted-foreground text-xs">
          <Lock className="size-3.5" aria-hidden="true" />
          登录信息只保存在你的设备上
        </footer>
      </main>
    </div>
  );
}
