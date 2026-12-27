import { View, div, image, svg } from "gpui-kit";
import { v_flex, h_flex, ScrollHandle, Scrollbar } from "gpui-base";
import {
  appHome,
  checking,
  exec,
  focused,
  home,
  nextCommand,
  panes,
  pickFiles,
  props,
  settings,
  shared,
  spaces,
  theme,
  watchFolder,
} from "herdr";

const OUTLINE_WIDTH = 220;
const TOOLBAR_HEIGHT = 34;
const VIEWPORT_PAD = 16;
const PAGE_GAP = 12;

function expandPath(path) {
  if (!path || typeof path !== "string") return null;
  if (path === "~") return home();
  if (path.startsWith("~/")) return `${home()}${path.slice(1)}`;
  return path;
}

function basename(path) {
  if (!path) return "";
  const parts = path.split(/[\\/]/);
  return parts[parts.length - 1] || path;
}

function dirname(path) {
  if (!path) return null;
  const idx = path.lastIndexOf("/");
  if (idx <= 0) return "/";
  return path.slice(0, idx);
}

function activeFolder() {
  const f = focused();
  if (f?.cwd) return f.cwd;
  const p = f?.pane ? panes().find((x) => x.pane === f.pane) : null;
  if (p?.cwd) return p.cwd;
  return spaces().find((s) => s.active)?.folder || home();
}

function hex6(color, fallback) {
  if (typeof color === "string" && /^#[0-9a-fA-F]{6}/.test(color)) {
    return color.slice(0, 7).toLowerCase();
  }
  return fallback;
}

function loadBoolPref(storageKey, propKey, fallback) {
  const propVal = props()?.[propKey];
  if (typeof propVal === "boolean") return propVal;
  try {
    const saved = localStorage.getItem(storageKey);
    if (saved === "false") return false;
    if (saved === "true") return true;
  } catch {
    // Ignore storage read errors.
  }
  return fallback;
}

function loadEnumPref(storageKey, propKey, allowed, fallback) {
  const propVal = props()?.[propKey];
  if (typeof propVal === "string" && allowed.includes(propVal)) return propVal;
  try {
    const saved = localStorage.getItem(storageKey);
    if (saved && allowed.includes(saved)) return saved;
  } catch {
    // Ignore storage read errors.
  }
  return fallback;
}

function savePref(storageKey, value) {
  if (checking()) return;
  try {
    localStorage.setItem(storageKey, String(value));
  } catch {
    // Ignore storage write errors.
  }
}

export default class PdfViewer extends View {
  init(_props, cx) {
    this.handle = cx.focus_handle();
    this.scroll = ScrollHandle.new();
    this.size = { width: 640, height: 800 };
    this.file = expandPath(props()?.file ?? null);
    this.page = Math.max(1, Number(props()?.page) || 1);
    this.visStart = this.page;
    this.visEnd = this.page;
    this.totalPages = 0;
    this.aspect = 792 / 612;
    this.zoom = Math.max(0.4, Math.min(3.0, Number(props()?.zoom) || 1));
    this.fitMode = loadEnumPref("pdf-viewer.fitMode", "fitMode", ["width", "height"], "width");
    this.viewMode = loadEnumPref("pdf-viewer.viewMode", "viewMode", ["continuous", "single"], "continuous");
    this.matchTheme = loadBoolPref("pdf-viewer.matchTheme", "matchTheme", true);
    this.showOutline = loadBoolPref("pdf-viewer.showOutline", "showOutline", false);
    this.version = 0;
    this.outline = [];
    this.outlineLoading = false;
    this.rawRendered = new Map();
    this.rendered = new Map();
    this.lastPageImage = new Map();
    this.inflight = new Set();
    this.loading = false;
    this.error = null;
    this.localPdfs = [];
    this.watch = null;
    this.scrollSyncScheduled = false;
    this.ignoreSyncUntil = 0;
    this.closed = false;
    this.lastOpenNonce = Number(shared("pdf-viewer.open")?.nonce) || 0;

    const runId = `pdf-${Date.now()}-${Math.random().toString(36).slice(2, 8)}`;
    this.cacheRel = `data/pdf-viewer/${runId}`;
    this.cacheAbs = `${appHome()}/${this.cacheRel}`;

    if (checking()) return;

    cx.spawn(async (cx) => {
      while (!this.closed) {
        const cmd = await nextCommand();
        if (cmd === "focus") {
          this.handle.focus();
          cx.notify();
        }
      }
    });

    if (this.file) {
      this.openFile(this.file, cx, this.page);
    } else {
      this.scanLocalPdfs(cx);
    }
  }

