import fs from "node:fs";
import type { Readable } from "node:stream";
import { pipeline } from "node:stream/promises";

import axios from "axios";
import type { AxiosRequestConfig, AxiosResponse } from "axios";

function asError(error: unknown): Error {
  return error instanceof Error ? error : new Error(String(error));
}

class RangeDownloader {
  url: string;
  private onerror: ((error: Error) => void) | null;
  private onload: ((downloader: RangeDownloader) => void) | null;
  private onprogress:
    | ((progress: { loaded: number; total: number; progress: number }) => void)
    | null;
  private oncompleted: ((downloader: RangeDownloader) => void) | null;
  totalSize: number;
  downloadedSize: number;
  private abortController: AbortController | null;
  filePath: string;
  private axiosRequestConfig?: {
    headers?: Record<string, string>;
    proxy?: AxiosRequestConfig["proxy"];
  };
  status:
    | "pending"
    | "running"
    | "paused"
    | "canceled"
    | "error"
    | "completed" = "pending";
  private maxRetries: number;
  private timeout: number;
  // 同一文件的下一次下载必须等上一次的写入流关闭。
  private task: Promise<void> = Promise.resolve();
  private initialized = false;

  constructor(param: {
    url: string;
    filePath: string;
    axiosRequestConfig?: {
      headers?: Record<string, string>;
      proxy?: AxiosRequestConfig["proxy"];
    };
    onerror?: (error: Error) => void;
    onload?: (downloader: RangeDownloader) => void;
    onprogress?: (progress: {
      loaded: number;
      total: number;
      progress: number;
    }) => void;
    oncompleted?: (downloader: RangeDownloader) => void;
    maxRetries?: number;
    timeout?: number;
  }) {
    this.url = param.url;
    this.filePath = param.filePath;
    this.axiosRequestConfig = param.axiosRequestConfig;
    if (!this.url) {
      throw new Error("Invalid url.");
    }
    this.onerror = param.onerror || null;
    this.onload = param.onload || null;
    this.onprogress = param.onprogress || null;
    this.oncompleted = param.oncompleted || null;
    this.totalSize = 0;
    this.downloadedSize = 0;
    this.abortController = null;
    this.maxRetries = param.maxRetries ?? 3;
    this.timeout = param.timeout || 10000;
  }

  start(): Promise<void> {
    if (this.status !== "pending" && this.status !== "paused") {
      return Promise.resolve();
    }

    this.status = "running";
    const controller = new AbortController();
    this.abortController = controller;

    // start 在收到响应并开始写入时返回，task 则跟踪整个下载过程。
    return new Promise<void>((resolve, reject) => {
      this.task = this.task
        .then(() => this.run(controller, resolve))
        .then(resolve, reject);
    });
  }

  private async getOffset(): Promise<number> {
    if (!this.initialized) {
      await fs.promises.rm(this.filePath, { force: true });
      this.initialized = true;
      return 0;
    }

    // 进度回调和文件写入不同步，续传位置以文件大小为准。
    return fs.promises.stat(this.filePath).then(
      stat => stat.size,
      error => {
        if (error.code !== "ENOENT") throw error;
        return 0;
      }
    );
  }

  private async run(controller: AbortController, ready: () => void) {
    for (let retry = 0; this.abortController === controller; retry++) {
      try {
        const offset = await this.getOffset();
        if (this.abortController !== controller) return;
        this.downloadedSize = offset;
        if (!this.totalSize || offset !== this.totalSize || retry > 0) {
          await this.transfer(controller, ready);
        }
      } catch (error) {
        if (this.abortController !== controller) return;
        if (retry < this.maxRetries) {
          controller = new AbortController();
          this.abortController = controller;
          continue;
        }

        this.abortController = null;
        this.status = "error";
        if (!this.onerror) throw error;
        this.onerror(asError(error));
        return;
      }

      if (this.abortController !== controller) return;
      this.abortController = null;
      this.status = "completed";
      this.oncompleted?.(this);
      return;
    }
  }

