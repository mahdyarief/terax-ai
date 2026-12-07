import { describe, expect, it } from "vitest";
import {
  addOtherHost,
  MAX_OTHER_HOSTS,
  normalizeHostOrigin,
  readOtherHosts,
  removeOtherHost,
  writeOtherHosts,
} from "./otherHosts";

const SELF = "https://this.tail.ts.net";

function memoryStorage() {
  const map = new Map<string, string>();
  return {
    getItem: (k: string) => map.get(k) ?? null,
    setItem: (k: string, v: string) => void map.set(k, v),
  };
}

describe("normalizeHostOrigin", () => {
  it("keeps an https origin, with or without a trailing slash", () => {
    expect(normalizeHostOrigin("https://box.tail.ts.net")).toBe(
      "https://box.tail.ts.net",
    );
    expect(normalizeHostOrigin("  HTTPS://Box.Tail.ts.net/ ")).toBe(
      "https://box.tail.ts.net",
    );
    expect(normalizeHostOrigin("https://box.tail.ts.net:8443/")).toBe(
      "https://box.tail.ts.net:8443",
    );
  });

  it("refuses anything that is not an https origin alone", () => {
    for (const bad of [
      "",
      "box.tail.ts.net",
      "http://box.tail.ts.net",
      "javascript:alert(1)",
      "https://box.tail.ts.net/app/",
      "https://box.tail.ts.net/?x=1",
      "https://box.tail.ts.net/#pair=1",
      "https://user:pw@box.tail.ts.net",
    ]) {
      expect(normalizeHostOrigin(bad), bad).toBeNull();
    }
  });
});

describe("addOtherHost", () => {
  it("adds, dedupes, refuses this host and caps the list", () => {
    let list = addOtherHost([], "https://a.tail.ts.net/", " Desk ", SELF);
    expect(list).toEqual({
      ok: true,
      hosts: [{ origin: "https://a.tail.ts.net", label: "Desk" }],
    });
    if (!list.ok) return;
    expect(addOtherHost(list.hosts, "https://A.tail.ts.net", "", SELF)).toEqual(
      {
        ok: false,
        error: "That host is already listed.",
      },
    );
    expect(addOtherHost(list.hosts, `${SELF}/`, "", SELF).ok).toBe(false);
    expect(addOtherHost(list.hosts, "http://b", "", SELF).ok).toBe(false);

    let hosts = list.hosts;
    for (let i = hosts.length; i < MAX_OTHER_HOSTS; i++) {
      list = addOtherHost(hosts, `https://h${i}.tail.ts.net`, "", SELF);
      if (!list.ok) throw new Error(list.error);
      hosts = list.hosts;
    }
    expect(hosts).toHaveLength(MAX_OTHER_HOSTS);
    expect(
      addOtherHost(hosts, "https://one-more.tail.ts.net", "", SELF).ok,
    ).toBe(false);
    expect(hosts[1]).toEqual({ origin: "https://h1.tail.ts.net" });
  });

  it("removes by origin", () => {
    const hosts = [{ origin: "https://a.x" }, { origin: "https://b.x" }];
    expect(removeOtherHost(hosts, "https://a.x")).toEqual([
      { origin: "https://b.x" },
    ]);
  });
});

describe("stored hosts", () => {
  it("round-trips, and drops whatever is malformed", () => {
    const storage = memoryStorage();
    expect(readOtherHosts(storage)).toEqual([]);
    writeOtherHosts([{ origin: "https://a.x", label: "A" }], storage);
    expect(readOtherHosts(storage)).toEqual([
      { origin: "https://a.x", label: "A" },
    ]);

    storage.setItem(
      "terax.otherHosts",
      JSON.stringify([
        { origin: "https://ok.x" },
        { origin: "http://plain.x" },
        { origin: "https://ok.x" },
        "https://string.x",
        { origin: "https://named.x", label: 5 },
      ]),
    );
    expect(readOtherHosts(storage)).toEqual([
      { origin: "https://ok.x" },
      { origin: "https://named.x" },
    ]);
    storage.setItem("terax.otherHosts", "{not json");
    expect(readOtherHosts(storage)).toEqual([]);
  });
});
