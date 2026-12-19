import { describe, expect, it } from "vitest";
import { publicLocalFilePath } from "./publicLocalFilePath";

// Upstream's local file storage tests use POSIX paths; local file storage is
// not verified on Windows.
const itPosix = process.platform === 'win32' ? it.skip : it;

describe("public local files", () => {
  itPosix("does not bypass avatar authentication through the static files route", () => {
    expect(publicLocalFilePath("/data/files", "sessions/s1/avatar/a.enc")).toBeNull();
    expect(publicLocalFilePath("/data/files", "public/../sessions/s1/avatar/a.enc")).toBeNull();
    expect(publicLocalFilePath("/data/files", "../private")).toBeNull();
    expect(publicLocalFilePath("/data/files", "public/avatar.webp")).toBe(
      "/data/files/public/avatar.webp",
    );
  });
});
