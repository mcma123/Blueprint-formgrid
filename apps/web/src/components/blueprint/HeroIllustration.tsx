import { CoordMarker, DimensionLine } from "./DimensionLine";

/**
 * Original technical line illustration: a two-axis robotic arm on a pedestal, drawn as
 * white line work with dimensions and coordinate markers. Lines draw in progressively and
 * the arm sweeps slowly; both stop under prefers-reduced-motion (§3.4).
 * Decorative only: it is not engineering data and is hidden from assistive technology.
 */
export function HeroIllustration({ className }: { className?: string }) {
  const w = "#ffffff";
  const d = (len: number, delay: number) =>
    ({ "--len": len, "--delay": `${delay}s` }) as React.CSSProperties;
  return (
    <svg
      viewBox="0 0 520 520"
      className={className}
      aria-hidden
      fill="none"
      stroke={w}
      strokeLinecap="round"
      strokeLinejoin="round"
    >
      {/* ground plane, isometric hatching */}
      <g opacity={0.35} strokeWidth={0.6}>
        {Array.from({ length: 9 }, (_, i) => (
          <line
            key={`a${i}`}
            x1={60 + i * 40}
            y1={470}
            x2={140 + i * 40}
            y2={430}
            className="draw"
            style={d(100, 0.1 * i)}
          />
        ))}
        <path d="M40 470 L480 470" className="draw" style={d(450, 0)} />
      </g>

      {/* pedestal */}
      <g strokeWidth={1.3}>
        <path d="M170 470 L170 430 L330 430 L330 470" className="draw" style={d(300, 0.2)} />
        <ellipse cx={250} cy={430} rx={80} ry={14} className="draw" style={d(520, 0.4)} />
        <path d="M205 430 L215 360 L285 360 L295 430" className="draw" style={d(260, 0.6)} />
        <ellipse cx={250} cy={360} rx={36} ry={7} className="draw" style={d(240, 0.8)} />
        {[0, 1, 2, 3, 4, 5].map((i) => (
          <circle
            key={i}
            cx={186 + i * 26}
            cy={452}
            r={3}
            className="draw"
            style={d(20, 0.9 + i * 0.05)}
          />
        ))}
      </g>

      {/* the moving arm, pivoting at the shoulder (250, 345) */}
      <g className="sweep" style={{ transformOrigin: "250px 345px" }} strokeWidth={1.3}>
        <circle cx={250} cy={345} r={22} className="draw" style={d(140, 1.0)} />
        <circle cx={250} cy={345} r={8} className="draw" style={d(60, 1.1)} />
        {/* upper arm */}
        <path d="M232 332 L178 196 L206 184 L268 330" className="draw" style={d(340, 1.2)} />
        <line
          x1={205}
          y1={300}
          x2={226}
          y2={292}
          opacity={0.5}
          className="draw"
          style={d(30, 1.4)}
        />
        <line
          x1={196}
          y1={260}
          x2={217}
          y2={252}
          opacity={0.5}
          className="draw"
          style={d(30, 1.45)}
        />
        {/* elbow */}
        <circle cx={192} cy={190} r={18} className="draw" style={d(120, 1.5)} />
        <circle cx={192} cy={190} r={6} className="draw" style={d(40, 1.55)} />
        {/* forearm */}
        <path d="M205 178 L322 120 L332 138 L210 204" className="draw" style={d(300, 1.6)} />
        <line
          x1={250}
          y1={164}
          x2={258}
          y2={180}
          opacity={0.5}
          className="draw"
          style={d(20, 1.8)}
        />
        {/* wrist + gripper */}
        <circle cx={328} cy={128} r={12} className="draw" style={d(80, 1.9)} />
        <path d="M338 120 L366 104 L372 114 L344 130" className="draw" style={d(110, 2.0)} />
        <path d="M366 104 L386 92 M372 114 L394 108" className="draw" style={d(60, 2.1)} />
        <CoordMarker x={386} y={98} label="TCP  x412 y188 z96" />
      </g>

      {/* dimensions and annotations */}
      <g opacity={0.85}>
        <DimensionLine x1={170} y1={486} x2={330} y2={486} offset={14} label="Ø 320" />
        <DimensionLine x1={140} y1={345} x2={140} y2={470} offset={-26} label="250" />
        <CoordMarker x={250} y={345} label="J1  0,0,250" />
        <CoordMarker x={192} y={190} label="J2" />
      </g>
      <g
        style={{ fontFamily: "var(--font-data)" }}
        fill={w}
        stroke="none"
        fontSize={9}
        opacity={0.8}
      >
        <text x={36} y={42}>
          ASSY-01 · 2-AXIS MANIPULATOR
        </text>
        <text x={36} y={56} opacity={0.7}>
          ILLUSTRATION · NOT TO SCALE
        </text>
      </g>
      <rect x={20} y={20} width={480} height={480} strokeWidth={0.8} opacity={0.45} />
      <path
        d="M20 40 h14 M40 20 v14 M500 40 h-14 M480 20 v14 M20 480 h14 M40 500 v-14 M500 480 h-14 M480 500 v-14"
        strokeWidth={1.2}
      />
    </svg>
  );
}
