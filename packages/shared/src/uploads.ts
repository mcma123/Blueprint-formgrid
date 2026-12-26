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
    // An SVG document: optional XML declaration, comments or DOCTYPE, then the <svg> root.
    sniff: (h) =>
      /^\s*(<\?xml[^>]*>\s*)?(<!--[\s\S]*?-->\s*|<!DOCTYPE[^>]*>\s*)*<svg[\s>]/i.test(
        ascii(h, 512),
      ),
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
  // Phase 4 (4.9.1): more CAD formats to import as parts.
  {
    kind: "cad",
    mime: "model/iges",
    extensions: ["igs", "iges"],
    // IGES: 80-column records; the first is in the Start section (column 73 = "S").
    sniff: (h) => ascii(h, 80).length === 80 && ascii(h, 80)[72] === "S",
  },
  {
    kind: "cad",
    mime: "model/obj",
    extensions: ["obj"],
    // Wavefront OBJ: text whose lines are comments or keywords such as v, vn, f, o, g, mtllib.
    sniff: (h) =>
      /^(\s*(#[^\n]*|(v|vn|vt|f|o|g|s|mtllib|usemtl)\s[^\n]*)?\r?\n)+/.test(ascii(h, 256)) &&
      /(^|\n)v\s/.test(ascii(h, 1024)),
  },
  // Phase 7 (Train mode): drawings to recreate.
  {
    kind: "cad",
    mime: "image/vnd.dxf",
    extensions: ["dxf"],
    // ASCII DXF starts with group code 0 + SECTION; binary DXF has its own sentinel.
    sniff: (h) =>
      /^\s*0\s*\r?\n\s*SECTION/.test(ascii(h, 64)) ||
      ascii(h, 22) === "AutoCAD Binary DXF\r\n\u001a\u0000".slice(0, 22),
  },
  {
    kind: "cad",
    mime: "application/x-step",
    extensions: ["ifc"],
    sniff: (h) => ascii(h, 12) === "ISO-10303-21",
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
