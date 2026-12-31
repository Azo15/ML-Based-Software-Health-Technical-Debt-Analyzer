"use strict";

const labState = { files: [], selected: ["", ""], query: "", rule: "all", folder: "all", min: "" };
function labElement(tag, className, text) {
  const element = document.createElement(tag);
  if (className) element.className = className;
  if (text != null) element.textContent = String(text);
  return element;
}
function labFindings(file) {
  return file?.result?.maintainability_findings || [];
}
function labMetric(file, key) {
  const value = file?.metrics?.[key];
  return Number.isFinite(value) && value >= 0 ? value : null;
}
function labFiles(report) {
  return Array.isArray(report?.files) ? report.files.filter((file) => typeof file?.path === "string") : [];
}
document.addEventListener("codescope:report", (event) => {
  labState.files = labFiles(event.detail.report);
  labState.selected = ["", ""];
  labState.query = "";
  labState.rule = "all";
  labState.folder = "all";
  labState.min = "";
  document.getElementById("metrics-lab").hidden = false;
  renderMetricsLab();
});
function renderMetricsLab() {
  const root = document.getElementById("lab-content");
  root.replaceChildren(labElement("p", "hint", "Her nokta bir dosyayı temsil eder."));
}
