# ADR-005: Rendering strategy

- Status: Accepted (2026-12-22)

## Decision

1. **Primary viewer (Phase 1):** our own **Three.js / React Three Fiber** viewport, loading the **GLB** exported by the worker for the current revision. SolidCraft GLB export is verified. This gives us full control over the blueprint themes, selection, camera persistence and stale-artifact protection (§14.4).
2. **Embedded SolidCraft editor (Phase 1.12 option, Phase 2 editing):** the official web build, **self-hosted under our own origin**, because its control API (`frame.contentWindow.solidcraft`, `document.export/import/saved`) is same-origin only and has no postMessage protocol. Designs move host ↔ editor as JSON text and are saved back as a new revision through the job pipeline.
3. **IFC (Phase 3):** That Open components + web-ifc, or GLB/fragments derived by the BIM worker.
4. **Drawings:** SVG produced from geometry (SolidCraft `drawing.*` for mechanical parts, derived from IFC for buildings). Never AI images.
5. Coordinates: engines are Z-up; the viewer rotates the scene root -90° about X (Three.js is Y-up). This is the only place the conversion happens.

## Consequences

- Two viewing paths to maintain, but the GLB viewer works even if the embed changes upstream.