  async close() {
    this.closed = true;
    this.watch?.cancel();
    this.watch = null;
    if (checking()) return;
    await exec("rm", ["-rf", this.cacheAbs]).catch(() => null);
  }

  pageMetrics() {
    const appZoom = Number(settings()?.zoom) || 1;
    const sidebarW = this.showOutline ? OUTLINE_WIDTH : 0;
    const availW = Math.max(180, this.size.width / appZoom - sidebarW - VIEWPORT_PAD * 2);
    const availH = Math.max(180, this.size.height / appZoom - TOOLBAR_HEIGHT - VIEWPORT_PAD * 2);
    let baseW;
    let baseH;
    if (this.fitMode === "height") {
      baseH = availH;
      baseW = baseH / this.aspect;
    } else {
      baseW = availW;
      baseH = baseW * this.aspect;
    }
    const pageW = Math.max(140, Math.round(baseW * this.zoom));
    const pageH = Math.max(140, Math.round(baseH * this.zoom));
    const rowW = Math.max(Math.floor(availW), pageW);
    return { appZoom, availW, availH, pageW, pageH, rowW };
  }

  dpiForMetrics(m = this.pageMetrics()) {
    const px = m.pageW * m.appZoom;
    if (px > 1200) return 260;
    if (px > 800) return 200;
    return 150;
  }

  themeSpec(t = theme()) {
    if (!this.matchTheme) return { themed: false, sig: "orig", fg: null, bg: null };
    const fg = hex6(t?.foreground, "#222222");
    const bg = hex6(t?.background, "#ffffff");
    return {
      themed: true,
      sig: `${fg.slice(1)}_${bg.slice(1)}`,
      fg,
      bg,
    };
  }

  cacheKey(page, dpi, sig) {
    return `${page}@${dpi}@${this.version}@${sig}`;
  }

  rawKey(page, dpi) {
    return `${page}@${dpi}@${this.version}`;
  }

  scanLocalPdfs(cx) {
    const dir = activeFolder();
    if (!dir) return;
    cx.spawn(async (cx) => {
      try {
        const r = await exec("find", [dir, "-maxdepth", "3", "-type", "f", "-iname", "*.pdf"], { timeout: 5000 });
        if (this.closed) return;
        if (r.code === 0) {
          this.localPdfs = r.stdout
            .split("\n")
            .map((s) => s.trim())
            .filter(Boolean)
            .sort()
            .slice(0, 30);
          cx.notify();
        }
      } catch {
        // Ignore scan failures on unreadable folders.
      }
    });
  }

  startWatch(file, cx) {
    this.watch?.cancel();
    this.watch = null;
    const dir = dirname(file);
    if (!dir) return;
    const targetName = basename(file);
    cx.spawn(async (cx) => {
      while (!this.closed && this.file === file) {
        try {
          const w = watchFolder(dir);
          this.watch = w;
          const changed = await w;
          if (this.closed || this.file !== file) break;
          if (!changed.length) break;
          const hit = changed.some((p) => p === file || p === dir || basename(p) === targetName);
          if (hit) {
            await cx.sleep(120);
            if (!this.closed && this.file === file) this.reload(cx);
          }
        } catch {
          break;
        }
      }
    });
  }

  openFile(path, cx, startPage = 1, notifyNow = true) {
    const file = expandPath(path);
    if (!file) return;
    this.file = file;
    this.page = Math.max(1, startPage);
    this.visStart = this.page;
    this.visEnd = this.page;
    this.totalPages = 0;
    this.outline = [];
    this.outlineLoading = true;
    this.error = null;
    this.loading = true;
    this.version += 1;
    this.rawRendered.clear();
    this.rendered.clear();
    this.lastPageImage.clear();
    this.inflight.clear();
    if (notifyNow) cx.notify();

    this.startWatch(file, cx);
    this.loadDocument(file, this.version, cx);
  }

  reload(cx) {
    if (!this.file) return;
    this.error = null;
    this.loading = true;
    this.outlineLoading = true;
    this.version += 1;
    this.rawRendered.clear();
    this.rendered.clear();
    this.lastPageImage.clear();
    this.inflight.clear();
    cx.notify();
    this.loadDocument(this.file, this.version, cx);
  }

