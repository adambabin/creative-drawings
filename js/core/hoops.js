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

// A long hoop can be shown lying on its side (landscape), for designs that are wider than tall.
// The design is then drawn the way it will be looked at, and turned a quarter turn when it is
// exported, because on the machine the hoop is always upright. Seen on screen, the hoop is turned
// clockwise: its top end points to the right.
export const canTurn = (hoopId) => getHoop(hoopId).multi;
// design coordinates of a turned hoop -> coordinates of the hoop as it sits on the machine, and back
export const toHoop = (p) => ({ ...p, x: p.y, y: -p.x });
export const fromHoop = (p) => ({ ...p, x: -p.y, y: p.x });

// Resolve a hoop into absolute rectangles.
//  spacing: distance between neighbouring positions (0.1 mm), defaults to the hoop's own value
//  margin:  safety margin kept free inside every 100 x 100 window (0.1 mm)
//  turned:  the hoop lies on its side (see above); the positions then run from right to left
export function hoopGeometry(hoopId, { spacing, margin = 10, turned = false } = {}) {
  const hoop = getHoop(hoopId);
  const sp = hoop.multi ? (spacing ?? hoop.spacing) : 0;
  turned = !!turned && hoop.multi;
  const hw = (turned ? hoop.fieldH : hoop.fieldW) / 2, hh = (turned ? hoop.fieldW : hoop.fieldH) / 2;
  const fields = hoop.positions.map((p, index) => {
    const cx = turned && p.step ? -p.step * sp : 0, cy = turned ? 0 : p.step * sp;
    return {
      index, id: p.id, label: p.label, cx, cy,
      // full machine window
      fx0: cx - hw, fy0: cy - hh, fx1: cx + hw, fy1: cy + hh,
      // usable window (inside the safety margin)
      x0: cx - hw + margin, y0: cy - hh + margin, x1: cx + hw - margin, y1: cy + hh - margin,
      halfW: hw - margin, halfH: hh - margin,
    };
  });
  const span = (x0, y0, x1, y1) => ({
    x0: Math.min(...fields.map((f) => f[x0])), y0: Math.min(...fields.map((f) => f[y0])),
    x1: Math.max(...fields.map((f) => f[x1])), y1: Math.max(...fields.map((f) => f[y1])),
  });
  return {
    hoop, fields, margin, spacing: sp, turned,
    outer: span('fx0', 'fy0', 'fx1', 'fy1'),
    area: span('x0', 'y0', 'x1', 'y1'),
  };
}
