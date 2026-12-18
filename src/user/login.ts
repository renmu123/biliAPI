import crypto from "node:crypto";

import { BaseRequest } from "../base/index.js";
import { md5, parseSetCookie } from "../utils/index.js";
import { TypedEmitter } from "tiny-typed-emitter";

import type { CommonResponse } from "../types/index.js";

const enum Event {
  start = "start",
  scan = "scan",
  completed = "completed",
  error = "error",
  end = "end",
}

interface TvLoginResponse {
  /** 0：成功;86039: 二维码尚未扫描;86038：二维码已失效;86090：二维码已扫码未确认 */
  code: 0 | 86039 | 86038 | 86090;
  message: string;
  ttl: 1;
  data: any | null;
}
interface TvEmitterEvents {
  start: () => void;
  scan: (response: TvLoginResponse) => void;
  completed: (response: TvLoginResponse) => void;
  error: (response: TvLoginResponse) => void;
  end: (response: TvLoginResponse) => void;
}

type WebLoginResponse = CommonResponse<{
  url: string;
  refresh_token: string;
  timestamp: number;
  /** 0：成功;86101:二维码尚未扫描;86038：二维码已失效;86090：二维码已扫码未确认 */
  code: 0 | 86101 | 86038 | 86090;
  message: string;
}>;
interface WebCompleteResponse {
  DedeUserID: string;
  DedeUserID__ckMd5: string;
  /** SESSDATA 的过期时间，Unix 秒级时间戳；未提供有效过期属性时省略 */
  expires?: string;
  SESSDATA: string;
  bili_jct: string;
  refresh_token: string;
  buvid3?: string;
  buvid4?: string;
}
/** 刷新 Cookie 所需的凭证，`completed` 事件的返回值可直接传入 */
export interface WebCredential {
  SESSDATA: string;
  bili_jct: string;
  /** 登录或上一次刷新返回的 refresh_token，即 Cookie 中的 ac_time_value */
  refresh_token: string;
  DedeUserID?: string;
  buvid3?: string;
  buvid4?: string;
}
/** 刷新后的凭证，结构与 `completed` 事件一致，可直接用于下一次刷新 */
export interface WebRefreshResponse extends Partial<WebCompleteResponse> {
  refresh_token: string;
}
const CORRESPOND_PUBLIC_KEY = `-----BEGIN PUBLIC KEY-----
MIGfMA0GCSqGSIb3DQEBAQUAA4GNADCBiQKBgQDLgd2OAkcGVtoE3ThUREbio0Eg
Uc/prcajMKXvkCKFCWhJYJcLkcM2DKKcSeFpD/j6Boy538YXnR6VhcuUJOhH2x71
nzPjfdTcqMz7djHum0qSZA0AyCBDABUqCrfNgCiJ00Ra7GmRj+YCK1NJEuewlb40
JNrRuoEUXpabUzGB8QIDAQAB
-----END PUBLIC KEY-----`;
interface WebEmitterEvents {
  start: () => void;
  scan: (response: WebLoginResponse) => void;
  completed: (response: WebCompleteResponse) => void;
  error: (response: WebLoginResponse) => void;
  end: (response: WebLoginResponse) => void;
}

/**
 * TV扫码登录
 */
export class TvQrcodeLogin extends BaseRequest {
  private appkey = "4409e2ce8ffd12b8";
  private secretKey = "59b43e04ad6965f34319062b478f83dd";
  private timmer: NodeJS.Timeout | null = null;
  emitter = new TypedEmitter<TvEmitterEvents>();
  on: TypedEmitter<TvEmitterEvents>["on"];
  once: TypedEmitter<TvEmitterEvents>["once"];
  off: TypedEmitter<TvEmitterEvents>["off"];
  interval: number = 2000;

  constructor() {
    super(undefined, {
      headers: {
        "Content-Type": "application/x-www-form-urlencoded",
        cookie: null,
      },
    });
    this.on = this.emitter.on.bind(this.emitter);
    this.once = this.emitter.once.bind(this.emitter);
    this.off = this.emitter.off.bind(this.emitter);
  }

