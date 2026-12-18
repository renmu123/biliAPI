import { afterEach, describe, expect, it, vi } from "vitest";
import { retry } from "../src/utils/index.js";

describe("retry", () => {
  afterEach(() => {
    vi.useRealTimers();
  });

  it.each([0, 1, -1, 1.5, NaN, Infinity])(
    "returns the first failure without scheduling a retry for times=%s",
    async times => {
      vi.useFakeTimers();
      const error = new Error("request failed");
      const request = vi.fn().mockRejectedValue(error);
      const result = retry(request, times, 5000).catch(err => err);

      await vi.advanceTimersByTimeAsync(0);
      expect(vi.getTimerCount()).toBe(0);
      expect(await result).toBe(error);
      expect(request).toHaveBeenCalledTimes(1);
    }
  );

  it("still runs the initial request when retries are disabled", async () => {
    const request = vi.fn().mockResolvedValue("OK");
    await expect(retry(request, 0)).resolves.toBe("OK");
    expect(request).toHaveBeenCalledTimes(1);
  });

  it("waits only between attempts and stops on success", async () => {
    vi.useFakeTimers();
    const request = vi
      .fn()
      .mockRejectedValueOnce(new Error())
      .mockResolvedValue("OK");
    const result = retry(request, 3, 100);

    await vi.advanceTimersByTimeAsync(99);
    expect(request).toHaveBeenCalledTimes(1);
    await vi.advanceTimersByTimeAsync(1);
    await expect(result).resolves.toBe("OK");
    expect(request).toHaveBeenCalledTimes(2);
    expect(vi.getTimerCount()).toBe(0);
  });

  it("preserves the default three attempts and the last error", async () => {
    vi.useFakeTimers();
    const error = new Error("last failure");
    const request = vi
      .fn()
      .mockRejectedValueOnce(new Error())
      .mockRejectedValue(error);
    const result = retry(request).catch(err => err);

    await vi.advanceTimersByTimeAsync(2000);
    expect(request).toHaveBeenCalledTimes(3);
    expect(vi.getTimerCount()).toBe(0);
    expect(await result).toBe(error);
  });
});