  loadDocument(file, ver, cx) {
    cx.spawn(async (cx) => {
      try {
        await exec("mkdir", ["-p", this.cacheAbs]);
        const info = await exec("pdfinfo", [file], { timeout: 10000 });
        if (this.closed || this.file !== file || this.version !== ver) return;
        if (info.code !== 0) {
          this.error = info.stderr.trim() || "Could not read PDF metadata.";
          this.loading = false;
          cx.notify();
          return;
        }

        const pagesMatch = info.stdout.match(/^Pages:\s+(\d+)/m);
        const sizeMatch = info.stdout.match(/^Page size:\s+([\d.]+)\s+x\s+([\d.]+)/m);
        const rotMatch = info.stdout.match(/^Page rot:\s+(\d+)/m);

        this.totalPages = pagesMatch ? Math.max(1, parseInt(pagesMatch[1], 10)) : 1;
        if (this.page > this.totalPages) this.page = this.totalPages;
        this.visStart = this.page;
        this.visEnd = Math.min(this.totalPages, this.page + 1);

        if (sizeMatch) {
          let w = parseFloat(sizeMatch[1]);
          let h = parseFloat(sizeMatch[2]);
          const rot = rotMatch ? parseInt(rotMatch[1], 10) % 360 : 0;
          if (rot === 90 || rot === 270) [w, h] = [h, w];
          if (w > 0 && h > 0) this.aspect = h / w;
        }

        this.loading = false;
        this.ignoreSyncUntil = Date.now() + 300;
        cx.notify();
        this.ensureVisibleWindow(cx);
        this.loadOutline(file, ver, cx);
        if (this.viewMode === "continuous" && this.page > 1) {
          cx.timer.after(40, (cx) => {
            if (!this.closed && this.version === ver) {
              this.ignoreSyncUntil = Date.now() + 200;
              this.scroll.scroll_to_item(this.page - 1);
              cx.notify();
            }
          });
        }
      } catch (e) {
        if (this.closed || this.file !== file || this.version !== ver) return;
        this.error = String(e?.message ?? e);
        this.loading = false;
        cx.notify();
      }
    });
  }

  loadOutline(file, ver, cx) {
    this.outlineLoading = true;
    const script = `${appHome()}/mods/pdf-viewer/outline.js`;
    cx.spawn(async (cx) => {
      try {
        const r = await exec("mutool", ["run", script, file], { timeout: 10000 });
        if (this.closed || this.file !== file || this.version !== ver) return;
        if (r.code === 0 && r.stdout.trim()) {
          const parsed = JSON.parse(r.stdout);
          this.outline = Array.isArray(parsed) ? parsed : [];
        } else {
          this.outline = [];
        }
      } catch {
        if (this.closed || this.file !== file || this.version !== ver) return;
        this.outline = [];
      } finally {
        if (!this.closed && this.file === file && this.version === ver) {
          this.outlineLoading = false;
          cx.notify();
        }
      }
    });
  }

  ensureVisibleWindow(cx, spec = this.themeSpec()) {
    if (!this.file || this.totalPages < 1) return;
    if (this.viewMode === "single") {
      this.ensurePage(this.page, cx, true, spec);
      return;
    }
    const start = Math.max(1, this.visStart - 1);
    const end = Math.min(this.totalPages, this.visEnd + 2);
    // Prioritize current page first, then visible neighbors.
    this.ensurePage(this.page, cx, false, spec);
    for (let p = start; p <= end; p++) {
      if (p !== this.page) this.ensurePage(p, cx, false, spec);
    }
  }

  ensurePage(page, cx, prefetch = false, spec = this.themeSpec()) {
    if (!this.file || this.totalPages < 1) return;
    if (page < 1 || page > this.totalPages) return;
    const dpi = this.dpiForMetrics();
    const ver = this.version;
    const file = this.file;
    const key = this.cacheKey(page, dpi, spec.sig);
    if (this.rendered.has(key) || this.inflight.has(key)) {
      if (prefetch) {
        if (page + 1 <= this.totalPages) this.ensurePage(page + 1, cx, false, spec);
        if (page - 1 >= 1) this.ensurePage(page - 1, cx, false, spec);
      }
      return;
    }

    this.inflight.add(key);
    const rKey = this.rawKey(page, dpi);
    const rawName = `p${page}-d${dpi}-v${ver}-orig.png`;
    const rawAbs = `${this.cacheAbs}/${rawName}`;
    const rawRel = `${this.cacheRel}/${rawName}`;

    const outName = spec.themed ? `p${page}-d${dpi}-v${ver}-${spec.sig}.png` : rawName;
    const outAbs = `${this.cacheAbs}/${outName}`;
    const outRel = `${this.cacheRel}/${outName}`;

    cx.spawn(async (cx) => {
      try {
        if (!this.rawRendered.has(rKey)) {
          const r = await exec("mutool", ["draw", "-q", "-r", String(dpi), "-o", rawAbs, file, String(page)], {
            timeout: 20000,
          });
          if (this.closed || this.file !== file || this.version !== ver) return;
          if (r.code !== 0) {
            if (page === this.page) this.error = r.stderr.trim() || `Failed to render page ${page}.`;
            return;
          }
          this.rawRendered.set(rKey, rawAbs);
          this.rendered.set(this.cacheKey(page, dpi, "orig"), rawRel);
        }

        if (spec.themed) {
          const recolor = await exec(
            "magick",
            [rawAbs, "+level-colors", `${spec.fg},${spec.bg}`, outAbs],
            { timeout: 20000 }
          );
          if (this.closed || this.file !== file || this.version !== ver) return;
          if (recolor.code !== 0) {
            if (page === this.page) this.error = recolor.stderr.trim() || `Failed to recolor page ${page}.`;
            return;
          }
          this.rendered.set(key, outRel);
        }

        this.lastPageImage.set(page, outRel);
        if (page === this.page) this.error = null;
      } catch (e) {
        if (page === this.page && !this.closed && this.file === file && this.version === ver) {
          this.error = String(e?.message ?? e);
        }
      } finally {
        this.inflight.delete(key);
        if (!this.closed && this.file === file && this.version === ver) {
          cx.notify();
          if (prefetch && page === this.page) {
            if (page + 1 <= this.totalPages) this.ensurePage(page + 1, cx, false, spec);
            if (page - 1 >= 1) this.ensurePage(page - 1, cx, false, spec);
          }
        }
      }
    });
  }

