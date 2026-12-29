"use strict";
const $ = (id) => document.getElementById(id);
const states = {
  queued: "Sırada",
  running: "Analiz sürüyor",
  succeeded: "Tamamlandı",
  failed: "Tamamlanamadı",
};
const stages = {
  validating: "Proje kontrol ediliyor",
  mining: "Git geçmişi inceleniyor",
  historical_metrics: "Geçmiş ölçümler hesaplanıyor",
  training: "Model değerlendiriliyor",
  current_files: "Mevcut dosyalar inceleniyor",
  completed: "Analiz tamamlandı",
};
const reasons = {
  environment_directory: "Sanal ortam dosyası",
  excluded_by_filter: "Seçtiğin filtreyle hariç tutuldu",
  outside_repository: "Proje dışında",
  missing_file: "Dosya bulunamadı",
  unreadable_file: "Dosya okunamadı",
  empty_file: "Boş dosya",
  invalid_python: "Python sözdizimi geçersiz",
};
const errors = {
  empty_history:
    "Bu Git deposunda henüz commit yok. Önce ilk commit’i oluşturup yeniden dene.",
  missing_repository: "Proje klasörü bulunamadı. Tam klasör yolunu kontrol et.",
  git_error: "Bu klasör bir Git deposu değil veya Git tarafından okunamıyor.",
  repository_root_required: "Git deposunun ana klasörünü seç.",
  history_failed: "Projenin Git geçmişi okunamadı.",
  interrupted:
    "Uygulama kapandığı için analiz yarıda kaldı. Yeniden başlatabilirsin.",
  internal_error:
    "Analiz sırasında beklenmeyen bir hata oluştu. Yeniden deneyebilirsin.",
};
const ruleMeta = {
  complex_function: {
    label: "Karmaşık fonksiyon",
    suggestion:
      "Dallanma sayısı yüksek. Fonksiyonu testlerle birlikte daha küçük, anlamlı adımlara ayırmayı değerlendir.",
  },
  large_file: {
    label: "Büyük dosya",
    suggestion:
      "Dosyanın farklı sorumluluklarını daha küçük modüllere ayırmayı değerlendir.",
  },
  dense_expressions: {
    label: "Yoğun ifadeler",
    suggestion:
      "Karmaşık ifadeleri sadeleştir; ara sonuçlara anlamlı isimler ver.",
  },
};
function ruleLabel(rule) {
  return ruleMeta[rule]?.label || rule;
}
const ruleMetricSpec = {
  complex_function: {
    key: "cyclomatic_complexity_max",
    label: "En yüksek karmaşıklık",
    decimals: 1,
  },
  large_file: {
    key: "loc",
    label: "Kod satırı (LOC)",
    decimals: 0,
  },
  dense_expressions: {
    key: "halstead_difficulty",
    label: "Halstead zorluğu",
    decimals: 1,
  },
};
function indexByPath(items) {
  const map = new Map();
  for (const item of items || []) {
    if (item?.path) map.set(item.path, item);
  }
  return map;
}
function indexFindingsByRule(file) {
  const map = new Map();
  for (const finding of file?.result?.maintainability_findings || []) {
    if (finding?.rule && !map.has(finding.rule)) map.set(finding.rule, finding);
  }
  return map;
}
function compareReports(olderReport, newerReport, olderJob, newerJob) {
  const olderFiles = indexByPath(olderReport.files);
  const newerFiles = indexByPath(newerReport.files);
  const olderSkipped = indexByPath(olderReport.skipped_files);
  const newerSkipped = indexByPath(newerReport.skipped_files);
  const allPaths = Array.from(
    new Set([...olderFiles.keys(), ...newerFiles.keys()]),
  ).sort((a, b) => a.localeCompare(b, "tr"));

  const addedFindings = [];
  const removedFindings = [];
  const persistingFindings = [];
  const unmatchedFiles = [];
  let matchedFileCount = 0;

  for (const path of allPaths) {
    const oldFile = olderFiles.get(path);
    const newFile = newerFiles.get(path);
    if (!oldFile || !newFile) {
      unmatchedFiles.push({
        path,
        presentIn: newFile ? "newer" : "older",
        otherStatus: (newFile ? olderSkipped : newerSkipped).has(path)
          ? "skipped"
          : "absent",
        skippedReason: newFile
          ? olderSkipped.get(path)?.reason || null
          : newerSkipped.get(path)?.reason || null,
        file: newFile || oldFile,
      });
      continue;
    }
    matchedFileCount += 1;
    const oldRules = indexFindingsByRule(oldFile);
    const newRules = indexFindingsByRule(newFile);

    for (const [rule, finding] of newRules.entries()) {
      if (!oldRules.has(rule)) {
        addedFindings.push({
          path,
          rule,
          finding,
          metrics: newFile.metrics || {},
        });
      } else {
        const spec = ruleMetricSpec[rule];
        const olderValue =
          spec && typeof oldFile.metrics?.[spec.key] === "number"
            ? oldFile.metrics[spec.key]
            : null;
        const newerValue =
          spec && typeof newFile.metrics?.[spec.key] === "number"
            ? newFile.metrics[spec.key]
            : null;
        const delta =
          olderValue !== null && newerValue !== null
            ? newerValue - olderValue
            : null;
        persistingFindings.push({
          path,
          rule,
          metricLabel: spec?.label || "İlgili metrik",
          decimals: spec?.decimals ?? 2,
          olderValue,
          newerValue,
          delta,
          olderFinding: oldRules.get(rule),
          newerFinding: finding,
        });
      }
    }
    for (const [rule, finding] of oldRules.entries()) {
      if (!newRules.has(rule)) {
        removedFindings.push({
          path,
          rule,
          finding,
          metrics: oldFile.metrics || {},
        });
      }
    }
  }

  return {
    olderJob,
    newerJob,
    olderReport,
    newerReport,
    matchedFileCount,
    addedFindings,
    removedFindings,
    persistingFindings,
    unmatchedFiles,
  };
}
let currentId = null,
  viewVersion = 0,
  pollTimer = null,
  files = [],
visibleFiles = [],
  activeFileIndex = -1,
  skippedFiles = [],
  activeView = "list",
  focusedMapPath = "",
  lastJobs = [],
  compareMode = false,
  compareSelection = [];
