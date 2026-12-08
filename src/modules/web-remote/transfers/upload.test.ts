import { describe, expect, it } from "vitest";
import { runUpload, UploadAborted } from "./upload";
import type { UploadPlan } from "./uploadPlan";

const MiB = 1024 * 1024;

type Recorded = { url: string; method: string; size: number };

function json(body: unknown, status = 200): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: { "Content-Type": "application/json" },
  });
}

/** A plan whose blobs report their size without holding the bytes. */
function planOf(sizes: number[], pathFor = (i: number) => `f${i}.bin`): UploadPlan {
  return {
    files: sizes.map((size, index) => ({
      path: pathFor(index),
      size,
      blob: {
        slice: (start: number, end: number) => ({ size: Math.min(end, size) - start }),
      } as unknown as Blob,
    })),
    dirs: [],
  };
}

/** A plan whose file blobs are real Blobs, so batch bodies can be built. */
function planOfBlobs(sizes: number[]): UploadPlan {
  return {
    files: sizes.map((size, index) => ({
      path: `f${index}.bin`,
      size,
      blob: new Blob([new Uint8Array(size)]),
    })),
    dirs: [],
  };
}

function bodySize(init: RequestInit | undefined): number {
  const body = init?.body as { size?: number; length?: number } | string | undefined;
  if (typeof body === "string") return body.length;
  return body?.size ?? body?.length ?? 0;
}

/** A host that accepts every chunk at the offset it was sent to. */
function acceptingHost(records: Recorded[]) {
  let size = 0;
  return async (input: RequestInfo | URL, init?: RequestInit): Promise<Response> => {
    const url = String(input);
    const method = init?.method ?? "GET";
    records.push({ url, method, size: bodySize(init) });
    if (url === "/api/app/upload" && method === "POST") {
      return json({ uploadId: "u1", chunkSize: 8 * MiB });
    }
    if (method === "PUT") {
      const offset = Number(new URL(`http://x${url}`).searchParams.get("offset"));
      const received = offset + bodySize(init);
      size = Math.max(size, received);
      return json({ received });
    }
    if (url.endsWith("/finish")) {
      return json({ entries: [{ name: "f0.bin", path: "/d/f0.bin" }] });
    }
    if (method === "DELETE") return new Response(null, { status: 204 });
    return new Response("not found", { status: 404 });
  };
}

