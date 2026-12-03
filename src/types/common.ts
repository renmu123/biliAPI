export interface GetBiliTicketReturnType {
  /** 可用于请求 Cookie 的 bili_ticket */
  ticket: string;
  /** 创建时间，UNIX 秒级时间戳 */
  created_at: number;
  /** 有效时长，单位为秒 */
  ttl: number;
  context: Record<string, unknown>;
  /** WBI 签名相关图片地址 */
  nav: {
    img: string;
    sub: string;
  };
}
