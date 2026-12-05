const $ = (id) => document.getElementById(id);

const els = {
  dropzone: $("dropzone"),
  fileInput: $("fileInput"),
  thumb: $("thumb"),
  thumbImage: $("thumbImage"),
  thumbName: $("thumbName"),
  clearImage: $("clearImage"),
  direction: $("direction"),
  generate: $("generate"),
  notice: $("notice"),
  modelStatus: $("modelStatus"),
  steps: $("steps"),
  viewport: $("viewport"),
  empty: $("empty"),
  compare: $("compare"),
  referenceLayer: $("referenceLayer"),
  referenceImage: $("referenceImage"),
  render: $("render"),
  split: $("split"),
  code: $("code"),
  codeBody: $("codeBody"),
  progress: $("progress"),
  progressStage: $("progressStage"),
  progressNote: $("progressNote"),
  copy: $("copy"),
  download: $("download"),
  openTab: $("openTab"),
  metaLeft: $("metaLeft"),
  metaRight: $("metaRight"),
  tabs: Array.from(document.querySelectorAll('[data-view]')),
};

const state = {
  image: null,
  fileName: "",
  html: "",
  view: "compare",
  busy: false,
  split: 50,
  size: null,
  model: null,
  configured: false,
  startedAt: 0,
};

const STAGES = [
  "Reading the layout",
  "Measuring the type",
  "Sampling the palette",
  "Writing the markup",
  "Typesetting the page",
];

let stageTimer = null;
let elapsedTimer = null;

/* ---------- helpers ---------- */

function setStep(name) {
  const order = ["reference", "direction", "rebuild"];
  const activeIndex = order.indexOf(name);
  els.steps.querySelectorAll("li").forEach((li) => {
    const index = order.indexOf(li.dataset.step);
    li.dataset.active = String(index <= activeIndex);
    li.dataset.done = String(index < activeIndex || (name === "rebuild" && index < 2));
  });
}

function showNotice(message, tone = "error") {
  els.notice.textContent = message;
  els.notice.dataset.tone = tone;
  els.notice.hidden = false;
}

function clearNotice() {
  els.notice.hidden = true;
  els.notice.textContent = "";
}

function formatBytes(chars) {
  const kb = chars / 1024;
  return kb > 1024 ? `${(kb / 1024).toFixed(1)} MB` : `${Math.round(kb)} KB`;
}

function setSplit(percent) {
  const clamped = Math.min(92, Math.max(8, percent));
  state.split = clamped;
  els.compare.style.setProperty("--split", `${clamped}%`);
  els.split.setAttribute("aria-valuenow", String(Math.round(clamped)));
}

function syncActions() {
  const has = Boolean(state.html);
  els.copy.disabled = !has;
  els.download.disabled = !has;
  els.openTab.disabled = !has;
  els.tabs.forEach((tab) => {
    tab.disabled = !has;
  });
}

/* ---------- views ---------- */

function setView(view) {
  if (view !== "preview" && view !== "compare" && view !== "code") return;
  if (view !== "compare" && !state.html) return;
  state.view = view;

  const hasResult = Boolean(state.html);
  els.empty.hidden = hasResult || state.busy;
  els.compare.hidden = !hasResult || view === "code";
  els.code.hidden = view !== "code" || !hasResult;
  els.compare.dataset.view = view === "compare" ? "compare" : "preview";

  els.tabs.forEach((tab) => {
    tab.setAttribute("aria-selected", String(tab.dataset.view === view));
  });

  if (hasResult) {
    const kind = view === "code" ? "Source" : view === "compare" ? "Compare" : "Preview";
    els.metaRight.textContent = `${kind} · ${formatBytes(state.html.length)} of HTML`;
  }
}

/* ---------- image intake ---------- */

