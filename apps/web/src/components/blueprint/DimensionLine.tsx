/** A drafting dimension line with arrowheads and a value label, in SVG user units. */
export function DimensionLine({
  x1,
  y1,
  x2,
  y2,
  label,
  offset = 0,
  color = "currentColor",
  className,
}: {
  x1: number;
  y1: number;
  x2: number;
  y2: number;
  label: string;
  offset?: number;
  color?: string;
  className?: string;
}) {
  const horizontal = Math.abs(y2 - y1) < Math.abs(x2 - x1);
  const ox = horizontal ? 0 : offset;
  const oy = horizontal ? offset : 0;
  const mx = (x1 + x2) / 2 + ox;
  const my = (y1 + y2) / 2 + oy;
  const a = 5;
  return (
    <g className={className} stroke={color} fill="none" strokeWidth={0.8}>
      <line
        x1={x1}
        y1={y1}
        x2={x1 + ox * 1.15}
        y2={y1 + oy * 1.15}
        strokeDasharray="2 2"
        opacity={0.6}
      />
      <line
        x1={x2}
        y1={y2}
        x2={x2 + ox * 1.15}
        y2={y2 + oy * 1.15}
        strokeDasharray="2 2"
        opacity={0.6}
      />
      <line x1={x1 + ox} y1={y1 + oy} x2={x2 + ox} y2={y2 + oy} />
      {horizontal ? (
        <>
          <path
            d={`M${x1 + ox + a} ${y1 + oy - a / 2} L${x1 + ox} ${y1 + oy} L${x1 + ox + a} ${y1 + oy + a / 2}`}
          />
          <path
            d={`M${x2 + ox - a} ${y2 + oy - a / 2} L${x2 + ox} ${y2 + oy} L${x2 + ox - a} ${y2 + oy + a / 2}`}
          />
        </>
      ) : (
        <>
          <path
            d={`M${x1 + ox - a / 2} ${y1 + oy + a} L${x1 + ox} ${y1 + oy} L${x1 + ox + a / 2} ${y1 + oy + a}`}
          />
          <path
            d={`M${x2 + ox - a / 2} ${y2 + oy - a} L${x2 + ox} ${y2 + oy} L${x2 + ox + a / 2} ${y2 + oy - a}`}
          />
        </>
      )}
      <text
        x={mx}
        y={my - (horizontal ? 5 : 0)}
        dx={horizontal ? 0 : 6}
        fill={color}
        stroke="none"
        fontSize={9}
        textAnchor={horizontal ? "middle" : "start"}
        style={{ fontFamily: "var(--font-data)" }}
      >
        {label}
      </text>
    </g>
  );
}

export function CoordMarker({
  x,
  y,
  label,
  color = "currentColor",
}: {
  x: number;
  y: number;
  label: string;
  color?: string;
}) {
  return (
    <g stroke={color} fill="none" strokeWidth={0.8}>
      <circle cx={x} cy={y} r={4} />
      <line x1={x - 9} y1={y} x2={x + 9} y2={y} />
      <line x1={x} y1={y - 9} x2={x} y2={y + 9} />
      <text
        x={x + 8}
        y={y - 7}
        fill={color}
        stroke="none"
        fontSize={8}
        style={{ fontFamily: "var(--font-data)" }}
      >
        {label}
      </text>
    </g>
  );
}
