# PDF Viewer

A native PDF viewer mod for Herdr that opens local PDFs in any split pane or tab, recolors pages live to match your Herdr theme, displays a clickable document outline sidebar, supports both continuous and single-page scrolling, and handles Ctrl/Cmd-clicked `.pdf` paths in terminals.

![PDF Viewer](preview.png)

## What you see

- **Top toolbar (34 px, `border_b` `1px` `border`):** left to right — Open folder icon, divider, Previous / `page / total` / Next controls, divider, Zoom out / percentage reset / Zoom in, Fit to width, Fit to height, divider, Continuous / Single-page toggle, Outline (TOC) sidebar toggle, Match Theme toggle, Reload icon, and the right-aligned truncated filename (`dim`). Active toggles sit on `selected` with `accent` icon tint; inactive icons use `muted` and highlight to `hover` / `foreground`.
- **Outline sidebar (220 px wide, left of viewport, `chrome` background, `border_r` `1px` `border`):** collapsible header ("Outline" + entry count) above a vertically scrollable list of indented headings (`depth * 12 px`, capped at 4 levels) with right-aligned page numbers (`dim`). The active heading highlights with `selected` background and `accent` text.
- **Page viewport (fills remaining width/height, `background`):** bounded 2D scroll container with `16 px` padding, `12 px` vertical page gaps in continuous mode, and overlaid vertical + horizontal scrollbars. Each page sits in a rounded (`4 px`) `1px` `border` frame — centered when narrower than the viewport, flush-left and horizontally scrollable when zoomed wider.
- **Empty state (when no file is open):** `accent` "Open PDF…" button, drag-and-drop hint, and a clickable list of up to 30 `.pdf` files found within 3 levels of the active space's folder.

## How it behaves

- **Scrolling & page modes:** Continuous mode (`v`) stacks all pages with lazy window rendering (`[visStart - 1 .. visEnd + 2]`), updating the toolbar page number and active outline heading as you scroll or drag the scrollbar. Single-page mode (`v`) renders one page at a time inside the same 2D scrollable viewport.
- **Fit & zoom:** Fit to width (`w`) and Fit to height (`h`) size the base page against the viewport minus toolbar, padding, and open outline sidebar. `+` / `-` / `0` scale from `40%` to `300%`, stepping raster DPI (`150` / `200` / `260`) as rendered pixel width grows.
- **Match Theme (`t`):** Recolors pages Zathura-style (`magick +level-colors "<foreground>,<background>"`), caching raw renders separately so toggling or switching Herdr light/dark themes recolors without re-rasterizing and without flashing placeholders.
- **Keyboard shortcuts (click pane or `pane.go` to focus):** `j` / `→` / `Space` / `PgDn` next page; `k` / `←` / `PgUp` previous page; `g` / `Home` first page; `G` / `End` last page; `+` / `-` / `0` zoom; `w` fit width; `h` fit height; `v` toggle continuous/single; `c` toggle outline; `t` toggle Match Theme; `r` reload; `o` open file picker.
- **Auto-reload & opening:** Watches the open PDF's parent directory via `watchFolder` and reloads automatically when the file updates on disk (e.g., LaTeX/Typst rebuilds). Drag-and-drop opens dropped `.pdf` files. Command palette exposes `Open PDF (split right)` and `Open PDF (new tab)`. Ctrl/Cmd-clicking a local `.pdf` path in a terminal opens it via `link.js` (reusing an existing `pdf-viewer` pane in the same tab via `shared("pdf-viewer.open")`, or splitting right).

## Built from

- **Files:** `mods/pdf-viewer/mod.json` (`place: "none"`, `focusable: true`, `link_handlers` matching `(?i)\.pdf$`, `palette` entries), `mods/pdf-viewer/main.js`, `mods/pdf-viewer/link.js`, `mods/pdf-viewer/outline.js`, and 12 SVG icons in `mods/pdf-viewer/icons/`.
- **GPUI & Herdr APIs:** `View`, `div`, `image`, `svg` (`gpui-kit`); `v_flex`, `h_flex`, `ScrollHandle`, `Scrollbar` (`gpui-base`); `appHome`, `checking`, `exec`, `focused`, `home`, `nextCommand`, `panes`, `pickFiles`, `props`, `run`, `setShared`, `settings`, `shared`, `spaces`, `theme`, `watchFolder` (`herdr`).
- **External programs:** `pdfinfo` (Poppler) for page count, size, and rotation; `mutool draw` (MuPDF) for page rasterization; `mutool run outline.js` for outline and `#nameddest` resolution; `magick` (ImageMagick 7) for live theme recoloring; `find`, `mkdir`, `rm` for folder discovery and per-instance cache management under `data/pdf-viewer/<runId>/`.
- **Persistence:** `localStorage` stores `pdf-viewer.fitMode`, `pdf-viewer.viewMode`, `pdf-viewer.matchTheme`, and `pdf-viewer.showOutline`. `View.close()` cancels `watchFolder` and removes the pane's cache folder.

## Watch out

- **GPUI scroll container sizing:** Do not use `.overflow_scrollbar()` directly inside `h_flex()` — its wrapper breaks flex height, causing vertical scroll to stop working while horizontal scroll still overflows. Wrap a `.relative().overflow_hidden()` box around `.absolute().inset_0().overflow_scroll().track_scroll(handle)` paired with `Scrollbar.new(id).absolute().inset_0()`, and place `.on_scroll_wheel()` on the outer wrapper so native wheel scrolling is never intercepted.
- **`scroll_to_item` timing:** `ScrollHandle.scroll_to_item(index)` only runs on the next layout pass; always call `cx.notify()` after queuing it inside a timer, and guard scroll-sync for ~250 ms after jumps so stale pre-layout `offset().y` never snaps the page back.
- **Horizontal centering when zoomed:** Never use `items_center()` directly on a scroll container when children exceed viewport width (clips the left edge). Wrap each page in a row of width `Math.max(availW, pageW)` with `justify_center()`.
- **System dependencies & scope:** Requires `mupdf-tools` (`mutool`), `poppler` (`pdfinfo`), and `imagemagick` (`magick`) on `PATH`. Only local files are supported (remote machine links return `"pass"`). Always guard `exec` / `watchFolder` / `nextCommand` behind `if (checking()) return;`.

## Done when

- `herdr-app check ~/.config/herdr-app/mods/pdf-viewer` exits `0` with no errors or warnings.
- `herdr-app do pane.split '{"direction":"right","mod":"pdf-viewer","props":{"file":"/path/to/sample.pdf","showOutline":true}}'` renders the toolbar icons, top-aligned outline sidebar, and theme-matched PDF page with `herdr-app status` showing `"errors": []`.
- Scrolling vertically in continuous mode updates the toolbar page counter and active outline item; switching to single-page mode (`v`) shows one page at a time.
- Zooming above `100%` enables both vertical and horizontal scrolling without clipping the left margin; Fit to width (`w`) and Fit to height (`h`) resize the page cleanly.
- Toggling Match Theme (`t`) or switching Herdr's light/dark theme recolors the displayed page live.