  /**
   * 获取登录二维码
   */
  async getQrcode(): Promise<{
    url: string;
    auth_code: string;
  }> {
    const params: {
      appkey: string;
      local_id: string;
      ts: number;
      sign?: string;
    } = {
      appkey: this.appkey,
      local_id: "0",
      ts: Math.floor(Date.now() / 1000),
    };

    params.sign = this.generateSign(params);

    return this.request.post(
      "http://passport.bilibili.com/x/passport-tv-login/qrcode/auth_code",
      params
    );
  }
  /**
   * 轮询二维码状态
   * @param auth_code
   */
  async poll(auth_code: string) {
    const params: {
      appkey: string;
      auth_code: string;
      local_id: string;
      ts: number;
      sign?: string;
    } = {
      appkey: this.appkey,
      auth_code: auth_code,
      local_id: "0",
      ts: Math.floor(Date.now() / 1000),
    };

    params.sign = this.generateSign(params);
    const res = await this.request.post<never, CommonResponse<TvLoginResponse>>(
      "http://passport.bilibili.com/x/passport-tv-login/qrcode/poll",
      params,
      {
        extra: {
          rawResponse: true,
        },
      }
    );
    return res.data;
  }

  async login() {
    const data = await this.getQrcode();
    const auth_code = data.auth_code;

    this.emitter.emit(Event.start);
    let count = 0;
    const timer = setInterval(async () => {
      const response = await this.poll(auth_code);
      if (response.code === 0) {
        this.emitter.emit(Event.completed, response);
        this.emitter.emit(Event.end, response);
        clearInterval(timer);
        this.removeAllListeners();
      } else if (response.code === 86038) {
        this.emitter.emit(Event.end, response);
        this.emitter.emit(Event.error, response);
        clearInterval(timer);
        this.removeAllListeners();
      } else if (response.code === 86039 || response.code === 86090) {
        this.emitter.emit(Event.scan, response);
      } else {
        this.emitter.emit(Event.end, response);
        this.emitter.emit(Event.error, response);
        clearInterval(timer);
        this.removeAllListeners();
      }
      count++;
      if (count > 180) {
        this.emitter.emit(Event.end, {
          code: 86038,
          message: "二维码已失效",
          ttl: 1,
          data: null,
        });
        this.emitter.emit(Event.error, {
          code: 86038,
          message: "二维码已失效",
          ttl: 1,
          data: null,
        });
        clearInterval(timer);
        this.emitter.emit(Event.end, response);
      }
    }, this.interval);
    this.timmer = timer;

    return data.url;
  }

  async refresh(access_key: string, refresh_token: string) {
    const params: {
      appkey: string;
      access_key: string;
      refresh_token: string;
      ts: number;
      sign?: string;
    } = {
      access_key: access_key,
      appkey: this.appkey,
      refresh_token: refresh_token,
      ts: Math.floor(Date.now() / 1000),
    };

    params.sign = this.generateSign(params);

    return this.request.post<never, CommonResponse<TvLoginResponse>>(
      "https://passport.bilibili.com/api/v2/oauth2/refresh_token",
      params
    );
  }
  /**
   * 中断任务，并清除所有监听器
   */
  interrupt() {
    clearInterval(this.timmer);
    this.removeAllListeners();
  }
  // /**
  //  * 监听事件
  //  */
  // on(event: keyof TvEmitterEvents, callback: (response: any) => void) {
  //   this.emitter.on(event, callback);
  // }
  // /**
  //  * 监听事件，只触发一次
  //  */
  // once(event: keyof TvEmitterEvents, callback: (response: any) => void) {
  //   this.emitter.once(event, callback);
  // }
  // /**
  //  * 移除监听事件
  //  */
  // off(event: keyof TvEmitterEvents, callback: (response: any) => void) {
  //   this.emitter.off(event, callback);
  // }
  /**
   * 移除所有监听事件
   */
  removeAllListeners(event?: keyof TvEmitterEvents) {
    if (event) {
      this.emitter.removeAllListeners(event);
    } else {
      this.emitter.removeAllListeners();
    }
  }

  /**
   * 生成签名
   * @param params 签名参数
   */
  generateSign(params: any) {
    const queryString = Object.keys(params)
      .map(key => `${key}=${params[key]}`)
      .join("&");
    const signString = `${queryString}${this.secretKey}`;
    return md5(signString);
  }
}

/**
 * 网页扫码登录
 */
export class WebQrcodeLogin extends BaseRequest {
  private timmer: NodeJS.Timeout | null = null;
  private extraCookie: boolean;
  interval: number = 2000;
  emitter = new TypedEmitter<WebEmitterEvents>();
  on: TypedEmitter<WebEmitterEvents>["on"];
  once: TypedEmitter<WebEmitterEvents>["once"];
  off: TypedEmitter<WebEmitterEvents>["off"];

