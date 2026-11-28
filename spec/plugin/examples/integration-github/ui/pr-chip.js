// Ref chip for github PRs (dashboard.md 2). Text is set with textContent via ui.h.
export function chip(model, ui) {
  const ci = model.ext?.["integration-github"]?.ci;
  return ui.h("span", { class: "px-chip", style: `border-color:${ui.token(model.state === "closed" ? "muted" : "accent")}` },
    ui.link(model.ref), ci === "fail" ? ui.h("span", { title: "CI failed" }, " ✕") : null);
}
