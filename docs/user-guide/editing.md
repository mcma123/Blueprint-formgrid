# Continue a design by hand

The agent drafts a design; you can carry on editing it yourself at any point, or switch back to
the chat. Every manual change is a **pending edit**, drawn as a preview labelled "Preview — not
built". Nothing changes until you press **Apply & rebuild**. The engine then rebuilds the design,
measures it and validates it as a new revision; the previous revision stays in History.

## Where to start

Click **Edit design** in the 3D view's toolbar (next to Measure). What opens depends on the design:

| Design                                                         | Editor                                                                 |
| -------------------------------------------------------------- | ---------------------------------------------------------------------- |
| Free-form part (`form`, what the agent drafts for most shapes) | Step list beside the 3D view, with a live preview and a move gizmo     |
| Fixed-type part or assembly (box, enclosure, plate, …)         | Handles on the model, typed sizes, assembly moves, quantities in Parts |
| Free-form building                                             | Architecture → **Edit design**: element list, plan and inspector       |
| Room-layout building                                           | Architecture → **Edit design**: the room plan, plus **Make free-form** |

The Edit button is only shown to owners and editors, and only on the current revision.

## Free-form parts

A free-form part is a list of steps that build **one solid**, in order. The first step creates it;
each later step **adds** to it, **cuts** it or keeps only the **intersection**.

- **Select a step** to open its values and see it in the view: additions are blue, cuts red.
- **Type values:** sizes, positions, diameters, angles, and profiles of lines and arcs (each arc is
  given by a point it passes through).
- **Drag the arrows** of the gizmo to move the selected step. It snaps to 1 mm.
- **Fillet, chamfer and shell** need points on the model. Press **Pick a point on the model**, then
  click the edge or face. Press Esc to stop picking.
- **Add, reorder, duplicate or delete steps** with the step list's buttons.
- **Problems** are shown on the step at fault, and Apply stays disabled until they are fixed.

## Free-form buildings

- **Left: the elements** of the chosen level, plus spaces and openings. **Add element** inserts a
  wall, curved or ring wall, slab, column, dome, drum, box or tapering tower. The **+** next to the
  level list adds a level on top.
- **Centre: the plan** (north up, metres).
  - Drag an element to move it.
  - Drag a **white point** to reshape a wall or outline, or a **blue diamond** to bend an arc.
  - Drag a circle's outer handle to change its radius.
  - Slide doors and windows along their wall.
  - Steps snap to 50 mm; hold **Shift** for 1 mm.
- **Right: the inspector**, with exact values:
  - name, role, level, material;
  - thickness, height, base, radius, rise;
  - every point of a path (straight or arc);
  - a revolved profile in radius and height;
  - loft sections and cuts.
    For walls, **Add door / Add window** places one in the middle of the wall's longest straight or
    curved piece.
- **Problems** turn the item red, with the reason. For example, an opening that runs past the end
  of its wall or across a corner, or a dome thicker than its rise.

## Room-layout buildings → free-form

A building laid out from a room list keeps its room plan editor: move rooms, drag walls, add rooms
and openings. To reshape it beyond rectangles (curve a wall, add a dome), press **Make free-form**.
It becomes an equivalent free-form building:

- exterior walls as one ring;
- interior walls, rooms, openings, slab and roof as before;
- the same room areas, measured by the engine.

Then edit it freely. Applying it builds a new revision; the room-based revision stays in History.

## Chat or hand?

Both work on the same design. The agent always starts from the current revision, so you can
alternate:

- ask the agent for a big change;
- fine-tune by hand;
- ask the agent again ("make the dome taller") or keep editing.
