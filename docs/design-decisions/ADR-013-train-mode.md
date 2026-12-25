# ADR-013: Train mode — recreating existing drawings (Phase 7)

Status: accepted (2026-12-25)

## Decisions

1. **A recreation is an architectural project.** The uploaded drawing is its attachment, the
   recreation is built by the normal IFC pipeline, so permissions, sharing, storage, revisions
   and validation all apply unchanged. The uploader confirms their right to use the drawing.
2. **One extracted-plan format** (`@formgrid/recreate`): inside-wall room rectangles, openings,
   dimension strings and the outline, in drawing units, y up, each item with a confidence.
3. **Extraction paths** (BIM worker, `formgrid_bim.ingest`, untrusted input, size limits):
   - DXF (ezdxf): line work → enclosed faces; labels pick rooms; door/window blocks; DIMENSIONs;
     `$INSUNITS` gives the scale.
   - SVG: same geometry from lines/polygons/paths/rects; DOCTYPE/ENTITY refused.
   - IFC: IfcSpace footprints and door/window placements (already authoritative).
   - Raster (PNG/JPEG): the vision model (the configured model, or `TRAIN_VISION_MODEL`)
     only _reads_ labels, dimension strings and openings; geometry is measured from the pixels
     (thick wall lines, direction-aware gap bridging, enclosed regions); door/window kind comes
     from pixel evidence first. Vector PDF is not read yet.
4. **Scale** comes from the drawing's units, else from dimension strings that agree within 2 %;
   a dimension-derived scale must be confirmed (or overridden) by the user before building.
5. **Mapping** to a building specification: rooms expanded to wall centre lines by half the
   measured wall gaps (exterior thickness from the outline), shared lines snapped, openings onto
   the nearest room side. Every value a plan does not give (heights, roof, slab, unmeasurable
   walls) is a listed assumption.
6. **Accuracy**: each recreated room's IFC-measured net area against the drawing's room area
   (tolerance 2 %), opening positions, perimeters; against a confirmed specification, rooms by
   overlap and openings within max(100 mm, 1 % of the building extent).
7. **Verification**: a recreation is a draft until a person confirms the current revision.
   Confirmed pairs may be kept (with consent) as examples; held-out examples are re-read and
   scored by evaluation runs; the others are given to the architectural agent as reference.
   Export of the verified set for fine-tuning is opt-in with an explicit rights confirmation.

## Measured (2026-12-25)

Synthetic drawings of the reference buildings (packages/recreate/fixtures): DXF and SVG exact;
scan-like PNGs read by deepseek-v4.1-flash-1214 + pixel geometry: all rooms within 0.76 % of
the true areas, all openings found (mean position error 41–78 mm), score 1.00.

## Not done

- Vector PDF ingestion; title-block scale text ("1:100").
- Mechanical drawings (orthographic views → part specification).
- Accuracy on real-world scans: the held-out set so far is synthetic.
