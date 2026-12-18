import { once } from "node:events";
import fs from "node:fs";
import http from "node:http";
import https from "node:https";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import Auth from "../src/base/Auth.js";
import Platform from "../src/platform/index.js";
import { WebVideoUploader } from "../src/platform/upload.js";

describe("WebVideoUploader chunk requests", () => {
  let server: http.Server;
  let filePath: string;
  let uploader: WebVideoUploader;
  let requests: http.ClientRequest[];
  let bodies: string[];
  const onError = vi.fn();
  const onCompleted = vi.fn();

  beforeEach(async () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), "video-upload-"));
    filePath = path.join(dir, "video.mp4");
    fs.writeFileSync(filePath, "test chunk");
    requests = [];
    bodies = [];
    server = http.createServer(req => {
      let body = "";
      req.on("data", chunk => (body += chunk));
      req.on("end", () => bodies.push(body));
    });
    server.listen(0, "127.0.0.1");
    await once(server, "listening");
    const address = server.address();
    if (!address || typeof address === "string") throw new Error("No port");

    // 保留真实的请求和响应流，只把 HTTPS 替换为本地 HTTP 并缩短超时。
    function request(
      options: https.RequestOptions,
      callback?: (res: http.IncomingMessage) => void
    ) {
      const timeout = Math.min(options.timeout ?? 0, 200);
      const req = http.request({ ...options, agent: false, timeout }, callback);
      requests.push(req);
      return req;
    }
    vi.spyOn(https, "request").mockImplementation(
      request as typeof https.request
    );

    const auth = new Auth();
    auth.setAuth({ SESSDATA: "test", bili_jct: "test" }, 1);
    uploader = new WebVideoUploader({ path: filePath }, auth, {
      retryTimes: 1,
      retryDelay: 0,
    });
    uploader.on("error", onError);
    uploader.on("completed", onCompleted);
    vi.spyOn(uploader, "preupload").mockResolvedValue({
      url: `https://127.0.0.1:${address.port}/video.mp4`,
      auth: "test",
      biz_id: 1,
      chunk_size: 1024 * 1024,
    });
    vi.spyOn(uploader, "getUploadInfo").mockResolvedValue({
      OK: 1,
      bucket: "test",
      key: "/video.mp4",
      upload_id: "test",
    });
    vi.spyOn(uploader.request, "post").mockResolvedValue({ data: { OK: 1 } });
  });

  afterEach(async () => {
    uploader.cancel();
    server.close();
    server.closeAllConnections();
    await once(server, "close");
    fs.unlinkSync(filePath);
    fs.rmdirSync(path.dirname(filePath));
    vi.restoreAllMocks();
    vi.clearAllMocks();
  });

  function interrupt(res: http.ServerResponse, kind: string) {
    if (kind === "timeout") return;
    res.writeHead(200, { "Content-Length": 6, Connection: "close" });
    res.write("abc");
    if (kind === "disconnect") res.end();
  }

  it.each(["timeout", "stalled response", "disconnect"])(
    "retries the whole chunk after a %s",
    async kind => {
      server.on("request", (_, res) => {
        if (requests.length === 1) return interrupt(res, kind);
        res.end("OK");
      });

      await expect(uploader.upload()).resolves.toMatchObject({ cid: 1 });

      expect(bodies).toEqual(["test chunk", "test chunk"]);
      expect(requests[0].destroyed).toBe(true);
      expect(onError).not.toHaveBeenCalled();
      expect(onCompleted).toHaveBeenCalledTimes(1);
      expect(uploader.request.post).toHaveBeenCalledTimes(1);
    }
  );

  it.each(["timeout", "disconnect"])(
    "fails once without merging after repeated %s",
    async kind => {
      server.on("request", (_, res) => interrupt(res, kind));

      await expect(uploader.upload()).rejects.toThrow(
        kind === "timeout" ? /timed out/i : /response/i
      );

      expect(requests).toHaveLength(2);
      expect(requests.every(req => req.destroyed)).toBe(true);
      expect(onError).toHaveBeenCalledTimes(1);
      expect(onCompleted).not.toHaveBeenCalled();
      expect(uploader.request.post).not.toHaveBeenCalled();
      expect(uploader.chunkTasks).toEqual({});
    }
  );

  it("closes the source file on timeout during a throttled upload", async () => {
    fs.truncateSync(filePath, 256 * 1024);
    uploader.size = fs.statSync(filePath).size;
    uploader.options.limitRate = 16;
    uploader.options.retryTimes = 0;
    const reads = vi.spyOn(fs, "createReadStream");
    server.on("request", () => requests[0].emit("timeout"));

    await expect(uploader.upload()).rejects.toThrow(/timed out/i);
    await vi.waitFor(() =>
      expect(reads.mock.results[0].value.closed).toBe(true)
    );
    expect(requests).toHaveLength(1);
    expect(requests[0].destroyed).toBe(true);
  });

  it("does not retry a cancelled request", async () => {
    server.on("request", () => uploader.cancel());
    await expect(uploader.upload()).resolves.toBeUndefined();
    expect(requests).toHaveLength(1);
    expect(requests[0].destroyed).toBe(true);
    expect(onError).not.toHaveBeenCalled();
    expect(uploader.request.post).not.toHaveBeenCalled();
  });

  it("does not retry upload initialization when retryTimes is zero", async () => {
    uploader.options.retryTimes = 0;
    vi.mocked(uploader.getUploadInfo).mockRestore();
    const error = new Error("initialization failed");
    vi.mocked(uploader.request.post).mockRejectedValue(error);

    await expect(uploader.upload()).rejects.toBe(error);
    expect(requests).toHaveLength(0);
    expect(uploader.request.post).toHaveBeenCalledTimes(1);
    expect(onError).toHaveBeenCalledTimes(1);
    expect(onCompleted).not.toHaveBeenCalled();
  });
});

