import MockAdapter from "axios-mock-adapter";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { WebQrcodeLogin } from "../src/user/login.js";

const pollUrl = "https://passport.bilibili.com/x/passport-login/web/qrcode/poll";
const buvidUrl = "https://api.bilibili.com/x/frontend/finger/spi";
const response = (code: number) => ({
  code: 0,
  message: "OK",
  ttl: 1,
  data: {
    code,
    message: "",
    url: "https://example.com/?SESSDATA=wrong&bili_jct=wrong&Expires=1",
    refresh_token: "refresh-token",
    timestamp: 0,
  },
});

describe("WebQrcodeLogin", () => {
  let login: WebQrcodeLogin;
  let adapter: MockAdapter;

  function setupLogin(params?: { extraCookie?: boolean }) {
    login?.interrupt();
    adapter?.restore();
    login = new WebQrcodeLogin(params);
    adapter = new MockAdapter(login.request);
    adapter
      .onGet("https://passport.bilibili.com/x/passport-login/web/qrcode/generate")
      .reply(200, {
        code: 0,
        data: { url: "https://example.com/qrcode", qrcode_key: "qr-key" },
      });
  }

  beforeEach(() => {
    vi.useFakeTimers();
    vi.setSystemTime(new Date("2026-12-03T00:00:00Z"));
    setupLogin({ extraCookie: false });
  });

  afterEach(() => {
    login.interrupt();
    adapter.restore();
    vi.useRealTimers();
  });

  it("emits cookies from Set-Cookie and SESSDATA expiry after scanning", async () => {
    const scanResponse = response(86101);
    const successResponse = response(0);
    adapter.onGet(pollUrl).replyOnce(200, scanResponse);
    adapter.onGet(pollUrl).replyOnce(200, successResponse, {
      "set-cookie": [
        "DedeUserID=123; Path=/; Expires=Fri, 01 Jan 2038 00:00:00 GMT",
        "DedeUserID__ckMd5=checksum; Path=/",
        "SESSDATA=session%2Cvalue==; Path=/; HttpOnly; Secure; Expires=Thu, 03 Jun 2027 00:00:00 GMT",
        "bili_jct=csrf; Path=/",
        "extra_cookie=extra%3Dvalue; SameSite=None; Secure",
      ],
    });
    const scan = vi.fn();
    const completed = vi.fn();
    const end = vi.fn();
    login.on("scan", scan);
    login.on("completed", completed);
    login.on("end", end);

    await expect(login.login()).resolves.toBe("https://example.com/qrcode");
    await vi.advanceTimersByTimeAsync(login.interval);
    expect(scan).toHaveBeenCalledWith(scanResponse);
    expect(completed).not.toHaveBeenCalled();
    await vi.advanceTimersByTimeAsync(login.interval);
    expect(completed).toHaveBeenCalledTimes(1);
    expect(completed).toHaveBeenCalledWith({
      DedeUserID: "123",
      DedeUserID__ckMd5: "checksum",
      SESSDATA: "session%2Cvalue==",
      bili_jct: "csrf",
      extra_cookie: "extra%3Dvalue",
      expires: String(Date.parse("2027-06-03T00:00:00Z") / 1000),
      refresh_token: "refresh-token",
    });
    expect(end).toHaveBeenCalledTimes(1);
    expect(end).toHaveBeenCalledWith(successResponse);
    expect(vi.getTimerCount()).toBe(0);
    expect(adapter.history.get[1].params).toEqual({ qrcode_key: "qr-key" });
    expect(adapter.history.get.some(request => request.url === buvidUrl)).toBe(
      false
    );
  });

  it.each([
    { params: undefined, override: false },
    { params: {}, override: false },
    { params: { extraCookie: true }, override: true },
  ])("merges buvid cookies with $params, header override: $override", async ({ params, override }) => {
    setupLogin(params);
    adapter.onGet(buvidUrl).reply(200, {
      code: 0,
      data: { b_3: "extra-buvid3", b_4: "extra-buvid4" },
    });
    adapter.onGet(pollUrl).reply(200, response(0), {
      "set-cookie": [
        "SESSDATA=session; Path=/",
        "bili_jct=csrf; Path=/",
        ...(override ? ["buvid3=header-buvid3; Path=/"] : []),
      ],
    });
    const completed = vi.fn();
    login.on("completed", completed);
    await login.login();
    await vi.advanceTimersByTimeAsync(login.interval);
    expect(completed).toHaveBeenCalledTimes(1);
    expect(completed).toHaveBeenCalledWith({
      buvid3: override ? "header-buvid3" : "extra-buvid3",
      buvid4: "extra-buvid4",
      SESSDATA: "session",
      bili_jct: "csrf",
      expires: undefined,
      refresh_token: "refresh-token",
    });
    expect(adapter.history.get[0].url).toBe(buvidUrl);
    expect(vi.getTimerCount()).toBe(0);

    // 同一实例再次登录时复用 buvid 缓存。
    await login.login();
    expect(
      adapter.history.get.filter(request => request.url === buvidUrl)
    ).toHaveLength(1);
  });

  it("skips the buvid request when explicitly disabled", async () => {
    setupLogin({ extraCookie: false });
    await login.login();
    expect(adapter.history.get).toHaveLength(1);
    expect(adapter.history.get[0].url).not.toBe(buvidUrl);
  });

  it("rejects login without starting polling when the buvid request fails", async () => {
    setupLogin({ extraCookie: true });
    adapter.onGet(buvidUrl).networkError();
    await expect(login.login()).rejects.toThrow("Network Error");
    expect(adapter.history.get).toHaveLength(1);
    expect(vi.getTimerCount()).toBe(0);
  });

  it.each([
    {
      cookie: "SESSDATA=session; eXpIrEs=Thu, 03 Jun 2027 00:00:00 GMT",
      expected: String(Date.parse("2027-06-03T00:00:00Z") / 1000),
    },
    {
      cookie:
        "SESSDATA=session; Max-Age=3600; Expires=Thu, 03 Jun 2027 00:00:00 GMT",
      expected: String(Date.parse("2026-12-03T01:00:00Z") / 1000),
    },
    {
      cookie: "SESSDATA=session; Max-Age=0",
      expected: String(Date.parse("2026-12-03T00:00:00Z") / 1000),
    },
    {
      cookie:
        "SESSDATA=session; Max-Age=invalid; Expires=Thu, 03 Jun 2027 00:00:00 GMT",
      expected: String(Date.parse("2027-06-03T00:00:00Z") / 1000),
    },
    { cookie: "SESSDATA=session; Path=/", expected: undefined },
    { cookie: "SESSDATA=session; Expires=invalid", expected: undefined },
    {
      cookie: "bili_jct=csrf; Expires=Thu, 03 Jun 2027 00:00:00 GMT",
      expected: undefined,
    },
  ])("extracts expiry from $cookie", async ({ cookie, expected }) => {
    adapter.onGet(pollUrl).reply(200, response(0), { "set-cookie": [cookie] });
    expect((await login.poll("qr-key")).expires).toBe(expected);
  });

  it("does not fall back to URL cookies or expiry when Set-Cookie is absent", async () => {
    adapter.onGet(pollUrl).reply(200, response(0));
    const completed = vi.fn();
    login.on("completed", completed);
    await login.login();
    await vi.advanceTimersByTimeAsync(login.interval);
    expect(completed).toHaveBeenCalledTimes(1);
    expect(completed).toHaveBeenCalledWith({
      expires: undefined,
      refresh_token: "refresh-token",
    });
  });
});
