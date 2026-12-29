"use strict";

// The workspace consumes the same report data as the file review view.
const insightRules = {
  complex_function: "Karmaşık fonksiyon",
  large_file: "Büyük dosya",
  dense_expressions: "Yoğun ifadeler",
};
const insightFiles = (report) => Array.isArray(report?.files) ? report.files : [];
const insightFindings = (file) => file?.result?.maintainability_findings || [];
function insightElement(tag, className, value) {
  const el = document.createElement(tag);
  el.className = className;
  if (value != null) el.textContent = String(value);
  return el;
}
function insightSummary(report) {
  const list = insightFiles(report);
  const withFindings = list.filter((file) => insightFindings(file).length);
  return {
    files: list.length,
    affected: withFindings.length,
    findings: list.reduce((sum, file) => sum + insightFindings(file).length, 0),
    skipped: (report?.skipped_files || []).length,
  };
}
function renderInsightSummary(report) {
  const root = document.getElementById("insights-summary");
  root.replaceChildren();
  const summary = insightSummary(report);
  for (const [label, value] of [
    ["Analiz edilen", summary.files], ["Bulgu içeren", summary.affected],
    ["Bakım bulgusu", summary.findings], ["Atlanan", summary.skipped],
  ]) {
    const card = insightElement("div", "insight-stat");
    card.append(insightElement("span", "", label), insightElement("strong", "", value));
    root.append(card);
  }
}
document.addEventListener("codescope:report", (event) => {
  document.getElementById("insights-workspace").hidden = false;
  renderInsightSummary(event.detail.report);
});

function roadmapGroups(report) {
  const groups = new Map(Object.keys(insightRules).map((rule) => [rule, []]));
  for (const file of insightFiles(report)) {
    const rules = new Set(insightFindings(file).map((finding) => finding.rule));
    for (const rule of rules) if (groups.has(rule)) groups.get(rule).push(file);
  }
  return groups;
}
function renderRoadmap(report) {
  const root = document.getElementById("insights-roadmap-list");
  root.replaceChildren();
  for (const [rule, list] of roadmapGroups(report)) {
    if (!list.length) continue;
    const group = insightElement("article", "roadmap-group");
    const title = insightElement("h4", "", insightRules[rule]);
    const detail = insightElement("p", "hint", ruleMeta[rule]?.suggestion || "");
    const count = insightElement("span", "metric-chip", list.length + " dosya");
    group.append(title, count, detail);
    const actions = insightElement("div", "roadmap-actions");
    for (const file of list) {
      const button = insightElement("button", "clear-filters", worklist.has(file.path) ? "− " + file.path : "+ " + file.path);
      button.type = "button";
      button.setAttribute("aria-pressed", String(worklist.has(file.path)));
      button.addEventListener("click", () => toggleWorkItem(file.path));
      actions.append(button);
    }
    group.append(actions);
    root.append(group);
  }
  if (!root.children.length) root.append(insightElement("p", "empty-message", "Mevcut kurallara göre bakım bulgusu yok."));
}
document.addEventListener("codescope:report", (event) => renderRoadmap(event.detail.report));

function renderInsightChart(report) {
  const root = document.getElementById("insights-charts");
  root.replaceChildren();
  const card = insightElement("section", "insight-chart");
  card.append(insightElement("h3", "", "Dosya metriklerini keşfet"));
  const label = insightElement("label", "", "Metrik ");
  const select = document.createElement("select");
  for (const [key, title] of [["loc", "Kod satırı (LOC)"], ["cyclomatic_complexity_max", "En yüksek karmaşıklık"]]) {
    const option = document.createElement("option");
    option.value = key;
    option.textContent = title;
    select.append(option);
  }
  label.append(select);
  const bars = insightElement("div", "insight-bars");
  function draw() {
    bars.replaceChildren();
    const key = select.value;
    const list = insightFiles(report).filter((file) => Number.isFinite(file.metrics?.[key]))
      .slice().sort((a, b) => b.metrics[key] - a.metrics[key]).slice(0, 8);
    const max = Math.max(1, ...list.map((file) => file.metrics[key]));
    for (const file of list) {
      const row = insightElement("button", "insight-bar");
      row.type = "button";
      row.append(insightElement("span", "insight-bar-label", file.path),
        insightElement("strong", "", file.metrics[key]));
      const meter = document.createElement("progress");
      meter.max = max;
      meter.value = Math.max(0, file.metrics[key]);
      meter.setAttribute("aria-label", file.path);
      row.append(meter);
      row.addEventListener("click", () => openFile(file));
      bars.append(row);
    }
    if (!list.length) bars.append(insightElement("p", "hint", "Bu metrik için ölçüm yok."));
  }
  select.addEventListener("change", draw);
  card.append(label, bars);
  root.append(card);
  draw();
}
document.addEventListener("codescope:report", (event) => renderInsightChart(event.detail.report));

let insightReport = null;
let insightReportId = "";
let worklist = new Set();
function loadWorklist(job) {
  insightReportId = String(job?.id || "");
  try {
    const saved = JSON.parse(sessionStorage.getItem("codescope-worklist:" + insightReportId) || "[]");
    worklist = new Set(Array.isArray(saved) ? saved.filter((path) => typeof path === "string") : []);
  } catch { worklist = new Set(); }
}
function saveWorklist() {
  try { sessionStorage.setItem("codescope-worklist:" + insightReportId, JSON.stringify([...worklist])); }
  catch { /* The in-memory list remains available when storage is disabled. */ }
}
function toggleWorkItem(path) {
  if (worklist.has(path)) worklist.delete(path);
  else worklist.add(path);
  saveWorklist();
  renderWorklist();
  renderRoadmap(insightReport);
}
function renderWorklist() {
  const root = document.getElementById("worklist-items");
  root.replaceChildren();
  const selected = insightFiles(insightReport).filter((file) => worklist.has(file.path));
  document.getElementById("worklist-status").textContent = selected.length + " dosya seçildi";
  for (const file of selected) {
    const row = insightElement("div", "worklist-row");
    const open = insightElement("button", "secondary", file.path);
    open.type = "button";
    open.addEventListener("click", () => openFile(file));
    const remove = insightElement("button", "clear-filters", "Kaldır");
    remove.type = "button";
    remove.setAttribute("aria-label", file.path + " dosyasını listeden kaldır");
    remove.addEventListener("click", () => toggleWorkItem(file.path));
    row.append(open, remove);
    root.append(row);
  }
  if (!selected.length) root.append(insightElement("p", "empty-message", "Henüz dosya seçilmedi. Yol haritasından dosya ekleyebilirsin."));
}
document.addEventListener("codescope:report", (event) => {
  insightReport = event.detail.report;
  loadWorklist(event.detail.job);
  renderRoadmap(insightReport);
  renderWorklist();
});
