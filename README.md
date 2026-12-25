# Split Stitch Studio

A free embroidery design tool that runs entirely in the browser. Draw a design, edit it stitch by
stitch, and export Brother **PES** files, including **split files for the SA434 / EF71
multi-position hoop** on 4" × 4" machines such as the Brother SE700.

**Open the app:** https://adambabin.github.io/creative-drawings/ (once GitHub Pages is switched on, see below)

Nothing is uploaded anywhere: designs stay in the browser (autosaved) and in the files you download.

## What it does

- **Draw**: lines, filled shapes, freehand, boxes, ovals and lettering. Shapes
  become stitches immediately. Shapes are filled with a **fill stitch** (rows of short stitches)
  or **satin** (long glossy stitches from edge to edge), or outlined with a running stitch, a
  triple stitch or a satin column, with underlay, pull compensation and tie-in / tie-off stitches.
- **Lettering**: ten digitised **embroidery fonts** (sans, serif, capitals, scripts, handwriting,
  and a tiny one for small print), in which every letter is sewn as satin columns that follow its
  strokes, with underlay. Several come in a second cut made for small letters, picked
  automatically from the letter height. Seven ordinary outline fonts can be filled with stitches
  too.
- **Trace a picture**: a PNG or JPEG is turned into stitched parts automatically. Thin strokes
  become centre-line stitching that is sewn without jumps where lines meet, solid areas become
  filled shapes, and each colour is matched to the closest thread. Choose the number of colours,
  the size, and fill stitch or satin; every traced part stays editable. The parts are put in a
  short sewing route: where a picture holds several drawings, each one is finished before the
  next, so the jumps to trim stay short (*View → Show jumps between parts* draws them).
- **Optimize sewing order**: one button (above the *Sew order* list, and in the *View* menu) puts
  the parts of any design in a better order. Parts with the same thread are sewn together where
  that is possible, and the jumps between parts are made as short as they can be: lines are
  started at their nearer end, and a part whose lines are scattered over the design is sewn where
  its lines are. No stitch moves, colours that lie on top of each other keep their order, and
  Undo brings the old order back.
- **Edit individual stitches**: pick the *Stitches* tool to drag needle points, select several, add,
  delete, nudge by 0.1 mm, turn a stitch into a jump, split a part in two, or "punch" stitches one
  click at a time.
- **Reshape**: move, add and remove outline points; resize, rotate, flip; change thread colours
  (Brother 64-colour palette) and the sewing order.
- **Import**: PES and DST stitch files, and SVG artwork (converted to stitched shapes). A picture
  can also be shown under the hoop to draw over by hand.
- **Preview**: a stitch-out player shows the design sewing in order.
- **Export**: Brother PES files (or Tajima DST as an alternative), for the standard 4" × 4" hoop
  or split for the multi-position hoop. Every finished file is read back and checked before it
  can be downloaded.

## The multi-position hoop (SA434 / EF71, 100 × 172 mm)

The machine can only sew 100 × 100 mm at a time. The hoop attaches in three positions (Top, Middle,
Bottom), each putting a different 100 × 100 mm window of the hoop under the needle; the windows
are 36 mm apart.

On screen, the grey bar with round pegs marked **Machine side** is the side of the hoop that clips
onto the machine's embroidery arm (the left side of the upright hoop), so you can see which way
round the design sits on the real hoop.

When you export, the app:

1. gives every part of the design to a hoop position whose window contains it, cutting parts that
   are too tall for one window inside the area two windows share (with a 1 mm overlap),
2. orders the files so the hoop moves as few times as possible while overlapping parts still sew
   in their original order,
3. writes **one file per hoop position**, plus a printable stitch-out guide.

Brother machines centre every design they load. So that each file lands in exactly the right place,
each one starts with two small **positioning tacks** in opposite corners of its 100 × 100 mm window.
That makes every file exactly 98 × 98 mm, which is the size the machine should show for each of
them, and keeps the sections lined up. The tacks are a colour step of their own, in a different
colour from the stitching that follows (Silver, or Gray), so the machine stops after them and you
can snip the thread between them; there is no need to change thread for them. Do not move or
resize the pattern on the machine screen. The tacks can be switched off; the guide then lists how
far to move each pattern by hand.

**Always sew a test on scrap fabric first.** If sections come out slightly apart or overlapping on
your machine, adjust *Distance between positions* under *Hoop fine-tuning* in the export window.

### Portrait or landscape, and which way round

For a design that is wider than it is tall, set **Hoop view** to **Landscape** in the Design panel.
The hoop is then drawn lying down, and you draw the design the right way up.

The hoop goes onto different things in different ways, so **Machine side** in the Design panel
lets you look at it from all four sides: with the side that clips onto the machine on the
**Left** (as it sits on the machine), at the **Top**, on the **Right** or at the **Bottom**
(*View → Turn the hoop a quarter turn* steps through them). This works for the 4" × 4" hoop too.
Pick the one where your design reads the right way up. The drawing stays as it is on screen when
the hoop turns; choose *Turn the design too* in the message that appears if it should turn with
the hoop.

Export turns the files back so they match the hoop on the machine, and says how the design sits
on the real hoop. The pictures in the export window and the stitch-out guide show the hoop
upright, as it sits on the machine.

## Export files and the file check