  scheduleScrollSync(cx) {
    if (this.closed || this.viewMode !== "continuous" || this.totalPages < 1) return;
    if (this.scrollSyncScheduled) return;
    this.scrollSyncScheduled = true;
    cx.timer.after(70, (cx) => {
      this.scrollSyncScheduled = false;
      if (!this.closed) this.syncFromScroll(cx);
    });
  }

  syncFromScroll(cx) {
    if (this.viewMode !== "continuous" || this.totalPages < 1) return;
    if (Date.now() < this.ignoreSyncUntil) return;
    const offset = this.scroll.offset();
    const vp = this.scroll.viewport_size();
    const content = this.scroll.content_size();
    if (!vp || vp.height <= 0 || content.height <= vp.height + 1) return;

    const m = this.pageMetrics();
    const stride = m.pageH + PAGE_GAP;
    if (stride <= 0) return;

    const y = Math.max(0, Math.abs(offset.y) - VIEWPORT_PAD);
    const firstVis = Math.max(1, Math.min(this.totalPages, Math.floor(y / stride) + 1));
    const lastVis = Math.max(firstVis, Math.min(this.totalPages, Math.floor((y + vp.height) / stride) + 1));
    const current = Math.max(1, Math.min(this.totalPages, Math.floor((y + vp.height * 0.35) / stride) + 1));

    const changed = current !== this.page || firstVis !== this.visStart || lastVis !== this.visEnd;
    this.page = current;
    this.visStart = firstVis;
    this.visEnd = lastVis;
    this.ensureVisibleWindow(cx);
    if (changed) cx.notify();
  }

  toggleOutline(cx) {
    this.showOutline = !this.showOutline;
    savePref("pdf-viewer.showOutline", this.showOutline);
    this.ignoreSyncUntil = Date.now() + 250;
    cx.notify();
    if (this.viewMode === "continuous" && this.totalPages > 0) {
      cx.timer.after(40, (cx) => {
        if (!this.closed) {
          this.scroll.scroll_to_item(this.page - 1);
          cx.notify();
        }
      });
    }
  }

  toggleMatchTheme(cx) {
    this.matchTheme = !this.matchTheme;
    savePref("pdf-viewer.matchTheme", this.matchTheme);
    this.ensureVisibleWindow(cx);
    cx.notify();
  }

  toggleViewMode(cx) {
    this.viewMode = this.viewMode === "continuous" ? "single" : "continuous";
    savePref("pdf-viewer.viewMode", this.viewMode);
    this.ignoreSyncUntil = Date.now() + 250;
    this.visStart = this.page;
    this.visEnd = Math.min(this.totalPages || this.page, this.page + (this.viewMode === "continuous" ? 1 : 0));
    this.ensureVisibleWindow(cx);
    cx.notify();
    cx.timer.after(40, (cx) => {
      if (this.closed || this.totalPages < 1) return;
      if (this.viewMode === "continuous") {
        this.scroll.scroll_to_item(this.page - 1);
      } else {
        this.scroll.scroll_to_item(0);
      }
      cx.notify();
    });
  }

  setFitMode(mode, cx) {
    this.fitMode = mode;
    this.zoom = 1;
    this.ignoreSyncUntil = Date.now() + 250;
    savePref("pdf-viewer.fitMode", mode);
    this.ensureVisibleWindow(cx);
    cx.notify();
    if (this.viewMode === "continuous" && this.totalPages > 0) {
      cx.timer.after(40, (cx) => {
        if (!this.closed) {
          this.scroll.scroll_to_item(this.page - 1);
          cx.notify();
        }
      });
    } else {
      this.scroll.scroll_to_item(0);
    }
  }

