import { describe, expect, it } from "vitest";
import { collectDropEntries, type EntryLike } from "./dropEntries";
import { planFromEntries, planFromFiles } from "./uploadPlan";

function fakeFile(name: string, relative: string, size = 3): File {
  return { name, size, webkitRelativePath: relative } as unknown as File;
}

describe("planFromFiles", () => {
  it("keeps the folder picker's tree and derives its folders", () => {
    const plan = planFromFiles([
      fakeFile("a.txt", "src/modules/a.txt"),
      fakeFile("b.txt", "src/b.txt"),
    ]);
    expect(plan.files.map((file) => file.path)).toEqual([
      "src/modules/a.txt",
      "src/b.txt",
    ]);
    expect(plan.files[0].size).toBe(3);
    expect(plan.dirs).toEqual(["src", "src/modules"]);
  });

  it("falls back to the file name when there is no relative path", () => {
    expect(planFromFiles([fakeFile("loose.txt", "")]).files[0].path).toBe(
      "loose.txt",
    );
  });
});

describe("planFromEntries", () => {
  it("keeps empty dropped folders and every file", () => {
    const plan = planFromEntries([
      { kind: "dir", path: "proj" },
      { kind: "dir", path: "proj/empty" },
      { kind: "file", path: "proj/a.txt", file: fakeFile("a.txt", "") },
    ]);
    expect(plan.dirs).toEqual(["proj", "proj/empty"]);
    expect(plan.files.map((file) => file.path)).toEqual(["proj/a.txt"]);
  });
});

function fileEntry(name: string, size = 1): EntryLike {
  return {
    isFile: true,
    isDirectory: false,
    name,
    file: (success) => success({ name, size } as File),
  };
}

function dirEntry(name: string, children: EntryLike[]): EntryLike {
  let sent = false;
  return {
    isFile: false,
    isDirectory: true,
    name,
    createReader: () => ({
      readEntries: (success) => {
        // Chromium answers a batch at a time, then an empty batch.
        if (sent) {
          success([]);
          return;
        }
        sent = true;
        success(children);
      },
    }),
  };
}

function dropOf(entries: (EntryLike | null)[]): {
  items: { webkitGetAsEntry: () => EntryLike | null }[];
  files: File[];
} {
  return {
    items: entries.map((entry) => ({ webkitGetAsEntry: () => entry })),
    files: [],
  };
}

describe("collectDropEntries", () => {
  it("reads 250 children in batches of 100 and keeps all of them", async () => {
    const children = Array.from({ length: 250 }, (_, index) =>
      fileEntry(`f${index}.txt`),
    );
    let batch = 0;
    const readerEntry: EntryLike = {
      isFile: false,
      isDirectory: true,
      name: "many",
      createReader: () => ({
        readEntries: (success) => {
          const start = batch * 100;
          const next = children.slice(start, start + 100);
          batch += 1;
          success(next);
        },
      }),
    };

    const entries = await collectDropEntries(dropOf([readerEntry]));

    expect(entries.filter((entry) => entry.kind === "file")).toHaveLength(250);
    expect(entries[0]).toEqual({ kind: "dir", path: "many" });
    expect(batch).toBe(4);
    const files = entries.filter((entry) => entry.kind === "file");
    expect(files[0]).toMatchObject({ path: "many/f0.txt" });
    expect(files[249]).toMatchObject({ path: "many/f249.txt" });
  });

  it("keeps empty dropped folders", async () => {
    const entries = await collectDropEntries(
      dropOf([dirEntry("proj", [dirEntry("empty", [])])]),
    );
    expect(entries).toEqual([
      { kind: "dir", path: "proj" },
      { kind: "dir", path: "proj/empty" },
    ]);
  });

  it("reads webkitGetAsEntry for every item before awaiting", async () => {
    const calls: number[] = [];
    let index = 0;
    const dataTransfer = {
      items: [0, 1, 2].map(() => ({
        webkitGetAsEntry: () => {
          calls.push(index);
          index += 1;
          return null;
        },
      })),
      files: [],
    };
    await collectDropEntries(dataTransfer);
    expect(calls).toEqual([0, 1, 2]);
  });

  it("falls back to a flat file list when the browser gives no entries", async () => {
    const entries = await collectDropEntries({
      items: [],
      files: [fakeFile("a.txt", ""), fakeFile("b.txt", "")],
    });
    expect(entries.map((entry) => entry.kind === "file" && entry.path)).toEqual([
      "a.txt",
      "b.txt",
    ]);
  });
});