**PES** is the default. The machine sews a PES file from its stitch section, and Brother machines
read that section in a particular way: the size of the design box is in its header, the two values
in front of the stitch list say where the first stitch lies counted from the **top-left corner of
that box**, and the stitch list starts at that stitch. The files are written exactly like that
(as files made by Brother's own software are), with the hoop named in the header as 100 × 100 mm
when the design fits it. A file that counts its stitches from the centre instead still opens in
most viewers, but a machine can show it at half its size or not at all.

**DST** (Tajima) is offered as an alternative for when a PES file gives trouble. It holds the same
stitches and stops but no thread colours.

When a file is written:

- stitches shorter than 0.4 mm are left out and no stitch is sewn twice in the same hole;
- stitches longer than 12.1 mm are divided, and long moves are written as the move records the
  format provides (divided when one record cannot hold them);
- every change of thread, and the end of the positioning tacks, is a colour change the machine
  stops at.

**Dense spots.** Where the needle would go down more than 24 times within one square millimetre,
thread can pile up into a lump or a nest under the fabric. The export window warns about such
spots, **Show me** rings the spot on the design, and **Fix it** thins it in the files without
changing how the design looks (`js/core/density.js`): a needle hole the thread only passes
straight through is left out; a stitch that repeats its neighbour (the extra passes of a bold
line, or stitches lying closer together than the thread is thick) is left out together with the
stitch back; and where stitches fan out from one point, the ones too many stop up to 1.3 mm short
of it. The ends of every line and the outline of the design stay where they are, and the drawing
itself is not changed. A spot that is dense because parts of the design lie on top of each other
cannot be thinned away like this, and the window says so.

Then **every finished file is read back** from its bytes and compared with the design: header
values, size, number of stitches, every stitch position, colour blocks, that everything lies
inside the 100 × 100 mm the machine can sew, and that each file's stitches, placed where the
machine puts them, lie on the design (so the hoop positions line up). The result is shown in the
export window and in the stitch-out guide, and a file that fails cannot be downloaded.

The check shows that a file is laid out as documented and holds the right stitches. It cannot
show how a particular machine behaves: after loading a file, the machine should display the size
named in the guide and the whole picture. If it does not, do not sew that file.

## Getting files into Artspira

1. Export and save the `.pes` (or `.dst`) file(s) to your phone or tablet.
2. In Artspira open **My Creations**, tap **+** and choose **Import External Files**.
3. Pick the file and send it to the machine as usual. Import split files one at a time and sew
   them in their numbered order.

## On a phone or tablet

The app works in the browser, and can be put on the home screen like an app: in Safari on an
iPhone or iPad tap **Share → Add to Home Screen**. Turning the device refits the hoop to the
screen, and the round button in the corner of the drawing area brings the whole hoop back after
zooming. A home-screen app keeps its own saved work, separate from Safari, so use
*File → Save project* before removing it or adding it again.

## Putting it online with GitHub Pages

The app is a static site with no build step.

1. On GitHub open the repository, then **Settings → Pages**.
2. Under **Build and deployment** choose **Deploy from a branch**.
3. Pick the branch that holds these files and the folder **/ (root)**, then **Save**.
4. After a minute the app is live at `https://<user>.github.io/<repository>/`.

## Development

```
npm run serve     # http://localhost:8080
npm test          # unit tests (Node 20+)
```

- `js/core/` holds the embroidery engine (stitch generation, picture tracing, PES/DST formats, hoop
  splitting); it has no browser dependencies apart from SVG import.
- `js/app/` holds the editor (canvas, tools, panels, dialogs).
- `js/core/verify.js` is the export check; `tests/export.test.js` covers it, including that a
  single changed byte in a file's stitch data is always noticed.
- `tests/tools/` cross-checks the PES and DST writers against
  [pyembroidery](https://github.com/EmbroidePy/pyembroidery)
  (`node tests/tools/gen_cases.mjs <dir> && python3 tests/tools/crosscheck.py <dir> [real.pes ...]`):
  for random designs the DST stitch records are byte-identical, the PES files are byte-identical
  apart from the three places where this app follows Brother's own files instead (listed at the
  top of `crosscheck.py`), and both read back to the same stitches. Given real PES files as extra
  arguments, it also checks the rule the writer relies on: counted from the top-left corner of
  the box in the header, every stitch lies inside that box.

## Credits and licences

- PES / PEC and DST file layout follows the open-source [pyembroidery](https://github.com/EmbroidePy/pyembroidery) library (MIT), the format notes of the [libpes](https://github.com/frno7/libpes/wiki) project, and the layout of files written by Brother's own software.
- The embroidery fonts come from the [Ink/Stitch embroidery font library](https://github.com/inkstitch/embroidery-fonts)
  and are bundled unchanged, each with its licence: Caffeine, Barstitch Bold, Caesarus SC, Chicken
  Little, Pacificlo, Stebor, Sacramarif, Chicken Scratch and Glacial Tiny under the SIL Open Font
  License 1.1, and DejaVu Serif under CC BY-SA 4.0. Their authors and the typefaces they are based
  on are listed in [`fonts/stitch/README.md`](fonts/stitch/README.md).
- The outline fonts use [opentype.js](https://opentype.js.org/) (MIT, `vendor/opentype.LICENSE`) and seven
  fonts under the SIL Open Font License (`fonts/OFL.txt`).

Split Stitch Studio is an independent project and is not affiliated with Brother Industries or any
embroidery software maker. Brother, Artspira and other names belong to their owners and are used
only to describe compatibility.