function setWorkspaceView(view) {
  const labels = {
    "new-scan": "Yeni analiz",
    welcome: "Çalışma alanına genel bakış",
    "job-panel": "Analiz durumu",
    results: "Sonuç özeti",
    "files-section": "Dosya inceleme",
  };
  text("workspace-context", labels[view] || labels["new-scan"]);
  for (const link of document.querySelectorAll(".workspace-nav [data-workspace-target]")) {
    const active = link.dataset.workspaceTarget === view;
    link.classList.toggle("nav-active", active);
    link.classList.toggle("nav-link", !active);
    if (active) link.setAttribute("aria-current", "page");
    else link.removeAttribute("aria-current");
  }
}
for (const link of document.querySelectorAll("[data-workspace-target]")) {
  link.addEventListener("click", (event) => {
    const target = $(link.dataset.workspaceTarget);
    if (!target || target.hidden) return;
    event.preventDefault();
    target.scrollIntoView({ behavior: workspaceScrollBehavior(), block: "start" });
    setWorkspaceView(link.dataset.workspaceTarget);
  });
}
function text(id, value) {
  $(id).textContent = value;
}
function workspaceScrollBehavior() {
  return document.documentElement.classList.contains("motion-paused") ||
    matchMedia("(prefers-reduced-motion: reduce)").matches
    ? "auto"
    : "smooth";
}
let revealObserver = null;
let sectionObserver = null;
let storyObserver = null;
let currentFlowStep = null;
let scrollFrame = 0;
let currentStoryStep = 0;
function getVisibleFlowSections() {
  const items = [{ id: "new-scan", label: "Analiz", signalStep: 0 }];
  if (!$("job-panel").hidden) {
    items.push({ id: "job-panel", label: "Durum", signalStep: 1 });
  }
  if (!$("welcome").hidden) {
    items.push({ id: "welcome", label: "Nasıl çalışır", signalStep: 1 });
  }
  if (!$("results").hidden) {
    items.push({ id: "results", label: "Özet", signalStep: 1 });
    items.push({
      id: "files-section",
      label: activeView === "map" ? "Repo haritası" : "Bulgular",
      signalStep: 2,
    });
    items.push({ id: "results-details", label: "Atlanan dosyalar", signalStep: 2 });
    items.push({ id: "results-model-details", label: "Model notları", signalStep: 2 });
  }
  if (!$("compare-view").hidden) {
    items.push({ id: "compare-view", label: "Karşılaştırma", signalStep: 2 });
    items.push({
      id: "cmp-persisting-section",
      label: "Metrik değişimleri",
      signalStep: 2,
    });
  }
  return items;
}
function syncSignalHighlight(stepIndex) {
  if (currentFlowStep === "welcome") return;
  const rows = document.querySelectorAll(".signal-art .signal-row");
  rows.forEach((row, idx) => {
    row.classList.toggle("is-scroll-highlighted", idx === stepIndex);
  });
}
function setActiveStoryStep(index) {
  const steps = Array.from(document.querySelectorAll("[data-story-step]"));
  if (!steps.length) return;
  const next = Math.max(0, Math.min(steps.length - 1, index));
  currentStoryStep = next;
  steps.forEach((step, stepIndex) => {
    step.classList.toggle("is-story-active", stepIndex === next);
    step.classList.toggle("is-story-past", stepIndex < next);
  });
  document.querySelectorAll("[data-story-row]").forEach((row) => {
    const rowIndex = Number(row.dataset.storyRow);
    row.classList.toggle("is-story-current", rowIndex === next);
    row.classList.toggle("is-story-complete", rowIndex < next);
  });
  document.querySelectorAll("[data-story-connector]").forEach((connector) => {
    connector.classList.toggle(
      "is-story-complete",
      Number(connector.dataset.storyConnector) < next,
    );
  });
  const captions = ["01 — KEŞFET", "02 — ANLA", "03 — KARAR"];
  text("story-step-label", captions[next] || captions[0]);
}
function updateScrollProgress() {
  const nav = $("scroll-flow-nav");
  const maxScroll =
    document.documentElement.scrollHeight - window.innerHeight;
  const pageProgress = maxScroll > 0 ? window.scrollY / maxScroll : 0;
  nav.style.setProperty(
    "--scroll-progress",
    `${Math.max(0, Math.min(1, pageProgress)) * 100}%`,
  );

  const welcome = $("welcome");
  const fill = $("story-progress-fill");
  if (!welcome.hidden && fill) {
    const rect = welcome.getBoundingClientRect();
    const storyRect = welcome.querySelector(".analysis-story").getBoundingClientRect();
    const storyStart = storyRect.top + window.scrollY - window.innerHeight * 0.35;
    const storyEnd = rect.bottom + window.scrollY - window.innerHeight * 0.65;
    const range = Math.max(1, storyEnd - storyStart);
    const progress = (window.scrollY - storyStart) / range;
    fill.style.transform = `scaleX(${Math.max(0, Math.min(1, progress))})`;
  }
}
function scheduleScrollProgress() {
  if (scrollFrame) return;
  scrollFrame = requestAnimationFrame(() => {
    scrollFrame = 0;
    updateScrollProgress();
  });
}
function initStoryScroll() {
  storyObserver?.disconnect();
  storyObserver = null;
  const steps = Array.from(document.querySelectorAll("[data-story-step]"));
  if (!steps.length) return;
  setActiveStoryStep(currentStoryStep);
  if (!("IntersectionObserver" in window) || isMotionReduced()) return;
  storyObserver = new IntersectionObserver(
    (entries) => {
      if (!entries.some((entry) => entry.isIntersecting)) return;
      const center = window.innerHeight / 2;
      const visible = steps
        .map((step) => ({ step, rect: step.getBoundingClientRect() }))
        .filter(({ rect }) => rect.bottom > center - 30 && rect.top < center + 30)
        .sort(
          (a, b) =>
            Math.abs(a.rect.top + a.rect.height / 2 - center) -
            Math.abs(b.rect.top + b.rect.height / 2 - center),
        );
      if (visible.length) {
        setActiveStoryStep(Number(visible[0].step.dataset.storyStep));
      }
    },
    { rootMargin: "-31% 0px -31% 0px", threshold: [0, 0.12, 0.3] },
  );
  for (const step of steps) storyObserver.observe(step);
}
function setActiveFlowSection(id, signalStep = 0) {
  currentFlowStep = id;
  for (const link of $("scroll-flow-nav").querySelectorAll("a")) {
    const active = link.dataset.target === id;
    link.classList.toggle("is-active", active);
    if (active) link.setAttribute("aria-current", "location");
    else link.removeAttribute("aria-current");
  }
  syncSignalHighlight(signalStep);
}
function refreshScrollFlowNav() {
  if (sectionObserver) {
    sectionObserver.disconnect();
    sectionObserver = null;
  }
  const sections = getVisibleFlowSections();
  const nav = $("scroll-flow-nav");
  nav.replaceChildren();
  nav.hidden = sections.length < 2;
  if (sections.length < 2) return;
  for (let i = 0; i < sections.length; i += 1) {
    const sec = sections[i];
    if (i > 0) {
      const sep = document.createElement("span");
      sep.className = "flow-sep";
      sep.setAttribute("aria-hidden", "true");
      sep.textContent = "→";
      nav.append(sep);
    }
    const link = document.createElement("a");
    link.href = `#${sec.id}`;
    link.dataset.target = sec.id;
    link.textContent = sec.label;
    link.addEventListener("click", (event) => {
      event.preventDefault();
      const target = $(sec.id);
      if (!target) return;
      target.scrollIntoView({
        behavior: isMotionReduced() ? "auto" : "smooth",
        block: "start",
      });
      setActiveFlowSection(sec.id, sec.signalStep);
    });
    nav.append(link);
  }
  const activeSec =
    sections.find((s) => s.id === currentFlowStep) || sections[0];
  setActiveFlowSection(activeSec.id, activeSec.signalStep);
  if (!("IntersectionObserver" in window)) return;
  const stepMap = new Map(sections.map((s) => [s.id, s.signalStep]));
  sectionObserver = new IntersectionObserver(
    (entries) => {
      const visible = entries
        .filter((e) => e.isIntersecting)
        .sort((a, b) => a.boundingClientRect.top - b.boundingClientRect.top);
      if (!visible.length) return;
      const topId = visible[0].target.id;
      setActiveFlowSection(topId, stepMap.get(topId) ?? 0);
    },
    { rootMargin: "-18% 0px -60% 0px", threshold: 0 },
  );
  for (const sec of sections) {
    const target = $(sec.id);
    if (target) sectionObserver.observe(target);
  }
  scheduleScrollProgress();
}
function revealAllImmediately() {
  for (const el of document.querySelectorAll("[data-scroll-reveal]")) {
    el.classList.add("is-revealed");
    if (revealObserver) revealObserver.unobserve(el);
  }
}
function isMotionReduced() {
  return (
    document.documentElement.classList.contains("motion-paused") ||
    matchMedia("(prefers-reduced-motion: reduce)").matches
  );
}
function observeScrollReveals(scope = document, { reset = false } = {}) {
  const targets = Array.from(scope.querySelectorAll("[data-scroll-reveal]"));
  if (scope !== document && scope.hasAttribute?.("data-scroll-reveal")) {
    targets.unshift(scope);
  }
  if (!targets.length) return;
  if (!("IntersectionObserver" in window) || isMotionReduced()) {
    for (const el of targets) el.classList.add("is-revealed");
    return;
  }
  const vh = window.innerHeight || 800;
  for (const el of targets) {
    if (el.closest("[hidden]") || el.hidden) continue;
    if (reset) el.classList.remove("is-revealed");
    const rect = el.getBoundingClientRect();
    if (rect.top < vh * 0.9) {
      el.classList.add("is-revealed");
      revealObserver?.unobserve(el);
    } else if (!el.classList.contains("is-revealed")) {
      revealObserver?.observe(el);
    }
  }
}
function initScrollReveal() {
  if (!("IntersectionObserver" in window)) {
    revealAllImmediately();
    return;
  }
  document.documentElement.classList.add("scroll-ready");
  revealObserver = new IntersectionObserver(
    (entries) => {
      for (const entry of entries) {
        if (!entry.isIntersecting) continue;
        entry.target.classList.add("is-revealed");
        revealObserver.unobserve(entry.target);
      }
    },
    { threshold: 0.08, rootMargin: "0px 0px -40px 0px" },
  );
  observeScrollReveals(document);
}
document.addEventListener("codescope:motion-change", (event) => {
  if (event.detail?.paused) {
    revealAllImmediately();
    storyObserver?.disconnect();
    storyObserver = null;
  } else {
    observeScrollReveals(document);
    initStoryScroll();
  }
});
window.addEventListener("pagehide", () => {
  revealObserver?.disconnect();
  sectionObserver?.disconnect();
  storyObserver?.disconnect();
  cancelAnimationFrame(scrollFrame);
});
function revealSection(el) {
  el.classList.remove("panel-enter");
  void el.offsetWidth;
  el.classList.add("panel-enter");

}
function projectName(path) {
  return path.replace(/\\/g, "/").replace(/\/$/, "").split("/").pop() || path;
}
function normalizeRepoPath(path) {
  return (path || "").replace(/\\/g, "/").replace(/\/+$/, "").toLowerCase();
}
async function api(url, options) {
  let response;
  try {
    response = await fetch(url, options);
  } catch {
    throw new Error(
      "Uygulamaya ulaşılamıyor. Yerel servisin çalıştığını kontrol edip yeniden dene.",
    );
  }
  const body = await response.json();
  if (!response.ok)
    throw new Error(
      response.status === 429
        ? "Analiz kuyruğu dolu. Bir analiz tamamlanınca yeniden dene."
        : response.status === 422
          ? "Analiz seçeneklerini kontrol et."
          : typeof body.detail === "string"
            ? body.detail
            : "İşlem tamamlanamadı.",
    );
  return body;
}
function showError(error) {
  text("form-error", error.message);
  $("form-error").hidden = false;
}
function updateCompareBar() {
  $("compare-bar").hidden = !compareMode;
  $("compare-mode-btn").setAttribute("aria-pressed", String(compareMode));
  $("compare-mode-btn").classList.toggle("active", compareMode);
  const count = compareSelection.length;
  $("run-compare").disabled = count !== 2;
  $("run-compare").textContent = `Karşılaştır (${count}/2)`;
  if (count === 0) {
    text("compare-hint", "Aynı depodan 2 tamamlanmış analiz seç.");
  } else if (count === 1) {
    text(
      "compare-hint",
      `${projectName(compareSelection[0].payload?.repo_path || "Proje")} için 2. analizi seç.`,
    );
  } else {
    text(
      "compare-hint",
      `${projectName(compareSelection[0].payload?.repo_path || "Proje")} · 2 analiz seçildi.`,
    );
  }
}
function toggleCompareSelection(job) {
  const existingIndex = compareSelection.findIndex((item) => item.id === job.id);
  if (existingIndex >= 0) {
    compareSelection.splice(existingIndex, 1);
  } else {
    if (job.state !== "succeeded") return;
    if (compareSelection.length > 0) {
      const targetRepo = normalizeRepoPath(compareSelection[0].payload?.repo_path);
      if (normalizeRepoPath(job.payload?.repo_path) !== targetRepo) return;
    }
    if (compareSelection.length >= 2) {
      compareSelection = [compareSelection[1], job];
    } else {
      compareSelection.push(job);
    }
  }
  updateCompareBar();
  renderHistory(lastJobs);
}
function renderHistory(jobs) {
  lastJobs = jobs;
  $("history").replaceChildren();
  if (!jobs.length) {
    const p = document.createElement("p");
    p.className = "muted";
    p.textContent = "Henüz analiz yok.";
    $("history").append(p);
  }
  const anchorRepo =
    compareMode && compareSelection.length > 0
      ? normalizeRepoPath(compareSelection[0].payload?.repo_path)
      : null;
  for (const job of jobs) {
    const button = document.createElement("button");
    button.type = "button";
    const selectedIdx = compareSelection.findIndex((item) => item.id === job.id);
    const isSelected = selectedIdx >= 0;
    const isCompatible =
      !compareMode ||
      (job.state === "succeeded" &&
        (anchorRepo === null ||
          normalizeRepoPath(job.payload?.repo_path) === anchorRepo));
    button.className = [
      !compareMode && job.id === currentId ? "active" : "",
      compareMode && isSelected ? "compare-selected" : "",
    ]
      .filter(Boolean)
      .join(" ");
    if (compareMode) {
      button.setAttribute("aria-pressed", String(isSelected));
      button.disabled = !isCompatible && !isSelected;
    } else if (job.id === currentId) {
      button.setAttribute("aria-current", "true");
    }
    const name = document.createElement("strong");
    name.textContent = projectName(job.payload?.repo_path || "Proje");
    const detail = document.createElement("small");
    const dateStr = new Date(job.created).toLocaleString("tr-TR", {
      dateStyle: "short",
      timeStyle: "short",
    });
    detail.textContent = `${states[job.state] || job.state} · ${dateStr}`;
    button.append(name, detail);
    if (compareMode && isSelected) {
      const badge = document.createElement("span");
      badge.className = "compare-order-badge";
      badge.textContent = `${selectedIdx + 1}. seçim`;
      button.append(badge);
    }
    button.addEventListener("click", () => {
      if (compareMode) toggleCompareSelection(job);
      else selectJob(job.id);
    });
    $("history").append(button);
  }
  renderRecentRepositories(jobs);
}
function renderRecentRepositories(jobs) {
  const container = $("recent-repositories");
  const list = $("recent-repository-list");
  const seen = new Set();
  const repositories = [];
  for (const job of jobs) {
    const path = job.payload?.repo_path;
    if (!path) continue;
    const key = path.replace(/[\\/]+$/, "").replace(/\\/g, "/").toLocaleLowerCase("en-US");
    if (seen.has(key)) continue;
    seen.add(key);
    repositories.push({ job, path });
    if (repositories.length === 3) break;
  }
  list.replaceChildren();
  container.hidden = repositories.length === 0;
  for (const { job, path } of repositories) {
    const button = document.createElement("button");
    button.className = "recent-repository";
    button.type = "button";
    button.setAttribute("aria-label", `${projectName(path)} projesini yeniden analiz için seç`);
    button.title = path;
    const name = document.createElement("strong");
    name.textContent = projectName(path);
    const details = document.createElement("span");
    details.textContent = `${states[job.state] || job.state} · ${new Date(job.created).toLocaleDateString("tr-TR")}`;
    const icon = document.createElement("span");
    icon.className = "recent-repository-icon";
    icon.setAttribute("aria-hidden", "true");
    icon.textContent = "↗";
    button.append(name, details, icon);
    button.addEventListener("click", () => {
      $("repo").value = path;
      $("repo").focus();
      $("repo").scrollIntoView({ behavior: workspaceScrollBehavior(), block: "center" });
      setWorkspaceView("new-scan");
      text("workspace-context", `${projectName(path)} · hazır`);
    });
    list.append(button);
  }
}
async function refreshHistory() {
  const jobs = await api("/api/scans");
  const validIds = new Set(jobs.map((j) => j.id));
  compareSelection = compareSelection.filter((j) => validIds.has(j.id));
  updateCompareBar();
  renderHistory(jobs);
  return jobs;
}
const stageOrder = [
  "validating",
  "mining",
  "historical_metrics",
  "training",
  "current_files",
  "completed",
];
function updateJobStages(job) {
  const panel = $("job-panel");
  panel.dataset.state = job?.state || "queued";
  const stage =
    job?.state === "succeeded" ? "completed" : job?.progress?.stage || null;
  const activeIdx = stage ? stageOrder.indexOf(stage) : -1;
  for (const el of $("job-stages").querySelectorAll(".job-stage")) {
    const idx = stageOrder.indexOf(el.dataset.stage);
    el.classList.remove("is-done", "is-active");
    if (job?.state === "failed") continue;
    if (job?.state === "succeeded" || (activeIdx >= 0 && idx < activeIdx)) {
      el.classList.add("is-done");
    } else if (activeIdx >= 0 && idx === activeIdx) {
      el.classList.add("is-active");
    }
  }
}
async function selectJob(id) {
  currentId = id;
  const version = ++viewVersion;
  clearTimeout(pollTimer);
  history.replaceState(null, "", `#scan=${encodeURIComponent(id)}`);
  $("results").hidden = true;
  $("compare-view").hidden = true;
  $("welcome").hidden = true;
  document.querySelector("[data-workspace-target='welcome']")?.setAttribute("hidden", "");
  $("job-panel").hidden = false;
  document.querySelector("[data-workspace-target='job-panel']")?.removeAttribute("hidden");
  document.querySelector("[data-workspace-target='results']")?.setAttribute("hidden", "");
  document.querySelector("[data-workspace-target='files-section']")?.setAttribute("hidden", "");
  setWorkspaceView("job-panel");

  $("job-panel").dataset.state = "loading";
  $("form-error").hidden = true;
  text("job-title", "Analiz yükleniyor…");
  text("job-state", "Yükleniyor");
  text("job-description", "");
  updateJobStages(null);
  observeScrollReveals($("job-panel"), { reset: true });
  refreshScrollFlowNav();
  $("job-progress").hidden = false;
  $("job-progress").removeAttribute("value");
  async function poll() {
    try {
      const job = await api(`/api/scans/${encodeURIComponent(id)}`);
      if (version !== viewVersion) return;
      text("job-title", projectName(job.payload.repo_path));
      text("job-state", states[job.state]);
      updateJobStages(job);
      const p = job.progress;
      updateJobStages(job.state, p?.stage);
      text(
        "job-description",
        job.state === "failed"
          ? errors[job.error?.code] ||
              job.error?.message ||
              "Analiz tamamlanamadı."
          : job.state === "queued"
            ? "Sıradaki analiz bekleniyor."
            : (stages[p?.stage] || "Analiz hazırlanıyor…") +
              (p?.total ? ` · ${p.completed} / ${p.total}` : ""),
      );
      $("job-progress").hidden = ["failed", "succeeded"].includes(job.state);
      document.querySelector("[data-workspace-target='results']")?.toggleAttribute("hidden", job.state !== "succeeded");
      document.querySelector(".job-jump").hidden = job.state !== "succeeded";
      if (p?.total) {
        $("job-progress").max = p.total;
        $("job-progress").value = p.completed;
        text("progress-detail", `${p.completed} / ${p.total} · ${stages[p.stage] || "İşleniyor"}`);
      } else $("job-progress").removeAttribute("value");
      if (!p?.total) {
        text(
          "progress-detail",
          job.state === "queued"
            ? "Kuyrukta · analiz sırası bekleniyor"
            : job.state === "succeeded"
              ? "Rapor hazır · sonuç özeti görüntülenebilir"
              : job.state === "failed"
                ? "İşlem durdu · hata ayrıntısını kontrol et"
                : stages[p?.stage] || "Aşama bilgisi bekleniyor",
        );
      }
      if (job.state === "succeeded") {
        const report = await api(`/api/scans/${id}/report`);
        if (version !== viewVersion) return;
        renderReport(report, job);
        await refreshHistory();
      } else if (job.state === "failed") await refreshHistory();
      else pollTimer = setTimeout(poll, 1200);
    } catch (error) {
      if (version === viewVersion) {
        showError(error);
        $("job-progress").hidden = true;
      }
    }
  }
  await poll();
}
function updateJobStages(state, activeStage) {
  const stageElements = Array.from(document.querySelectorAll(".job-stage"));
  let activeIndex = stageElements.findIndex(
    (element) => element.dataset.stage === activeStage,
  );
  if (activeIndex < 0 && state === "queued") activeIndex = 0;
  stageElements.forEach((element, index) => {
    element.classList.toggle("is-past", index < activeIndex);
    element.classList.toggle("is-active", index === activeIndex && ["running", "queued"].includes(state));
    element.classList.toggle("is-done", index === activeIndex && state === "succeeded");
    element.classList.toggle("is-failed", index === activeIndex && state === "failed");
    if (index === activeIndex && ["running", "queued"].includes(state)) {
      element.setAttribute("aria-current", "step");
    } else element.removeAttribute("aria-current");
  });
}