async function loadImageFile(file) {
  if (!file) return;
  if (!/^image\/(png|jpe?g|webp)$/i.test(file.type)) {
    showNotice("That file type is not supported. Use a PNG, JPEG or WebP screenshot.");
    return;
  }

  const dataUrl = await new Promise((resolve, reject) => {
    const reader = new FileReader();
    reader.onload = () => resolve(reader.result);
    reader.onerror = () => reject(new Error("Could not read that file."));
    reader.readAsDataURL(file);
  }).catch((error) => {
    showNotice(error.message);
    return null;
  });
  if (!dataUrl) return;

  const image = await new Promise((resolve) => {
    const img = new Image();
    img.onload = () => resolve(img);
    img.onerror = () => resolve(null);
    img.src = dataUrl;
  });

  if (!image) {
    showNotice("That screenshot could not be decoded. Try re-exporting it as PNG or JPEG.");
    return;
  }

  let { width, height } = image;
  const maxWidth = 1600;
  let source = dataUrl;

  if (width > maxWidth) {
    const scale = maxWidth / width;
    const canvas = document.createElement("canvas");
    canvas.width = maxWidth;
    canvas.height = Math.round(height * scale);
    const ctx = canvas.getContext("2d");
    ctx.imageSmoothingQuality = "high";
    ctx.drawImage(image, 0, 0, canvas.width, canvas.height);
    source = canvas.toDataURL("image/jpeg", 0.9);
    width = canvas.width;
    height = canvas.height;
  }

  state.image = source;
  state.fileName = file.name || "screenshot.png";
  state.size = { width, height };
  state.html = "";

  els.thumbImage.src = source;
  els.thumbName.textContent = `${state.fileName} · ${width} × ${height}`;
  els.thumb.hidden = false;
  els.dropzone.hidden = true;
  els.clearImage.hidden = false;
  els.referenceImage.src = source;
  els.generate.disabled = false;
  els.codeBody.textContent = "";
  clearNotice();
  setStep("direction");
  syncActions();
  setView("compare");
  els.empty.hidden = false;
  els.compare.hidden = true;
  els.metaLeft.textContent = `${width} × ${height} ready to rebuild.`;
  els.metaRight.textContent = "";
}

function resetReference() {
  state.image = null;
  state.html = "";
  state.size = null;
  state.fileName = "";
  els.thumb.hidden = true;
  els.dropzone.hidden = false;
  els.clearImage.hidden = true;
  els.fileInput.value = "";
  els.generate.disabled = true;
  els.codeBody.textContent = "";
  els.render.removeAttribute("srcdoc");
  els.empty.hidden = false;
  els.compare.hidden = true;
  els.code.hidden = true;
  els.metaLeft.textContent = "Ready when you are.";
  els.metaRight.textContent = "";
  setStep("reference");
  syncActions();
}

/* ---------- progress ---------- */

function startProgress() {
  state.busy = true;
  state.startedAt = Date.now();
  els.progress.hidden = false;
  els.empty.hidden = true;
  els.compare.hidden = true;
  els.code.hidden = true;
  els.generate.disabled = true;
  els.generate.textContent = "Rebuilding…";
  setStep("rebuild");

  let index = 0;
  els.progressStage.textContent = STAGES[0];
  els.progressNote.textContent = "Usually 20–60 seconds for a full page.";
  stageTimer = setInterval(() => {
    index = Math.min(index + 1, STAGES.length - 1);
    els.progressStage.textContent = STAGES[index];
  }, 4200);

  elapsedTimer = setInterval(() => {
    const seconds = Math.round((Date.now() - state.startedAt) / 1000);
    els.progressNote.textContent = `${seconds}s elapsed · usually 20–60 seconds`;
  }, 1000);
}

function stopProgress() {
  state.busy = false;
  els.progress.hidden = true;
  els.generate.disabled = !state.image;
  els.generate.textContent = state.html ? "Rebuild again" : "Rebuild this page";
  clearInterval(stageTimer);
  clearInterval(elapsedTimer);
}

/* ---------- generate ---------- */

async function generate() {
  if (!state.image || state.busy) return;
  clearNotice();
  startProgress();

  try {
    const response = await fetch("/api/generate", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ image: state.image, direction: els.direction.value.trim() }),
    });

    const payload = await response.json().catch(() => ({}));
    if (!response.ok) {
      throw Object.assign(new Error(payload.error || `Request failed (${response.status}).`), {
        code: payload.code,
      });
    }

    state.html = payload.html;
    els.codeBody.textContent = payload.html;
    els.render.srcdoc = payload.html;
    stopProgress();
    syncActions();
    setView("compare");
    setSplit(50);

    const seconds = Math.round((payload.elapsedMs || 0) / 1000);
    els.metaLeft.textContent = `Built with ${payload.model || "the vision model"} in ${seconds}s.`;
    els.metaRight.textContent = `Compare · ${formatBytes(payload.html.length)} of HTML`;

    if (payload.usage?.total_tokens) {
      els.metaLeft.textContent += ` ${payload.usage.total_tokens.toLocaleString()} tokens.`;
    }
  } catch (error) {
    stopProgress();
    els.empty.hidden = Boolean(state.html);
    if (state.html) setView(state.view);
    const missing = error.code === "missing_key";
    showNotice(
      missing
        ? error.message
        : `${error.message}${state.image ? " Your reference is still loaded — try again." : ""}`,
      missing ? "info" : "error",
    );
    setStep(state.html ? "rebuild" : "direction");
  }
}

/* ---------- split dragging ---------- */

let dragging = false;

