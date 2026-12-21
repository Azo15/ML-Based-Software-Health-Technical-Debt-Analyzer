"use strict";

// Track the section nearest the reading position, including on long reports.
(() => {
  const root = document.documentElement;
  const selector = "#welcome, #results .files-card, #compare-view .compare-section";
  let frame = 0;
  let active = null;
  function update() {
    frame = 0;
    const sections = Array.from(document.querySelectorAll(selector))
      .filter((section) => section.getClientRects().length);
    const readingLine = window.innerHeight * 0.3;
    const current = sections.filter((section) => section.getBoundingClientRect().top <= readingLine)
      .at(-1) || sections[0];
    if (current !== active) {
      active?.classList.remove("is-reading");
      current?.classList.add("is-reading");
      active = current;
    }
    if (current) {
      const rect = current.getBoundingClientRect();
      const progress = Math.max(0, Math.min(1, (readingLine - rect.top) / Math.max(1, rect.height)));
      current.style.setProperty("--reading-progress", String(progress));
    }
  }
  function schedule() {
    if (!frame) frame = requestAnimationFrame(update);
  }
  window.addEventListener("scroll", schedule, { passive: true });
  window.addEventListener("resize", schedule);
  document.addEventListener("codescope:motion-change", schedule);
  const observer = new MutationObserver(schedule);
  observer.observe(document.querySelector("main"), {
    subtree: true, attributes: true, attributeFilter: ["hidden"],
  });
  window.addEventListener("pagehide", () => {
    observer.disconnect();
    cancelAnimationFrame(frame);
  }, { once: true });
  root.classList.add("section-motion-ready");
  schedule();
})();
