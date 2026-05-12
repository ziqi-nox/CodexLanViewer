const els = {
  status: document.querySelector("#connectStatus"),
  qrCode: document.querySelector("#qrCode"),
  openApp: document.querySelector("#openApp"),
  copyLink: document.querySelector("#copyLink"),
  refreshDiagnostics: document.querySelector("#refreshDiagnostics"),
  mobileUrl: document.querySelector("#mobileUrl"),
  diagnosticsList: document.querySelector("#diagnosticsList"),
  copyToast: document.querySelector("#copyToast"),
};

let primaryUrl = "";

function tokenFromLocation() {
  const params = new URLSearchParams(window.location.search);
  const token = params.get("token") || localStorage.getItem("codexViewerToken") || "";
  if (token) localStorage.setItem("codexViewerToken", token);
  return token;
}

function apiUrl(path) {
  const url = new URL(path, window.location.origin);
  const token = tokenFromLocation();
  if (token) url.searchParams.set("token", token);
  return url.toString();
}

async function api(path) {
  const response = await fetch(apiUrl(path), { cache: "no-store" });
  const data = await response.json().catch(() => ({}));
  if (!response.ok) throw new Error(data.error || `HTTP ${response.status}`);
  return data;
}

function showToast(text) {
  els.copyToast.textContent = text;
  els.copyToast.classList.add("visible");
  window.clearTimeout(showToast.timer);
  showToast.timer = window.setTimeout(() => {
    els.copyToast.classList.remove("visible");
  }, 1600);
}

function fallbackCopyText(text) {
  els.mobileUrl.focus();
  els.mobileUrl.select();
  els.mobileUrl.setSelectionRange(0, els.mobileUrl.value.length);
  if (!document.execCommand("copy")) throw new Error("copy failed");
}

async function copyText(text) {
  try {
    if (navigator.clipboard && window.isSecureContext) {
      await navigator.clipboard.writeText(text);
    } else {
      fallbackCopyText(text);
    }
    showToast("已复制链接");
  } catch {
    showToast("复制失败，请手动选择链接");
  }
}

function statusItem(label, ok, detail) {
  const item = document.createElement("div");
  item.className = `diagnostic-item ${ok ? "ok" : "bad"}`;

  const dot = document.createElement("span");
  dot.className = "diagnostic-dot";

  const body = document.createElement("div");
  const title = document.createElement("strong");
  title.textContent = label;
  const text = document.createElement("span");
  text.textContent = detail || (ok ? "正常" : "异常");

  body.append(title, text);
  item.append(dot, body);
  return item;
}

function renderDiagnostics(data) {
  const items = [
    statusItem("服务", true, `端口 ${data.port}，Node ${data.nodeVersion}`),
    statusItem("Codex Desktop IPC", Boolean(data.desktopIpc?.ok), data.desktopIpc?.ok ? data.desktopIpc.pipe : data.desktopIpc?.error),
    statusItem("Codex 数据目录", Boolean(data.codexHome?.exists), data.codexHome?.path),
    statusItem("普通对话", Boolean(data.sessionsRoot?.exists), `${data.sessionsRoot?.count || 0} 个会话`),
    statusItem("发送模式", data.sendMode === "desktop-ipc", data.sendMode),
  ];

  els.diagnosticsList.replaceChildren(...items);
}

async function refresh() {
  els.status.textContent = "正在检查本机服务";
  try {
    const [share, diag] = await Promise.all([api("/api/share"), api("/api/diagnostics")]);
    primaryUrl = share.primaryLanUrl || share.localUrl;
    els.mobileUrl.value = primaryUrl;
    els.openApp.href = share.localUrl;
    els.qrCode.src = apiUrl("/api/qr?target=app");
    renderDiagnostics(diag);
    els.status.textContent = diag.desktopIpc?.ok ? "可以用手机扫码连接" : "服务已启动，但 Codex Desktop 未就绪";
  } catch (error) {
    els.status.textContent = error.message;
    els.diagnosticsList.replaceChildren(statusItem("连接页", false, error.message));
  }
}

els.copyLink.addEventListener("click", () => {
  if (primaryUrl) copyText(primaryUrl);
});

els.refreshDiagnostics.addEventListener("click", refresh);

refresh();
