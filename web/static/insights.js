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
    root.append(group);
  }
  if (!root.children.length) root.append(insightElement("p", "empty-message", "Mevcut kurallara göre bakım bulgusu yok."));
}
document.addEventListener("codescope:report", (event) => renderRoadmap(event.detail.report));
