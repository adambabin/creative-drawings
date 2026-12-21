// Hoop definitions. Units are 0.1 mm; the hoop centre is the design origin (0, 0).
//
// The Brother SA434 / EF71 multi-position hoop gives a 100 x 172 mm area on machines whose own
// stitch field is 100 x 100 mm (SE700 and other 4"x4" models). The hoop clips onto the machine in
// three places; each one puts a different 100 x 100 mm window of the hoop under the needle.
// The windows are 36 mm apart, so neighbours overlap by 64 mm.

export const HOOPS = [
  {
    id: 'sa434',
    name: 'Multi-position 4" × 6.75" — SA434 / EF71 (100 × 172 mm)',
    short: 'SA434 / EF71 multi-position',
    multi: true,
    fieldW: 1000,
    fieldH: 1000,
    spacing: 360,
    positions: [
      { id: 'top', label: 'Top', step: -1 },
      { id: 'middle', label: 'Middle', step: 0 },
      { id: 'bottom', label: 'Bottom', step: 1 },
    ],
  },
  {
    id: '4x4',
    name: 'Standard 4" × 4" (100 × 100 mm)',
    short: 'Standard 4" × 4"',
    multi: false,
    fieldW: 1000,
    fieldH: 1000,
    spacing: 0,
    positions: [{ id: 'center', label: 'Center', step: 0 }],
  },
];

export const getHoop = (id) => HOOPS.find((h) => h.id === id) || HOOPS[0];

// Resolve a hoop into absolute rectangles.
//  spacing: distance between neighbouring positions (0.1 mm), defaults to the hoop's own value
//  margin:  safety margin kept free inside every 100 x 100 window (0.1 mm)
export function hoopGeometry(hoopId, { spacing, margin = 10 } = {}) {
  const hoop = getHoop(hoopId);
  const sp = hoop.multi ? (spacing ?? hoop.spacing) : 0;
  const hw = hoop.fieldW / 2, hh = hoop.fieldH / 2;
  const fields = hoop.positions.map((p, index) => {
    const cx = 0, cy = p.step * sp;
    return {
      index, id: p.id, label: p.label, cx, cy,
      // full machine window
      fx0: cx - hw, fy0: cy - hh, fx1: cx + hw, fy1: cy + hh,
      // usable window (inside the safety margin)
      x0: cx - hw + margin, y0: cy - hh + margin, x1: cx + hw - margin, y1: cy + hh - margin,
      halfW: hw - margin, halfH: hh - margin,
    };
  });
  const first = fields[0], last = fields[fields.length - 1];
  return {
    hoop, fields, margin, spacing: sp,
    outer: { x0: first.fx0, y0: first.fy0, x1: last.fx1, y1: last.fy1 },
    area: { x0: first.x0, y0: first.y0, x1: last.x1, y1: last.y1 },
  };
}
