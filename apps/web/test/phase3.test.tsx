/** Phase 3 building UI: the building form validates live with the backend's schema. */
import { afterEach, describe, expect, it, vi } from "vitest";
import { cleanup, fireEvent, render, screen } from "@testing-library/react";

const submit = vi.fn(async () => ({
  jobId: "j1",
  specificationId: "s1",
  deduplicated: false,
  plan: "create",
}));
vi.mock("convex/react", () => ({
  useMutation: () => submit,
  useAction: () => vi.fn(),
  useQuery: () => undefined,
}));

import { BuildingForm } from "../src/pages/studio/BuildingForm";
import type { Id } from "../../../convex/_generated/dataModel";

afterEach(() => {
  cleanup();
  submit.mockClear();
});
const pid = "p1" as Id<"projects">;

describe("building form", () => {
  it("starts from a labelled reference template and shows the expected area", () => {
    render(<BuildingForm projectId={pid} spec={undefined} currentRevisionNumber={undefined} />);
    fireEvent.click(screen.getByRole("button", { name: /Reference: single room/ }));
    expect(screen.getByText(/Expected net floor area 18\.24 m²/)).toBeTruthy();
    expect(screen.getByRole("button", { name: /Build revision 1 as IFC/ })).toBeTruthy();
  });

  it("blocks overlapping rooms before anything is sent", () => {
    render(<BuildingForm projectId={pid} spec={undefined} currentRevisionNumber={undefined} />);
    fireEvent.click(screen.getByRole("button", { name: /studio with openings/ }));
    const x = screen.getByLabelText("bath x (mm)");
    fireEvent.change(x, { target: { value: "5000" } });
    expect(screen.getByRole("alert").textContent).toMatch(/overlap/);
    expect(
      (screen.getByRole("button", { name: /Build revision/ }) as HTMLButtonElement).disabled,
    ).toBe(true);
    expect(submit).not.toHaveBeenCalled();
  });

  it("submits a valid edit of the current building", async () => {
    render(<BuildingForm projectId={pid} spec={undefined} currentRevisionNumber={2} />);
    fireEvent.click(screen.getByRole("button", { name: /single room/ }));
    fireEvent.change(screen.getByLabelText("room width (mm)"), { target: { value: "6000" } });
    expect(screen.getByText(/Expected net floor area 22\.04 m²/)).toBeTruthy();
    fireEvent.click(screen.getByRole("button", { name: /Build revision 3 as IFC/ }));
    await screen.findByText(/Queued: IfcOpenShell builds revision 3/);
    expect(submit).toHaveBeenCalledTimes(1);
  });
});
