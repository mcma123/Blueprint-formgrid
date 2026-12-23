import { useEffect, useMemo, useState } from "react";
import { useMutation } from "convex/react";
import {
  applyParameterEdits,
  diffSpecifications,
  flattenRecipe,
  parseDesignSpecification,
  resolveMechanicalComponents,
  toMillimetres,
  type DesignSpecification,
  type LengthUnit,
  type ParameterEdit,
} from "@formgrid/design-schema";
import { api } from "../../../../../convex/_generated/api";
import type { Id } from "../../../../../convex/_generated/dataModel";
import { Button } from "../../components/ui/Button";
import { WsInput, WsSelect } from "../../components/ui/Field";
import { errorText } from "../../lib/errors";
import { ChangeTable, GROUP_LABEL } from "./labels";
import { summarizeDiff } from "./diff";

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

const UNITS: LengthUnit[] = ["mm", "cm", "m", "in"];
const isCount = (k: string) => k === "ventSlotCount";

interface Props {
  projectId: Id<"projects">;
  spec: unknown;
  /** The project's current revision id, when one exists: edits then modify it. */
  currentRevisionId: Id<"designRevisions"> | undefined;
  currentRevisionNumber: number | undefined;
}

export function ParametersPanel(props: Props) {
  const parsed = useMemo(() => {
    const r = props.spec ? parseDesignSpecification(props.spec) : null;
    return r?.ok ? r.spec : null;
  }, [props.spec]);
  const [rebuild, setRebuild] = useState(false);
  if (props.currentRevisionId && parsed && !rebuild) {
    return (
      <RevisionEditor
        projectId={props.projectId}
        spec={parsed}
        baseRevisionId={props.currentRevisionId}
        baseNumber={props.currentRevisionNumber ?? 0}
        onRebuild={() => setRebuild(true)}
      />
    );
  }
  return (
    <BuildForm
      projectId={props.projectId}
      spec={parsed}
      isRebuild={Boolean(props.currentRevisionId)}
      onBack={props.currentRevisionId ? () => setRebuild(false) : undefined}
    />
  );
}

