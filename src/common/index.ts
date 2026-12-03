import { createHmac } from "node:crypto";
import { BaseRequest } from "../base/index.js";
import Auth from "../base/Auth.js";

import type { GetBiliTicketReturnType } from "../types/common.js";

export default class Common extends BaseRequest {
  noAuthUseCookie: boolean;
  constructor(auth: Auth = new Auth(), noAuthUseCookie: boolean = false) {
    super(auth);
    this.noAuthUseCookie = noAuthUseCookie;
  }

  /**
   * 获取 bili_ticket，无需登录
   * @param useCookie 是否使用 Cookie，启用时从 bili_jct 读取 csrf
   * @link https://github.com/pskdje/bilibili-API-collect/blob/main/docs/misc/sign/bili_ticket.md
   */
  getBiliTicket(
    useCookie: boolean = this.noAuthUseCookie
  ): Promise<GetBiliTicketReturnType> {
    const timestamp = Math.floor(Date.now() / 1000);
    const hexsign = createHmac("sha256", "XgwSnGZ1p")
      .update(`ts${timestamp}`)
      .digest("hex");

    return this.request.post<unknown, GetBiliTicketReturnType>(
      "https://api.bilibili.com/bapis/bilibili.api.ticket.v1.Ticket/GenWebTicket",
      undefined,
      {
        params: {
          key_id: "ec02",
          hexsign,
          "context[ts]": timestamp,
          csrf: useCookie ? (this.auth.cookieObj?.bili_jct ?? "") : "",
        },
        extra: {
          useCookie,
        },
      }
    );
  }

  /**
   * 获取分区
   */
  async getAreas(params?: {
    appKey?: string;
    versionId?: string;
    nscode?: number;
  }) {
    const defaultParams: {
      appKey: string;
      versionId: string;
      nscode: number;
    } = {
      appKey: "333.1339",
      versionId: undefined,
      nscode: 2,
      ...params,
    };
    // https://api.bilibili.com/x/kv-frontend/namespace/data?appKey=333.1339&versionId=undefined&nscode=2

    const res: any = await this.request.get(
      `https://api.bilibili.com/x/kv-frontend/namespace/data`,
      {
        params: defaultParams,
      }
    );
    const areaData: any[] = [];
    Object.entries(res.data).forEach(([key, value]: [string, string]) => {
      if (JSON.parse(value).tid !== undefined) areaData.push(JSON.parse(value));
    });
    return {
      versionId: res.versionId,
      appVersionId: res.appVersionId,
      areaData,
    };
  }
}
