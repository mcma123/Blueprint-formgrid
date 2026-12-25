import { useAction, useMutation } from "convex/react";
import { useNavigate } from "react-router";
import { attachmentTypeForName, MAX_ATTACHMENT_BYTES } from "@formgrid/shared";
import { api } from "../../../../convex/_generated/api";
import type { Id } from "../../../../convex/_generated/dataModel";
import { projectNameFromPrompt } from "./pendingPrompt";
import type { BuildableCategory } from "./format";

export function checkAttachment(file: File): string | null {
  const t = attachmentTypeForName(file.name);
  if (!t)
    return `${file.name}: only images (PNG, JPEG, WebP), PDF, SVG, DXF, IFC, STEP, STL and GLB are accepted`;
  if (file.size > MAX_ATTACHMENT_BYTES)
    return `${file.name}: larger than ${MAX_ATTACHMENT_BYTES / 1024 / 1024} MB`;
  if (file.size === 0) return `${file.name}: the file is empty`;
  return null;
}

/** Upload one attachment: signed PUT, then server-side verification of size and file signature. */
export function useUploadAttachment() {
  const request = useAction(api.artifacts.requestAttachmentUpload);
  const confirm = useAction(api.artifacts.confirmAttachment);
  return async (projectId: Id<"projects">, file: File): Promise<Id<"artifacts">> => {
    const problem = checkAttachment(file);
    if (problem) throw new Error(problem);
    const mime = attachmentTypeForName(file.name)!.mime;
    const { artifactId, uploadUrl } = await request({
      projectId,
      fileName: file.name,
      mimeType: mime,
      bytes: file.size,
    });
    const put = await fetch(uploadUrl, {
      method: "PUT",
      headers: { "content-type": mime },
      body: file,
    });
    if (!put.ok) throw new Error(`${file.name}: upload failed (HTTP ${put.status})`);
    const r = await confirm({ artifactId: artifactId as Id<"artifacts"> });
    if (!r.ok) throw new Error(`${file.name}: rejected (${r.reason})`);
    return artifactId as Id<"artifacts">;
  };
}

/** Prompt → new project → first message to the agent → studio (§4.2). */
export function useStartDesign() {
  const create = useMutation(api.projects.create);
  const send = useMutation(api.messages.send);
  const upload = useUploadAttachment();
  const navigate = useNavigate();
  return async (args: {
    prompt: string;
    category: BuildableCategory;
    meshQuality: "standard" | "fine" | "finest";
    files?: File[];
  }) => {
    const projectId = await create({
      name: projectNameFromPrompt(args.prompt),
      category: args.category,
      meshQuality: args.meshQuality,
    });
    const attachmentIds: Id<"artifacts">[] = [];
    for (const f of args.files ?? []) attachmentIds.push(await upload(projectId, f));
    await send({ projectId, content: args.prompt, attachmentIds });
    navigate(`/app/p/${projectId}`);
    return projectId;
  };
}

/** Template / remix: a project built from known parameters through the same engine pipeline. */
export function useStartFromParameters() {
  const create = useMutation(api.projects.create);
  const submit = useMutation(api.specifications.submitManual);
  const navigate = useNavigate();
  return async (args: {
    name: string;
    category: BuildableCategory;
    componentType: string;
    parameters: Record<string, number>;
  }) => {
    const projectId = await create({
      name: args.name,
      category: args.category,
      meshQuality: "fine",
    });
    await submit({
      projectId,
      componentType: args.componentType,
      name: args.name,
      parameters: args.parameters,
    });
    navigate(`/app/p/${projectId}`);
    return projectId;
  };
}
