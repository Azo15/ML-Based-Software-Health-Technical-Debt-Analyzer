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
  const controls = labElement("div", "lab-filters");
  const plot = labElement("div", "lab-plot-container");
  const status = labElement("p", "hint");
  status.setAttribute("role", "status");
  function draw() {
    const selected = labState.files.filter((file) =>
      file.path.toLocaleLowerCase("tr-TR").includes(labState.query) &&
      (labState.folder === "all" || file.path.startsWith(labState.folder + "/")) &&
      (labState.rule === "all" || labFindings(file).some((finding) => finding.rule === labState.rule)) &&
      (labState.min === "" || (labMetric(file, "cyclomatic_complexity_max") ?? -1) >= Number(labState.min)));
    status.textContent = selected.length + " / " + labState.files.length + " dosya";
    plot.replaceChildren(labScatter(selected));
  }
  function selectFilter(labelText, key, options) {
    const label = labElement("label", "", labelText);
    const select = document.createElement("select");
    for (const [value, label] of options) select.append(new Option(label, value));
    select.value = labState[key];
    select.addEventListener("change", () => { labState[key] = select.value; draw(); });
    label.append(select);
    controls.append(label);
  }
  const searchLabel = labElement("label", "", "Dosya ara");
  const search = document.createElement("input");
  search.type = "search";
  search.addEventListener("input", () => { labState.query = search.value.trim().toLocaleLowerCase("tr-TR"); draw(); });
  searchLabel.append(search);
  controls.append(searchLabel);
  const folders = [...new Set(labState.files.map((file) => file.path.split("/").slice(0, -1).join("/")).filter(Boolean))].sort();
  selectFilter("Klasör", "folder", [["all", "Tümü"], ...folders.map((folder) => [folder, folder])]);
  selectFilter("Bulgu", "rule", [["all", "Tümü"], ...Object.entries(ruleMeta).map(([key, value]) => [key, value.label])]);
  const minLabel = labElement("label", "", "En az karmaşıklık");
  const min = document.createElement("input");
  min.type = "number";
  min.min = "0";
  min.addEventListener("input", () => { labState.min = min.value; draw(); });
  minLabel.append(min);
  controls.append(minLabel);
  root.replaceChildren(controls, status, plot, labCompare());
  draw();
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
  const maxX = points.reduce((max, point) => Math.max(max, point.x), 1);
  const maxY = points.reduce((max, point) => Math.max(max, point.y), 1);
  const plot = labElement("div", "lab-plot-area");
  const svg = document.createElementNS("http://www.w3.org/2000/svg", "svg");
  svg.setAttribute("viewBox", "0 0 600 260");
  svg.setAttribute("aria-label", "Dosya metrik dağılımı");
  plot.append(svg);
  const caption = labElement("p", "lab-point-caption hint", "Bir noktayı seçerek dosyayı aç.");
  for (const { file, x, y } of points) {
    const point = document.createElementNS("http://www.w3.org/2000/svg", "circle");
    point.setAttribute("class", "lab-point");
    point.setAttribute("role", "button");
    point.setAttribute("tabindex", "0");
    point.setAttribute("cx", String(12 + 576 * x / maxX));
    point.setAttribute("cy", String(248 - 236 * y / maxY));
    point.setAttribute("r", "5");
    point.setAttribute("aria-label", file.path + ": LOC " + x + ", karmaşıklık " + y);
    const describe = () => { caption.textContent = point.getAttribute("aria-label"); };
    point.addEventListener("focus", describe);
    point.addEventListener("mouseenter", describe);
    point.addEventListener("click", () => openFile(file));
    point.addEventListener("keydown", (event) => {
      if (event.key === "Enter" || event.key === " ") {
        event.preventDefault();
        openFile(file);
      }
    });
    svg.append(point);
  }
  figure.append(plot, labElement("p", "hint", "Yatay: LOC · Dikey: karmaşıklık · Üst sınırlar " + maxX + " / " + maxY), caption);
  return figure;
}

function labCompare() {
  const section = labElement("section", "lab-compare");
  section.append(labElement("h3", "", "Dosyaları karşılaştır"));
  const controls = labElement("div", "lab-selectors");
  const output = labElement("div", "lab-comparison");
  function draw() {
    output.replaceChildren();
    for (let i = 0; i < 2; i++) {
      const file = labState.files.find((item) => item.path === labState.selected[i]);
      const card = labElement("article", "lab-file-card");
      card.append(labElement("h4", "", file?.path || "Dosya " + (i + 1)));
      if (file) {
        const findings = labFindings(file);
        card.append(labElement("p", "hint", findings.length + " bakım bulgusu"));
        for (const [key, label] of [["loc", "Kod satırı"], ["cyclomatic_complexity_max", "Maks. karmaşıklık"], ["halstead_difficulty", "Halstead zorluğu"]]) {
          const row = labElement("div", "lab-metric-row");
          const value = labMetric(file, key);
          row.append(labElement("span", "", label), labElement("strong", "", value ?? "—"));
          const values = labState.selected.map((path) => labMetric(labState.files.find((item) => item.path === path), key)).filter((n) => n !== null);
          if (value !== null) {
            const bar = document.createElement("progress");
            bar.max = Math.max(1, ...values);
            bar.value = value;
            bar.setAttribute("aria-label", label);
            row.append(bar);
          }
          card.append(row);
        }
        for (const finding of findings) card.append(labElement("p", "", ruleLabel(finding.rule)));
      } else card.append(labElement("p", "hint", "Karşılaştırmak için dosya seç."));
      output.append(card);
    }
  }
  for (let i = 0; i < 2; i++) {
    const label = labElement("label", "", "Dosya " + (i + 1));
    const select = document.createElement("select");
    select.append(new Option("Dosya seç", ""));
    for (const file of labState.files) select.append(new Option(file.path, file.path));
    select.value = labState.selected[i];
    select.addEventListener("change", () => { labState.selected[i] = select.value; draw(); });
    label.append(select);
    controls.append(label);
  }
  section.append(controls, output);
  draw();
  return section;
}
