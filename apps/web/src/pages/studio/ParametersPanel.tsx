import { useEffect, useMemo, useState } from "react";
import { useMutation } from "convex/react";
import { api } from "../../../../../convex/_generated/api";
import type { Id } from "../../../../../convex/_generated/dataModel";
import { Button } from "../../components/ui/Button";
import { WsInput, WsSelect } from "../../components/ui/Field";
import { errorText } from "../../lib/errors";

type PartType = "enclosure" | "box" | "plate" | "cylinder";

const FIELDS: Record<PartType, { key: string; label: string; optional?: string }[]> = {
  enclosure: [
    { key: "length", label: "Length (X)" },
    { key: "width", label: "Width (Y)" },
    { key: "height", label: "Height (Z)" },
    { key: "wallThickness", label: "Wall thickness" },
    { key: "holeDiameter", label: "Hole Ø", optional: "holes" },
    { key: "holeSpacingX", label: "Hole spacing X", optional: "holes" },
    { key: "holeSpacingY", label: "Hole spacing Y", optional: "holes" },
    { key: "ventSlotCount", label: "Vent slots per side (count)", optional: "vents" },
    { key: "ventSlotWidth", label: "Slot width", optional: "vents" },
    { key: "ventSlotHeight", label: "Slot height", optional: "vents" },
  ],
  box: [
    { key: "length", label: "Length (X)" },
    { key: "width", label: "Width (Y)" },
    { key: "height", label: "Height (Z)" },
  ],
  plate: [
    { key: "length", label: "Length (X)" },
    { key: "width", label: "Width (Y)" },
    { key: "thickness", label: "Thickness" },
    { key: "holeDiameter", label: "Hole Ø", optional: "holes" },
    { key: "holeSpacingX", label: "Hole spacing X", optional: "holes" },
    { key: "holeSpacingY", label: "Hole spacing Y", optional: "holes" },
  ],
  cylinder: [
    { key: "diameter", label: "Diameter" },
    { key: "height", label: "Height (Z)" },
  ],
};

interface SpecLike {
  components?: { type: string; parameters?: Record<string, number | { value: number }> }[];
}

/**
 * Manual parameter form (no AI). Builds through the SAME validation gate and engine pipeline
 * as the agent. Pre-filled from the current specification, so it doubles as an editor.
 */
export function ParametersPanel({
  projectId,
  spec,
}: {
  projectId: Id<"projects">;
  spec: SpecLike | null | undefined;
}) {
  const submit = useMutation(api.specifications.submitManual);
  const initial = useMemo(() => {
    const c = spec?.components?.[0];
    const type = (c && c.type in FIELDS ? c.type : "enclosure") as PartType;
    const values: Record<string, string> = {};
    for (const [k, v] of Object.entries(c?.parameters ?? {}))
      values[k] = String(typeof v === "number" ? v : v.value);
    return { type, values };
  }, [spec]);
  const [type, setType] = useState<PartType>(initial.type);
  const [values, setValues] = useState<Record<string, string>>(initial.values);
  const [error, setError] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  useEffect(() => {
    setType(initial.type);
    setValues(initial.values);
  }, [initial]);

  const build = async () => {
    setError(null);
    setNotice(null);
    const parameters: Record<string, number> = {};
    for (const f of FIELDS[type]) {
      const raw = values[f.key]?.trim();
      if (!raw) continue;
      const n = Number(raw);
      if (!Number.isFinite(n)) {
        setError(`${f.label}: not a number`);
        return;
      }
      parameters[f.key] = n;
    }
    setBusy(true);
    try {
      const r = await submit({ projectId, componentType: type, parameters });
      setNotice(
        r.deduplicated
          ? "An identical build is already queued or done; no duplicate job was created."
          : "Queued for the engine. Progress shows in the Jobs panel.",
      );
    } catch (e) {
      setError(errorText(e).message);
    } finally {
      setBusy(false);
    }
  };

  return (
    <form
      className="space-y-4 p-4"
      onSubmit={(e) => {
        e.preventDefault();
        void build();
      }}
    >
      <p className="text-[12px] text-[var(--ws-muted)]">
        Direct parameters, no AI. Units: millimetres. Leave an optional group empty to omit it.
      </p>
      <label className="block space-y-1">
        <span className="label-tech text-[9.5px] text-[var(--ws-muted)]">Part type</span>
        <WsSelect value={type} onChange={(e) => setType(e.target.value as PartType)}>
          <option value="enclosure">Enclosure (open top)</option>
          <option value="box">Box</option>
          <option value="plate">Plate</option>
          <option value="cylinder">Cylinder</option>
        </WsSelect>
      </label>
      <div className="grid grid-cols-2 gap-x-3 gap-y-3">
        {FIELDS[type].map((f) => (
          <label key={f.key} className="block space-y-1">
            <span className="label-tech text-[9.5px] text-[var(--ws-muted)]">
              {f.label}
              {f.optional ? " · opt." : ""}
            </span>
            <WsInput
              inputMode="decimal"
              className="data"
              value={values[f.key] ?? ""}
              onChange={(e) => setValues({ ...values, [f.key]: e.target.value })}
            />
          </label>
        ))}
      </div>
      {error && (
        <p role="alert" className="border border-err/40 bg-err/10 p-2 text-[12px] text-err">
          {error}
        </p>
      )}
      {notice && (
        <p role="status" className="text-[12px] text-[var(--ws-muted)]">
          {notice}
        </p>
      )}
      <Button type="submit" variant="ws" className="w-full" disabled={busy}>
        {busy ? "Validating…" : "Build with engine"}
      </Button>
    </form>
  );
}
