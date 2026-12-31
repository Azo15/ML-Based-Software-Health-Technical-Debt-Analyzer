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

function labScatter(files) {
  const figure = labElement("figure", "lab-plot");
  figure.append(labElement("figcaption", "", "LOC × maks. karmaşıklık"));
  const points = files.map((file) => ({
    file, x: labMetric(file, "loc"), y: labMetric(file, "cyclomatic_complexity_max"),
  })).filter((point) => point.x !== null && point.y !== null);
  if (!points.length) {
    figure.append(labElement("p", "hint", "Grafik için yeterli metrik yok."));
    return figure;
  }
  const maxX = Math.max(1, ...points.map((point) => point.x));
  const maxY = Math.max(1, ...points.map((point) => point.y));
  const plot = labElement("div", "lab-plot-area");
  const caption = labElement("p", "lab-point-caption hint", "Bir noktayı seçerek dosyayı aç.");
  for (const { file, x, y } of points) {
    const point = labElement("button", "lab-point");
    point.type = "button";
    point.style.left = (2 + 96 * x / maxX) + "%";
    point.style.bottom = (2 + 96 * y / maxY) + "%";
    point.setAttribute("aria-label", file.path + ": LOC " + x + ", karmaşıklık " + y);
    point.title = point.getAttribute("aria-label");
    const describe = () => { caption.textContent = point.title; };
    point.addEventListener("focus", describe);
    point.addEventListener("mouseenter", describe);
    point.addEventListener("click", () => openFile(file));
    plot.append(point);
  }
  figure.append(plot, labElement("p", "hint", "Yatay: LOC · Dikey: karmaşıklık · Üst sınırlar " + maxX + " / " + maxY), caption);
  return figure;
}
