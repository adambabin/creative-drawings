"""Cross-check this app's PES and DST writers against pyembroidery (pip install pyembroidery).

Usage:  node tests/tools/gen_cases.mjs /tmp/cases && python3 tests/tools/crosscheck.py /tmp/cases [real.pes ...]

For every generated case it
 (1) writes the same stitches with pyembroidery and compares the files byte for byte, apart from
     the places where this app deliberately follows Brother's own files instead (listed below);
 (2) reads the app's PES file back with pyembroidery and compares every stitch position with the
     design, counted from the top-left corner of the design box as Brother machines do;
 (3) does the same for the DST file, and compares its stitch records byte for byte.

Where the PES files differ from pyembroidery's, on purpose:
 * pyembroidery counts stitch positions from wherever the design was drawn. Brother's own files
   count them from the top-left corner of the design box. So the reference is written from the
   design moved to that corner; the app must produce the same bytes wherever the design sits.
 * the hoop field of the header: 0 when the design fits 100 x 100 mm (pyembroidery: always 1);
 * the move after a colour change carries the "jump" flag 0x10, a move inside a colour the "trim"
   flag 0x20, as in Brother's files (pyembroidery: 0x20 for both).

Any further arguments are real PES files (for example ones made by Brother software). For those it
checks the layout rule the writer relies on: read from the top-left corner of the box named in the
header, every stitch lies inside that box.
"""
import glob, io, json, struct, sys
import pyembroidery
from pyembroidery import EmbPattern, EmbThread
from pyembroidery.EmbThreadPec import get_thread_set

STITCH, JUMP, COLOR_CHANGE, END = 0, 1, 5, 4
case_dir = sys.argv[1]
palette = get_thread_set()
failures = 0


def fail(*a):
    global failures
    failures += 1
    print(*a)


def pec_offset(b):
    return 8 if b[:8] == b"#PEC0001" else struct.unpack_from("<I", b, 8)[0]


def brotherise(ref):
    """Apply the deliberate differences to a file written by pyembroidery."""
    b = bytearray(ref)
    pec = pec_offset(b)
    if pec > 22:  # full file: hoop size field
        w, h = struct.unpack_from("<hh", b, pec + 520)
        struct.pack_into("<H", b, 12, 0 if (w <= 1000 and h <= 1000) else 1)
    pos = pec + 532
    after_color = False
    while pos < len(b):
        v1 = b[pos]
        if v1 == 0xFF:
            break
        if v1 == 0xFE and b[pos + 1] == 0xB0:
            pos += 3
            after_color = True
            continue
        if v1 & 0x80:
            if after_color and v1 & 0x20:
                b[pos] = (v1 & ~0x20) | 0x10
            pos += 2
        else:
            pos += 1
        v2 = b[pos]
        if v2 & 0x80:
            if after_color and v2 & 0x20:
                b[pos] = (v2 & ~0x20) | 0x10
            pos += 2
        else:
            pos += 1
        if not (v1 & 0x80 and v1 & 0x30):
            after_color = False  # a stitch: the move after the colour change is over
    return bytes(b)


def s12(v):
    v &= 0xFFF
    return v - 0x1000 if v > 0x7FF else v


def box_check(path):
    """Read a PES file from the top-left corner of its header box: are all stitches inside it?"""
    b = open(path, "rb").read()
    pec = pec_offset(b)
    blk = pec + 512
    w, h = struct.unpack_from("<hh", b, blk + 8)
    w1, w2 = struct.unpack_from(">HH", b, blk + 16)
    if (w1 & 0xF000) != 0x9000 or (w2 & 0xF000) != 0x9000:
        return None, "no start values in front of the stitch list"
    x, y = w1 & 0xFFF, w2 & 0xFFF
    pos = blk + 20
    xs, ys = [], []
    while pos + 1 < len(b):
        v1, v2 = b[pos], b[pos + 1]
        pos += 2
        if v1 == 0xFF:
            break
        if v1 == 0xFE and v2 == 0xB0:
            pos += 1
            continue
        move = False
        if v1 & 0x80:
            move = move or bool(v1 & 0x30)
            dx = s12((v1 << 8) | v2)
            v2 = b[pos]
            pos += 1
        else:
            dx = v1 - 128 if v1 > 63 else v1
        if v2 & 0x80:
            move = move or bool(v2 & 0x30)
            dy = s12((v2 << 8) | b[pos])
            pos += 1
        else:
            dy = v2 - 128 if v2 > 63 else v2
        x += dx
        y += dy
        if not move:
            xs.append(x)
            ys.append(y)
    if not xs:
        return None, "no stitches"
    inside = min(xs) >= -2 and min(ys) >= -2 and max(xs) <= w + 2 and max(ys) <= h + 2
    return inside, "box %dx%d, stitches x %d..%d y %d..%d" % (w, h, min(xs), max(xs), min(ys), max(ys))