function formatDateTime(value) {
  if (!value) return "Tarih bilinmiyor";
  return new Date(value).toLocaleString("tr-TR", {
    dateStyle: "medium",
    timeStyle: "short",
  });
}
function renderCompareDateCard(label, job, report) {
  const card = document.createElement("div");
  card.className = "card compare-date-card";
  const eyebrow = document.createElement("span");
  eyebrow.className = "eyebrow";
  eyebrow.textContent = label;
  const time = document.createElement("strong");
  time.textContent = formatDateTime(job.created);
  const meta = document.createElement("p");
  meta.className = "muted";
  const parts = [`Durum: ${report.status || "bilinmiyor"}`];
  if (report.repository_state?.head) {
    parts.push(`HEAD: ${report.repository_state.head.slice(0, 7)}`);
  }
  parts.push(`İncelenen: ${(report.files || []).length} dosya`);
  meta.textContent = parts.join(" · ");
  const counts = document.createElement("div");
  counts.className = "compare-date-counts";
  const findings = (report.files || []).reduce(
    (total, file) => total + (file.result?.maintainability_findings || []).length,
    0,
  );
  counts.textContent = `${findings} bulgu · ${(report.skipped_files || []).length} atlanan`;
  card.append(eyebrow, time, meta, counts);
  return card;
}
function formatMetricValue(value, decimals = 1) {
  if (typeof value !== "number" || Number.isNaN(value)) {
    return "Karşılaştırılamıyor";
  }
  return decimals === 0 ? String(Math.round(value)) : value.toFixed(decimals);
}
function formatDeltaValue(delta, decimals = 1) {
  if (typeof delta !== "number" || Number.isNaN(delta)) {
    return { text: "Karşılaştırılamıyor", cls: "delta-unknown" };
  }
  if (delta === 0) return { text: "0", cls: "delta-flat" };
  const formatted =
    decimals === 0 ? String(Math.round(delta)) : delta.toFixed(decimals);
  return delta > 0
    ? { text: `+${formatted}`, cls: "delta-up" }
    : { text: formatted, cls: "delta-down" };
}
function renderMetricComparison(item) {
  const visual = document.createElement("div");
  visual.className = "metric-comparison";
  const values = [item.olderValue, item.newerValue];
  const maximum = Math.max(0, ...values.filter((value) => Number.isFinite(value)));
  for (const [index, value] of values.entries()) {
    const row = document.createElement("div");
    row.className = "metric-comparison-row";
    const label = document.createElement("span");
    label.textContent = index === 0 ? "Önce" : "Sonra";
    const track = document.createElement("span");
    track.className = "metric-comparison-track";
    const fill = document.createElement("span");
    fill.className = index === 0 ? "metric-before" : "metric-after";
    fill.style.width = `${maximum && Number.isFinite(value) ? Math.max(0, value / maximum * 100) : 0}%`;
    track.append(fill);
    const number = document.createElement("span");
    number.textContent = formatMetricValue(value, item.decimals);
    row.append(label, track, number);
    visual.append(row);
  }
  return visual;
}
function renderDiffFindingList(containerId, items, emptyMessage) {
  const container = $(containerId);
  container.replaceChildren();
  if (!items.length) {
    const p = document.createElement("p");
    p.className = "empty-message";
    p.textContent = emptyMessage;
    container.append(p);
    return;
  }
  for (const item of items) {
    const card = document.createElement("div");
    card.className = "diff-item";
    const top = document.createElement("div");
    top.className = "diff-item-top";
    const path = document.createElement("code");
    path.className = "diff-path";
    path.textContent = item.path;
    const badges = document.createElement("div");
    badges.className = "rule-badges";
    const ruleBadge = document.createElement("span");
    ruleBadge.className = `rule-badge rule-${item.rule}`;
    ruleBadge.textContent = ruleLabel(item.rule);
    badges.append(ruleBadge);
    const spec = ruleMetricSpec[item.rule];
    if (spec && typeof item.metrics?.[spec.key] === "number") {
      const metricChip = document.createElement("span");
      metricChip.className = "metric-chip";
      metricChip.textContent = `${spec.label}: ${formatMetricValue(item.metrics[spec.key], spec.decimals)}`;
      badges.append(metricChip);
    }
    top.append(path, badges);
    card.append(top);
    if (item.finding?.reason) {
      const reason = document.createElement("p");
      reason.className = "diff-reason";
      reason.textContent = item.finding.reason;
      card.append(reason);
    }
    if (item.finding?.suggestion) {
      const suggestion = document.createElement("p");
      suggestion.className = "diff-suggestion";
      suggestion.textContent = item.finding.suggestion;
      card.append(suggestion);
    }
    container.append(card);
  }
}
function renderPersistingFindings(items) {
  const tbody = $("cmp-persisting-rows");
  tbody.replaceChildren();
  $("cmp-persisting-empty").hidden = items.length > 0;
  for (const item of items) {
    const tr = document.createElement("tr");
    const tdPath = document.createElement("td");
    tdPath.dataset.label = "Dosya yolu";
    const code = document.createElement("code");
    code.className = "diff-path";
    code.textContent = item.path;
    tdPath.append(code);

    const tdRule = document.createElement("td");
    tdRule.dataset.label = "Bulgu türü";
    const badge = document.createElement("span");
    badge.className = `rule-badge rule-${item.rule}`;
    badge.textContent = ruleLabel(item.rule);
    tdRule.append(badge);

    const tdMetric = document.createElement("td");
    tdMetric.dataset.label = "İlgili metrik";
    tdMetric.textContent = item.metricLabel;
    tdMetric.append(renderMetricComparison(item));

    const tdOld = document.createElement("td");
    tdOld.dataset.label = "Önceki";
    tdOld.textContent = formatMetricValue(item.olderValue, item.decimals);

    const tdNew = document.createElement("td");
    tdNew.dataset.label = "Yeni";
    tdNew.textContent = formatMetricValue(item.newerValue, item.decimals);

    const tdDelta = document.createElement("td");
    tdDelta.dataset.label = "Değişim";
    const deltaInfo = formatDeltaValue(item.delta, item.decimals);
    const deltaBadge = document.createElement("span");
    deltaBadge.className = `delta-badge ${deltaInfo.cls}`;
    deltaBadge.textContent = deltaInfo.text;
    tdDelta.append(deltaBadge);

    tr.append(tdPath, tdRule, tdMetric, tdOld, tdNew, tdDelta);
    tbody.append(tr);
  }
}
function renderUnmatchedFiles(items) {
  const container = $("cmp-unmatched-list");
  container.replaceChildren();
  if (!items.length) {
    const p = document.createElement("p");
    p.className = "empty-message";
    p.textContent = "Tüm analiz edilen dosyalar iki raporda da eşleşti.";
    container.append(p);
    return;
  }
  for (const item of items) {
    const card = document.createElement("div");
    card.className = "diff-item unmatched-item";
    const top = document.createElement("div");
    top.className = "diff-item-top";
    const path = document.createElement("code");
    path.className = "diff-path";
    path.textContent = item.path;
    const badge = document.createElement("span");
    badge.className = "unmatched-badge";
    badge.textContent = item.otherStatus === "skipped" ? "Diğer raporda atlandı" : "Diğer raporda yok";
    top.append(path, badge);
    const reason = document.createElement("p");
    reason.className = "diff-reason";
    const side =
      item.presentIn === "newer"
        ? "Yalnızca yeni raporda analiz edildi"
        : "Yalnızca önceki raporda analiz edildi";
    const skipText = item.skippedReason
      ? ` (diğer raporda atlanma nedeni: ${reasons[item.skippedReason] || item.skippedReason})`
      : "";
    reason.textContent = `${side}${skipText}.`;
    card.append(top, reason);
    container.append(card);
  }
}
let currentComparison = null;
function renderComparisonItems() {
  if (!currentComparison) return;
  const query = $("compare-search").value.trim().toLocaleLowerCase("tr");
  const rule = $("compare-rule").value;
  const side = $("compare-side").value;
  const matches = (item) =>
    (!query || `${item.path} ${item.rule || ""} ${ruleLabel(item.rule || "")}`.toLocaleLowerCase("tr").includes(query)) &&
    (rule === "all" || item.rule === rule);
  const added = currentComparison.addedFindings.filter(matches);
  const removed = currentComparison.removedFindings.filter(matches);
  const persisting = currentComparison.persistingFindings.filter(matches);
  const unmatched = currentComparison.unmatchedFiles.filter((item) =>
    (!query || item.path.toLocaleLowerCase("tr").includes(query)) &&
    (side === "all" || item.presentIn === side) &&
    (rule === "all" || indexFindingsByRule(item.file).has(rule)),
  );
  text("compare-filter-count", `${added.length + removed.length + persisting.length} bulgu · ${unmatched.length} eşleşmeyen dosya`);
  renderDiffFindingList("cmp-added-list", added, "Gösterilecek yeni bulgu yok.");
  renderDiffFindingList("cmp-removed-list", removed, "Gösterilecek kaybolan bulgu yok.");
  renderPersistingFindings(persisting);
  renderUnmatchedFiles(unmatched);
}
function resetComparisonFilters() {
  $("compare-search").value = "";
  $("compare-rule").value = "all";
  $("compare-side").value = "all";
}
function renderComparison(diff) {
  $("welcome").hidden = true;
  $("job-panel").hidden = true;
  $("results").hidden = true;
  $("form-error").hidden = true;
  $("compare-view").hidden = false;
  revealSection($("compare-view"));
  observeScrollReveals($("compare-view"), { reset: true });
  refreshScrollFlowNav();

  const repoDisplay =
    diff.newerReport.repository ||
    diff.newerJob.payload?.repo_path ||
    diff.olderJob.payload?.repo_path ||
    "Depo";
  text("compare-repo-name", projectName(repoDisplay));
  text("compare-repo-path", repoDisplay);

  $("compare-dates").replaceChildren(
    renderCompareDateCard("ÖNCEKİ ANALİZ", diff.olderJob, diff.olderReport),
    renderCompareDateCard("YENİ ANALİZ", diff.newerJob, diff.newerReport),
  );

  const warnings = [];
  if (
    normalizeRepoPath(diff.olderReport.repository) !==
    normalizeRepoPath(diff.newerReport.repository)
  ) {
    warnings.push(
      "Seçilen iki raporun depo yolları birebir aynı değil; eşleşmeyen dosyalar karşılaştırılamıyor olarak işaretlendi.",
    );
  }
  if (
    diff.olderReport.status !== "complete" ||
    diff.newerReport.status !== "complete"
  ) {
    warnings.push(
      "En az bir rapor kısmi veya boş tamamlandı; eksik dosyalar karşılaştırma dışında tutuldu.",
    );
  }
  if (diff.matchedFileCount === 0) {
    warnings.push(
      "İki raporda ortak analiz edilmiş dosya bulunamadı; dosya düzeyinde bulgu karşılaştırması yapılamıyor.",
    );
  }
  $("compare-warnings").replaceChildren();
  $("compare-warnings").hidden = warnings.length === 0;
  for (const msg of warnings) {
    const notice = document.createElement("div");
    notice.className = "notice warning-notice";
    notice.textContent = msg;
    $("compare-warnings").append(notice);
  }

  text("cmp-added-count", diff.addedFindings.length);
  text("cmp-removed-count", diff.removedFindings.length);
  text("cmp-persisting-count", diff.persistingFindings.length);
  text("cmp-unmatched-count", diff.unmatchedFiles.length);

  currentComparison = diff;
  resetComparisonFilters();
  renderComparisonItems();
}
$("compare-search").addEventListener("input", renderComparisonItems);
$("compare-rule").addEventListener("change", renderComparisonItems);
$("compare-side").addEventListener("change", renderComparisonItems);
$("compare-reset").addEventListener("click", () => {
  resetComparisonFilters();
  renderComparisonItems();
});
$("compare-print").addEventListener("click", () => window.print());
async function openComparison(jobA, jobB) {
  const ordered = [jobA, jobB].sort(
    (a, b) => new Date(a.created).getTime() - new Date(b.created).getTime(),
  );
  const [olderJob, newerJob] = ordered;
  $("run-compare").disabled = true;
  $("form-error").hidden = true;
  try {
    const [olderReport, newerReport] = await Promise.all([
      api(`/api/scans/${encodeURIComponent(olderJob.id)}/report`),
      api(`/api/scans/${encodeURIComponent(newerJob.id)}/report`),
    ]);
    const diff = compareReports(olderReport, newerReport, olderJob, newerJob);
    renderComparison(diff);
  } catch (error) {
    showError(error);
  } finally {
    updateCompareBar();
  }
}

