/**
 * Phase 2 frontend: the revision editor (unit-aware values, live diff, exact edits sent),
 * the change table, and the viewer's section-plane and measurement maths.
 */
import { afterEach, describe, expect, it, vi } from "vitest";
import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import * as THREE from "three";

const modify = vi.fn().mockResolvedValue({ jobId: "j", plan: "modify" });
vi.mock("convex/react", () => ({
  useMutation: () => modify,
  useAction: () => vi.fn(),
  useQuery: () => undefined,
}));

import { ParametersPanel } from "../src/pages/studio/ParametersPanel";
import { ChangeTable } from "../src/pages/studio/labels";
import { fromCad, measureResult, sectionPlane, toCad } from "../src/components/viewer/ModelViewer";
import type { Id } from "../../../convex/_generated/dataModel";

afterEach(() => {
  cleanup();
  modify.mockClear();
});

const plateSpec = {
  schemaVersion: "1.0",
  projectType: "mechanical",
  name: "Bracket",
  units: "mm",
  components: [{ id: "part", type: "plate", parameters: { length: 100, width: 60, thickness: 5 } }],
};

function editor() {
  return render(
    <ParametersPanel
      projectId={"p1" as Id<"projects">}
      spec={plateSpec}
      currentRevisionId={"r1" as Id<"designRevisions">}
      currentRevisionNumber={1}
    />,
  );
}

describe("revision editor (2.2)", () => {
  it("edits the current revision with a unit, previews the diff, and sends exact edits", async () => {
    editor();
    expect(screen.getByText(/Editing revision 1 · plate/)).toBeTruthy();
    const apply = screen.getByRole("button", { name: /apply as revision 2/i }) as HTMLButtonElement;
    expect(apply.disabled).toBe(true);
    // Switching the unit converts the shown number; the length itself is unchanged.
    fireEvent.change(screen.getByLabelText("Length (X) unit"), { target: { value: "m" } });
    expect((screen.getByLabelText("Length (X)") as HTMLInputElement).value).toBe("0.1");
    expect(screen.getByText("No change yet.")).toBeTruthy();
    fireEvent.change(screen.getByLabelText("Length (X)"), { target: { value: "0.13" } });
    expect(screen.getByText("100 mm")).toBeTruthy();
    expect(screen.getByText("130 mm")).toBeTruthy();
    expect(apply.disabled).toBe(false);
    fireEvent.click(apply);
    await screen.findByRole("status");
    expect(modify).toHaveBeenCalledWith({
      projectId: "p1",
      baseRevisionId: "r1",
      edits: [{ key: "length", value: 0.13, unit: "m" }],
    });
  });

  it("adds a feature group only with all its values, shown as an added group", () => {
    editor();
    fireEvent.click(screen.getByLabelText("Mounting holes"));
    expect(screen.getByText(/Hole Ø: enter a value/)).toBeTruthy();
    fireEvent.change(screen.getByLabelText("Hole Ø"), { target: { value: "4" } });
    fireEvent.change(screen.getByLabelText("Hole spacing X"), { target: { value: "80" } });
    fireEvent.change(screen.getByLabelText("Hole spacing Y"), { target: { value: "40" } });
    expect(screen.getByText(/adds Mounting holes/)).toBeTruthy();
    // A pattern that cannot fit is refused before anything is sent.
    fireEvent.change(screen.getByLabelText("Hole spacing X"), { target: { value: "120" } });
    expect(screen.getByText(/does not fit/)).toBeTruthy();
    expect((screen.getByRole("button", { name: /apply/i }) as HTMLButtonElement).disabled).toBe(
      true,
    );
  });
});

describe("change table", () => {
  it("states a part-type change as a rebuild", () => {
    render(
      <ChangeTable
        change={{
          typeChanged: true,
          fromType: "plate",
          toType: "cylinder",
          changes: [],
          addedGroups: [],
          removedGroups: ["holes"],
          materialChanged: false,
        }}
      />,
    );
    expect(screen.getByText(/this is a rebuild, not an in-place modification/)).toBeTruthy();
    expect(screen.getByText(/removes Mounting holes/)).toBeTruthy();
  });
});

describe("viewer maths", () => {
  // The model group maps CAD (x, y, z) to three.js (x, z, −y).
  const box = new THREE.Box3(new THREE.Vector3(0, 0, -60), new THREE.Vector3(100, 5, 0));
  const keeps = (p: THREE.Plane, cad: [number, number, number]) =>
    p.distanceToPoint(new THREE.Vector3(cad[0], cad[2], -cad[1])) >= 0;

  it("cuts along each CAD axis at the chosen fraction, on the chosen side", () => {
    const x = sectionPlane({ axis: "x", at: 0.5, flip: false }, box);
    expect(keeps(x, [49, 10, 2])).toBe(true);
    expect(keeps(x, [51, 10, 2])).toBe(false);
    const xf = sectionPlane({ axis: "x", at: 0.5, flip: true }, box);
    expect(keeps(xf, [51, 10, 2])).toBe(true);
    const y = sectionPlane({ axis: "y", at: 0.25, flip: false }, box);
    expect(keeps(y, [50, 14, 2])).toBe(true);
    expect(keeps(y, [50, 16, 2])).toBe(false);
    const z = sectionPlane({ axis: "z", at: 0.4, flip: false }, box);
    expect(keeps(z, [50, 30, 1.9])).toBe(true);
    expect(keeps(z, [50, 30, 2.1])).toBe(false);
  });

  it("maps picks back to CAD millimetres through the GLB's metre-scaled root", () => {
    // As exported by SolidCraft 0.69.1: vertices in CAD mm under a root node with scale 0.001
    // and rotation −90° about X (quaternion [-0.7071, 0, 0, 0.7071]); the viewer adds nothing.
    const root = new THREE.Object3D();
    root.quaternion.set(-Math.SQRT1_2, 0, 0, Math.SQRT1_2);
    root.scale.setScalar(0.001);
    root.updateMatrixWorld(true);
    const frame = root.matrixWorld.clone();
    // Two corners of a 120 mm long part: the world distance is 0.12, the CAD distance 120 mm.
    const a = fromCad(frame, [0, 0, 35]);
    const b = fromCad(frame, [120, 0, 35]);
    expect(a.distanceTo(b)).toBeCloseTo(0.12, 9);
    const back = [toCad(frame, a), toCad(frame, b)];
    expect(back[1]![0]).toBeCloseTo(120, 6);
    expect(back[0]![2]).toBeCloseTo(35, 6);
    // CAD Z (height) is world Y (up): the part stands on the grid, not on its side.
    expect(a.y).toBeCloseTo(0.035, 9);
    expect(measureResult(back, "distance")).toMatch(/^120\.000 mm/);
  });

  it("measures distances and angles in model millimetres", () => {
    expect(
      measureResult(
        [
          [0, 0, 0],
          [3, 4, 0],
        ],
        "distance",
      ),
    ).toMatch(/^5\.000 mm/);
    expect(
      measureResult(
        [
          [1, 0, 0],
          [0, 0, 0],
          [0, 1, 0],
        ],
        "angle",
      ),
    ).toBe("90.000°");
    expect(measureResult([[1, 0, 0]], "distance")).toBeNull();
  });
});