cases = sorted(glob.glob(case_dir + "/case*.json"))
for path in cases:
    data = json.load(open(path))
    left, top, right, bottom = data["bounds"]
    # the design moved to the top-left corner of its box
    pattern = EmbPattern()
    for x, y, cmd in data["cmds"]:
        pattern.add_stitch_absolute(cmd, x - left, y - top)
    for idx in data["colors"]:
        t = EmbThread()
        t.set(palette[idx])
        pattern.add_thread(t)
    pattern.metadata("name", data["name"])
    for suffix, settings in ((".pes", {"encode": False}), (".trunc.pes", {"encode": False, "truncated": True})):
        ref = io.BytesIO()
        pyembroidery.write_pes(pattern, ref, settings)
        want = brotherise(ref.getvalue())
        mine = open(path.replace(".json", suffix), "rb").read()
        if want != mine:
            first = next((i for i in range(min(len(want), len(mine))) if want[i] != mine[i]), None)
            fail("BYTES DIFFER", path, suffix, "len", len(want), len(mine), "first diff at", first)
    # read back: positions counted from the top-left corner of the box
    back = pyembroidery.read_pes(path.replace(".json", ".pes"))
    want = [(x - left, y - top) for x, y, cmd in data["cmds"] if cmd == STITCH]
    got = [(s[0], s[1]) for s in back.stitches if s[2] == pyembroidery.STITCH]
    if want != got:
        fail("STITCHES DIFFER", path, len(want), len(got))
    xs = [p[0] for p in got]
    ys = [p[1] for p in got]
    if (min(xs), min(ys), max(xs), max(ys)) != (0, 0, right - left, bottom - top):
        fail("NOT IN ITS BOX", path, (min(xs), min(ys), max(xs), max(ys)), (right - left, bottom - top))
    inside, why = box_check(path.replace(".json", ".pes"))
    if not inside:
        fail("BOX CHECK", path, why)
    # the same colour twice in a row is how PEC stores a plain stop; the reader folds those together
    want_colors = [palette[i].color & 0xFFFFFF for n, i in enumerate(data["colors"]) if n == 0 or data["colors"][n - 1] != i]
    got_colors = [t.color & 0xFFFFFF for t in back.threadlist]
    if want_colors != got_colors:
        fail("COLORS DIFFER", path, want_colors, got_colors)

    # ---- DST: the same records written by pyembroidery, and the app's file read back
    dpat = EmbPattern()
    x = y = 0
    for dx, dy, kind in data["dst"]:
        x += dx
        y += dy
        dpat.add_stitch_absolute(kind, x, y)
    ref = io.BytesIO()
    pyembroidery.write_dst(dpat, ref, {"encode": False})
    mine = open(path.replace(".json", ".dst"), "rb").read()
    if ref.getvalue()[512:] != mine[512:]:
        fail("DST RECORDS DIFFER", path, len(ref.getvalue()), len(mine))
    head = dict(line.split(":", 1) for line in mine[:512].split(b"\x1a")[0].decode("ascii").split("\r") if ":" in line)
    recs = data["dst"]
    xs, ys, x, y = [0], [0], 0, 0
    for dx, dy, kind in recs:
        x += dx
        y += dy
        xs.append(x)
        ys.append(y)
    want_head = {"ST": len(recs), "CO": sum(1 for r in recs if r[2] == COLOR_CHANGE), "+X": max(xs), "-X": -min(xs), "+Y": -min(ys), "-Y": max(ys), "AX": x, "AY": -y}
    got_head = {k: int(head[k].replace(" ", "")) for k in want_head}
    if want_head != got_head or len(mine) != 512 + 3 * len(recs) or mine[len(head_bytes := mine[:512].split(b"\x1a")[0])] != 0x1A:
        fail("DST HEADER DIFFERS", path, want_head, got_head)
    dback = pyembroidery.read_dst(path.replace(".json", ".dst"))
    want = [(x, y) for x, y, cmd in data["cmds"] if cmd == STITCH]
    got = [(s[0], s[1]) for s in dback.stitches if s[2] == pyembroidery.STITCH]
    if want != got:
        fail("DST STITCHES DIFFER", path, len(want), len(got))
    if sum(1 for s in dback.stitches if s[2] == pyembroidery.COLOR_CHANGE) != len(data["colors"]) - 1:
        fail("DST STOPS DIFFER", path)

print("%d cases checked, %d failures" % (len(cases), failures))

real = sys.argv[2:]
if real:
    ok = bad = skipped = 0
    for p in real:
        try:
            inside, why = box_check(p)
        except Exception as e:  # not a PES file, or cut short
            inside, why = None, str(e)
        if inside is None:
            skipped += 1
        elif inside:
            ok += 1
        else:
            bad += 1
            print("OUTSIDE ITS BOX", p, why)
    print("%d real files: %d have every stitch inside the header box, %d do not, %d skipped (no stitches)" % (len(real), ok, bad, skipped))
    failures += bad
sys.exit(1 if failures else 0)
