import fs from "node:fs";
import path from "node:path";
import crypto from "node:crypto";
import { spawn } from "node:child_process";
import type { SpawnOptionsWithoutStdio } from "node:child_process";

/**
 * 解析 Set-Cookie 响应头，保留 Cookie 原始编码。
 * expires 为 SESSDATA 的过期时间（Unix 秒级时间戳字符串）。
 */
export function parseSetCookie(setCookie: string | string[] = []): {
  cookies: Record<string, string>;
  expires?: string;
} {
  const cookies = new Map<string, string>();
  let expires: string | undefined;
  for (const cookie of Array.isArray(setCookie) ? setCookie : [setCookie]) {
    const [pair, ...attributes] = cookie.split(";");
    const separator = pair.indexOf("=");
    if (separator <= 0) continue;
    const name = pair.slice(0, separator).trim();
    cookies.set(name, pair.slice(separator + 1).trim());

    if (name !== "SESSDATA") continue;
    let expiresAt: number | undefined;
    let maxAge: number | undefined;
    for (const attribute of attributes) {
      const separator = attribute.indexOf("=");
      if (separator < 0) continue;
      const name = attribute.slice(0, separator).trim().toLowerCase();
      const value = attribute.slice(separator + 1).trim();
      if (name === "expires") {
        const timestamp = Date.parse(value);
        if (Number.isFinite(timestamp)) {
          expiresAt = Math.floor(timestamp / 1000);
        }
      } else if (name === "max-age" && /^-?\d+$/.test(value)) {
        const seconds = Number(value);
        if (Number.isSafeInteger(seconds)) maxAge = seconds;
      }
    }
    // Max-Age 与 Expires 同时存在时，优先使用 Max-Age。
    if (maxAge !== undefined) {
      expiresAt = Math.floor(Date.now() / 1000) + Math.max(0, maxAge);
    }
    expires = expiresAt === undefined ? undefined : String(expiresAt);
  }
  return { cookies: Object.fromEntries(cookies), expires };
}

export async function getFileSize(filePath: string) {
  try {
    const stats = await fs.promises.stat(filePath);
    const fileSizeInBytes = stats.size;
    return fileSizeInBytes;
  } catch (err) {
    console.error("Error reading file:", err);
  }
}

export let isString = (value: unknown) => typeof value === "string";

export function createReadStream(
  filePath: string,
  start: number,
  numBytes: number,
  totalBytes: number
): [fs.ReadStream, number] {
  const endByte = Math.min(start + numBytes - 1, totalBytes - 1);

  const readStream = fs.createReadStream(filePath, { start, end: endByte });
  return [readStream, endByte - start + 1];
}

export function readBytesFromFile(
  filePath: string,
  start: number,
  numBytes: number,
  totalBytes: number
): Promise<Buffer> {
  return new Promise((resolve, reject) => {
    const endByte = Math.min(start + numBytes - 1, totalBytes - 1);

    const readStream = fs.createReadStream(filePath, { start, end: endByte });
    let data: Buffer[] = [];

    readStream.on("data", chunk => {
      data.push(chunk as Buffer);
    });

    readStream.on("end", () => {
      // @ts-ignore
      resolve(Buffer.concat(data));
    });

    readStream.on("error", err => {
      reject(`Error reading file: ${err.message}`);
    });
  });
}

export async function streamToBuffer(stream: fs.ReadStream) {
  const chunks = [];
  for await (const chunk of stream) {
    chunks.push(chunk);
  }
  return Buffer.concat(chunks);
}

export async function readFileAsBase64(filePath: string) {
  return fs.promises
    .readFile(filePath)
    .then(data => {
      // 获取文件扩展名
      const extname = path.extname(filePath).toLowerCase();

      // 根据文件类型添加Base64编码的数据头部
      let base64Data = "";
      if (extname === ".jpg" || extname === ".jpeg") {
        base64Data = "data:image/jpeg;base64," + data.toString("base64");
      } else if (extname === ".png") {
        base64Data = "data:image/png;base64," + data.toString("base64");
      } else if (extname === ".gif") {
        base64Data = "data:image/gif;base64," + data.toString("base64");
      } else {
        base64Data =
          "data:application/octet-stream;base64," + data.toString("base64");
      }

      return base64Data;
    })
    .catch(err => {
      throw err;
    });
}

export function md5(data: any) {
  const md5Hash = crypto.createHash("md5");
  md5Hash.update(data);
  return md5Hash.digest("hex");
}
export const btoa = function (str: string) {
  var s = Buffer.from(str).toString("base64");
  return s;
};

