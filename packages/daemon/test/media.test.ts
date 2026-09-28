import { mkdtemp, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { prepareMedia } from "../src/media.js";

describe("media preparation", () => {
  it("detects media from file content", async () => {
    const directory = await mkdtemp(join(tmpdir(), "open-x-media-"));
    const path = join(directory, "photo.bin");
    await writeFile(path, Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 1, 2, 3, 4, 5, 6, 7, 8]));
    const media = await prepareMedia([path]);
    expect(media[0]?.descriptor).toMatchObject({ type: "image", mimeType: "image/png", name: "photo.bin", size: 16 });
  });

  it("rejects unknown content and mixed video media", async () => {
    const directory = await mkdtemp(join(tmpdir(), "open-x-media-"));
    const unknown = join(directory, "unknown.jpg");
    await writeFile(unknown, "not really an image");
    await expect(prepareMedia([unknown])).rejects.toMatchObject({ code: "INVALID_INPUT" });

    const video = join(directory, "video.mp4");
    const image = join(directory, "image.png");
    await writeFile(video, Buffer.from("0000ftypisom"));
    await writeFile(image, Buffer.from([0x89, 0x50, 0x4e, 0x47, 0, 0, 0, 0]));
    await expect(prepareMedia([video, image])).rejects.toMatchObject({ code: "INVALID_INPUT" });
  });
});