  /** @param params.extraCookie 是否通过 getBuvid 获取额外的 buvid3、buvid4 Cookie，默认 true */
  constructor(params: { extraCookie?: boolean } = {}) {
    super(undefined, {
      headers: {
        "Content-Type": "application/x-www-form-urlencoded",
        cookie: null,
      },
    });
    this.extraCookie = params.extraCookie ?? true;
    this.on = this.emitter.on.bind(this.emitter);
    this.once = this.emitter.once.bind(this.emitter);
    this.off = this.emitter.off.bind(this.emitter);
  }

  /**
   * 获取登录二维码
   */
  async getQrcode(): Promise<{
    url: string;
    qrcode_key: string;
  }> {
    return this.request.get(
      "https://passport.bilibili.com/x/passport-login/web/qrcode/generate"
    );
  }
  /**
   * 轮询二维码状态
   * 同时返回响应头中的 cookies 和 SESSDATA 过期时间 expires（Unix 秒级时间戳字符串）
   * @param qrcode_key
   */
  async poll(
    qrcode_key: string
  ): Promise<
    WebLoginResponse & { cookies: Record<string, string>; expires?: string }
  > {
    const res = await this.request.get<WebLoginResponse>(
      "https://passport.bilibili.com/x/passport-login/web/qrcode/poll",
      {
        params: {
          qrcode_key: qrcode_key,
        },
        extra: {
          rawResponse: true,
        },
      }
    );
    return { ...res.data, ...parseSetCookie(res.headers["set-cookie"]) };
  }

  async login() {
    let extraCookies: { buvid3?: string; buvid4?: string } = {};
    if (this.extraCookie) {
      const { buvid3, buvid } = await this.getBuvid();
      extraCookies = { buvid3, buvid4: buvid };
    }
    const data = await this.getQrcode();
    const qrcode_key = data.qrcode_key;

    this.emitter.emit(Event.start);
    let count = 0;
    const timer = setInterval(async () => {
      const { cookies, expires, ...res } = await this.poll(qrcode_key);
      const response = res.data;
      if (response.code === 0) {
        const data = {
          ...extraCookies,
          ...cookies,
          expires,
          refresh_token: response.refresh_token,
        } as WebCompleteResponse;
        this.emitter.emit(Event.completed, data);
        this.emitter.emit(Event.end, res);
        clearInterval(timer);
        this.removeAllListeners();
      } else if (response.code === 86038) {
        this.emitter.emit(Event.end, res);
        this.emitter.emit(Event.error, res);
        clearInterval(timer);
        this.removeAllListeners();
      } else if (response.code === 86101 || response.code === 86090) {
        this.emitter.emit(Event.scan, res);
      } else {
        this.emitter.emit(Event.end, res);
        this.emitter.emit(Event.error, res);
        clearInterval(timer);
        this.removeAllListeners();
      }
      count++;
      if (count > 180) {
        this.emitter.emit(Event.end, {
          code: 86038,
          message: "二维码已失效",
          ttl: 1,
          data: null,
        });
        this.emitter.emit(Event.error, {
          code: 86038,
          message: "二维码已失效",
          ttl: 1,
          data: null,
        });
        clearInterval(timer);
        this.emitter.emit(Event.end, res);
      }
    }, this.interval);
    this.timmer = timer;

    return data.url;
  }
  /**
   * 中断任务，并清除所有监听器
   */
  interrupt() {
    clearInterval(this.timmer);
    this.removeAllListeners();
  }
  /**
   * 移除所有监听事件
   */
  removeAllListeners(event?: keyof WebEmitterEvents) {
    if (event) {
      this.emitter.removeAllListeners(event);
    } else {
      this.emitter.removeAllListeners();
    }
  }

  /**
   * 检查 Cookie 是否需要刷新
   * @param credential 登录或上一次刷新返回的凭证
   * @returns 是否需要刷新，Cookie 已失效时抛出异常
   */
  async checkRefresh(credential: WebCredential): Promise<boolean> {
    const info = await this.getCookieInfo(credential);
    return !!info?.refresh;
  }

  private async getCookieInfo(credential: WebCredential) {
    const res = await this.request.get<
      CommonResponse<{ refresh: boolean; timestamp: number }>
    >(
      "https://passport.bilibili.com/x/passport-login/web/cookie/info",
      {
        headers: { cookie: this.buildCookie(credential) },
        extra: { rawResponse: true },
      }
    );
    if (res.data.code === -101) {
      throw new Error(`Cookie 已失效：${res.data.message}`);
    }
    if (res.data.code !== 0) {
      throw new Error(`检查 Cookie 是否需要刷新失败：${res.data.message}`);
    }
    return res.data.data;
  }

