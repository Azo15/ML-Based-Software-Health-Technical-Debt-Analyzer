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
let currentId = null,
  viewVersion = 0,
  pollTimer = null,
  files = [],
  visibleFiles = [],
  activeFileIndex = -1;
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
function projectName(path) {
  return path.replace(/\\/g, "/").replace(/\/$/, "").split("/").pop() || path;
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
function renderHistory(jobs) {
  $("history").replaceChildren();
  if (!jobs.length) {
    const p = document.createElement("p");
    p.className = "muted";
    p.textContent = "Henüz analiz yok.";
    $("history").append(p);
  }
  for (const job of jobs) {
    const button = document.createElement("button");
    button.className = job.id === currentId ? "active" : "";
    const name = document.createElement("strong");
    name.textContent = projectName(job.payload.repo_path || "Proje");
    const detail = document.createElement("small");
    detail.textContent = `${states[job.state] || job.state} · ${new Date(job.created).toLocaleDateString("tr-TR")}`;
    button.append(name, detail);
    button.addEventListener("click", () => selectJob(job.id));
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
  renderHistory(jobs);
  return jobs;
}
async function selectJob(id) {
  currentId = id;
  const version = ++viewVersion;
  clearTimeout(pollTimer);
  history.replaceState(null, "", `#scan=${encodeURIComponent(id)}`);
  $("results").hidden = true;
  $("welcome").hidden = true;
  document.querySelector("[data-workspace-target='welcome']")?.setAttribute("hidden", "");
  $("job-panel").hidden = false;
  document.querySelector("[data-workspace-target='job-panel']")?.removeAttribute("hidden");
  document.querySelector("[data-workspace-target='results']")?.setAttribute("hidden", "");
  document.querySelector("[data-workspace-target='files-section']")?.setAttribute("hidden", "");
  setWorkspaceView("job-panel");
  $("form-error").hidden = true;
  text("job-title", "Analiz yükleniyor…");
  text("job-state", "Yükleniyor");
  text("job-description", "");
  $("job-progress").hidden = false;
  $("job-progress").removeAttribute("value");
  async function poll() {
    try {
      const job = await api(`/api/scans/${encodeURIComponent(id)}`);
      if (version !== viewVersion) return;
      text("job-title", projectName(job.payload.repo_path));
      text("job-state", states[job.state]);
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
function renderReport(report, job) {
  files = report.files || [];
  $("results").hidden = false;
  document.querySelector("[data-workspace-target='results']")?.removeAttribute("hidden");
  document.querySelector("[data-workspace-target='files-section']")?.removeAttribute("hidden");
  setWorkspaceView("results");
  $("search").value = "";
  $("findings-only").checked = false;
  $("file-sort").value = "original";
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
function renderFiles() {
  const query = $("search").value.toLocaleLowerCase("tr-TR");
  const selected = files.filter(
    (file) =>
      file.path.toLocaleLowerCase("tr-TR").includes(query) &&
      (!$("findings-only").checked ||
        file.result.maintainability_findings.length > 0),
  );
  const sort = $("file-sort").value;
  if (sort !== "original")
    selected.sort((a, b) => {
      const byName = a.path.localeCompare(b.path, "tr");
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
  activeFileIndex = -1;
  text("visible-count", `${selected.length} / ${files.length} dosya`);
  $("file-rows").replaceChildren();
  $("empty-files").hidden = selected.length > 0;
  for (const file of selected) {
    const row = document.createElement("tr"),
      cell = document.createElement("td"),
      button = document.createElement("button");
    button.className = "file-button";
    button.textContent = file.path;
    button.addEventListener("click", () => openFile(file));
    cell.append(button);
    row.append(cell);
    const values = [
      file.result.risk_score == null
        ? "Hesaplanamadı"
        : Number(file.result.risk_score).toFixed(3),
      file.metrics.loc,
      file.metrics.cyclomatic_complexity_max,
      file.result.maintainability_findings.length,
    ];
    for (const value of values) {
      const td = document.createElement("td");
      td.textContent = value;
      row.append(td);
    }
    if (file.result.maintainability_findings.length > 0)
      row.lastElementChild.className = "has-findings";
    $("file-rows").append(row);
  }
}
function openFile(file, index = visibleFiles.indexOf(file)) {
  activeFileIndex = index;
  text("detail-path", file.path);
  text(
    "detail-metrics",
    `${file.metrics.loc} kod satırı · En yüksek karmaşıklık: ${file.metrics.cyclomatic_complexity_max} · Fonksiyon sayısı: ${file.metrics.num_functions ?? "—"}`,
  );
  $("detail-findings").replaceChildren();
  const translations = {
    complex_function: [
      "Karmaşık fonksiyon",
      "Dallanma sayısı yüksek. Fonksiyonu testlerle birlikte daha küçük, anlamlı adımlara ayırmayı değerlendir.",
    ],
    large_file: [
      "Büyük dosya",
      "Dosyanın farklı sorumluluklarını daha küçük modüllere ayırmayı değerlendir.",
    ],
    dense_expressions: [
      "Yoğun ifadeler",
      "Karmaşık ifadeleri sadeleştir; ara sonuçlara anlamlı isimler ver.",
    ],
  };
  for (const finding of file.result.maintainability_findings) {
    const box = document.createElement("div");
    box.className = "finding";
    const title = document.createElement("strong"),
      p = document.createElement("p");
    title.textContent = translations[finding.rule]?.[0] || finding.rule;
    p.textContent = translations[finding.rule]?.[1] || finding.suggestion;
    box.append(title, p);
    const evidence = document.createElement("p");
    evidence.textContent = finding.reason;
    box.append(evidence);
    $("detail-findings").append(box);
  }
  if (!file.result.maintainability_findings.length) {
    const p = document.createElement("p");
    p.textContent = "Bu dosyada mevcut kurallara göre bakım bulgusu yok.";
    $("detail-findings").append(p);
  }
  syncFileDialogNavigation();
  const dialog = $("file-dialog");
  if (!dialog.open) dialog.showModal();
}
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
$("close-dialog").addEventListener("click", () => $("file-dialog").close());
$("detail-prev").addEventListener("click", () => navigateFile(-1));
$("detail-next").addEventListener("click", () => navigateFile(1));
$("search").addEventListener("input", renderFiles);
$("findings-only").addEventListener("change", renderFiles);
$("file-sort").addEventListener("change", renderFiles);
document.addEventListener("keydown", (event) => {
  const dialogOpen = $("file-dialog").open;
  const target = event.target;
  const typing =
    target instanceof HTMLElement &&
    (target.isContentEditable || /^(INPUT|TEXTAREA|SELECT)$/.test(target.tagName));
  if (typing || event.altKey || event.ctrlKey || event.metaKey) return;
  const key = event.key.toLowerCase();
  if (dialogOpen) {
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
$("refresh").addEventListener("click", async () => {
  try {
    await refreshHistory();
    if (currentId) await selectJob(currentId);
  } catch (e) {
    showError(e);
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
  try {
    const jobs = await refreshHistory();
    if (jobs.length) $("repo").value = jobs[0].payload.repo_path;
    const match = location.hash.match(/^#scan=([a-f0-9]{32})$/);
    if (match) await selectJob(match[1]);
  } catch (error) {
    showError(error);
  }
})();
