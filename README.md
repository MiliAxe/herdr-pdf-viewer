# herdr-pdf-viewer

A native PDF viewer mod for [Herdr](https://herdr.dev) that opens PDFs in split panes or tabs beside your terminals and coding agents.

![PDF Viewer](preview.png)

## Features

- **Live Theme Matching (`t`)** — Recolors PDF pages Zathura-style to match your active Herdr light/dark theme (updates automatically when your theme changes).
- **Document Outline / TOC (`c`)** — Collapsible sidebar with nested headings, page numbers, click-to-jump, and live active-section highlighting (resolves `#nameddest` links from LaTeX/Typst/etc.).
- **Continuous & Single-Page Modes (`v`)** — Lazy-rendered continuous vertical scrolling across all pages or focused single-page view.
- **Fit to Width (`w`), Fit to Height (`h`), & 2D Zoomed Scrolling** — Crisp dynamic DPI (`150` / `200` / `260`) with both vertical and horizontal scrolling when zoomed in.
- **Auto-Reload on File Change** — Watches the open PDF's directory so LaTeX/Typst/agent rebuilds refresh automatically.
- **Terminal Link Handler & Command Palette** — Ctrl/Cmd-click `.pdf` paths in terminals to open in a split pane (reusing an existing viewer pane in the active tab), drag-and-drop `.pdf` files onto the pane, or open from `Ctrl+P` / `Cmd+P`.

## Prerequisites

Install these CLI tools so they are available on `PATH`:

- **MuPDF tools** (`mutool`) — page rasterization and outline extraction
- **Poppler** (`pdfinfo`) — PDF metadata, dimensions, and rotation
- **ImageMagick 7** (`magick`) — Zathura-style theme recoloring

On Arch Linux:

```sh
sudo pacman -S mupdf-tools poppler imagemagick
```

On macOS (Homebrew):

```sh
brew install mupdf-tools poppler imagemagick
```

On Debian / Ubuntu:

```sh
sudo apt install mupdf-tools poppler-utils imagemagick
```

## Installation

Copy `mods/pdf-viewer` into your Herdr config directory (`~/.config/herdr-app/mods/`):

```sh
git clone https://github.com/MiliAxe/herdr-pdf-viewer.git
cp -r herdr-pdf-viewer/mods/pdf-viewer ~/.config/herdr-app/mods/
herdr-app check ~/.config/herdr-app/mods/pdf-viewer
```

Herdr hot-reloads new mods automatically. Open the command palette (`Ctrl+P` / `Cmd+P`) and run **Open PDF (split right)** or **Open PDF (new tab)**, or open a file directly from the CLI:

```sh
herdr-app do pane.split '{"direction":"right","mod":"pdf-viewer","props":{"file":"/path/to/document.pdf"}}'
```

### Enable Ctrl/Cmd-click `.pdf` links in terminals

Personal layouts opt into terminal link handlers. Clone the shipped `main` layout if you haven't already:

```sh
herdr-app do layout.clone '{"name":"main","as":"personal"}'
```

Then add `"link_handlers": ["pdf-viewer"]` at the root of `~/.config/herdr-app/layouts/personal.json`.

### Optional: Open PDFs when clicked in the Files panel

To open `.pdf` files directly from Herdr's Files panel, clone the shipped `files` mod (`herdr-app do mod.clone '{"name":"files","as":"files-pdf"}'`), point your personal layout's `files` block to `"mod": "files-pdf"`, and intercept `.pdf` clicks in `show()` to run `pane.split` (or update `shared("pdf-viewer.open")`).

## Keyboard Shortcuts

Click the viewer pane (or navigate to it with `pane.go`) to focus:

| Key | Action |
| --- | --- |
| `j` / `→` / `Space` / `PgDn` | Next page |
| `k` / `←` / `PgUp` | Previous page |
| `g` / `Home` | First page |
| `G` / `End` | Last page |
| `+` / `=` | Zoom in |
| `-` | Zoom out |
| `0` | Reset zoom (`100%`) |
| `w` | Fit to width |
| `h` | Fit to height |
| `v` | Toggle continuous / single-page mode |
| `c` | Toggle Outline (TOC) sidebar |
| `t` | Toggle Match Theme recoloring |
| `r` | Reload PDF |
| `o` | Open file picker |

## Building from Recipe

See [RECIPE.md](RECIPE.md) for the full `herdr.dev/mods` specification.

## License

[MIT](LICENSE)
