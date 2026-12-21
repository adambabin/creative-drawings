"""Cross-check this app's PES writer against pyembroidery (pip install pyembroidery).

Usage:  node tests/tools/gen_cases.mjs /tmp/cases && python3 tests/tools/crosscheck.py /tmp/cases
For every case it (1) writes the same stitches with pyembroidery and compares the bytes, and
(2) reads the app's file back with pyembroidery and compares every stitch position.
"""
import glob, io, json, sys
import pyembroidery
from pyembroidery import EmbPattern, EmbThread
from pyembroidery.EmbThreadPec import get_thread_set

case_dir = sys.argv[1]
palette = get_thread_set()
failures = 0
cases = sorted(glob.glob(case_dir + "/case*.json"))
for path in cases:
    data = json.load(open(path))
    pattern = EmbPattern()
    for x, y, cmd in data["cmds"]:
        pattern.add_stitch_absolute(cmd, x, y)
    for idx in data["colors"]:
        t = EmbThread()
        t.set(palette[idx])
        pattern.add_thread(t)
    pattern.metadata("name", data["name"])
    for suffix, settings in ((".pes", {"encode": False}), (".trunc.pes", {"encode": False, "truncated": True})):
        ref = io.BytesIO()
        pyembroidery.write_pes(pattern, ref, settings)
        mine = open(path.replace(".json", suffix), "rb").read()
        if ref.getvalue() != mine:
            failures += 1
            a, b = ref.getvalue(), mine
            first = next((i for i in range(min(len(a), len(b))) if a[i] != b[i]), None)
            print("BYTES DIFFER", path, suffix, "len", len(a), len(b), "first diff at", first)
    # read back
    back = pyembroidery.read_pes(path.replace(".json", ".pes"))
    want = [(x, y) for x, y, cmd in data["cmds"] if cmd == 0]
    got = [(s[0], s[1]) for s in back.stitches if s[2] == pyembroidery.STITCH]
    if want != got:
        failures += 1
        print("STITCHES DIFFER", path, len(want), len(got))
    # the same colour twice in a row is how PEC stores a plain stop; the reader folds those together
    want_colors = [palette[i].color & 0xFFFFFF for n, i in enumerate(data["colors"]) if n == 0 or data["colors"][n - 1] != i]
    got_colors = [t.color & 0xFFFFFF for t in back.threadlist]
    if want_colors != got_colors:
        failures += 1
        print("COLORS DIFFER", path, want_colors, got_colors)
print("%d cases checked, %d failures" % (len(cases), failures))
sys.exit(1 if failures else 0)