describe("runUpload", () => {
  it("sends a 20 MiB file as three chunks at 0, 8 and 16 MiB", async () => {
    const records: Recorded[] = [];
    const entries = await runUpload(planOf([20 * MiB]), "/dest", {
      fetch: acceptingHost(records) as typeof fetch,
      sessionId: "s1",
    });

    const puts = records.filter((record) => record.method === "PUT");
    expect(puts.map((record) => new URL(`http://x${record.url}`).searchParams.get("offset"))).toEqual([
      "0",
      String(8 * MiB),
      String(16 * MiB),
    ]);
    expect(puts.map((record) => record.size)).toEqual([8 * MiB, 8 * MiB, 4 * MiB]);
    expect(records[records.length - 1]?.url).toBe("/api/app/upload/u1/finish");
    expect(entries).toEqual([{ name: "f0.bin", path: "/d/f0.bin" }]);
  });

  it("reports progress on acknowledged bytes, monotonic and ending at the total", async () => {
    const records: Recorded[] = [];
    const progress: number[] = [];
    await runUpload(planOf([20 * MiB, 3 * MiB]), "/dest", {
      fetch: acceptingHost(records) as typeof fetch,
      sessionId: "s1",
      onProgress: ({ done }) => progress.push(done),
    });
    for (let i = 1; i < progress.length; i += 1) {
      expect(progress[i]).toBeGreaterThanOrEqual(progress[i - 1]);
    }
    expect(progress[progress.length - 1]).toBe(23 * MiB);
  });

  it("retries a failed chunk instead of failing the upload", async () => {
    const records: Recorded[] = [];
    const host = acceptingHost(records);
    let failed = false;
    const flaky = async (input: RequestInfo | URL, init?: RequestInit) => {
      if (init?.method === "PUT" && !failed) {
        failed = true;
        records.push({ url: String(input), method: "PUT", size: bodySize(init) });
        throw new TypeError("network down");
      }
      return host(input, init);
    };
    const sleeps: number[] = [];
    await runUpload(planOf([MiB]), "/dest", {
      fetch: flaky as typeof fetch,
      sessionId: "s1",
      sleep: async (ms) => {
        sleeps.push(ms);
      },
    });
    expect(records.filter((record) => record.method === "PUT")).toHaveLength(2);
    expect(sleeps).toEqual([250]);
  });

  it("waits out a 429 for its Retry-After without spending an attempt", async () => {
    const records: Recorded[] = [];
    const host = acceptingHost(records);
    let refusals = 0;
    const busy = async (input: RequestInfo | URL, init?: RequestInit) => {
      // More 429s than there are attempts: none may count as a failure.
      if (init?.method === "PUT" && refusals < 8) {
        refusals += 1;
        return new Response("slow down", {
          status: 429,
          headers: { "Retry-After": "3" },
        });
      }
      return host(input, init);
    };
    const sleeps: number[] = [];
    await runUpload(planOf([MiB]), "/dest", {
      fetch: busy as typeof fetch,
      sessionId: "s1",
      sleep: async (ms) => {
        sleeps.push(ms);
      },
    });
    expect(records.filter((record) => record.method === "PUT")).toHaveLength(1);
    expect(sleeps).toEqual(Array(8).fill(3000));
  });

  it("gives up when the host never stops answering 429", async () => {
    const records: Recorded[] = [];
    const host = acceptingHost(records);
    const busy = async (input: RequestInfo | URL, init?: RequestInit) =>
      init?.method === "PUT"
        ? new Response("slow down", { status: 429 })
        : host(input, init);
    await expect(
      runUpload(planOf([MiB]), "/dest", {
        fetch: busy as typeof fetch,
        sessionId: "s1",
        sleep: async () => {},
      }),
    ).rejects.toThrow("The host stayed busy");
  });

  it("resumes from the offset the host reports after a 409", async () => {
    const puts: string[] = [];
    const host = async (input: RequestInfo | URL, init?: RequestInit) => {
      const url = String(input);
      if (url === "/api/app/upload") {
        return json({ uploadId: "u1", chunkSize: 4 });
      }
      if (init?.method === "PUT") {
        const offset = new URL(`http://x${url}`).searchParams.get("offset") ?? "";
        puts.push(offset);
        if (puts.length === 1) {
          // The host already has 2 bytes of this file (an earlier attempt).
          return json({ received: 2 }, 409);
        }
        const received = Number(offset) + bodySize(init);
        return json({ received });
      }
      if (url.endsWith("/finish")) return json({ entries: [] });
      return new Response(null, { status: 204 });
    };
    await runUpload(planOf([8]), "/dest", {
      fetch: host as typeof fetch,
      sessionId: "s1",
    });
    expect(puts).toEqual(["0", "2", "6"]);
  });

  it("sends DELETE and rejects with AbortError when cancelled", async () => {
    const records: Recorded[] = [];
    const controller = new AbortController();
    const host = acceptingHost(records);
    const fetchFn = async (input: RequestInfo | URL, init?: RequestInit) => {
      const response = await host(input, init);
      if (init?.method === "PUT" && records.filter((r) => r.method === "PUT").length === 2) {
        controller.abort();
      }
      return response;
    };
    await expect(
      runUpload(planOf([20 * MiB]), "/dest", {
        fetch: fetchFn as typeof fetch,
        sessionId: "s1",
        signal: controller.signal,
      }),
    ).rejects.toBeInstanceOf(UploadAborted);
    expect(records.some((record) => record.method === "DELETE")).toBe(true);
  });

  it("packs many small files into one batch request", async () => {
    const records: Recorded[] = [];
    const progress: number[] = [];
    const sizes = Array.from({ length: 220 }, () => 1024);
    const plan = planOfBlobs(sizes);
    const host = async (input: RequestInfo | URL, init?: RequestInit) => {
      const url = String(input);
      const method = init?.method ?? "GET";
      records.push({ url, method, size: bodySize(init) });
      if (url === "/api/app/upload" && method === "POST") {
        return json({ uploadId: "u1", chunkSize: 8 * MiB, batchMaxFiles: 512 });
      }
      if (method === "PUT" && url.includes("/batch")) {
        const filesParam = new URL(`http://x${url}`).searchParams.get("files") ?? "";
        const indices = filesParam.split(",").map(Number);
        return json({
          files: indices.map((index) => ({ index, received: plan.files[index].size })),
        });
      }
      if (url.endsWith("/finish")) return json({ entries: [] });
      return new Response(null, { status: 204 });
    };
    await runUpload(plan, "/dest", {
      fetch: host as typeof fetch,
      sessionId: "s1",
      onProgress: ({ done }) => progress.push(done),
    });
    const puts = records.filter((record) => record.method === "PUT");
    expect(puts).toHaveLength(1);
    expect(puts[0]?.url).toContain("/batch?files=");
    expect(puts[0]?.size).toBe(220 * 1024);
    expect(
      new URL(`http://x${puts[0]?.url ?? ""}`).searchParams.get("files"),
    ).toBe(Array.from({ length: 220 }, (_, index) => String(index)).join(","));
    for (let i = 1; i < progress.length; i += 1) {
      expect(progress[i]).toBeGreaterThanOrEqual(progress[i - 1]);
    }
    expect(progress[progress.length - 1]).toBe(220 * 1024);
  });

  it("batches the small files and chunks the large ones, in plan order", async () => {
    const records: Recorded[] = [];
    const sizes = [1024, 1024, 20 * MiB, 1024, 1024];
    const plan = planOfBlobs(sizes);
    const host = async (input: RequestInfo | URL, init?: RequestInit) => {
      const url = String(input);
      const method = init?.method ?? "GET";
      records.push({ url, method, size: bodySize(init) });
      if (url === "/api/app/upload" && method === "POST") {
        return json({ uploadId: "u1", chunkSize: 8 * MiB, batchMaxFiles: 512 });
      }
      if (method === "PUT" && url.includes("/batch")) {
        const filesParam = new URL(`http://x${url}`).searchParams.get("files") ?? "";
        const indices = filesParam.split(",").map(Number);
        return json({
          files: indices.map((index) => ({ index, received: plan.files[index].size })),
        });
      }
      if (method === "PUT") {
        const params = new URL(`http://x${url}`).searchParams;
        const index = Number(params.get("file"));
        const offset = Number(params.get("offset"));
        const received = Math.min(offset + bodySize(init), plan.files[index].size);
        return json({ received });
      }
      if (url.endsWith("/finish")) return json({ entries: [] });
      return new Response(null, { status: 204 });
    };
    await runUpload(plan, "/dest", { fetch: host as typeof fetch, sessionId: "s1" });
    const puts = records.filter((record) => record.method === "PUT");
    expect(puts.map((record) => record.url)).toEqual([
      "/api/app/upload/u1/batch?files=0,1",
      "/api/app/upload/u1?file=2&offset=0",
      `/api/app/upload/u1?file=2&offset=${8 * MiB}`,
      `/api/app/upload/u1?file=2&offset=${16 * MiB}`,
      "/api/app/upload/u1/batch?files=3,4",
    ]);
    expect(puts.map((record) => record.size)).toEqual([
      2048,
      8 * MiB,
      8 * MiB,
      4 * MiB,
      2048,
    ]);
  });

  it("resends only the files the 409 list leaves at offset 0", async () => {
    const records: Recorded[] = [];
    const sizes = [4, 4];
    const plan = planOfBlobs(sizes);
    const host = async (input: RequestInfo | URL, init?: RequestInit) => {
      const url = String(input);
      const method = init?.method ?? "GET";
      records.push({ url, method, size: bodySize(init) });
      if (url === "/api/app/upload" && method === "POST") {
        return json({ uploadId: "u1", chunkSize: 8 * MiB, batchMaxFiles: 512 });
      }
      if (method === "PUT" && url.includes("/batch")) {
        const batchPuts = records.filter(
          (record) => record.method === "PUT" && record.url.includes("/batch"),
        );
        if (batchPuts.length === 1) {
          // The host already has 2 bytes of file 0.
          return json({ files: [{ index: 0, received: 2 }] }, 409);
        }
        const filesParam = new URL(`http://x${url}`).searchParams.get("files") ?? "";
        const indices = filesParam.split(",").map(Number);
        return json({
          files: indices.map((index) => ({ index, received: plan.files[index].size })),
        });
      }
      if (url.endsWith("/finish")) return json({ entries: [] });
      return new Response(null, { status: 204 });
    };
    await runUpload(plan, "/dest", { fetch: host as typeof fetch, sessionId: "s1" });
    const batchPuts = records.filter(
      (record) => record.method === "PUT" && record.url.includes("/batch"),
    );
    expect(
      batchPuts.map((record) => new URL(`http://x${record.url}`).searchParams.get("files")),
    ).toEqual(["0,1", "1"]);
    expect(batchPuts[0]?.size).toBe(8);
    expect(batchPuts[1]?.size).toBe(4);
  });

  it("sends one PUT per file when the host does not batch", async () => {
    const records: Recorded[] = [];
    const plan = planOf([1024, 1024]);
    await runUpload(plan, "/dest", {
      fetch: acceptingHost(records) as typeof fetch,
      sessionId: "s1",
    });
    const puts = records.filter((record) => record.method === "PUT");
    expect(puts.map((record) => new URL(`http://x${record.url}`).searchParams.get("offset"))).toEqual([
      "0",
      "0",
    ]);
    expect(puts.some((record) => record.url.includes("/batch"))).toBe(false);
  });

  it("waits out a 429 for the batch request", async () => {
    const records: Recorded[] = [];
    const sleeps: number[] = [];
    const sizes = [1024, 1024];
    const plan = planOfBlobs(sizes);
    let batchCalls = 0;
    const host = async (input: RequestInfo | URL, init?: RequestInit) => {
      const url = String(input);
      const method = init?.method ?? "GET";
      records.push({ url, method, size: bodySize(init) });
      if (url === "/api/app/upload" && method === "POST") {
        return json({ uploadId: "u1", chunkSize: 8 * MiB, batchMaxFiles: 512 });
      }
      if (method === "PUT" && url.includes("/batch")) {
        batchCalls += 1;
        if (batchCalls === 1) {
          return new Response("slow down", {
            status: 429,
            headers: { "Retry-After": "3" },
          });
        }
        const filesParam = new URL(`http://x${url}`).searchParams.get("files") ?? "";
        const indices = filesParam.split(",").map(Number);
        return json({
          files: indices.map((index) => ({ index, received: plan.files[index].size })),
        });
      }
      if (url.endsWith("/finish")) return json({ entries: [] });
      return new Response(null, { status: 204 });
    };
    await runUpload(plan, "/dest", {
      fetch: host as typeof fetch,
      sessionId: "s1",
      sleep: async (ms) => {
        sleeps.push(ms);
      },
    });
    expect(sleeps).toEqual([3000]);
  });

  it("backs off before resending a batch that made no progress", async () => {
    const records: Recorded[] = [];
    const sleeps: number[] = [];
    const plan = planOfBlobs([4, 4]);
    let batchCalls = 0;
    const host = async (input: RequestInfo | URL, init?: RequestInit) => {
      const url = String(input);
      const method = init?.method ?? "GET";
      records.push({ url, method, size: bodySize(init) });
      if (url === "/api/app/upload" && method === "POST") {
        return json({ uploadId: "u1", chunkSize: 8 * MiB, batchMaxFiles: 512 });
      }
      if (method === "PUT" && url.includes("/batch")) {
        batchCalls += 1;
        if (batchCalls === 1) {
          // The host is still writing both files: no progress.
          return json({ files: [{ index: 0, received: 0 }] }, 409);
        }
        const filesParam = new URL(`http://x${url}`).searchParams.get("files") ?? "";
        const indices = filesParam.split(",").map(Number);
        return json({
          files: indices.map((index) => ({ index, received: plan.files[index].size })),
        });
      }
      if (url.endsWith("/finish")) return json({ entries: [] });
      return new Response(null, { status: 204 });
    };
    await runUpload(plan, "/dest", {
      fetch: host as typeof fetch,
      sessionId: "s1",
      sleep: async (ms) => {
        sleeps.push(ms);
      },
    });
    const batchPuts = records.filter(
      (record) => record.method === "PUT" && record.url.includes("/batch"),
    );
    expect(batchPuts).toHaveLength(2);
    // The stalled batch is retried only after a backoff sleep.
    expect(sleeps).toEqual([250]);
  });

  it("acknowledges a partial batch's files list before failing on a 500", async () => {
    const records: Recorded[] = [];
    const progress: number[] = [];
    const plan = planOfBlobs([4, 4]);
    const host = async (input: RequestInfo | URL, init?: RequestInit) => {
      const url = String(input);
      const method = init?.method ?? "GET";
      records.push({ url, method, size: bodySize(init) });
      if (url === "/api/app/upload" && method === "POST") {
        return json({ uploadId: "u1", chunkSize: 8 * MiB, batchMaxFiles: 512 });
      }
      if (method === "PUT" && url.includes("/batch")) {
        return json({ files: [{ index: 0, received: 4 }] }, 500);
      }
      if (url.endsWith("/finish")) return json({ entries: [] });
      return new Response(null, { status: 204 });
    };
    await expect(
      runUpload(plan, "/dest", {
        fetch: host as typeof fetch,
        sessionId: "s1",
        onProgress: ({ done }) => progress.push(done),
      }),
    ).rejects.toThrow("The batch failed partway (500).");
    // The files list was applied: file 0 is acknowledged (4 of 8).
    expect(progress[progress.length - 1]).toBe(4);
  });

  it("keeps the host's plain-text error when a batch is refused", async () => {
    const plan = planOfBlobs([4, 4]);
    const host = async (input: RequestInfo | URL, init?: RequestInit) => {
      const url = String(input);
      const method = init?.method ?? "GET";
      if (url === "/api/app/upload" && method === "POST") {
        return json({ uploadId: "u1", chunkSize: 8 * MiB, batchMaxFiles: 512 });
      }
      if (method === "PUT" && url.includes("/batch")) {
        return new Response("a batch is at most 8388608 bytes", { status: 413 });
      }
      if (url.endsWith("/finish")) return json({ entries: [] });
      return new Response(null, { status: 204 });
    };
    await expect(
      runUpload(plan, "/dest", { fetch: host as typeof fetch, sessionId: "s1" }),
    ).rejects.toThrow("a batch is at most 8388608 bytes");
  });

});
