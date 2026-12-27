// Executed by `mutool run outline.js <file.pdf>` to emit JSON outline entries.
var doc = Document.openDocument(scriptArgs[0]);

function resolvePage(item) {
  if (item.uri) {
    try {
      var loc = doc.resolveLink(item.uri);
      if (typeof loc === "number" && loc >= 0) return loc + 1;
      if (loc && typeof loc[1] === "number" && loc[1] >= 0) return loc[1] + 1;
    } catch (e) {
      // Fall back to URI parsing or item.page.
    }
    var m = String(item.uri).match(/#page=(\d+)/);
    if (m) return parseInt(m[1], 10);
  }
  if (typeof item.page === "number" && item.page >= 0) return item.page + 1;
  return null;
}

function walk(items, depth, out) {
  if (!items || out.length >= 2000) return;
  for (var i = 0; i < items.length; i++) {
    if (out.length >= 2000) break;
    var it = items[i];
    out.push({
      title: String(it.title || "").trim() || "(Untitled)",
      page: resolvePage(it),
      depth: depth,
    });
    if (it.down) walk(it.down, depth + 1, out);
  }
}

var out = [];
walk(doc.loadOutline(), 0, out);
print(JSON.stringify(out));
