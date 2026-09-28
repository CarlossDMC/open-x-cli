import { open, stat } from "node:fs/promises";
import { basename } from "node:path";
import { MAX_MEDIA_BYTES } from "@open-x/shared";

export interface MediaDescriptor {
  name: string;
  type: "image" | "video";
  mimeType: string;
  size: number;
}

export interface PreparedMedia {
  path: string;
  descriptor: MediaDescriptor;
}

function detectType(header: Uint8Array): Pick<MediaDescriptor, "type" | "mimeType"> | undefined {
  const ascii = Buffer.from(header).toString("ascii");
  if (header[0] === 0xff && header[1] === 0xd8 && header[2] === 0xff) return { type: "image", mimeType: "image/jpeg" };
  if (header[0] === 0x89 && ascii.slice(1, 4) === "PNG") return { type: "image", mimeType: "image/png" };
  if (ascii.startsWith("GIF87a") || ascii.startsWith("GIF89a")) return { type: "image", mimeType: "image/gif" };
  if (ascii.slice(0, 4) === "RIFF" && ascii.slice(8, 12) === "WEBP") return { type: "image", mimeType: "image/webp" };
  if (ascii.slice(4, 8) === "ftyp") return { type: "video", mimeType: "video/mp4" };
  return undefined;
}

export async function prepareMedia(paths: string[]): Promise<PreparedMedia[]> {
  const prepared = await Promise.all(paths.map(async (path): Promise<PreparedMedia> => {
    const information = await stat(path);
    if (!information.isFile() || information.size <= 0 || information.size > MAX_MEDIA_BYTES) {
      throw Object.assign(new Error(`Invalid media file: ${path}`), { code: "INVALID_INPUT" });
    }
    const handle = await open(path, "r");
    const header = Buffer.alloc(16);
    try {
      await handle.read(header, 0, header.byteLength, 0);
    } finally {
      await handle.close();
    }
    const detected = detectType(header);
    if (detected === undefined) throw Object.assign(new Error(`Unsupported media type: ${path}`), { code: "INVALID_INPUT" });
    return {
      path,
      descriptor: { name: basename(path), ...detected, size: information.size }
    };
  }));
  const videos = prepared.filter(({ descriptor }) => descriptor.type === "video");
  if (videos.length > 0 && prepared.length !== 1) {
    throw Object.assign(new Error("A video cannot be combined with other media"), { code: "INVALID_INPUT" });
  }
  return prepared;
}
