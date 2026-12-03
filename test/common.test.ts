import MockAdapter from "axios-mock-adapter";
import { afterEach, describe, expect, it, vi } from "vitest";
import { Auth, BiliResponseError, Client, Common } from "../src/index.js";

const ticketUrl =
  "https://api.bilibili.com/bapis/bilibili.api.ticket.v1.Ticket/GenWebTicket";
const ticketData = {
  ticket: "test-ticket",
  created_at: 1723433820,
  ttl: 259200,
  context: {},
  nav: {
    img: "https://i0.hdslb.com/bfs/wbi/img.png",
    sub: "https://i0.hdslb.com/bfs/wbi/sub.png",
  },
};

describe("Common.getBiliTicket", () => {
  const adapters: MockAdapter[] = [];

  function mockTicket(common: Common) {
    const adapter = new MockAdapter(common.request);
    adapters.push(adapter);
    adapter.onPost(ticketUrl).reply(200, {
      code: 0,
      message: "OK",
      data: ticketData,
      ttl: 1,
    });
    return adapter;
  }

  afterEach(() => {
    adapters.splice(0).forEach(adapter => adapter.restore());
    vi.restoreAllMocks();
  });

  it("signs an anonymous POST with a seconds timestamp and returns ticket data", async () => {
    vi.spyOn(Date, "now").mockReturnValue(1723433820999);
    const common = new Client().common;
    const adapter = mockTicket(common);

    await expect(common.getBiliTicket()).resolves.toEqual(ticketData);

    expect(adapter.history.post).toHaveLength(1);
    const request = adapter.history.post[0];
    expect(request.url).toBe(ticketUrl);
    expect(request.data).toBeUndefined();
    expect(request.params).toEqual({
      key_id: "ec02",
      hexsign:
        "6c7c9cf83377b5e07ac179dfff8e9db5f718106b33139a01fb1815192677d013",
      "context[ts]": 1723433820,
      csrf: "",
    });
    expect(request.headers?.cookie).toBeUndefined();
  });

  it.each([
    { name: "Client defaults", client: true, useCookie: undefined, enabled: true },
    {
      name: "Common defaults",
      client: false,
      useCookie: undefined,
      enabled: false,
    },
    { name: "Client override", client: true, useCookie: false, enabled: false },
    { name: "Common override", client: false, useCookie: true, enabled: true },
  ])("honors Cookie and CSRF settings for $name", async options => {
    const auth = new Auth();
    auth.setAuth({ bili_jct: "csrf-token", SESSDATA: "session" }, 123);
    const common = options.client ? new Client(auth).common : new Common(auth);
    const adapter = mockTicket(common);

    await common.getBiliTicket(options.useCookie);

    const request = adapter.history.post[0];
    expect(request.headers?.cookie).toBe(
      options.enabled ? auth.cookie : undefined
    );
    expect(request.params.csrf).toBe(options.enabled ? "csrf-token" : "");
    expect(auth.cookieObj).toEqual({
      bili_jct: "csrf-token",
      SESSDATA: "session",
    });
  });

  it("propagates an API error through the standard response interceptor", async () => {
    const common = new Common();
    const adapter = mockTicket(common);
    adapter.onPost(ticketUrl).reply(200, {
      code: 400,
      message: "invalid signature",
    });

    const response = common.getBiliTicket();
    await expect(response).rejects.toBeInstanceOf(BiliResponseError);
    await expect(response).rejects.toMatchObject({
      code: 400,
      message: "invalid signature",
      path: ticketUrl,
      method: "post",
    });
  });
});
