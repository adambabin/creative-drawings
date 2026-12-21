# Split Stitch Studio

A free embroidery design tool that runs entirely in the browser. Draw a design, edit it stitch by
stitch, and export Brother **PES** files, including **split files for the SA434 / EF71
multi-position hoop** on 4" × 4" machines such as the Brother SE700.

**Open the app:** https://adambabin.github.io/creative-drawings/ (once GitHub Pages is switched on, see below)

Nothing is uploaded anywhere: designs stay in the browser (autosaved) and in the files you download.

## What it does

- **Draw**: lines, filled shapes, freehand, boxes, ovals and lettering (7 bundled fonts). Shapes
  become stitches immediately. Shapes are filled with a **fill stitch** (rows of short stitches)
  or **satin** (long glossy stitches from edge to edge), or outlined with a running stitch, a
  triple stitch or a satin column, with underlay, pull compensation and tie-in / tie-off stitches.
- **Trace a picture**: a PNG or JPEG is turned into stitched parts automatically. Thin strokes
  become centre-line stitching that is sewn without jumps where lines meet, solid areas become
  filled shapes, and each colour is matched to the closest thread. Choose the number of colours,
  the size, and fill stitch or satin; every traced part stays editable.
- **Edit individual stitches**: pick the *Stitches* tool to drag needle points, select several, add,
  delete, nudge by 0.1 mm, turn a stitch into a jump, split a part in two, or "punch" stitches one
  click at a time.
- **Reshape**: move, add and remove outline points; resize, rotate, flip; change thread colours
  (Brother 64-colour palette) and the sewing order.
- **Import**: PES and DST stitch files, and SVG artwork (converted to stitched shapes). A picture
  can also be shown under the hoop to draw over by hand.
- **Preview**: a stitch-out player shows the design sewing in order.
- **Export PES**: for the standard 4" × 4" hoop, or split for the multi-position hoop.

## The multi-position hoop (SA434 / EF71, 100 × 172 mm)

The machine can only sew 100 × 100 mm at a time. The hoop attaches in three positions (Top, Middle,
Bottom), each putting a different 100 × 100 mm window of the hoop under the needle; the windows
are 36 mm apart.

When you export, the app:

1. gives every part of the design to a hoop position whose window contains it, cutting parts that
   are too tall for one window inside the area two windows share (with a 1 mm overlap),
2. orders the files so the hoop moves as few times as possible while overlapping parts still sew
   in their original order,
3. writes **one PES file per hoop position**, plus a printable stitch-out guide.

Brother machines centre every design they load. So that each file lands in exactly the right place,
each one starts with two tiny **positioning tacks** in opposite corners of its 100 × 100 mm window
(sewn as their own colour stop, so the machine pauses and you can snip the thread between them).
That makes every file exactly 98 × 98 mm and keeps the sections lined up. Do not move or resize
the pattern on the machine screen. The tacks can be switched off; the guide then lists how far to
move each pattern by hand.

**Always sew a test on scrap fabric first.** If sections come out slightly apart or overlapping on
your machine, adjust *Distance between positions* under *Hoop fine-tuning* in the export window.

### Portrait or landscape

For a design that is wider than it is tall, set **Hoop view** to **Landscape** in the Design panel
(or *View → Lay the hoop on its side*). The hoop is then drawn lying down, with its Top end on the
right, and you draw the design the right way up. Export turns the files a quarter turn so they
match the hoop on the machine: the left side of the design ends up at the Bottom end of the hoop.
The pictures in the export window and the stitch-out guide show the hoop upright, as it sits on
the machine.

## Getting files into Artspira

1. Export and save the `.pes` file(s) to your phone or tablet.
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
- `tests/tools/` cross-checks the PES writer against
  [pyembroidery](https://github.com/EmbroidePy/pyembroidery): for random designs the files are
  byte-identical (`node tests/tools/gen_cases.mjs <dir> && python3 tests/tools/crosscheck.py <dir>`).

## Credits and licences

- PES / PEC file layout follows the open-source [pyembroidery](https://github.com/EmbroidePy/pyembroidery) library (MIT).
- Lettering uses [opentype.js](https://opentype.js.org/) (MIT, `vendor/opentype.LICENSE`) and seven
  fonts under the SIL Open Font License (`fonts/OFL.txt`).

Split Stitch Studio is an independent project and is not affiliated with Brother Industries or any
embroidery software maker. Brother, Artspira and other names belong to their owners and are used
only to describe compatibility.