  activeOutlineIndex() {
    let lastBefore = -1;
    for (let i = 0; i < this.outline.length; i++) {
      const p = this.outline[i]?.page;
      if (typeof p !== "number") continue;
      if (p === this.page) return i;
      if (p < this.page) lastBefore = i;
    }
    return lastBefore;
  }

  goPage(next, cx) {
    if (!this.totalPages) return;
    const clamped = Math.max(1, Math.min(this.totalPages, next));
    this.page = clamped;
    this.ignoreSyncUntil = Date.now() + 250;
    this.visStart = clamped;
    this.visEnd = Math.min(this.totalPages, clamped + (this.viewMode === "continuous" ? 1 : 0));
    if (this.viewMode === "continuous") {
      this.scroll.scroll_to_item(clamped - 1);
    } else {
      this.scroll.scroll_to_item(0);
    }
    this.ensureVisibleWindow(cx);
    cx.notify();
  }

  setZoom(next, cx) {
    const clamped = Math.round(Math.max(0.4, Math.min(3.0, next)) * 100) / 100;
    if (clamped === this.zoom) return;
    this.zoom = clamped;
    this.ignoreSyncUntil = Date.now() + 250;
    this.ensureVisibleWindow(cx);
    cx.notify();
    if (this.viewMode === "continuous" && this.totalPages > 0) {
      cx.timer.after(40, (cx) => {
        if (!this.closed) {
          this.scroll.scroll_to_item(this.page - 1);
          cx.notify();
        }
      });
    }
  }

  pick(cx) {
    cx.spawn(async (cx) => {
      try {
        const picked = await pickFiles({ prompt: "Open PDF", multiple: false });
        if (!this.closed && picked?.length) {
          this.openFile(picked[0], cx, 1);
        }
      } catch (e) {
        if (!this.closed) {
          this.error = String(e?.message ?? e);
          cx.notify();
        }
      }
    });
  }

  onKey(e, cx) {
    const k = (e.key ?? "").toLowerCase();
    const shift = Boolean(e.modifiers?.shift);
    if (k === "j" || k === "right" || k === "arrowright" || k === "pagedown" || k === "page_down" || k === "space" || k === " ") {
      this.goPage(this.page + 1, cx);
      cx.stop_propagation();
    } else if (k === "k" || k === "left" || k === "arrowleft" || k === "pageup" || k === "page_up") {
      this.goPage(this.page - 1, cx);
      cx.stop_propagation();
    } else if ((k === "g" && shift) || k === "end") {
      this.goPage(this.totalPages, cx);
      cx.stop_propagation();
    } else if (k === "g" || k === "home") {
      this.goPage(1, cx);
      cx.stop_propagation();
    } else if (k === "+" || k === "=") {
      this.setZoom(this.zoom + 0.2, cx);
      cx.stop_propagation();
    } else if (k === "-") {
      this.setZoom(this.zoom - 0.2, cx);
      cx.stop_propagation();
    } else if (k === "0") {
      this.setZoom(1, cx);
      cx.stop_propagation();
    } else if (k === "w") {
      this.setFitMode("width", cx);
      cx.stop_propagation();
    } else if (k === "h") {
      this.setFitMode("height", cx);
      cx.stop_propagation();
    } else if (k === "v") {
      this.toggleViewMode(cx);
      cx.stop_propagation();
    } else if (k === "t") {
      this.toggleMatchTheme(cx);
      cx.stop_propagation();
    } else if (k === "c") {
      this.toggleOutline(cx);
      cx.stop_propagation();
    } else if (k === "r") {
      this.reload(cx);
      cx.stop_propagation();
    } else if (k === "o") {
      this.pick(cx);
      cx.stop_propagation();
    }
  }

  iconBtn(t, id, iconName, tip, action, disabled = false, active = false) {
    return h_flex()
      .id(id)
      .size(24)
      .flex_none()
      .items_center()
      .justify_center()
      .rounded(5)
      .tooltip(tip)
      .when(active, (el) => el.bg(t.selected).text_color(t.accent))
      .when(!active, (el) => el.text_color(disabled ? t.dim : t.muted))
      .when(!disabled, (el) =>
        el.cursor_pointer().hover((s) => s.bg(active ? t.selected : t.hover).text_color(active ? t.accent : t.foreground))
      )
      .on_click((_e, cx) => {
        if (!disabled) action(cx);
      })
      .child(svg(`mods/pdf-viewer/icons/${iconName}.svg`).size(14));
  }

