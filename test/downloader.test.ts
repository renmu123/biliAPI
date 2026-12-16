import fs from "node:fs";
import http from "node:http";
import { once } from "node:events";
import os from "node:os";
import path from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import RangeDownloader from "../src/utils/downloader.js";

describe("RangeDownloader", () => {
  let server: http.Server;
  let dir: string;
  let filePath: string;
  let url: string;
  let downloader: RangeDownloader;
  let ranges: string[];
  const oncompleted = vi.fn();
  const onerror = vi.fn();

  beforeEach(async () => {
    dir = fs.mkdtempSync(path.join(os.tmpdir(), "range-downloader-"));
    filePath = path.join(dir, "video.part");
    ranges = [];
    server = http.createServer(req => ranges.push(req.headers.range ?? ""));
    server.listen(0, "127.0.0.1");
    await once(server, "listening");
    const address = server.address();
    if (!address || typeof address === "string") throw new Error("No port");
    url = `http://127.0.0.1:${address.port}`;
    downloader = new RangeDownloader({
      url,
      filePath,
      axiosRequestConfig: { proxy: false },
      maxRetries: 1,
      oncompleted,
      onerror,
    });
  });

  afterEach(async () => {
    await downloader.cleanup();
    server.close();
    server.closeAllConnections();
    await once(server, "close");
    fs.rmSync(filePath, { force: true });
    fs.rmdirSync(dir);
    vi.restoreAllMocks();
    vi.clearAllMocks();
  });

  function sendPrefix(res: http.ServerResponse) {
    res.writeHead(206, {
      "Content-Range": "bytes 0-5/6",
      "Content-Length": 6,
    });
    res.write("abc");
  }

  async function waitForPrefix() {
    await downloader.start();
    await vi.waitFor(() =>
      expect(fs.readFileSync(filePath, "utf8")).toBe("abc")
    );
  }

  async function expectCompleted() {
    await vi.waitFor(() => expect(oncompleted).toHaveBeenCalledTimes(1));
    expect(onerror).not.toHaveBeenCalled();
    expect(downloader.status).toBe("completed");
    expect(downloader.downloadedSize).toBe(6);
    expect(downloader.totalSize).toBe(6);
    expect(fs.readFileSync(filePath, "utf8")).toBe("abcdef");
  }

  it("closes the previous writer before immediately resuming from disk", async () => {
    const writers = vi.spyOn(fs, "createWriteStream");
    server.on("request", (_, res) => {
      if (ranges.length === 1) return sendPrefix(res);
      res.writeHead(206, { "Content-Range": "bytes 3-5/6" });
      res.end("def");
    });
    await waitForPrefix();
    const first = writers.mock.results[0].value;
    downloader.downloadedSize = 1; // Simulate a lagging progress event.
    downloader.pause();
    await downloader.start();
    expect(first.closed).toBe(true);
    await expectCompleted();
    expect(ranges).toEqual(["bytes=0-", "bytes=3-"]);
    expect(writers.mock.results[1].value.closed).toBe(true);
  });

  it("overwrites the prefix if the server ignores Range", async () => {
    server.on("request", (_, res) => {
      if (ranges.length === 1) return sendPrefix(res);
      res.end("abcdef");
    });
    await waitForPrefix();
    downloader.pause();
    await downloader.start();
    await expectCompleted();
    expect(ranges).toEqual(["bytes=0-", "bytes=3-"]);
  });

  it.each(["disconnect", "timeout"])(
    "resumes after a mid-stream %s",
    async kind => {
      downloader = new RangeDownloader({
        url,
        filePath,
        timeout: 300,
        maxRetries: 1,
        oncompleted,
        onerror,
        axiosRequestConfig: { proxy: false },
      });
      let first!: http.ServerResponse;
      server.on("request", (_, res) => {
        if (ranges.length === 1) {
          first = res;
          return sendPrefix(res);
        }
        res.writeHead(206, { "Content-Range": "bytes 3-5/6" });
        res.end("def");
      });
      await waitForPrefix();
      if (kind === "disconnect") first.destroy();
      await expectCompleted();
      expect(ranges).toEqual(["bytes=0-", "bytes=3-"]);
    }
  );

  it("rejects an incorrect range and never reports a partial file as complete", async () => {
    server.on("request", (_, res) => {
      const range = ranges.length === 1 ? "bytes 0-2/6" : "bytes 1-3/6";
      res.writeHead(206, { "Content-Range": range, "Content-Length": 3 });
      res.end("abc");
    });
    await downloader.start();
    await vi.waitFor(() => expect(onerror).toHaveBeenCalledTimes(1));
    expect(oncompleted).not.toHaveBeenCalled();
    expect(downloader.status).toBe("error");
    expect(ranges).toEqual(["bytes=0-", "bytes=3-"]);
    expect(fs.readFileSync(filePath, "utf8")).toBe("abc");
  });

  it.each([
    { maxRetries: 0, attempts: 1 },
    { maxRetries: 1, attempts: 2 },
    { maxRetries: undefined, attempts: 4 },
  ])(
    "makes $attempts request(s) on HTTP 503 with maxRetries=$maxRetries",
    async ({ maxRetries, attempts }) => {
      server.on("request", (_, res) => res.writeHead(503).end());
      downloader = new RangeDownloader({
        url,
        filePath,
        axiosRequestConfig: { proxy: false },
        maxRetries,
        onerror,
        oncompleted,
      });

      await downloader.start();

      expect(ranges).toHaveLength(attempts);
      expect(downloader.status).toBe("error");
      expect(onerror).toHaveBeenCalledTimes(1);
      expect(oncompleted).not.toHaveBeenCalled();
    }
  );

  it("aborts a stalled request and reports one error after retries", async () => {
    downloader = new RangeDownloader({
      url,
      filePath,
      timeout: 150,
      maxRetries: 1,
      onerror,
      axiosRequestConfig: { proxy: false },
    });
    await downloader.start();
    expect(ranges).toEqual(["bytes=0-", "bytes=0-"]);
    expect(downloader.status).toBe("error");
    expect(onerror).toHaveBeenCalledTimes(1);
    expect(onerror).toHaveBeenCalledWith(new Error("Download timed out."));
  });

  it("does not restart a paused download when its previous timeout expires", async () => {
    server.on("request", (_, res) => sendPrefix(res));
    downloader = new RangeDownloader({
      url,
      filePath,
      timeout: 150,
      onerror,
      axiosRequestConfig: { proxy: false },
    });
    await downloader.start();
    downloader.pause();
    await new Promise(resolve => setTimeout(resolve, 250));
    expect(ranges).toEqual(["bytes=0-"]);
    expect(downloader.status).toBe("paused");
    expect(onerror).not.toHaveBeenCalled();
  });

  it("closes the file handle and stops progress on cancel", async () => {
    const writers = vi.spyOn(fs, "createWriteStream");
    server.on("request", (_, res) => sendPrefix(res));
    await waitForPrefix();
    downloader.cancel();
    await vi.waitFor(() =>
      expect(writers.mock.results[0].value.closed).toBe(true)
    );
    expect(fs.readFileSync(filePath, "utf8")).toBe("abc");
    expect(downloader.downloadedSize).toBe(0);
    expect(downloader.status).toBe("canceled");
    expect(oncompleted).not.toHaveBeenCalled();
    expect(onerror).not.toHaveBeenCalled();
  });

  it("handles write errors without throwing from the stream listener", async () => {
    server.on("request", (_, res) => res.end("abcdef"));
    downloader = new RangeDownloader({
      url,
      filePath: path.join(dir, "missing", "video.part"),
      axiosRequestConfig: { proxy: false },
      maxRetries: 0,
      onerror,
      oncompleted,
    });
    await downloader.start();
    await vi.waitFor(() => expect(onerror).toHaveBeenCalledTimes(1));
    expect(onerror.mock.calls[0][0].code).toBe("ENOENT");
    expect(ranges).toHaveLength(1);
    expect(downloader.status).toBe("error");
    expect(oncompleted).not.toHaveBeenCalled();
  });

  it("ignores duplicate starts and respects immediate cancellation", async () => {
    server.on("request", (_, res) => res.end("abcdef"));
    await Promise.all([downloader.start(), downloader.start()]);
    await expectCompleted();
    expect(ranges).toHaveLength(1);

    const other = new RangeDownloader({
      url,
      filePath,
      axiosRequestConfig: { proxy: false },
    });
    const starting = other.start();
    await other.cleanup();
    await starting;
    expect(other.status).toBe("canceled");
    expect(ranges).toHaveLength(1);
    expect(fs.readFileSync(filePath, "utf8")).toBe("abcdef");
  });
});
