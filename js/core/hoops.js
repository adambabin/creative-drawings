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

// The hoop can be looked at from four sides, so a design can be drawn the way it will be read
// whichever way the hoop goes onto the fabric. `turn` counts the quarter turns, clockwise, that the
// hoop is turned on screen:
//   0  upright, as it sits on the machine: the side that clips onto the machine is on the left
//   1  lying on its side: machine side on top, the hoop's top end on the right
//   2  upside down: machine side on the right, top end at the bottom
//   3  lying on its other side: machine side at the bottom, top end on the left
// The design is turned back when it is exported, because on the machine the hoop is always upright.
export const turnOf = (t) => (t === true ? 1 : ((Math.round(Number(t) || 0) % 4) + 4) % 4);
export const MACHINE_SIDE = ['left', 'top', 'right', 'bottom'];
export const canTurn = (hoopId) => !!getHoop(hoopId); // every hoop: where its machine side is matters for all of them
// design coordinates of a turned hoop -> coordinates of the hoop as it sits on the machine, and back
export function toHoop(p, turn = 1) {
  switch (turnOf(turn)) {
    case 1: return { ...p, x: p.y, y: 0 - p.x }; // 0 - v: no negative zero
    case 2: return { ...p, x: 0 - p.x, y: 0 - p.y };
    case 3: return { ...p, x: 0 - p.y, y: p.x };
    default: return { ...p };
  }
}
export const fromHoop = (p, turn = 1) => toHoop(p, 4 - turnOf(turn));

// Resolve a hoop into absolute rectangles.
//  spacing: distance between neighbouring positions (0.1 mm), defaults to the hoop's own value
//  margin:  safety margin kept free inside every 100 x 100 window (0.1 mm)
//  turned:  how the hoop is turned on screen (see above; true = 1)
// The result has turn (0-3), side (where the machine side is on screen) and turned (lying on its side).
export function hoopGeometry(hoopId, { spacing, margin = 10, turned = false } = {}) {
  const hoop = getHoop(hoopId);
  const sp = hoop.multi ? (spacing ?? hoop.spacing) : 0;
  const turn = turnOf(turned);
  const lying = turn % 2 === 1;
  const hw = (lying ? hoop.fieldH : hoop.fieldW) / 2, hh = (lying ? hoop.fieldW : hoop.fieldH) / 2;
  const fields = hoop.positions.map((p, index) => {
    const { x: cx, y: cy } = fromHoop({ x: 0, y: p.step * sp || 0 }, turn);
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
    hoop, fields, margin, spacing: sp, turn, side: MACHINE_SIDE[turn], turned: lying,
    outer: span('fx0', 'fy0', 'fx1', 'fy1'),
    area: span('x0', 'y0', 'x1', 'y1'),
  };
}
