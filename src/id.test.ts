import { afterEach, describe, expect, it, vi } from "vitest";
import { createId } from "./id";

afterEach(() => {
  vi.unstubAllGlobals();
});

describe("createId", () => {
  it("encodes 16 secure random bytes as a UUID v4 without randomUUID", () => {
    const getRandomValues = vi.fn((bytes: Uint8Array) => {
      bytes.set(Array.from({ length: 16 }, (_, index) => index));
      return bytes;
    });
    vi.stubGlobal("crypto", { getRandomValues });

    expect(createId()).toBe("00010203-0405-4607-8809-0a0b0c0d0e0f");
  });

  it("preserves entropy outside the version and variant bits", () => {
    let fill = 0;
    vi.stubGlobal("crypto", {
      getRandomValues(bytes: Uint8Array) {
        bytes.fill(fill);
        fill = 0xff;
        return bytes;
      },
    });

    const first = createId();
    const second = createId();
    expect(first).toBe("00000000-0000-4000-8000-000000000000");
    expect(second).toBe("ffffffff-ffff-4fff-bfff-ffffffffffff");
  });
});
