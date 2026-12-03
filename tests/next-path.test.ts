import { describe, expect, it } from "vitest";
import { sanitizeNextPath } from "@/lib/deep-link-params";

describe("sanitizeNextPath: only a page on this site", () => {
  it("keeps a path with its query", () => {
    expect(sanitizeNextPath("/dashboard/calls?status=missed&type=group")).toBe("/dashboard/calls?status=missed&type=group");
    expect(sanitizeNextPath("/groups?join=abc")).toBe("/groups?join=abc");
    expect(sanitizeNextPath("/admin")).toBe("/admin");
  });

  it("falls back for anything that could leave the site", () => {
    for (const bad of [
      "https://evil.example/x",
      "//evil.example/x",
      "/\\evil.example/x",
      "/\\/evil.example/x",
      "/\t/evil.example/x",
      "/\n/evil.example/x",
      "javascript:alert(1)",
      "evil.example",
      "",
    ]) {
      expect(sanitizeNextPath(bad), JSON.stringify(bad)).toBe("/dashboard");
    }
  });

  it("an encoded slash stays a path here", () => {
    expect(sanitizeNextPath("/%2F%2Fevil.example/x")).toBe("/%2F%2Fevil.example/x");
  });
});