function splitFromEvent(event) {
  const rect = els.compare.getBoundingClientRect();
  if (!rect.width) return;
  setSplit(((event.clientX - rect.left) / rect.width) * 100);
}

els.split.addEventListener("pointerdown", (event) => {
  dragging = true;
  els.split.setPointerCapture(event.pointerId);
  event.preventDefault();
});

els.split.addEventListener("pointermove", (event) => {
  if (dragging) splitFromEvent(event);
});

els.split.addEventListener("pointerup", (event) => {
  dragging = false;
  if (els.split.hasPointerCapture(event.pointerId)) els.split.releasePointerCapture(event.pointerId);
});

els.split.addEventListener("pointercancel", () => {
  dragging = false;
});

els.split.addEventListener("keydown", (event) => {
  const step = event.shiftKey ? 10 : 2;
  if (event.key === "ArrowLeft") {
    setSplit(state.split - step);
    event.preventDefault();
  } else if (event.key === "ArrowRight") {
    setSplit(state.split + step);
    event.preventDefault();
  }
});

/* ---------- events ---------- */

els.dropzone.addEventListener("click", () => els.fileInput.click());
els.dropzone.addEventListener("keydown", (event) => {
  if (event.key === "Enter" || event.key === " ") {
    event.preventDefault();
    els.fileInput.click();
  }
});

els.fileInput.addEventListener("change", () => {
  loadImageFile(els.fileInput.files?.[0]);
});

els.clearImage.addEventListener("click", resetReference);
els.generate.addEventListener("click", generate);

els.tabs.forEach((tab) => {
  tab.addEventListener("click", () => setView(tab.dataset.view));
});

els.copy.addEventListener("click", async () => {
  if (!state.html) return;
  try {
    await navigator.clipboard.writeText(state.html);
    const label = els.copy.textContent;
    els.copy.textContent = "Copied";
    setTimeout(() => {
      els.copy.textContent = label;
    }, 1400);
  } catch {
    showNotice("The clipboard was blocked. Use Download instead.");
  }
});

function htmlBlobUrl() {
  return URL.createObjectURL(new Blob([state.html], { type: "text/html;charset=utf-8" }));
}

els.download.addEventListener("click", () => {
  if (!state.html) return;
  const url = htmlBlobUrl();
  const link = document.createElement("a");
  link.href = url;
  link.download = "rebuilt-page.html";
  link.click();
  setTimeout(() => URL.revokeObjectURL(url), 2000);
});

els.openTab.addEventListener("click", () => {
  if (!state.html) return;
  const url = htmlBlobUrl();
  window.open(url, "_blank", "noopener");
  setTimeout(() => URL.revokeObjectURL(url), 4000);
});

["dragenter", "dragover"].forEach((type) => {
  window.addEventListener(type, (event) => {
    if (!event.dataTransfer?.types?.includes("Files")) return;
    event.preventDefault();
    els.dropzone.dataset.drag = "true";
  });
});

["dragleave", "drop"].forEach((type) => {
  window.addEventListener(type, (event) => {
    if (type === "dragleave" && event.relatedTarget) return;
    els.dropzone.dataset.drag = "false";
  });
});

window.addEventListener("drop", (event) => {
  if (!event.dataTransfer?.files?.length) return;
  event.preventDefault();
  els.dropzone.dataset.drag = "false";
  loadImageFile(event.dataTransfer.files[0]);
});

window.addEventListener("paste", (event) => {
  const items = Array.from(event.clipboardData?.items || []);
  const imageItem = items.find((item) => item.type.startsWith("image/"));
  if (imageItem) {
    const file = imageItem.getAsFile();
    if (file) {
      event.preventDefault();
      loadImageFile(file);
    }
  }
});

document.addEventListener("keydown", (event) => {
  if ((event.metaKey || event.ctrlKey) && event.key === "Enter") {
    event.preventDefault();
    generate();
  }
});

/* ---------- boot ---------- */

async function boot() {
  setSplit(50);
  setStep("reference");
  syncActions();

  try {
    const response = await fetch("/api/config");
    const config = await response.json();
    state.configured = Boolean(config.configured);
    state.model = config.model;

    if (state.configured) {
      els.modelStatus.textContent = `Model: ${config.model}`;
      els.modelStatus.dataset.state = "ok";
    } else {
      els.modelStatus.textContent = "No model connected";
      els.modelStatus.dataset.state = "warn";
      showNotice(
        "No vision model is connected yet. Add OPENROUTER_API_KEY to this project's secrets (Settings → Project settings → Secrets) and restart the server, then reload this page.",
        "info",
      );
    }
  } catch {
    els.modelStatus.textContent = "Server offline";
    els.modelStatus.dataset.state = "warn";
  }
}

boot();