  textBtn(t, id, label, tip, action, disabled = false) {
    return div()
      .id(id)
      .px(6)
      .py(3)
      .rounded(5)
      .text_size(11.5)
      .tooltip(tip)
      .text_color(disabled ? t.dim : t.muted)
      .when(!disabled, (el) => el.cursor_pointer().hover((s) => s.bg(t.hover).text_color(t.foreground)))
      .on_click((_e, cx) => {
        if (!disabled) action(cx);
      })
      .child(label);
  }

  renderEmpty(t) {
    return v_flex()
      .id("pdf-empty")
      .flex_1()
      .min_h(0)
      .overflow_y_scrollbar()
      .p(20)
      .gap(12)
      .child(
        h_flex()
          .gap(10)
          .items_center()
          .child(
            div()
              .id("pdf-pick-main")
              .px(12)
              .py(6)
              .rounded(6)
              .bg(t.accent)
              .text_color(t.accent_foreground)
              .text_size(12.5)
              .font_medium()
              .cursor_pointer()
              .on_click((_e, cx) => this.pick(cx))
              .child("Open PDF…")
          )
          .child(div().text_size(12).text_color(t.dim).child("or drop a .pdf file here"))
      )
      .when(this.localPdfs.length > 0, (el) =>
        el
          .child(div().text_size(11.5).font_medium().text_color(t.dim).mt(4).child("PDFs in current folder"))
          .child(
            v_flex()
              .gap(2)
              .children(
                this.localPdfs.map((p, i) =>
                  h_flex()
                    .id(`pdf-local-${i}`)
                    .px(8)
                    .py(5)
                    .rounded(6)
                    .gap(8)
                    .items_center()
                    .cursor_pointer()
                    .hover((s) => s.bg(t.hover))
                    .on_click((_e, cx) => this.openFile(p, cx, 1))
                    .child(div().text_size(12.5).text_color(t.foreground).truncate().child(basename(p)))
                    .child(div().flex_1().min_w(0).truncate().text_size(11).text_color(t.dim).child(p))
                )
              )
          )
      );
  }

  renderOutline(t) {
    const activeIdx = this.activeOutlineIndex();
    return v_flex()
      .id("pdf-outline")
      .w(OUTLINE_WIDTH)
      .h_full()
      .flex_none()
      .min_h(0)
      .border_r(1)
      .border_color(t.border)
      .bg(t.chrome)
      .child(
        h_flex()
          .h(28)
          .flex_none()
          .px(10)
          .items_center()
          .justify_between()
          .border_b(1)
          .border_color(t.border)
          .child(div().text_size(11.5).font_medium().text_color(t.dim).child("Outline"))
          .when(this.outline.length > 0, (el) =>
            el.child(div().text_size(11).text_color(t.dim).child(String(this.outline.length)))
          )
      )
      .child(
        div()
          .flex_1()
          .w_full()
          .min_h(0)
          .relative()
          .overflow_hidden()
          .child(
            v_flex()
              .id("pdf-outline-list")
              .absolute()
              .inset_0()
              .overflow_y_scroll()
              .p(6)
              .gap(2)
              .when(this.outlineLoading, (el) =>
                el.child(div().p(8).text_size(12).text_color(t.dim).child("Loading outline…"))
              )
              .when(!this.outlineLoading && this.outline.length === 0, (el) =>
                el.child(div().p(8).text_size(12).text_color(t.dim).child("No outline in this PDF"))
              )
              .when(!this.outlineLoading && this.outline.length > 0, (el) =>
                el.children(
                  this.outline.map((item, i) => {
                    const indent = Math.min(item.depth || 0, 4) * 12;
                    const isActive = i === activeIdx;
                    const clickable = typeof item.page === "number" && item.page >= 1;
                    return h_flex()
                      .id(`pdf-toc-${i}`)
                      .pl(8 + indent)
                      .pr(8)
                      .py(4)
                      .gap(6)
                      .rounded(5)
                      .items_center()
                      .when(isActive, (row) => row.bg(t.selected))
                      .when(clickable, (row) => row.cursor_pointer().hover((s) => s.bg(isActive ? t.selected : t.hover)))
                      .on_click((_e, cx) => {
                        if (clickable) this.goPage(item.page, cx);
                      })
                      .child(
                        div()
                          .flex_1()
                          .min_w(0)
                          .truncate()
                          .text_size(item.depth === 0 ? 12.5 : 12)
                          .when(item.depth === 0 || isActive, (txt) => txt.font_medium())
                          .text_color(isActive ? t.accent : item.depth === 0 ? t.foreground : t.muted)
                          .child(item.title)
                      )
                      .when(clickable, (row) =>
                        row.child(div().flex_none().text_size(11).text_color(t.dim).child(String(item.page)))
                      );
                  })
                )
              )
          )
          .child(Scrollbar.vertical("pdf-outline-list").absolute().inset_0())
      );
  }