function renderReport(report, job) {
  files = report.files || [];
  skippedFiles = report.skipped_files || [];
  focusedMapPath = "";
  $("results").hidden = false;
  document.querySelector("[data-workspace-target='results']")?.removeAttribute("hidden");
  document.querySelector("[data-workspace-target='files-section']")?.removeAttribute("hidden");
  setWorkspaceView("results");

  revealSection($("results"));
  observeScrollReveals($("results"), { reset: true });
  refreshScrollFlowNav();

  $("search").value = "";
  $("findings-only").checked = false;
  $("rule-filter").value = "all";
  $("file-sort").value = "original";
  $("include-skipped-map").checked = true;
  text("project-name", projectName(report.repository || job.payload.repo_path));
  const status = {
    complete: "Analiz tamamlandı",
    partial: "Bazı dosyalar incelenemedi",
    empty: "İncelenecek dosya bulunamadı",
  };
  text(
    "scan-info",
    `${status[report.status] || "Analiz tamamlandı"} · ${new Date(job.created).toLocaleString("tr-TR")}`,
  );
  const statusBadge = $("report-status");
  statusBadge.className = `report-status report-status-${report.status || "complete"}`;
  statusBadge.textContent = status[report.status] || "Analiz tamamlandı";
  renderScanMetadata(report);
  text("file-count", files.length);
  const findingCount = files.reduce(
    (n, file) => n + (file.result?.maintainability_findings?.length || 0),
    0,
  );
  const findingFiles = files.filter(
    (file) => (file.result?.maintainability_findings?.length || 0) > 0,
  ).length;
  text("finding-count", findingCount);
  text("file-count-detail", `${files.length} dosya rapora dahil edildi`);
  text("finding-count-detail", `${findingFiles} dosyada bakım bulgusu`);
  text("skip-count", report.skipped_files?.length || 0);
  text("training-count", report.summary?.training_revisions ?? 0);
  text(
    "model-status-detail",
    report.evaluation_details?.status === "evaluated"
      ? "Deneysel risk sıralaması hazır"
      : "Risk modeli kullanılamıyor",
  );
  renderReportWarnings(report.warnings || []);

  $("scan-warnings").replaceChildren();
  $("scan-warnings").hidden = !(report.warnings || []).length;
  for (const warning of report.warnings || []) {
    const item = document.createElement("div");
    item.className = "notice warning-notice";
    item.textContent = warning.message || warning.code || warning;
    $("scan-warnings").append(item);
  }
  text("finding-files-detail", `${findingFiles} dosyada bakım bulgusu`);
  text(
    "model-notice",
    report.evaluation_details?.status === "evaluated"
      ? "Risk sıralaması deneyseldir; hata olasılığı veya teknik borç süresi değildir. Bakım bulguları ayrı kurallarla değerlendirilir."
      : "Bu analizde risk modeli için yeterli ve çeşitli veri bulunamadı. Bakım bulgularını ve dosya ölçümlerini inceleyebilirsin.",
  );
  $("json-download").href = `/api/scans/${job.id}/report?format=json`;
  $("csv-download").href = `/api/scans/${job.id}/report?format=csv`;
  $("skipped-list").replaceChildren();
  for (const item of report.skipped_files || []) {
    const li = document.createElement("li");
    li.textContent = `${item.path} — ${reasons[item.reason] || item.reason}`;
    $("skipped-list").append(li);
  }
  if (!report.skipped_files?.length) {
    const li = document.createElement("li");
    li.textContent = "Atlanan dosya yok.";
    $("skipped-list").append(li);
  }
  text("evaluation", report.model_evaluation || "Değerlendirme bulunmuyor.");
  renderFiles();
  refreshScrollFlowNav();
  document.dispatchEvent(new CustomEvent("codescope:report", { detail: { report, job } }));
}
function matchesSearch(file, query) {
  if (!query) return true;
  if (file.path.toLocaleLowerCase("tr-TR").includes(query)) return true;
  return file.result.maintainability_findings.some((finding) => {
    const haystack = [
      finding.rule,
      ruleLabel(finding.rule),
      finding.reason || "",
      finding.suggestion || "",
    ]
      .join(" ")
      .toLocaleLowerCase("tr-TR");
    return haystack.includes(query);
  });
}
function renderScanMetadata(report) {
  const container = $("scan-meta");
  container.replaceChildren();
  const scan = report.scan || {};
  const repoState = report.repository_state || {};
  const values = [
    scan.max_commits != null && [`Commit sınırı ${scan.max_commits}`, "commit"],
    scan.observation_commits != null && [`Gözlem penceresi ${scan.observation_commits}`, "window"],
    repoState.head && [`HEAD ${String(repoState.head).slice(0, 7)}`, "head"],
    repoState.tracked_changes != null && [
      repoState.tracked_changes ? "İzlenen değişiklik var" : "Çalışma ağacı temiz",
      repoState.tracked_changes ? "dirty" : "clean",
    ],
    scan.file && [`Dosya ${scan.file}`, "file"],
  ].filter(Boolean);
  for (const [label, kind] of values) {
    const chip = document.createElement("span");
    chip.className = `meta-chip meta-chip-${kind}`;
    chip.textContent = label;
    container.append(chip);
  }
}
function renderReportWarnings(warnings) {
  const container = $("report-warnings");
  container.replaceChildren();
  container.hidden = !warnings.length;
  for (const warning of warnings) {
    const item = document.createElement("p");
    item.className = "report-warning";
    item.textContent = typeof warning === "string" ? warning : warning.message || warning.code || "Rapor uyarısı";
    container.append(item);
  }
}
const reviewedByReport = new Map();
function reviewedFiles() {
  const key = currentId || "current";
  if (!reviewedByReport.has(key)) reviewedByReport.set(key, new Set());
  return reviewedByReport.get(key);
}
function updateTriageProgress() {
  const reviewed = reviewedFiles();
  const count = files.filter((file) => reviewed.has(file.path)).length;
  text("triage-progress", `${count} / ${files.length} dosya incelendi`);
}
function toggleReviewed(path) {
  const reviewed = reviewedFiles();
  if (reviewed.has(path)) reviewed.delete(path);
  else reviewed.add(path);
  renderFiles();
  activeFileIndex = visibleFiles.findIndex((file) => file.path === path);
  return reviewed.has(path);
}
function triagePriority(file) {
  const findings = file.result?.maintainability_findings || [];
  const order = ["complex_function", "large_file", "dense_expressions"];
  return Math.min(order.length, ...findings.map((finding) => {
    const index = order.indexOf(finding.rule);
    return index < 0 ? order.length : index;
  }));
}
function renderFiles() {
  const query = $("search").value.trim().toLocaleLowerCase("tr-TR");
  const findingsOnly = $("findings-only").checked;
  const ruleFilter = $("rule-filter").value;
  const sort = $("file-sort").value;
  $("map-search").value = $("search").value;
  $("map-rule-filter").value = ruleFilter;
  const selected = files.filter((file) => {
    if ($("triage-unreviewed").checked && reviewedFiles().has(file.path)) return false;
    const fileFindings = file.result.maintainability_findings;
    if (!matchesSearch(file, query)) return false;
    if (findingsOnly && fileFindings.length === 0) return false;
    if (ruleFilter === "none" && fileFindings.length > 0) return false;
    if (
      ruleFilter !== "all" &&
      ruleFilter !== "none" &&
      !fileFindings.some((finding) => finding.rule === ruleFilter)
    ) {
      return false;
    }
    return true;
  });
  if (sort !== "original")
    selected.sort((a, b) => {
      const byName = a.path.localeCompare(b.path, "tr");
      if (sort === "triage") {
        return triagePriority(a) - triagePriority(b) ||
          b.result.maintainability_findings.length - a.result.maintainability_findings.length ||
          b.metrics.cyclomatic_complexity_max - a.metrics.cyclomatic_complexity_max || byName;
      }
      if (sort === "findings")
        return (
          b.result.maintainability_findings.length -
            a.result.maintainability_findings.length || byName
        );
      if (sort === "complexity")
        return (
          b.metrics.cyclomatic_complexity_max -
            a.metrics.cyclomatic_complexity_max || byName
        );
      if (sort === "loc") return b.metrics.loc - a.metrics.loc || byName;
      if (sort === "risk") {
        const aRisk = a.result.risk_score;
        const bRisk = b.result.risk_score;
        if (aRisk == null || bRisk == null) {
          if (aRisk == null && bRisk != null) return 1;
          if (bRisk == null && aRisk != null) return -1;
          return byName;
        }
        return bRisk - aRisk || byName;
      }
      return byName;
    });
  visibleFiles = selected;
  updateTriageProgress();
  activeFileIndex = -1;
  text("visible-count", `${selected.length} / ${files.length} dosya`);

  const canShowSkipped = !findingsOnly && ruleFilter === "all";
  $("include-skipped-map").disabled = !canShowSkipped;
  const filteredSkipped =
    canShowSkipped && $("include-skipped-map").checked
      ? skippedFiles.filter((item) => {
          if (!query) return true;
          const haystack = `${item.path} ${reasons[item.reason] || item.reason}`
            .toLocaleLowerCase("tr-TR");
          return haystack.includes(query);
        })
      : [];
  renderRepoMap(selected, filteredSkipped, {
    expandAll: Boolean(query || findingsOnly || ruleFilter !== "all"),
  });
  $("clear-filters").hidden =
    !query && !findingsOnly && ruleFilter === "all" && sort === "original";
  $("map-clear-filters").hidden = !query && !findingsOnly && ruleFilter === "all";
  const skippedSuffix =
    activeView === "map" && filteredSkipped.length > 0
      ? ` (+${filteredSkipped.length} atlanan)`
      : "";
  text("visible-count", `${selected.length} / ${files.length} dosya${skippedSuffix}`);

  $("file-rows").replaceChildren();
  $("empty-files").hidden =
    activeView === "map"
      ? selected.length > 0 || filteredSkipped.length > 0
      : selected.length > 0;
  for (const file of selected) {
    const fileFindings = file.result.maintainability_findings;
    const row = document.createElement("tr");
    row.className =
      fileFindings.length > 0 ? "file-row has-findings-row" : "file-row";
    row.addEventListener("click", (event) => {
      if (event.target.closest("button") || window.getSelection()?.toString()) {
        return;
      }
      openFile(file);
    });

    const pathCell = document.createElement("td");
    pathCell.dataset.label = "Dosya yolu";
    const button = document.createElement("button");
    button.type = "button";
    button.className = "file-button";
    button.textContent = file.path;
    button.addEventListener("click", () => openFile(file));
    pathCell.append(button);
    if (reviewedFiles().has(file.path)) {
      const status = document.createElement("span");
      status.className = "triage-reviewed-badge";
      status.textContent = "İncelendi";
      pathCell.append(status);
    }

    const typeCell = document.createElement("td");
    typeCell.dataset.label = "Bulgu türü";
    const badgeWrap = document.createElement("div");
    badgeWrap.className = "rule-badges";
    if (fileFindings.length === 0) {
      const clean = document.createElement("span");
      clean.className = "rule-badge rule-clean";
      clean.textContent = "Bulgu yok";
      badgeWrap.append(clean);
    } else {
      for (const finding of fileFindings) {
        const badge = document.createElement("span");
        badge.className = `rule-badge rule-${finding.rule}`;
        badge.textContent = ruleLabel(finding.rule);
        badgeWrap.append(badge);
      }
    }
    typeCell.append(badgeWrap);

    const metricsCell = document.createElement("td");
    metricsCell.dataset.label = "İlgili metrikler";
    const metricsWrap = document.createElement("div");
    metricsWrap.className = "row-metrics";
    const riskText =
      file.result.risk_score == null
        ? "Risk: Hesaplanamadı"
        : `Risk sırası: ${Number(file.result.risk_score).toFixed(3)}`;
    for (const item of [
      `LOC: ${file.metrics.loc}`,
      `Maks. karmaşıklık: ${file.metrics.cyclomatic_complexity_max}`,
      riskText,
    ]) {
      const chip = document.createElement("span");
      chip.className = "metric-chip";
      chip.textContent = item;
      metricsWrap.append(chip);
    }
    metricsCell.append(metricsWrap);

    const suggestionCell = document.createElement("td");
    suggestionCell.dataset.label = "Öneri";
    suggestionCell.className = "suggestion-cell";
    if (fileFindings.length === 0) {
      const empty = document.createElement("span");
      empty.className = "muted";
      empty.textContent = "—";
      suggestionCell.append(empty);
    } else {
      const primary = fileFindings[0];
      const textWrap = document.createElement("span");
      textWrap.className = "suggestion-text";
      textWrap.textContent =
        primary.suggestion || ruleMeta[primary.rule]?.suggestion || "—";
      suggestionCell.append(textWrap);
      if (fileFindings.length > 1) {
        const more = document.createElement("span");
        more.className = "more-findings";
        more.textContent = `+${fileFindings.length - 1} ek öneri`;
        suggestionCell.append(more);
      }
    }

    row.append(pathCell, typeCell, metricsCell, suggestionCell);
    $("file-rows").append(row);
  }
}
function openFile(file, index = visibleFiles.indexOf(file)) {
  activeFileIndex = index;
  const reviewed = reviewedFiles().has(file.path);
  $("detail-reviewed").setAttribute("aria-pressed", String(reviewed));
  $("detail-reviewed").textContent = reviewed ? "İncelendi · İşareti kaldır" : "İncelendi olarak işaretle";
  $("detail-reviewed").dataset.path = file.path;
  text("detail-path", file.path);
  const m = file.metrics || {};
  const metricCards = [
    ["Kod satırı (LOC)", m.loc ?? "—"],
    ["Maks. karmaşıklık", m.cyclomatic_complexity_max ?? "—"],
    [
      "Ort. karmaşıklık",
      m.cyclomatic_complexity != null
        ? Number(m.cyclomatic_complexity).toFixed(2)
        : "—",
    ],
    ["Fonksiyon sayısı", m.num_functions ?? "—"],
    [
      "Halstead zorluğu",
      m.halstead_difficulty != null
        ? Number(m.halstead_difficulty).toFixed(2)
        : "—",
    ],
    [
      "Halstead hacmi",
      m.halstead_volume != null ? Number(m.halstead_volume).toFixed(1) : "—",
    ],
    [
      "Deneysel risk sırası",
      file.result.risk_score == null
        ? "Hesaplanamadı"
        : Number(file.result.risk_score).toFixed(3),
    ],
  ];
  $("detail-metrics").replaceChildren();
  for (const [label, value] of metricCards) {
    const card = document.createElement("div");
    card.className = "detail-metric";
    const span = document.createElement("span");
    span.textContent = label;
    const strong = document.createElement("strong");
    strong.textContent = String(value);
    card.append(span, strong);
    $("detail-metrics").append(card);
  }
  text(
    "detail-risk-note",
    file.result.risk_score_kind === "relative_ranking_not_calibrated_probability"
      ? "Deneysel risk sırası yalnızca göreli sıralama içindir; kalibre edilmiş hata olasılığı değildir."
      : "Bu analizde risk sıralaması hesaplanamadı; aşağıdaki bakım bulguları kural temellidir.",
  );
  $("detail-findings").replaceChildren();
  for (const finding of file.result.maintainability_findings) {
    const box = document.createElement("div");
    box.className = "finding";
    const head = document.createElement("div");
    head.className = "finding-head";
    const badge = document.createElement("span");
    badge.className = `rule-badge rule-${finding.rule}`;
    badge.textContent = ruleLabel(finding.rule);
    const code = document.createElement("code");
    code.textContent = finding.rule;
    head.append(badge, code);
    const suggestion = document.createElement("p");
    suggestion.className = "finding-suggestion";
    suggestion.textContent =
      finding.suggestion || ruleMeta[finding.rule]?.suggestion || "";
    const evidence = document.createElement("p");
    evidence.className = "finding-evidence";
    evidence.textContent = finding.reason;
    const spec = ruleMetricSpec[finding.rule];
    const metric = document.createElement("span");
    metric.className = "metric-chip";
    metric.textContent = spec && Number.isFinite(m[spec.key])
      ? `${spec.label} · ${formatMetricValue(m[spec.key], spec.decimals)}`
      : "İlgili metrik hesaplanamadı";
    box.append(head, metric, evidence, suggestion);
    $("detail-findings").append(box);
  }
  if (!file.result.maintainability_findings.length) {
    const p = document.createElement("p");
    p.className = "muted";
    p.textContent = "Bu dosyada mevcut kurallara göre bakım bulgusu yok.";
    $("detail-findings").append(p);
  }
  syncFileDialogNavigation();
  const dialog = $("file-dialog");
  if (!dialog.open) dialog.showModal();
}
$("detail-reviewed").addEventListener("click", () => {
  const path = $("detail-reviewed").dataset.path;
  const file = files.find((item) => item.path === path);
  if (!file) return;
  const reviewed = toggleReviewed(path);
  activeFileIndex = visibleFiles.indexOf(file);
  $("detail-reviewed").setAttribute("aria-pressed", String(reviewed));
  $("detail-reviewed").textContent = reviewed ? "İncelendi · İşareti kaldır" : "İncelendi olarak işaretle";
  syncFileDialogNavigation();
});
function syncFileDialogNavigation() {
  const total = visibleFiles.length;
  text("detail-position", total && activeFileIndex >= 0 ? `${activeFileIndex + 1} / ${total}` : "");
  $("detail-prev").disabled = activeFileIndex <= 0;
  $("detail-next").disabled = activeFileIndex < 0 || activeFileIndex >= total - 1;
}
function navigateFile(direction) {
  if (!visibleFiles.length) return;
  const next =
    activeFileIndex < 0
      ? direction > 0
        ? 0
        : visibleFiles.length - 1
      : activeFileIndex + direction;
  if (next < 0 || next >= visibleFiles.length) return;
  openFile(visibleFiles[next], next);
}
function createTreeNode(name, path) {
  return {
    name,
    path,
    folders: new Map(),
    files: [],
    analyzedCount: 0,
    skippedCount: 0,
    totalFileCount: 0,
    findingCount: 0,
    findingsFilesCount: 0,
    findingsByRule: {},
  };
}
function insertIntoRepoTree(root, rawPath, entry) {
  const normalized = (rawPath || "").replace(/\\/g, "/").replace(/^\/+/, "");
  const parts = normalized.split("/").filter(Boolean);
  if (!parts.length) return;
  let current = root;
  for (let i = 0; i < parts.length - 1; i += 1) {
    const segment = parts[i];
    const folderPath = parts.slice(0, i + 1).join("/");
    if (!current.folders.has(segment)) {
      current.folders.set(segment, createTreeNode(segment, folderPath));
    }
    current = current.folders.get(segment);
  }
  current.files.push({
    name: parts[parts.length - 1],
    path: normalized,
    ...entry,
  });
}
function finalizeRepoTree(node) {
  const sortedFolders = Array.from(node.folders.values())
    .sort((a, b) => a.name.localeCompare(b.name, "tr"))
    .map(finalizeRepoTree);
  const sortedFiles = [...node.files].sort((a, b) =>
    a.name.localeCompare(b.name, "tr"),
  );
  let analyzedCount = 0;
  let skippedCount = 0;
  let totalFileCount = 0;
  let findingCount = 0;
  let findingsFilesCount = 0;
  const findingsByRule = {};
  for (const child of sortedFolders) {
    analyzedCount += child.analyzedCount;
    skippedCount += child.skippedCount;
    totalFileCount += child.totalFileCount;
    findingCount += child.findingCount;
    findingsFilesCount += child.findingsFilesCount;
    for (const [rule, count] of Object.entries(child.findingsByRule)) {
      findingsByRule[rule] = (findingsByRule[rule] || 0) + count;
    }
  }
  for (const fileEntry of sortedFiles) {
    totalFileCount += 1;
    if (fileEntry.kind === "analyzed") {
      analyzedCount += 1;
      const findings = fileEntry.file.result.maintainability_findings || [];
      const count = findings.length;
      findingCount += count;
      if (count > 0) findingsFilesCount += 1;
      for (const finding of findings) {
        findingsByRule[finding.rule] = (findingsByRule[finding.rule] || 0) + 1;
      }
    } else {
      skippedCount += 1;
    }
  }
  return {
    name: node.name,
    path: node.path,
    folders: sortedFolders,
    files: sortedFiles,
    analyzedCount,
    skippedCount,
    totalFileCount,
    findingCount,
    findingsFilesCount,
    findingsByRule,
  };
}
function buildRepoTree(analyzedFiles, skippedList) {
  const root = createTreeNode("Kök dizin", "");
  for (const file of analyzedFiles || []) {
    insertIntoRepoTree(root, file.path, { kind: "analyzed", file });
  }
  for (const item of skippedList || []) {
    insertIntoRepoTree(root, item.path, { kind: "skipped", skipped: item });
  }
  return finalizeRepoTree(root);
}
function findRepoFolder(tree, path) {
  if (!path) return tree;
  for (const folder of tree.folders) {
    if (folder.path === path) return folder;
    const nested = findRepoFolder(folder, path);
    if (nested) return nested;
  }
  return null;
}
function renderMapLegend() {
  const items = [
    ["rule-complex_function", "⚡", "Karmaşık fonksiyon"],
    ["rule-large_file", "▤", "Büyük dosya"],
    ["rule-dense_expressions", "◇", "Yoğun ifadeler"],
    ["rule-clean", "✓", "Bulgu yok"],
    ["map-skipped-badge", "–", "Atlandı · analiz edilmedi"],
  ];
  $("map-legend").replaceChildren();
  for (const [cls, icon, label] of items) {
    const badge = document.createElement("span");
    badge.className = `rule-badge map-legend-item ${cls}`;
    const mark = document.createElement("span");
    mark.className = "map-rule-icon";
    mark.setAttribute("aria-hidden", "true");
    mark.textContent = icon;
    const textLabel = document.createElement("span");
    textLabel.textContent = label;
    badge.append(mark, textLabel);
    $("map-legend").append(badge);
  }
}
function renderMapFileEntry(entry) {
  if (entry.kind === "skipped") {
    const box = document.createElement("div");
    box.className = "map-file map-file-skipped";
    const main = document.createElement("div");
    main.className = "map-file-main";
    const name = document.createElement("code");
    name.className = "map-file-name";
    name.textContent = entry.name;
    name.title = entry.path;
    const badge = document.createElement("span");
    badge.className = "rule-badge map-skipped-badge";
    badge.textContent = "Atlandı · Analiz edilmedi";
    main.append(name, badge);
    const meta = document.createElement("div");
    meta.className = "map-file-meta";
    meta.textContent = `Neden: ${reasons[entry.skipped.reason] || entry.skipped.reason}`;
    box.append(main, meta);
    return box;
  }
  const file = entry.file;
  const findings = file.result.maintainability_findings;
  const button = document.createElement("button");
  button.type = "button";
  button.className =
    findings.length > 0
      ? `map-file map-file-findings map-rule-${findings[0].rule}`
      : "map-file map-file-clean";
  button.setAttribute(
    "aria-label",
    `${entry.path}, ${findings.length > 0 ? `${findings.length} bakım bulgusu` : "bulgu yok"}`,
  );
  button.addEventListener("click", () => openFile(file));
  const main = document.createElement("div");
  main.className = "map-file-main";
  const name = document.createElement("code");
  name.className = "map-file-name";
  name.textContent = entry.name;
  name.title = entry.path;
  const badges = document.createElement("div");
  badges.className = "rule-badges";
  if (findings.length === 0) {
    const clean = document.createElement("span");
    clean.className = "rule-badge rule-clean";
    clean.textContent = "Bulgu yok";
    badges.append(clean);
  } else {
    for (const finding of findings) {
      const badge = document.createElement("span");
      badge.className = `rule-badge rule-${finding.rule}`;
      const icon = document.createElement("span");
      icon.className = "map-rule-icon";
      icon.setAttribute("aria-hidden", "true");
      icon.textContent =
        finding.rule === "complex_function"
          ? "⚡"
          : finding.rule === "large_file"
            ? "▤"
            : "◇";
      const label = document.createElement("span");
      label.textContent = ruleLabel(finding.rule);
      badge.append(icon, label);
      badges.append(badge);
    }
  }
  main.append(name, badges);
  const meta = document.createElement("div");
  meta.className = "map-file-meta";
  meta.textContent = `LOC: ${file.metrics.loc} · Maks. karmaşıklık: ${file.metrics.cyclomatic_complexity_max}`;
  button.append(main, meta);
  return button;
}
function renderMapFolder(folder, depth, expandAll) {
  const details = document.createElement("details");
  details.className = "map-folder";
  if (expandAll || depth < 2) details.open = true;
  const summary = document.createElement("summary");
  summary.className = "map-folder-summary";
  const titleWrap = document.createElement("span");
  titleWrap.className = "map-folder-name";
  titleWrap.textContent = `📁 ${folder.name}`;
  titleWrap.title = folder.path || folder.name;
  const stats = document.createElement("div");
  stats.className = "map-folder-stats";
  const fileStat = document.createElement("span");
  fileStat.className = "meta-chip";
  fileStat.textContent = `${folder.analyzedCount} analiz · ${folder.totalFileCount} öğe`;
  stats.append(fileStat);
  if (folder.skippedCount > 0) {
    const skipStat = document.createElement("span");
    skipStat.className = "meta-chip";
    skipStat.textContent = `${folder.skippedCount} atlandı`;
    stats.append(skipStat);
  }
  if (folder.analyzedCount > 0) {
    const findingStat = document.createElement("span");
    findingStat.className =
      folder.findingCount > 0
        ? "rule-badge rule-complex_function"
        : "rule-badge rule-clean";
    findingStat.textContent = folder.findingCount > 0
      ? `${folder.findingCount} bulgu · ${folder.findingsFilesCount} dosyada`
      : "Bulgu yok";
    stats.append(findingStat);
  } else {
    const unanalyzedStat = document.createElement("span");
    unanalyzedStat.className = "rule-badge map-skipped-badge";
    unanalyzedStat.textContent = "Analiz edilmedi";
    stats.append(unanalyzedStat);
  }
  for (const [rule, count] of Object.entries(folder.findingsByRule).sort(
    ([left], [right]) => left.localeCompare(right, "en"),
  )) {
    const ruleStat = document.createElement("span");
    ruleStat.className = `rule-badge rule-${rule} map-folder-rule-count`;
    ruleStat.textContent = `${ruleLabel(rule)} · ${count}`;
    stats.append(ruleStat);
  }
  summary.append(titleWrap, stats);
  const children = document.createElement("div");
  children.className = "map-folder-children";
  for (const sub of folder.folders) {
    children.append(renderMapFolder(sub, depth + 1, expandAll));
  }
  for (const entry of folder.files) {
    children.append(renderMapFileEntry(entry));
  }
  details.append(summary, children);
  const item = document.createElement("div");
  item.className = "map-folder-item";
  const focusButton = document.createElement("button");
  focusButton.type = "button";
  focusButton.className = "map-folder-focus";
  focusButton.textContent = "Odaklan";
  focusButton.setAttribute("aria-label", `${folder.name} klasörüne odaklan`);
  focusButton.title = folder.path;
  focusButton.addEventListener("click", () => focusMapFolder(folder.path));
  item.append(details, focusButton);
  return item;
}
function renderMapBreadcrumb() {
  const breadcrumb = $("map-breadcrumb");
  breadcrumb.replaceChildren();
  const parts = focusedMapPath.split("/").filter(Boolean);
  const pathParts = [];
  for (let index = 0; index < parts.length; index += 1) {
    pathParts.push(parts[index]);
    const separator = document.createElement("span");
    separator.className = "map-crumb-separator";
    separator.setAttribute("aria-hidden", "true");
    separator.textContent = "/";
    breadcrumb.append(separator);
    const path = pathParts.join("/");
    if (index === parts.length - 1) {
      const current = document.createElement("span");
      current.className = "map-crumb-current";
      current.setAttribute("aria-current", "location");
      current.textContent = parts[index];
      breadcrumb.append(current);
    } else {
      const button = document.createElement("button");
      button.type = "button";
      button.className = "map-crumb";
      button.textContent = parts[index];
      button.addEventListener("click", () => focusMapFolder(path));
      breadcrumb.append(button);
    }
  }
  $("map-root-button").disabled = !focusedMapPath;
}
function focusMapFolder(path) {
  focusedMapPath = path;
  renderFiles();
  if (activeView === "map") $("map-root-button").focus();
}
function renderRepoMap(analyzedFiles, skippedList, { expandAll = false } = {}) {
  renderMapLegend();
  const tree = buildRepoTree(analyzedFiles, skippedList);
  const focusedFolder = focusedMapPath
    ? findRepoFolder(tree, focusedMapPath)
    : tree;
  renderMapBreadcrumb();
  const folder = focusedFolder || { folders: [], files: [] };
  const analyzedCount = folder.analyzedCount || 0;
  const skippedCount = folder.skippedCount || 0;
  const totalFindings = folder.findingCount || 0;
  text(
    "map-location-stats",
    `${analyzedCount} incelendi · ${skippedCount} atlandı · ${totalFindings} bulgu`,
  );
  const container = $("repo-map-tree");
  container.replaceChildren();
  if (!focusedFolder) {
    const empty = document.createElement("p");
    empty.className = "map-empty-state";
    empty.textContent = "Bu klasörde etkin arama ve filtrelerle eşleşen öğe yok.";
    container.append(empty);
    return;
  }
  for (const childFolder of folder.folders) {
    container.append(renderMapFolder(childFolder, 0, expandAll));
  }
  for (const entry of folder.files) {
    container.append(renderMapFileEntry(entry));
  }
}
$("map-root-button").addEventListener("click", () => focusMapFolder(""));
function setFilesView(view) {
  activeView = view === "map" ? "map" : "list";
  $("view-list").setAttribute("aria-selected", String(activeView === "list"));
  $("view-map").setAttribute("aria-selected", String(activeView === "map"));
  $("list-view").hidden = activeView !== "list";
  $("repo-map-view").hidden = activeView !== "map";
  revealSection(activeView === "map" ? $("repo-map-view") : $("list-view"));
  renderFiles();
  refreshScrollFlowNav();
}
$("view-list").addEventListener("click", () => setFilesView("list"));
$("view-map").addEventListener("click", () => setFilesView("map"));
$("include-skipped-map").addEventListener("change", renderFiles);
$("map-search").addEventListener("input", () => {
  $("search").value = $("map-search").value;
  renderFiles();
});
$("map-rule-filter").addEventListener("change", () => {
  $("rule-filter").value = $("map-rule-filter").value;
  renderFiles();
});
$("map-clear-filters").addEventListener("click", () => {
  $("search").value = "";
  $("findings-only").checked = false;
  $("rule-filter").value = "all";
  $("file-sort").value = "original";
  renderFiles();
  $("map-search").focus();
});
$("map-expand-all").addEventListener("click", () => {
  for (const el of $("repo-map-tree").querySelectorAll("details.map-folder")) {
    el.open = true;
  }
});
$("map-collapse-all").addEventListener("click", () => {
  for (const el of $("repo-map-tree").querySelectorAll("details.map-folder")) {
    el.open = false;
  }
});
$("close-dialog").addEventListener("click", () => $("file-dialog").close());
$("detail-prev").addEventListener("click", () => navigateFile(-1));
$("detail-next").addEventListener("click", () => navigateFile(1));

