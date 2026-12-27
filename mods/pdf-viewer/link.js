import { panes, run, setShared } from "herdr";

export function handleLink(click) {
  if (click?.link?.kind !== "file" || !click.link.path || click.source?.machine) {
    return "pass";
  }
  const file = click.link.path;
  const tab = click.source?.tab ?? null;
  const existing = tab ? panes().find((p) => p.tab === tab && p.mod === "pdf-viewer") : null;
  if (existing) {
    setShared("pdf-viewer.open", { tab, file, nonce: Date.now() });
    run("pane.focus", { pane: existing.pane });
  } else {
    const args = { direction: "right", mod: "pdf-viewer", props: { file } };
    if (click.source?.pane) args.pane = click.source.pane;
    run("pane.split", args);
  }
  return "handled";
}