  pageImageFor(pageNum, dpi, spec) {
    return (
      this.rendered.get(this.cacheKey(pageNum, dpi, spec.sig)) ??
      this.rendered.get(this.cacheKey(pageNum, 200, spec.sig)) ??
      this.rendered.get(this.cacheKey(pageNum, 150, spec.sig)) ??
      this.rendered.get(this.cacheKey(pageNum, 260, spec.sig)) ??
      this.lastPageImage.get(pageNum) ??
      null
    );
  }

  renderPageRow(pageNum, m, dpi, spec, t, mountImage) {
    const imgPath = mountImage ? this.pageImageFor(pageNum, dpi, spec) : null;
    const frame = div()
      .id(`pdf-page-frame-${pageNum}`)
      .w(m.pageW)
      .h(m.pageH)
      .flex_none()
      .rounded(4)
      .overflow_hidden()
      .border_1()
      .border_color(t.border)
      .bg(this.matchTheme ? t.background : "#ffffff")
      .when(Boolean(imgPath), (el) => el.child(image(imgPath).w(m.pageW).h(m.pageH)))
      .when(!imgPath, (el) =>
        el
          .flex()
          .items_center()
          .justify_center()
          .text_size(12)
          .text_color(t.dim)
          .child(mountImage ? `Rendering page ${pageNum}…` : `Page ${pageNum}`)
      );

    return div()
      .id(`pdf-page-row-${pageNum}`)
      .w(m.rowW)
      .h(m.pageH)
      .flex()
      .flex_none()
      .justify_center()
      .child(frame);
  }

  renderViewport(t, spec) {
    const m = this.pageMetrics();
    const dpi = this.dpiForMetrics(m);
    const scroller = v_flex()
      .id("pdf-viewport")
      .absolute()
      .inset_0()
      .overflow_scroll()
      .track_scroll(this.scroll)
      .p(VIEWPORT_PAD)
      .gap(PAGE_GAP)
      .items_start();

    let filled;
    if (this.error) {
      filled = scroller.child(
        div().p(12).rounded(6).bg(t.raised).text_color(t.blocked).text_size(12.5).child(this.error)
      );
    } else if (this.loading || this.totalPages < 1) {
      filled = scroller.child(
        div()
          .w(m.rowW)
          .h(Math.min(m.pageH, 420))
          .flex()
          .items_center()
          .justify_center()
          .text_size(12.5)
          .text_color(t.dim)
          .child("Loading PDF…")
      );
    } else if (this.viewMode === "single") {
      filled = scroller.child(this.renderPageRow(this.page, m, dpi, spec, t, true));
    } else {
      const mountStart = Math.max(1, this.visStart - 2);
      const mountEnd = Math.min(this.totalPages, this.visEnd + 3);
      const rows = [];
      for (let p = 1; p <= this.totalPages; p++) {
        const mount = (p >= mountStart && p <= mountEnd) || Math.abs(p - this.page) <= 1;
        rows.push(this.renderPageRow(p, m, dpi, spec, t, mount));
      }
      filled = scroller.children(rows);
    }

    return div()
      .id("pdf-viewport-wrap")
      .flex_1()
      .h_full()
      .min_w(0)
      .min_h(0)
      .relative()
      .overflow_hidden()
      .on_scroll_wheel((_e, cx) => this.scheduleScrollSync(cx))
      .on_window_mouse_move((e, cx) => {
        if (e.pressed_button === "left") this.scheduleScrollSync(cx);
      })
      .on_window_mouse_up("left", (_e, cx) => this.scheduleScrollSync(cx))
      .child(filled)
      .child(Scrollbar.new("pdf-viewport").absolute().inset_0());
  }

