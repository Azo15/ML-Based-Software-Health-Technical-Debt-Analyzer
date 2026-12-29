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