  private async transfer(controller: AbortController, ready: () => void) {
    const { signal } = controller;
    const timer = setTimeout(() => {
      controller.abort(new Error("Download timed out."));
    }, this.timeout);

    let source: Readable | undefined;
    try {
      const response = await axios.get<Readable>(this.url, {
        headers: {
          ...this.axiosRequestConfig?.headers,
          "Accept-Encoding": "identity",
          Range: `bytes=${this.downloadedSize}-`,
        },
        proxy: this.axiosRequestConfig?.proxy,
        responseType: "stream",
        signal,
      });
      source = response.data;
      signal.throwIfAborted();
      timer.refresh();

      const expected = this.checkResponse(response);
      await this.writeResponse(source, signal, timer, ready);

      signal.throwIfAborted();
      const { size } = await fs.promises.stat(this.filePath);
      signal.throwIfAborted();
      this.downloadedSize = size;
      if (
        expected !== undefined &&
        (size !== expected || size !== this.totalSize)
      ) {
        throw new Error(`Incomplete download: ${size}/${this.totalSize}`);
      }
      if (this.downloadedSize !== this.totalSize) {
        this.totalSize = this.downloadedSize;
        this.reportProgress();
      }
    } catch (error) {
      if (axios.isAxiosError(error)) error.response?.data?.destroy?.();
      throw signal.aborted ? signal.reason : error;
    } finally {
      clearTimeout(timer);
      source?.destroy();
    }
  }

  private async writeResponse(
    source: Readable,
    signal: AbortSignal,
    timer: NodeJS.Timeout,
    ready: () => void
  ) {
    const output = fs.createWriteStream(this.filePath, {
      flags: this.downloadedSize ? "a" : "w",
    });
    const closed = new Promise<void>(resolve => output.once("close", resolve));
    let lastProgress = 0;
    const writing = pipeline(source, output, { signal });
    source.on("data", (chunk: Buffer) => {
      if (signal.aborted) return;
      timer.refresh();
      this.downloadedSize += chunk.length;
      const now = Date.now();
      if (now - lastProgress >= 300 || this.downloadedSize === this.totalSize) {
        lastProgress = now;
        try {
          this.reportProgress();
        } catch (error) {
          source.destroy(asError(error));
        }
      }
    });

    ready();
    try {
      this.onload?.(this);
    } catch (error) {
      source.destroy(asError(error));
    }
    try {
      await writing;
    } finally {
      // pipeline 失败时可能先 reject，文件描述符要等 close 后才释放。
      await closed;
    }
  }

  private checkResponse({
    status,
    headers,
  }: AxiosResponse): number | undefined {
    const length = headers["content-length"];
    if (status === 200) {
      // 服务器忽略了 Range，完整响应必须覆盖原文件。
      this.downloadedSize = 0;
      this.totalSize = Number(length ?? 0);
      return length == null ? undefined : this.totalSize;
    }

    const range = /^bytes (\d+)-(\d+)\/(\d+)$/i.exec(headers["content-range"]);
    if (status !== 206 || !range) throw new Error("Invalid Content-Range");
    const [, start, end, total] = range.map(Number);
    if (
      !Number.isSafeInteger(total) ||
      start !== this.downloadedSize ||
      end < start ||
      end >= total ||
      (length != null && Number(length) !== end - start + 1) ||
      (this.totalSize && this.totalSize !== total)
    ) {
      throw new Error(`Unexpected Content-Range: ${range[0]}`);
    }
    this.totalSize = total;
    return end + 1;
  }

  private reportProgress() {
    this.onprogress?.({
      loaded: this.downloadedSize,
      total: this.totalSize,
      progress: this.totalSize ? this.downloadedSize / this.totalSize : 0,
    });
  }

  private abort() {
    const controller = this.abortController;
    this.abortController = null;
    controller?.abort();
  }

  pause(): void {
    if (this.status !== "running") return;
    this.status = "paused";
    this.abort();
  }

  cancel(): void {
    if (["running", "pending", "paused"].includes(this.status)) {
      this.status = "canceled";
      this.abort();
      this.downloadedSize = 0;
      this.totalSize = 0;
    }
  }

  // 调用方清理临时文件前，先等待正在进行的写入结束。
  async cleanup(): Promise<void> {
    this.cancel();
    await this.task;
    if (!this.initialized) return;
    this.initialized = false;
    await fs.promises.rm(this.filePath, { force: true });
  }
}

export default RangeDownloader;
