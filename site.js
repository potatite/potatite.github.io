// Theme switch, screenshot tabs and reveal-on-scroll.
(() => {
  const root = document.documentElement;
  root.classList.add("js");
  const watchers = [];
  // True once `part` of the element's height is inside the window.
  const inView = (el, part) => { const r = el.getBoundingClientRect(); return r.top < innerHeight - r.height * part && r.bottom > r.height * part; };
  const themeBtn = document.getElementById("theme");
  if (themeBtn) themeBtn.addEventListener("click", () => {
    const light = root.dataset.theme !== "light";
    if (light) root.dataset.theme = "light"; else delete root.dataset.theme;
    try { localStorage.setItem("theme", light ? "light" : "dark"); } catch (e) {}
  });

  // Screenshot tabs
  const tabs = [...document.querySelectorAll(".tabs button")];
  const shots = [...document.querySelectorAll(".tab-shot")];
  tabs.forEach((b) => b.addEventListener("click", () => {
    tabs.forEach((t) => t.setAttribute("aria-selected", String(t === b)));
    shots.forEach((s, i) => s.classList.toggle("on", i === Number(b.dataset.tab)));
  }));

  // 3D tilt: Potatite screenshots lean toward the mouse, with a soft glare where it points.
  const canTilt = matchMedia("(hover: hover) and (pointer: fine)").matches && !matchMedia("(prefers-reduced-motion: reduce)").matches;
  if (canTilt) document.querySelectorAll(".tilt").forEach((card) => {
    const max = card.classList.contains("hero-shot") ? 6 : 9; // degrees; the big hero leans a little less
    let frame = 0;
    card.addEventListener("pointermove", (e) => {
      cancelAnimationFrame(frame);
      frame = requestAnimationFrame(() => {
        const r = card.getBoundingClientRect();
        const x = (e.clientX - r.left) / r.width, y = (e.clientY - r.top) / r.height;
        card.classList.add("moving");
        card.style.setProperty("--ry", `${((x - 0.5) * 2 * max).toFixed(2)}deg`);
        card.style.setProperty("--rx", `${((0.5 - y) * 2 * max).toFixed(2)}deg`);
        card.style.setProperty("--s", "1.02");
        card.style.setProperty("--gx", `${(x * 100).toFixed(1)}%`);
        card.style.setProperty("--gy", `${(y * 100).toFixed(1)}%`);
      });
    });
    card.addEventListener("pointerleave", () => {
      cancelAnimationFrame(frame);
      card.classList.remove("moving");
      ["--rx", "--ry", "--s"].forEach((p) => card.style.removeProperty(p));
    });
  });

  // Reveal sections as they scroll in (plain scroll checks, so it also works where observers don't fire).
  document.querySelectorAll(".reveal").forEach((el) => watchers.push(() => { if (inView(el, 0.12)) el.classList.add("seen"); }));
  const check = () => watchers.forEach((w) => w());
  addEventListener("scroll", check, { passive: true });
  addEventListener("resize", check);
  check();
})();
