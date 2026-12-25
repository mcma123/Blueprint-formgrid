/**
 * Frontend interaction tests (jsdom). Convex hooks are replaced with test doubles so the UI
 * logic can be exercised without a backend; the backend itself is covered by tests/convex
 * and the live smoke test (infrastructure/scripts/e2e-smoke.ts).
 */
import { afterEach, describe, expect, it, vi } from "vitest";
import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import { MemoryRouter, Route, Routes } from "react-router";
import { useState } from "react";

const authState = { isAuthenticated: false, isLoading: false };
const createProject = vi.fn();
vi.mock("convex/react", () => ({
  useConvexAuth: () => authState,
  useMutation: () => createProject,
  useAction: () => vi.fn(),
}));

import { PromptComposer } from "../src/components/PromptComposer";
import { Tabs } from "../src/components/ui/Tabs";
import { projectNameFromPrompt, takePending } from "../src/lib/pendingPrompt";
import { checkAttachment } from "../src/lib/startDesign";

afterEach(() => {
  cleanup();
  sessionStorage.clear();
  createProject.mockReset();
});

function renderComposer() {
  return render(
    <MemoryRouter initialEntries={["/"]}>
      <Routes>
        <Route path="/" element={<PromptComposer />} />
        <Route path="/signin" element={<p>sign-in page</p>} />
      </Routes>
    </MemoryRouter>,
  );
}

describe("hero prompt composer", () => {
  it("refuses an empty prompt with a visible message", () => {
    renderComposer();
    fireEvent.click(screen.getByRole("button", { name: /generate/i }));
    expect(screen.getByRole("alert").textContent).toMatch(/describe what you want/i);
  });

  it("keeps a signed-out prompt across the sign-in round trip", () => {
    renderComposer();
    fireEvent.change(screen.getByLabelText(/describe your design/i), {
      target: { value: "Design a Pi enclosure" },
    });
    fireEvent.change(screen.getByLabelText(/quality/i), { target: { value: "fine" } });
    fireEvent.click(screen.getByRole("button", { name: /generate/i }));
    expect(screen.getByText("sign-in page")).toBeTruthy();
    expect(createProject).not.toHaveBeenCalled();
    expect(takePending()).toMatchObject({
      prompt: "Design a Pi enclosure",
      meshQuality: "fine",
      category: "electronics_enclosure",
    });
  });

  it("disables attachments until signed in", () => {
    renderComposer();
    for (const b of screen.getAllByRole("button", {
      name: /reference image|cad file|drawing or sketch/i,
    })) {
      expect((b as HTMLButtonElement).disabled).toBe(true);
    }
  });

  it("offers architecture as a real, selectable project type (Phase 3 IFC pipeline)", () => {
    renderComposer();
    const opts = screen.getAllByRole("option", { name: /architecture/i }) as HTMLOptionElement[];
    expect(opts).toHaveLength(1);
    expect(opts[0]!.disabled).toBe(false);
    expect(opts[0]!.value).toBe("architectural");
  });
});

describe("tabs", () => {
  function Harness() {
    const [v, setV] = useState<"a" | "b" | "c">("a");
    return (
      <Tabs
        label="t"
        value={v}
        onChange={setV}
        items={[
          { id: "a", label: "A" },
          { id: "b", label: "B" },
          { id: "c", label: "C" },
        ]}
      />
    );
  }
  it("moves with arrow keys and marks the selected tab", () => {
    render(<Harness />);
    const a = screen.getByRole("tab", { name: "A" });
    fireEvent.keyDown(a, { key: "ArrowLeft" });
    expect(screen.getByRole("tab", { name: "C" }).getAttribute("aria-selected")).toBe("true");
    fireEvent.keyDown(screen.getByRole("tab", { name: "C" }), { key: "ArrowRight" });
    expect(screen.getByRole("tab", { name: "A" }).getAttribute("aria-selected")).toBe("true");
  });
});

describe("helpers", () => {
  it("derives a project name from a prompt", () => {
    expect(
      projectNameFromPrompt("Design an enclosure for a Raspberry Pi with vents and holes"),
    ).toBe("Enclosure for a Raspberry Pi");
  });
  it("checks attachments before upload", () => {
    expect(checkAttachment(new File(["x"], "a.png"))).toBeNull();
    expect(checkAttachment(new File(["x"], "a.exe"))).toMatch(/only images/);
    expect(checkAttachment(new File([], "a.png"))).toMatch(/empty/);
  });
});