/** Edit the current revision: unit-aware values, add/remove groups, a live diff. */
function RevisionEditor({
  projectId,
  spec,
  baseRevisionId,
  baseNumber,
  onRebuild,
}: {
  projectId: Id<"projects">;
  spec: DesignSpecification;
  baseRevisionId: Id<"designRevisions">;
  baseNumber: number;
  onRebuild: () => void;
}) {
  const modify = useMutation(api.specifications.modifyParameters);
  const resolved = useMemo(() => resolveMechanicalComponents(spec), [spec]);
  const component = resolved.ok ? resolved.components[0] : undefined;
  const type = (component?.recipe.type ?? "box") as PartType;
  const original = useMemo(() => (component ? flattenRecipe(component.recipe) : {}), [component]);

  const initial = useMemo(() => {
    const v: Record<string, { value: string; unit: LengthUnit }> = {};
    for (const f of FIELDS[type]) {
      const mm = original[f.key];
      v[f.key] = { value: mm === undefined ? "" : String(+mm.toFixed(6)), unit: "mm" };
    }
    const groups = new Set(
      FIELDS[type]
        .filter((f) => f.optional && original[f.key] !== undefined)
        .map((f) => f.optional!),
    );
    return { v, groups };
  }, [type, original]);
  const [values, setValues] = useState(initial.v);
  const [groups, setGroups] = useState<Set<string>>(initial.groups);
  const [error, setError] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  useEffect(() => {
    setValues(initial.v);
    setGroups(initial.groups);
  }, [initial]);

  // Edits relative to the current revision, in the units the user typed.
  const { edits, inputError } = useMemo(() => {
    const out: ParameterEdit[] = [];
    for (const f of FIELDS[type]) {
      const active = !f.optional || groups.has(f.optional);
      const had = original[f.key] !== undefined;
      if (!active) {
        if (had) out.push({ key: f.key, value: null });
        continue;
      }
      const raw = values[f.key]?.value.trim() ?? "";
      if (!raw) return { edits: out, inputError: `${f.label}: enter a value` };
      const n = Number(raw);
      if (!Number.isFinite(n) || n <= 0)
        return { edits: out, inputError: `${f.label}: a number > 0` };
      const unit = values[f.key]!.unit;
      const mm = isCount(f.key) ? n : toMillimetres(n, unit);
      if (!had || Math.abs(mm - original[f.key]!) > 1e-9) {
        out.push(isCount(f.key) ? { key: f.key, value: n } : { key: f.key, value: n, unit });
      }
    }
    return { edits: out, inputError: null as string | null };
  }, [values, groups, original, type]);

  const preview = useMemo(() => {
    if (inputError || !edits.length) return null;
    try {
      const next = applyParameterEdits(spec, edits);
      const d = diffSpecifications(spec, next);
      return d.ok
        ? { ok: true as const, change: summarizeDiff(d.diff) }
        : { ok: false as const, reason: d.reason };
    } catch (e) {
      return { ok: false as const, reason: String(e) };
    }
  }, [spec, edits, inputError]);

  const apply = async () => {
    setError(null);
    setNotice(null);
    setBusy(true);
    try {
      await modify({
        projectId,
        baseRevisionId,
        edits: edits.map((e) => ({
          key: e.key,
          value: e.value,
          ...(e.unit ? { unit: e.unit } : {}),
        })),
      });
      setNotice(
        `Queued as an in-place modification of revision ${baseNumber}. Progress shows in Jobs.`,
      );
    } catch (e) {
      setError(errorText(e).message);
    } finally {
      setBusy(false);
    }
  };

  const optionalGroups = [
    ...new Set(FIELDS[type].filter((f) => f.optional).map((f) => f.optional!)),
  ];

  return (
    <form
      className="space-y-4 p-4"
      onSubmit={(e) => {
        e.preventDefault();
        if (preview?.ok) void apply();
      }}
    >
      <div>
        <p className="label-tech text-[9.5px] text-[var(--ws-accent)]">
          Editing revision {baseNumber} · {type}
        </p>
        <p className="mt-1 text-[12px] text-[var(--ws-muted)]">
          Changes run on the existing engine model (parameters set in place, features added or
          removed), then it is measured and validated again.
        </p>
      </div>
      {optionalGroups.length > 0 && (
        <fieldset className="flex flex-wrap gap-3">
          <legend className="sr-only">Optional features</legend>
          {optionalGroups.map((g) => (
            <label key={g} className="flex items-center gap-1.5 text-[12px]">
              <input
                type="checkbox"
                checked={groups.has(g)}
                onChange={(e) => {
                  const next = new Set(groups);
                  if (e.target.checked) next.add(g);
                  else next.delete(g);
                  setGroups(next);
                }}
              />
              {GROUP_LABEL[g] ?? g}
            </label>
          ))}
        </fieldset>
      )}
      <div className="space-y-2.5">
        {FIELDS[type]
          .filter((f) => !f.optional || groups.has(f.optional))
          .map((f) => (
            <label key={f.key} className="grid grid-cols-[1fr_6.5rem_4.2rem] items-center gap-2">
              <span className="label-tech text-[9.5px] text-[var(--ws-muted)]">{f.label}</span>
              <WsInput
                inputMode="decimal"
                className="data text-right"
                aria-label={f.label}
                value={values[f.key]?.value ?? ""}
                onChange={(e) =>
                  setValues({
                    ...values,
                    [f.key]: { value: e.target.value, unit: values[f.key]?.unit ?? "mm" },
                  })
                }
              />
              {isCount(f.key) ? (
                <span className="data text-[11px] text-[var(--ws-muted)]">count</span>
              ) : (
                <WsSelect
                  aria-label={`${f.label} unit`}
                  value={values[f.key]?.unit ?? "mm"}
                  onChange={(e) => {
                    // Convert the shown number so the length itself does not change.
                    const cur = values[f.key]!;
                    const n = Number(cur.value);
                    const to = e.target.value as LengthUnit;
                    const value =
                      Number.isFinite(n) && cur.value.trim()
                        ? String(
                            +(toMillimetres(n, cur.unit) / toMillimetres(1, to)).toPrecision(10),
                          )
                        : cur.value;
                    setValues({ ...values, [f.key]: { value, unit: to } });
                  }}
                >
                  {UNITS.map((u) => (
                    <option key={u} value={u}>
                      {u}
                    </option>
                  ))}
                </WsSelect>
              )}
            </label>
          ))}
      </div>

      <section
        className="border border-[var(--ws-border)] bg-[var(--ws-raised)] p-3"
        aria-live="polite"
      >
        <h3 className="label-tech mb-2 text-[9.5px] text-[var(--ws-muted)]">Pending change</h3>
        {inputError ? (
          <p className="text-[12px] text-err">{inputError}</p>
        ) : !edits.length ? (
          <p className="text-[12px] text-[var(--ws-muted)]">No change yet.</p>
        ) : preview?.ok ? (
          <ChangeTable change={preview.change} />
        ) : (
          <p className="text-[12px] text-err">{preview?.reason}</p>
        )}
      </section>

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
      <div className="flex gap-2">
        <Button type="submit" variant="ws" className="flex-1" disabled={busy || !preview?.ok}>
          {busy ? "Validating…" : `Apply as revision ${baseNumber + 1}`}
        </Button>
        <Button
          type="button"
          variant="ws"
          className="opacity-80"
          disabled={!edits.length || busy}
          onClick={() => {
            setValues(initial.v);
            setGroups(initial.groups);
          }}
        >
          Reset
        </Button>
      </div>
      <button
        type="button"
        onClick={onRebuild}
        className="label-tech text-[9.5px] text-[var(--ws-muted)] hover:text-[var(--ws-text)]"
      >
        Build a different part type instead →
      </button>
    </form>
  );
}

/** First build (or an explicit rebuild as another part type). Same gate and pipeline. */
function BuildForm({
  projectId,
  spec,
  isRebuild,
  onBack,
}: {
  projectId: Id<"projects">;
  spec: DesignSpecification | null;
  isRebuild: boolean;
  onBack: (() => void) | undefined;
}) {
  const submit = useMutation(api.specifications.submitManual);
  const initial = useMemo(() => {
    const c = spec?.components[0];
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
          : r.plan === "modify"
            ? "Same part type: queued as an in-place modification of the current revision."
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
      {onBack && (
        <button
          type="button"
          onClick={onBack}
          className="label-tech text-[9.5px] text-[var(--ws-muted)] hover:text-[var(--ws-text)]"
        >
          ← Back to editing the current revision
        </button>
      )}
      <p className="text-[12px] text-[var(--ws-muted)]">
        {isRebuild
          ? "Builds a new model as the next revision (a rebuild). The current revision stays in the history."
          : "Direct parameters, no AI. Units: millimetres. Leave an optional group empty to omit it."}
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
        {busy ? "Validating…" : isRebuild ? "Rebuild with engine" : "Build with engine"}
      </Button>
    </form>
  );
}