describe("Platform uploads with retries disabled", () => {
  const files = [fileURLToPath(import.meta.url)];
  const options = { title: "test", tid: 1, tag: "test" };
  const retryOptions = { times: 0 };
  let platform: Platform;

  beforeEach(() => {
    const auth = new Auth();
    auth.setAuth({ SESSDATA: "test", bili_jct: "test" }, 1);
    platform = new Platform(auth);
  });

  afterEach(() => {
    vi.restoreAllMocks();
  });

  it("reports an immediate line selection failure exactly once", async () => {
    const error = new Error("line failed");
    const selectLine = vi
      .spyOn(WebVideoUploader.prototype, "getUploadLineApi")
      .mockRejectedValue(error);
    const task = await platform.addMedia(files, options, undefined, retryOptions);
    const onError = vi.fn();
    task.emitter.on("error", onError);

    await vi.waitFor(() => expect(onError).toHaveBeenCalledWith(error));
    expect(onError).toHaveBeenCalledTimes(1);
    expect(selectLine).toHaveBeenCalledTimes(1);
  });

  it.each(["add", "edit"])("reports a failed %s submission once", async mode => {
    vi.spyOn(WebVideoUploader.prototype, "upload").mockResolvedValue({
      cid: 1,
      filename: "test",
      title: "test",
    });
    const submit = vi
      .spyOn(platform, mode === "add" ? "addMediaWebApiV3" : "editMediaWebApi")
      .mockRejectedValue(new Error("submit failed"));
    const task =
      mode === "add"
        ? await platform.addMedia(files, options, undefined, retryOptions)
        : await platform.editMedia(
            1,
            files,
            options,
            "append",
            undefined,
            retryOptions
          );
    const onError = vi.fn();
    task.emitter.on("error", onError);

    await vi.waitFor(() =>
      expect(onError).toHaveBeenCalledWith("Error: submit failed")
    );
    expect(onError).toHaveBeenCalledTimes(1);
    expect(submit).toHaveBeenCalledTimes(1);
  });

  it("rejects a metadata-only edit with the original failure", async () => {
    const error = new Error("edit failed");
    const submit = vi
      .spyOn(platform, "editMediaWebApi")
      .mockRejectedValue(error);

    await expect(
      platform.editMedia(1, [], options, "append", undefined, retryOptions)
    ).rejects.toBe(error);
    expect(submit).toHaveBeenCalledTimes(1);
  });
});