  render(cx) {
    if (!checking()) {
      const req = shared("pdf-viewer.open");
      if (req?.file && Number(req.nonce) > this.lastOpenNonce && (!req.tab || focused()?.tab === req.tab)) {
        this.lastOpenNonce = Number(req.nonce);
        this.openFile(req.file, cx, 1, false);
      }
    }

    const t = theme();
    const spec = this.themeSpec(t);
    if (!checking() && this.file && this.totalPages > 0 && !this.loading) {
      const dpi = this.dpiForMetrics();
      const key = this.cacheKey(this.page, dpi, spec.sig);
      if (!this.rendered.has(key) && !this.inflight.has(key)) {
        this.ensureVisibleWindow(cx, spec);
      }
    }

    const hasDoc = Boolean(this.file);
    const pct = `${Math.round(this.zoom * 100)}%`;
    const isFitWidth = this.fitMode === "width" && this.zoom === 1;
    const isFitHeight = this.fitMode === "height" && this.zoom === 1;
    const isContinuous = this.viewMode === "continuous";

    return v_flex()
      .id("pdf-viewer-root")
      .size_full()
      .min_h(0)
      .overflow_hidden()
      .bg(t.background)
      .text_color(t.foreground)
      .track_focus(this.handle)
      .on_size_change((size, cx) => {
        if (Math.abs(size.width - this.size.width) > 2 || Math.abs(size.height - this.size.height) > 2) {
          this.size = size;
          cx.notify();
        }
      })
      .on_mouse_down("left", () => this.handle.focus())
      .on_key_down((e, cx) => this.onKey(e, cx))
      .on_drop((e, cx) => {
        const pdf = (e.paths ?? []).find((p) => /\.pdf$/i.test(p));
        if (pdf) this.openFile(pdf, cx, 1);
      })
      .child(
        h_flex()
          .id("pdf-toolbar")
          .h(TOOLBAR_HEIGHT)
          .flex_none()
          .px(8)
          .gap(2)
          .items_center()
          .border_b(1)
          .border_color(t.border)
          .child(this.iconBtn(t, "pdf-open", "open", "Open PDF (o)", (cx) => this.pick(cx)))
          .when(hasDoc, (el) =>
            el
              .child(div().w(1).h(14).bg(t.border).mx(3))
              .child(this.iconBtn(t, "pdf-prev", "prev", "Previous page (k)", (cx) => this.goPage(this.page - 1, cx), this.page <= 1))
              .child(
                div()
                  .px(4)
                  .text_size(11.5)
                  .text_color(t.muted)
                  .child(this.totalPages ? `${this.page} / ${this.totalPages}` : "…")
              )
              .child(
                this.iconBtn(
                  t,
                  "pdf-next",
                  "next",
                  "Next page (j)",
                  (cx) => this.goPage(this.page + 1, cx),
                  !this.totalPages || this.page >= this.totalPages
                )
              )
              .child(div().w(1).h(14).bg(t.border).mx(3))
              .child(this.iconBtn(t, "pdf-zout", "zoom-out", "Zoom out (-)", (cx) => this.setZoom(this.zoom - 0.2, cx), this.zoom <= 0.4))
              .child(this.textBtn(t, "pdf-zreset", pct, "Reset zoom (0)", (cx) => this.setZoom(1, cx)))
              .child(this.iconBtn(t, "pdf-zin", "zoom-in", "Zoom in (+)", (cx) => this.setZoom(this.zoom + 0.2, cx), this.zoom >= 3.0))
              .child(this.iconBtn(t, "pdf-fit-w", "fit-width", "Fit to width (w)", (cx) => this.setFitMode("width", cx), false, isFitWidth))
              .child(this.iconBtn(t, "pdf-fit-h", "fit-height", "Fit to height (h)", (cx) => this.setFitMode("height", cx), false, isFitHeight))
              .child(div().w(1).h(14).bg(t.border).mx(3))
              .child(
                this.iconBtn(
                  t,
                  "pdf-mode",
                  isContinuous ? "continuous" : "single-page",
                  isContinuous ? "Continuous scroll — switch to single page (v)" : "Single page — switch to continuous scroll (v)",
                  (cx) => this.toggleViewMode(cx),
                  false,
                  isContinuous
                )
              )
              .child(this.iconBtn(t, "pdf-toc", "toc", "Toggle outline (c)", (cx) => this.toggleOutline(cx), false, this.showOutline))
              .child(this.iconBtn(t, "pdf-theme", "theme", "Match Herdr theme (t)", (cx) => this.toggleMatchTheme(cx), false, this.matchTheme))
              .child(this.iconBtn(t, "pdf-reload", "reload", "Reload PDF (r)", (cx) => this.reload(cx)))
              .child(
                div()
                  .flex_1()
                  .min_w(0)
                  .truncate()
                  .text_right()
                  .pl(6)
                  .text_size(11.5)
                  .text_color(t.dim)
                  .child(basename(this.file))
              )
          )
          .when(!hasDoc, (el) =>
            el.child(div().flex_1().text_right().text_size(11.5).text_color(t.dim).child("PDF Viewer"))
          )
      )
      .child(
        hasDoc
          ? h_flex()
              .flex_1()
              .w_full()
              .min_h(0)
              .overflow_hidden()
              .items_start()
              .when(this.showOutline, (el) => el.child(this.renderOutline(t)))
              .child(this.renderViewport(t, spec))
          : this.renderEmpty(t)
      );
  }
}
