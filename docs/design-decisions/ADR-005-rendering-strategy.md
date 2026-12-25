# ADR-005: Rendering strategy

- Status: Accepted (2026-12-22)

## Decision

1. **Primary viewer (Phase 1):** our own **Three.js / React Three Fiber** viewport, loading the **GLB** exported by the worker for the current revision. SolidCraft GLB export is verified. This gives us full control over the blueprint themes, selection, camera persistence and stale-artifact protection (§14.4).
2. **Embedded SolidCraft editor (Phase 1.12 option, Phase 2 editing):** the official web build, **self-hosted under our own origin**, because its control API (`frame.contentWindow.solidcraft`, `document.export/import/saved`) is same-origin only and has no postMessage protocol. Designs move host ↔ editor as JSON text and are saved back as a new revision through the job pipeline.
3. **IFC (Phase 3):** That Open components + web-ifc, or GLB/fragments derived by the BIM worker.
4. **Drawings:** SVG produced from geometry (SolidCraft `drawing.*` for mechanical parts, derived from IFC for buildings). Never AI images.
5. Coordinates: engines are Z-up. SolidCraft 0.69.1 GLB export already puts the glTF Z-up → Y-up rotation (−90° about X) and the mm → m scale on its root node, so the viewer adds no transform; it reads that root matrix to report picks in CAD millimetres. (Corrected 2026-12-25: the Phase 1 viewer rotated a second time, which laid parts on their side; found by the headless UI check.)

## Consequences

- Two viewing paths to maintain, but the GLB viewer works even if the embed changes upstream.
