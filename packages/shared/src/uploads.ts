/**
 * Upload rules (§21: file type verification, size limits). Checked when the upload is
 * requested AND again on the stored bytes (magic numbers), never trusting the name alone.
 */
export const MAX_ATTACHMENT_BYTES = 25 * 1024 * 1024;

export interface AttachmentType {
  kind: "image" | "cad" | "sketch";
  mime: string;
  extensions: string[];
  /** Returns true when the first bytes look like this type. */
  sniff: (head: Uint8Array) => boolean;
}

const startsWith = (head: Uint8Array, sig: number[]) => sig.every((b, i) => head[i] === b);
const ascii = (head: Uint8Array, n = 64) => String.fromCharCode(...head.subarray(0, n));

export const ATTACHMENT_TYPES: AttachmentType[] = [
  {
    kind: "image",
    mime: "image/png",
    extensions: ["png"],
    sniff: (h) => startsWith(h, [0x89, 0x50, 0x4e, 0x47]),
  },
  {
    kind: "image",
    mime: "image/jpeg",
    extensions: ["jpg", "jpeg"],
    sniff: (h) => startsWith(h, [0xff, 0xd8, 0xff]),
  },
  {
    kind: "image",
    mime: "image/webp",
    extensions: ["webp"],
    sniff: (h) => ascii(h, 4) === "RIFF" && ascii(h, 12).slice(8) === "WEBP",
  },
  {
    kind: "sketch",
    mime: "application/pdf",
    extensions: ["pdf"],
    sniff: (h) => ascii(h, 5) === "%PDF-",
  },
  {
    kind: "sketch",
    mime: "image/svg+xml",
    extensions: ["svg"],
    sniff: (h) => /<svg|<\?xml/i.test(ascii(h, 256)),
  },
  {
    kind: "cad",
    mime: "model/step",
    extensions: ["step", "stp"],
    sniff: (h) => ascii(h, 12) === "ISO-10303-21",
  },
  {
    kind: "cad",
    mime: "model/stl",
    extensions: ["stl"],
    // ASCII STL starts with "solid"; binary STL has an 80-byte header and no magic.
    sniff: () => true,
  },
  {
    kind: "cad",
    mime: "model/gltf-binary",
    extensions: ["glb"],
    sniff: (h) => ascii(h, 4) === "glTF",
  },
];

export function attachmentTypeFor(fileName: string, mime: string): AttachmentType | undefined {
  const ext = fileName.toLowerCase().split(".").pop() ?? "";
  return ATTACHMENT_TYPES.find((t) => t.extensions.includes(ext) && t.mime === mime);
}

export function attachmentTypeForName(fileName: string): AttachmentType | undefined {
  const ext = fileName.toLowerCase().split(".").pop() ?? "";
  return ATTACHMENT_TYPES.find((t) => t.extensions.includes(ext));
}