$("file-dialog").addEventListener("click", (event) => {
  if (event.target === $("file-dialog")) $("file-dialog").close();
});

$("search").addEventListener("input", renderFiles);
$("findings-only").addEventListener("change", renderFiles);
$("rule-filter").addEventListener("change", renderFiles);
$("file-sort").addEventListener("change", renderFiles);
$("triage-unreviewed").addEventListener("change", renderFiles);
document.addEventListener("keydown", (event) => {
  const dialogOpen = $("file-dialog").open;
  const target = event.target;
  const typing =
    target instanceof HTMLElement &&
    (target.isContentEditable || /^(INPUT|TEXTAREA|SELECT)$/.test(target.tagName));
  if (typing || event.altKey || event.ctrlKey || event.metaKey) return;
  const key = event.key.toLowerCase();
  if (dialogOpen) {
    if (key === "r") {
      event.preventDefault();
      $("detail-reviewed").click();
      return;
    }
    if (["j", "arrowdown", "arrowright"].includes(key)) {
      event.preventDefault();
      navigateFile(1);
    } else if (["k", "arrowup", "arrowleft"].includes(key)) {
      event.preventDefault();
      navigateFile(-1);
    }
    return;
  }
  if ($("results").hidden || !["j", "k"].includes(key)) return;
  event.preventDefault();
  navigateFile(key === "j" ? 1 : -1);

});
$("clear-filters").addEventListener("click", () => {
  $("triage-unreviewed").checked = false;
  $("search").value = "";
  $("findings-only").checked = false;
  $("rule-filter").value = "all";
  $("file-sort").value = "original";
  renderFiles();
  refreshScrollFlowNav();

});
$("refresh").addEventListener("click", async () => {
  try {
    await refreshHistory();
    if (currentId && !compareMode) await selectJob(currentId);
  } catch (e) {
    showError(e);
  }
});
$("compare-mode-btn").addEventListener("click", () => {
  compareMode = !compareMode;
  if (!compareMode) compareSelection = [];
  updateCompareBar();
  renderHistory(lastJobs);
});
$("clear-compare").addEventListener("click", () => {
  compareMode = false;
  compareSelection = [];
  updateCompareBar();
  renderHistory(lastJobs);
});
$("run-compare").addEventListener("click", () => {
  if (compareSelection.length === 2) {
    openComparison(compareSelection[0], compareSelection[1]);
  }
});
$("compare-close").addEventListener("click", () => {
  $("compare-view").hidden = true;
  if (currentId) selectJob(currentId);
  else {
    $("welcome").hidden = false;
    observeScrollReveals($("welcome"), { reset: true });
    refreshScrollFlowNav();
  }
});
$("scan-form").addEventListener("submit", async (event) => {
  event.preventDefault();
  $("form-error").hidden = true;
  $("start").disabled = true;
  try {
    const repo = $("repo").value.trim();
    if (!repo) throw new Error("Lütfen proje klasörünün tam yolunu gir.");
    const data = await api("/api/scans", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        repo_path: repo,
        max_commits: Number($("commits").value),
        observation_commits: Number($("window").value),
        excludes: $("excludes")
          .value.split(",")
          .map((x) => x.trim())
          .filter(Boolean),
      }),
    });
    await selectJob(data.id);
    await refreshHistory();
  } catch (error) {
    showError(error);
  } finally {
    $("start").disabled = false;
  }
});
(async () => {
  initScrollReveal();
  initStoryScroll();
  refreshScrollFlowNav();
  window.addEventListener("scroll", scheduleScrollProgress, { passive: true });
  window.addEventListener("resize", scheduleScrollProgress, { passive: true });
  scheduleScrollProgress();
  try {
    const jobs = await refreshHistory();
    if (jobs.length) $("repo").value = jobs[0].payload.repo_path;
    const match = location.hash.match(/^#scan=([a-f0-9]{32})$/);
    if (match) await selectJob(match[1]);
  } catch (error) {
    showError(error);
  }
})();
