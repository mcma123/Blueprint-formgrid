import { useCallback, useEffect, useState } from "react";

/**
 * Pending canvas edits (Phase 8) as an undo/redo history of states. Nothing here is a design:
 * the states are proposals until Apply sends them to the backend, which validates them and has
 * the engine rebuild. The history is cleared when `resetKey` changes (a new revision arrived).
 */
export interface EditHistory<T> {
  value: T;
  labels: string[];
  count: number;
  canUndo: boolean;
  canRedo: boolean;
  push: (next: T, label: string) => void;
  /** Replace the latest step (a drag in progress) instead of adding one. */
  replace: (next: T, label: string) => void;
  undo: () => void;
  redo: () => void;
  discard: () => void;
}

export function useEditHistory<T>(base: T, resetKey: string): EditHistory<T> {
  const [state, setState] = useState<{ steps: { v: T; label: string }[]; at: number; key: string }>(
    { steps: [], at: 0, key: resetKey },
  );
  // A new base (new revision, or a different project) starts a fresh history.
  useEffect(() => {
    setState((s) => (s.key === resetKey ? s : { steps: [], at: 0, key: resetKey }));
  }, [resetKey]);
  const live = state.key === resetKey ? state : { steps: [], at: 0, key: resetKey };
  const value = live.at > 0 ? live.steps[live.at - 1]!.v : base;

  const push = useCallback(
    (next: T, label: string) =>
      setState((s) => {
        const steps = [...s.steps.slice(0, s.at), { v: next, label }];
        return { ...s, steps, at: steps.length };
      }),
    [],
  );
  const replace = useCallback(
    (next: T, label: string) =>
      setState((s) => {
        if (s.at === 0) return { ...s, steps: [{ v: next, label }], at: 1 };
        const steps = [...s.steps.slice(0, s.at - 1), { v: next, label }];
        return { ...s, steps, at: steps.length };
      }),
    [],
  );
  const undo = useCallback(() => setState((s) => ({ ...s, at: Math.max(0, s.at - 1) })), []);
  const redo = useCallback(
    () => setState((s) => ({ ...s, at: Math.min(s.steps.length, s.at + 1) })),
    [],
  );
  const discard = useCallback(() => setState((s) => ({ ...s, steps: [], at: 0 })), []);
  return {
    value,
    labels: live.steps.slice(0, live.at).map((s) => s.label),
    count: live.at,
    canUndo: live.at > 0,
    canRedo: live.at < live.steps.length,
    push,
    replace,
    undo,
    redo,
    discard,
  };
}
