import { afterEach, describe, expect, it, vi } from "vitest";
import { fitWithin, PhotoError, shrinkPhoto } from "./shrink-photo";

afterEach(() => { vi.unstubAllGlobals(); vi.restoreAllMocks(); });

describe("making a photo smaller", () => {
  it("keeps its shape, and never makes it larger", () => {
    expect(fitWithin(4000, 3000, 1600)).toEqual({ width: 1600, height: 1200 });
    expect(fitWithin(3000, 4000, 1600)).toEqual({ width: 1200, height: 1600 });
    expect(fitWithin(800, 600, 1600)).toEqual({ width: 800, height: 600 });
    expect(fitWithin(9000, 2, 900)).toEqual({ width: 900, height: 1 });
  });

  it("tries smaller until it fits, and sends only what it drew", async () => {
    const close = vi.fn();
    vi.stubGlobal("createImageBitmap", vi.fn().mockResolvedValue({ width: 4000, height: 3000, close }));
    vi.spyOn(HTMLCanvasElement.prototype, "getContext").mockReturnValue({ fillRect() {}, drawImage() {} } as never);
    const widths: number[] = [];
    vi.spyOn(HTMLCanvasElement.prototype, "toBlob").mockImplementation(function (this: HTMLCanvasElement, done) {
      widths.push(this.width);
      done(new Blob([this.width > 1200 ? "x".repeat(500_000) : "drawn"], { type: "image/jpeg" }));
    });
    expect(atob(await shrinkPhoto(new Blob(["original with a place in it"])))).toBe("drawn");
    expect(widths).toEqual([1600, 1600, 1200]);
    expect(close).toHaveBeenCalled();
  });

  it("says so when the device cannot open the picture", async () => {
    vi.stubGlobal("createImageBitmap", vi.fn().mockRejectedValue(new Error("no")));
    await expect(shrinkPhoto(new Blob(["?"]))).rejects.toThrow(PhotoError);
  });
});