  /**
   * 刷新 Cookie，刷新后旧的 refresh_token 会失效
   * @param credential 登录或上一次刷新返回的凭证
   * @returns 刷新后的凭证，其中 refresh_token 用于下一次刷新
   */
  async refresh(credential: WebCredential): Promise<WebRefreshResponse> {
    const refreshCsrf = await this.getRefreshCsrf(credential);
    const res = await this.request.post<
      CommonResponse<{ refresh_token: string }>
    >(
      "https://passport.bilibili.com/x/passport-login/web/cookie/refresh",
      {
        csrf: credential.bili_jct,
        refresh_csrf: refreshCsrf,
        refresh_token: credential.refresh_token,
        source: "main_web",
      },
      {
        headers: { cookie: this.buildCookie(credential, crypto.randomUUID()) },
        extra: { rawResponse: true },
      }
    );
    if (res.status !== 200 || res.data?.code !== 0) {
      throw new Error(`刷新 Cookie 失败：${res.data?.message ?? res.status}`);
    }
    const { cookies, expires } = parseSetCookie(res.headers["set-cookie"]);
    if (!cookies.SESSDATA || !cookies.bili_jct) {
      throw new Error("刷新 Cookie 失败：响应中缺少 SESSDATA 或 bili_jct");
    }
    const newCredential: WebCredential = {
      SESSDATA: cookies.SESSDATA,
      bili_jct: cookies.bili_jct,
      DedeUserID: cookies.DedeUserID,
      refresh_token: res.data.data.refresh_token,
      buvid3: credential.buvid3,
      buvid4: credential.buvid4,
    };
    await this.confirmRefresh(credential, newCredential);

    const result: WebRefreshResponse = {
      ...cookies,
      expires,
      refresh_token: newCredential.refresh_token,
    };
    if (this.extraCookie) {
      const { buvid3, buvid } = await this.getBuvid();
      result.buvid3 = buvid3;
      result.buvid4 = buvid;
    }

    return result;
  }

  private buildCookie(credential: WebCredential, buvid3?: string) {
    const cookies: Record<string, string> = {
      SESSDATA: credential.SESSDATA,
      bili_jct: credential.bili_jct,
      ac_time_value: credential.refresh_token,
    };
    if (credential.DedeUserID) cookies.DedeUserID = credential.DedeUserID;
    const b3 = buvid3 ?? credential.buvid3;
    if (b3) cookies.buvid3 = b3;
    if (credential.buvid4) cookies.buvid4 = credential.buvid4;

    return Object.entries(cookies)
      .map(([key, value]) => `${key}=${value}`)
      .join("; ");
  }

  private getCorrespondPath(timestamp: number) {
    const encrypted = crypto.publicEncrypt(
      {
        key: CORRESPOND_PUBLIC_KEY,
        padding: crypto.constants.RSA_PKCS1_OAEP_PADDING,
        oaepHash: "sha256",
      },
      Buffer.from(`refresh_${timestamp}`)
    );
    return encrypted.toString("hex");
  }

  private async getRefreshCsrf(credential: WebCredential) {
    // 本机时钟偏快几秒就可能导致 correspond 返回 404。
    const info = await this.getCookieInfo(credential);
    const timestamp = info?.timestamp;
    if (!Number.isSafeInteger(timestamp) || timestamp <= 0) {
      throw new Error("刷新 Cookie 失败：服务器时间戳无效");
    }
    const res = await this.request.get<string>(
      `https://www.bilibili.com/correspond/1/${this.getCorrespondPath(timestamp)}`,
      {
        headers: { cookie: this.buildCookie(credential, crypto.randomUUID()) },
        validateStatus: status => status === 200 || status === 404,
        extra: { rawResponse: true },
      }
    );
    if (res.status === 404) {
      throw new Error("correspondPath 过期或错误");
    }
    const refreshCsrf = /<div id="1-name">(.+?)<\/div>/.exec(res.data)?.[1];
    if (!refreshCsrf) {
      throw new Error("获取刷新 Cookie 的 csrf 失败");
    }
    return refreshCsrf;
  }

  private async confirmRefresh(
    oldCredential: WebCredential,
    newCredential: WebCredential
  ) {
    await this.request.post(
      "https://passport.bilibili.com/x/passport-login/web/confirm/refresh",
      {
        refresh_csrf: "refresh_csrf",
        source: "main_web",
        csrf: newCredential.bili_jct,
        refresh_token: oldCredential.refresh_token,
      },
      {
        headers: { cookie: this.buildCookie(newCredential) },
        extra: { rawResponse: true },
      }
    );
  }
}