export const uuid = function () {
  var s = [];
  var hexDigits = "0123456789abcdef";
  for (var i = 0; i < 36; i++) {
    s[i] = hexDigits.substr(Math.floor(Math.random() * 0x10), 1);
  }
  s[14] = "4"; // bits 12-15 of the time_hi_and_version field to 0010
  // @ts-ignore
  s[19] = hexDigits.substr((s[19] & 0x3) | 0x8, 1); // bits 6-7 of the clock_seq_hi_and_reserved to 01

  // @ts-ignore
  s[8] = s[13] = s[18] = s[23] = "-";

  var uuid = s.join("");
  return uuid;
};

/**
 * 生成dm_cover_img_str
 * @param str 比如：ANGLE (Google, Vulkan 1.3.0 (SwiftShader Device (Subzero) (0x0000C0XX)), SwiftShader driver)Google Inc. (Google)
 */
export function fakeDmCoverImgStr(str: string) {
  var e = new TextEncoder().encode(str).buffer,
    n = new Uint8Array(e),
    r = btoa(String.fromCharCode.apply(null, n));
  return r.substring(0, r.length - 2);
}

export function fakeBuvid3() {
  // 57ADE427-90A8-6E7D-F341-02E62CA23E1B39631infoc
  function randomStr() {
    const str = "0123456789abcdef";
    return str[Math.floor(Math.random() * str.length)].toUpperCase();
  }
  let str = `${Array.from({ length: 8 }, () => randomStr()).join(
    ""
  )}-${Array.from({ length: 4 }, () => randomStr()).join("")}-${Array.from(
    { length: 4 },
    () => randomStr()
  ).join("")}-${Array.from({ length: 4 }, () => randomStr()).join(
    ""
  )}-${Array.from({ length: 17 }, () => randomStr()).join("")}`;
  return str + "infoc";
}

export function sum(arr: number[]) {
  return arr.reduce((prev, curr) => prev + curr, 0);
}

export async function spawnChild(
  command: string,
  args?: readonly string[],
  options?: SpawnOptionsWithoutStdio
) {
  const child = spawn(command, args, options);

  let data = "";
  for await (const chunk of child.stdout) {
    data += chunk;
  }
  let error = "";
  for await (const chunk of child.stderr) {
    error += chunk;
  }
  const exitCode = await new Promise((resolve, reject) => {
    child.on("close", resolve);
  });

  if (exitCode) {
    throw new Error(`subprocess error exit ${exitCode}, ${error}`);
  }
  return data;
}

/**
 * 重试函数
 * @param fn 要重试的函数
 * @param times 重试次数
 * @param delay 重试间隔时间
 */
export function retry<T>(
  fn: () => Promise<T>,
  times: number = 3,
  delay: number = 1000
): Promise<T> {
  return new Promise((resolve, reject) => {
    function attempt(currentTimes: number) {
      fn()
        .then(resolve)
        .catch(err => {
          setTimeout(() => {
            if (currentTimes === 1) {
              reject(err);
            } else {
              attempt(currentTimes - 1);
            }
          }, delay);
        });
    }
    attempt(times);
  });
}

interface SubtitleJsonItem {
  from: number;
  to: number;
  location?: number;
  content: string;
}

interface SubtitleJsonData {
  font_size?: number;
  font_color?: string;
  background_alpha?: number;
  background_color?: string;
  stroke?: string;
  body: SubtitleJsonItem[];
}

function padNumber(value: number, length: number = 2) {
  return String(value).padStart(length, "0");
}

function formatSrtTimestamp(seconds: number) {
  const totalMs = Math.max(0, Math.round(seconds * 1000));
  const hours = Math.floor(totalMs / 3600000);
  const minutes = Math.floor((totalMs % 3600000) / 60000);
  const secs = Math.floor((totalMs % 60000) / 1000);
  const ms = totalMs % 1000;
  return `${padNumber(hours)}:${padNumber(minutes)}:${padNumber(secs)},${padNumber(ms, 3)}`;
}

export function subtitleJsonToSrt(
  data: SubtitleJsonData | { body: SubtitleJsonItem[] },
  options: { offset?: number } = {}
): string {
  const body = data.body || [];
  if (!Array.isArray(body)) {
    throw new Error("subtitleJsonToSrt: body must be an array");
  }

  const offset = options.offset ?? 0;

  const rows = [...body]
    .sort((a, b) => a.from - b.from)
    .map((item, index) => {
      const start = formatSrtTimestamp(item.from + offset);
      const end = formatSrtTimestamp(item.to + offset);
      const content = item.content?.trim() || "";
      return `${index + 1}\n${start} --> ${end}\n${content}`;
    });

  return rows.join("\n\n") + (rows.length ? "\n" : "");
}
