const state = {
  token: "",
  sessions: [],
  selectedId: localStorage.getItem("codexViewerSelectedId") || "",
  query: "",
  lastSignature: "",
  activeJobId: localStorage.getItem("codexViewerActiveJobId") || "",
  lastJobSignature: "",
  currentMessages: [],
  currentSessionTitle: "",
  composerOpen: true,
  loading: false,
};

const els = {
  status: document.querySelector("#status"),
  sessionCount: document.querySelector("#sessionCount"),
  search: document.querySelector("#search"),
  sessionList: document.querySelector("#sessionList"),
  conversationTitle: document.querySelector("#conversationTitle"),
  sessionMeta: document.querySelector("#sessionMeta"),
  messages: document.querySelector("#messages"),
  copyConversation: document.querySelector("#copyConversation"),
  jumpLatest: document.querySelector("#jumpLatest"),
  connectLink: document.querySelector("#connectLink"),
  refresh: document.querySelector("#refresh"),
  tools: document.querySelector("#tools"),
  toggleComposer: document.querySelector("#toggleComposer"),
  closeComposer: document.querySelector("#closeComposer"),
  composer: document.querySelector("#composer"),
  prompt: document.querySelector("#prompt"),
  sandbox: document.querySelector("#sandbox"),
  sendPrompt: document.querySelector("#sendPrompt"),
  cancelJob: document.querySelector("#cancelJob"),
  jobStatus: document.querySelector("#jobStatus"),
  jobOutput: document.querySelector("#jobOutput"),
  jobOutputText: document.querySelector("#jobOutputText"),
  copyToast: document.querySelector("#copyToast"),
};

const mobileQuery = window.matchMedia("(max-width: 819px)");

function tokenFromLocation() {
  const params = new URLSearchParams(window.location.search);
  const token = params.get("token") || localStorage.getItem("codexViewerToken") || "";
  if (token) localStorage.setItem("codexViewerToken", token);
  if (token && els.connectLink) {
    els.connectLink.href = `/connect.html?token=${encodeURIComponent(token)}`;
  }
  return token;
}

function apiUrl(path) {
  const url = new URL(path, window.location.origin);
  if (state.token) url.searchParams.set("token", state.token);
  return url.toString();
}

async function api(path, options = {}) {
  const init = {
    cache: "no-store",
    method: options.method || "GET",
    headers: options.body ? { "content-type": "application/json" } : undefined,
    body: options.body ? JSON.stringify(options.body) : undefined,
  };
  const response = await fetch(apiUrl(path), init);
  const data = await response.json().catch(() => ({}));
  if (!response.ok) throw new Error(data.error || `HTTP ${response.status}`);
  return data;
}

function isMobileLayout() {
  return mobileQuery.matches;
}

function setComposerOpen(open, options = {}) {
  const nextOpen = !isMobileLayout() || Boolean(open);
  state.composerOpen = nextOpen;
  document.body.classList.toggle("composer-collapsed", !nextOpen);
  els.toggleComposer.setAttribute("aria-expanded", String(nextOpen));

  if (nextOpen && options.focus) {
    window.setTimeout(() => els.prompt.focus(), 60);
  }
}

function syncComposerLayout() {
  setComposerOpen(!isMobileLayout());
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
  const textarea = document.createElement("textarea");
  textarea.value = text;
  textarea.setAttribute("readonly", "");
  textarea.style.position = "fixed";
  textarea.style.top = "0";
  textarea.style.left = "-9999px";
  textarea.style.opacity = "0";
  document.body.append(textarea);
  textarea.focus();
  textarea.select();
  textarea.setSelectionRange(0, textarea.value.length);
  const copied = document.execCommand("copy");
  textarea.remove();
  if (!copied) throw new Error("copy failed");
}

async function copyText(text, copiedLabel = "已复制") {
  const value = String(text || "");
  if (!value.trim()) {
    showToast("没有可复制内容");
    return;
  }

  try {
    if (navigator.clipboard && window.isSecureContext) {
      await navigator.clipboard.writeText(value);
    } else {
      fallbackCopyText(value);
    }
    showToast(copiedLabel);
  } catch {
    showToast("复制失败，请长按选择");
  }
}

function updateConversationActions() {
  const hasMessages = state.currentMessages.some((message) => String(message.text || "").trim());
  document.body.classList.toggle("no-selected-session", !state.selectedId);
  els.copyConversation.disabled = !hasMessages;
  els.jumpLatest.disabled = !state.currentMessages.length;
  if (!state.selectedId && isMobileLayout()) setComposerOpen(false);
}

function createCopyButton(text, label, copiedLabel) {
  const button = document.createElement("button");
  button.type = "button";
  button.className = label === "复制代码" ? "copy-code" : "copy-message";
  button.textContent = label;
  button.addEventListener("click", (event) => {
    event.preventDefault();
    event.stopPropagation();
    copyText(text, copiedLabel);
  });
  return button;
}

function formatTime(value) {
  if (!value) return "";
  const date = new Date(value);
  if (Number.isNaN(date.getTime())) return "";
  return new Intl.DateTimeFormat("zh-CN", {
    month: "2-digit",
    day: "2-digit",
    hour: "2-digit",
    minute: "2-digit",
    second: "2-digit",
  }).format(date);
}

function formatSize(bytes) {
  if (!Number.isFinite(bytes) || bytes <= 0) return "";
  if (bytes < 1024 * 1024) return `${Math.round(bytes / 1024)} KB`;
  return `${(bytes / 1024 / 1024).toFixed(1)} MB`;
}

function roleLabel(message) {
  if (message.role === "user") return "你";
  if (message.role === "assistant") return "Codex";
  return message.title || "工具";
}

function sourceLabel(source) {
  return source === "archived" ? "归档" : "普通";
}

function escapeHtml(value) {
  return String(value)
    .replaceAll("&", "&amp;")
    .replaceAll("<", "&lt;")
    .replaceAll(">", "&gt;")
    .replaceAll('"', "&quot;")
    .replaceAll("'", "&#39;");
}

function safeUrl(value) {
  try {
    const url = new URL(value, window.location.href);
    if (url.protocol === "http:" || url.protocol === "https:") return url.href;
  } catch {
    return "";
  }
  return "";
}

function renderInlineMarkdown(text) {
  const codeSpans = [];
  const withoutCode = text.replace(/`([^`\n]+)`/g, (_, code) => {
    const token = `\u0000CODE${codeSpans.length}\u0000`;
    codeSpans.push(`<code>${escapeHtml(code)}</code>`);
    return token;
  });

  let html = escapeHtml(withoutCode);

  html = html.replace(
    /!\[([^\]]*)\]\((https?:\/\/[^)\s]+)\)/g,
    (_, alt, rawUrl) => {
      const href = safeUrl(rawUrl);
      if (!href) return _;
      return `<a href="${escapeHtml(href)}" target="_blank" rel="noreferrer">${alt || "图片"}</a>`;
    }
  );
  html = html.replace(
    /\[([^\]]+)\]\((https?:\/\/[^)\s]+)\)/g,
    (_, label, rawUrl) => {
      const href = safeUrl(rawUrl);
      if (!href) return _;
      return `<a href="${escapeHtml(href)}" target="_blank" rel="noreferrer">${label}</a>`;
    }
  );
  html = html.replace(
    /(^|[\s(])(https?:\/\/[^\s<)]+)/g,
    (_, prefix, rawUrl) => {
      const href = safeUrl(rawUrl);
      if (!href) return `${prefix}${rawUrl}`;
      return `${prefix}<a href="${escapeHtml(href)}" target="_blank" rel="noreferrer">${rawUrl}</a>`;
    }
  );
  html = html
    .replace(/\*\*([^*\n][\s\S]*?[^*\n])\*\*/g, "<strong>$1</strong>")
    .replace(/__([^_\n][\s\S]*?[^_\n])__/g, "<strong>$1</strong>")
    .replace(/~~([^~\n][\s\S]*?[^~\n])~~/g, "<del>$1</del>")
    .replace(/(^|[^\*])\*([^*\n]+)\*/g, "$1<em>$2</em>")
    .replace(/(^|[^_])_([^_\n]+)_/g, "$1<em>$2</em>")
    .replace(/\n/g, "<br>");

  for (let index = 0; index < codeSpans.length; index += 1) {
    html = html.replaceAll(`\u0000CODE${index}\u0000`, codeSpans[index]);
  }

  return html;
}

function isTableDivider(line) {
  return /^\s*\|?\s*:?-{3,}:?\s*(\|\s*:?-{3,}:?\s*)+\|?\s*$/.test(line);
}

function splitTableRow(line) {
  return line
    .trim()
    .replace(/^\|/, "")
    .replace(/\|$/, "")
    .split("|")
    .map((cell) => cell.trim());
}

function startsMarkdownBlock(line) {
  return (
    /^```/.test(line) ||
    /^#{1,6}\s+/.test(line) ||
    /^>\s?/.test(line) ||
    /^\s*([-*+])\s+/.test(line) ||
    /^\s*\d+[.)]\s+/.test(line) ||
    /^(\s*)(-{3,}|\*{3,}|_{3,})\s*$/.test(line) ||
    (line.includes("|") && isTableDivider(line))
  );
}

function appendParagraph(container, lines) {
  const paragraph = document.createElement("p");
  paragraph.innerHTML = renderInlineMarkdown(lines.join("\n").trim());
  container.append(paragraph);
}

function appendList(container, lines, ordered) {
  const list = document.createElement(ordered ? "ol" : "ul");
  for (const line of lines) {
    const item = document.createElement("li");
    const content = line.replace(ordered ? /^\s*\d+[.)]\s+/ : /^\s*[-*+]\s+/, "");
    item.innerHTML = renderInlineMarkdown(content);
    list.append(item);
  }
  container.append(list);
}

function appendTable(container, headerLine, rows) {
  const table = document.createElement("table");
  const thead = document.createElement("thead");
  const tbody = document.createElement("tbody");
  const headerRow = document.createElement("tr");

  for (const cell of splitTableRow(headerLine)) {
    const th = document.createElement("th");
    th.innerHTML = renderInlineMarkdown(cell);
    headerRow.append(th);
  }

  thead.append(headerRow);

  for (const line of rows) {
    const row = document.createElement("tr");
    for (const cell of splitTableRow(line)) {
      const td = document.createElement("td");
      td.innerHTML = renderInlineMarkdown(cell);
      row.append(td);
    }
    tbody.append(row);
  }

  table.append(thead, tbody);
  const wrapper = document.createElement("div");
  wrapper.className = "table-wrap";
  wrapper.append(table);
  container.append(wrapper);
}

function createCodeBlock(text, language) {
  const wrapper = document.createElement("div");
  wrapper.className = "code-block";

  const toolbar = document.createElement("div");
  toolbar.className = "code-toolbar";
  const label = document.createElement("span");
  label.textContent = language || "code";
  toolbar.append(label, createCopyButton(text, "复制代码", "已复制代码"));

  const pre = document.createElement("pre");
  const code = document.createElement("code");
  if (language) code.className = `language-${language}`;
  code.textContent = text || "";
  pre.append(code);

  wrapper.append(toolbar, pre);
  return wrapper;
}

function renderMarkdown(text) {
  const container = document.createElement("div");
  container.className = "message-body markdown";
  const lines = String(text || "").replace(/\r\n/g, "\n").split("\n");
  let index = 0;

  while (index < lines.length) {
    const line = lines[index];

    if (!line.trim()) {
      index += 1;
      continue;
    }

    const fence = line.match(/^```\s*([A-Za-z0-9_-]+)?\s*$/);
    if (fence) {
      index += 1;
      const codeLines = [];
      while (index < lines.length && !/^```\s*$/.test(lines[index])) {
        codeLines.push(lines[index]);
        index += 1;
      }
      if (index < lines.length) index += 1;

      container.append(createCodeBlock(codeLines.join("\n"), fence[1] || ""));
      continue;
    }

    const heading = line.match(/^(#{1,6})\s+(.+)$/);
    if (heading) {
      const level = Math.min(heading[1].length + 2, 6);
      const title = document.createElement(`h${level}`);
      title.innerHTML = renderInlineMarkdown(heading[2].trim());
      container.append(title);
      index += 1;
      continue;
    }

    if (/^>\s?/.test(line)) {
      const quoteLines = [];
      while (index < lines.length && /^>\s?/.test(lines[index])) {
        quoteLines.push(lines[index].replace(/^>\s?/, ""));
        index += 1;
      }
      const quote = document.createElement("blockquote");
      appendParagraph(quote, quoteLines);
      container.append(quote);
      continue;
    }

    const unordered = /^\s*[-*+]\s+/.test(line);
    const ordered = /^\s*\d+[.)]\s+/.test(line);
    if (unordered || ordered) {
      const listLines = [];
      const pattern = ordered ? /^\s*\d+[.)]\s+/ : /^\s*[-*+]\s+/;
      while (index < lines.length && pattern.test(lines[index])) {
        listLines.push(lines[index]);
        index += 1;
      }
      appendList(container, listLines, ordered);
      continue;
    }

    if (
      index + 1 < lines.length &&
      line.includes("|") &&
      isTableDivider(lines[index + 1])
    ) {
      const headerLine = line;
      index += 2;
      const rows = [];
      while (index < lines.length && lines[index].includes("|") && lines[index].trim()) {
        rows.push(lines[index]);
        index += 1;
      }
      appendTable(container, headerLine, rows);
      continue;
    }

    if (/^(\s*)(-{3,}|\*{3,}|_{3,})\s*$/.test(line)) {
      container.append(document.createElement("hr"));
      index += 1;
      continue;
    }

    const paragraphLines = [line];
    index += 1;
    while (
      index < lines.length &&
      lines[index].trim() &&
      !startsMarkdownBlock(lines[index])
    ) {
      paragraphLines.push(lines[index]);
      index += 1;
    }
    appendParagraph(container, paragraphLines);
  }

  if (!container.childElementCount) {
    const paragraph = document.createElement("p");
    paragraph.textContent = "";
    container.append(paragraph);
  }

  return container;
}

function renderToolText(text) {
  const container = document.createElement("div");
  container.className = "message-body markdown";
  container.append(createCodeBlock(text || "", "tool"));
  return container;
}

function filteredSessions() {
  const query = state.query.trim().toLowerCase();
  if (!query) return state.sessions;

  return state.sessions.filter((session) => {
    const haystack = [
      session.title,
      session.cwd,
      session.lastMessage,
      session.relativePath,
      sourceLabel(session.source),
    ]
      .filter(Boolean)
      .join("\n")
      .toLowerCase();
    return haystack.includes(query);
  });
}

function ensureSelectedSession() {
  const ids = new Set(state.sessions.map((session) => session.id));
  if (!ids.has(state.selectedId)) {
    state.selectedId = state.sessions[0]?.id || "";
  }
  if (state.selectedId) {
    localStorage.setItem("codexViewerSelectedId", state.selectedId);
  }
}

function renderSessionList() {
  const sessions = filteredSessions();
  els.sessionCount.textContent = `${sessions.length}/${state.sessions.length}`;
  els.sessionList.replaceChildren();

  if (!sessions.length) {
    const empty = document.createElement("div");
    empty.className = "empty compact";
    empty.textContent = "没有匹配的对话";
    els.sessionList.append(empty);
    return;
  }

  for (const session of sessions) {
    const row = document.createElement("button");
    row.type = "button";
    row.className = `session-row ${session.id === state.selectedId ? "selected" : ""}`;
    row.dataset.id = session.id;

    const title = document.createElement("span");
    title.className = "session-title";
    title.textContent = session.title || "(无标题)";

    const details = document.createElement("span");
    details.className = "session-details";
    const detailParts = [
      sourceLabel(session.source),
      `${session.messageCount} 条`,
      formatTime(session.updatedAt),
      formatSize(session.size),
    ].filter(Boolean);
    details.textContent = detailParts.join(" · ");

    const preview = document.createElement("span");
    preview.className = "session-preview";
    preview.textContent = session.lastMessage || session.cwd || session.relativePath;

    row.append(title, details, preview);
    row.addEventListener("click", () => {
      if (state.selectedId === session.id) return;
      state.selectedId = session.id;
      localStorage.setItem("codexViewerSelectedId", state.selectedId);
      state.lastSignature = "";
      renderSessionList();
      loadSelected();
    });

    els.sessionList.append(row);
  }
}

function nearBottom() {
  return window.innerHeight + window.scrollY >= document.body.offsetHeight - 160;
}

function renderMessages(data) {
  const shouldStick = nearBottom();
  state.currentMessages = data.messages || [];
  els.messages.replaceChildren();

  if (!state.currentMessages.length) {
    const empty = document.createElement("div");
    empty.className = "empty";
    empty.textContent = "没有可显示的消息";
    els.messages.append(empty);
    updateConversationActions();
    return;
  }

  for (const message of state.currentMessages) {
    const article = document.createElement("article");
    article.className = `message ${message.role}`;

    const head = document.createElement("div");
    head.className = "message-head";

    const role = document.createElement("span");
    role.className = "role";
    role.textContent = roleLabel(message);

    const time = document.createElement("span");
    time.textContent = formatTime(message.timestamp);
    time.className = "message-time";

    const actions = document.createElement("span");
    actions.className = "message-actions";
    actions.append(time, createCopyButton(message.text, "复制", "已复制消息"));

    head.append(role, actions);

    if (message.phase && message.role !== "user") {
      const phase = document.createElement("span");
      phase.className = "phase";
      phase.textContent = message.phase;
      head.insertBefore(phase, actions);
    }

    const body = message.role === "tool"
      ? renderToolText(message.text)
      : renderMarkdown(message.text);

    article.append(head, body);
    els.messages.append(article);
  }

  updateConversationActions();
  if (shouldStick) window.scrollTo({ top: document.body.scrollHeight });
}

function updateMeta(data) {
  const session = data.session;
  state.currentSessionTitle = session.title || "(无标题)";
  els.conversationTitle.textContent = state.currentSessionTitle;

  const bits = [
    sourceLabel(session.source),
    `${session.messageCount} 条`,
    formatTime(session.updatedAt),
    formatSize(session.size),
    data.meta.cwd || "",
  ].filter(Boolean);

  els.sessionMeta.textContent = bits.join(" · ");
}

function isDesktopJob(job) {
  return job?.mode === "desktop-ui" || job?.mode === "desktop-ipc";
}

function jobStatusText(job) {
  if (!job) return "空闲";
  const prefix = isDesktopJob(job) ? "桌面端" : "CLI";
  if (job.status === "running") return `${prefix}提交中 · ${formatTime(job.startedAt)}`;
  if (job.status === "completed") {
    return isDesktopJob(job)
      ? `已发送到桌面端 · ${formatTime(job.endedAt)}`
      : `已完成 · ${formatTime(job.endedAt)}`;
  }
  if (job.status === "cancelled") return `已取消 · ${formatTime(job.endedAt)}`;
  return `失败 · ${formatTime(job.endedAt || job.startedAt)}`;
}

function renderJob(job) {
  const running = job?.status === "running";
  const canSend = Boolean(state.selectedId);
  els.sendPrompt.disabled = running || !canSend;
  els.cancelJob.disabled = !running;
  els.prompt.disabled = running;
  els.sandbox.disabled = running;
  els.toggleComposer.disabled = running || !canSend;
  els.jobStatus.textContent = jobStatusText(job);
  els.jobStatus.className = `job-status ${job?.status || "idle"}`;
  els.toggleComposer.textContent = running ? "发送中" : "写消息";

  if (!job) {
    els.jobOutput.open = false;
    els.jobOutputText.textContent = "";
    return;
  }

  const output = [
    isDesktopJob(job) && job.desktopUrl
      ? `desktop:\n${job.desktopUrl}\n消息会通过 Codex 桌面端发送，回复继续在对话里刷新。`
      : "",
    job.stdout ? `stdout:\n${job.stdout.trimEnd()}` : "",
    job.stderr ? `stderr:\n${job.stderr.trimEnd()}` : "",
    job.error ? `error:\n${job.error}` : "",
  ]
    .filter(Boolean)
    .join("\n\n");

  els.jobOutputText.textContent = output || "暂无输出";

  if (job.status !== "running") {
    localStorage.removeItem("codexViewerActiveJobId");
  }
}

async function loadActiveJob() {
  let job = null;

  if (state.activeJobId) {
    try {
      const data = await api(`/api/job?id=${encodeURIComponent(state.activeJobId)}`);
      job = data.job;
    } catch {
      state.activeJobId = "";
      localStorage.removeItem("codexViewerActiveJobId");
    }
  }

  if (!job) {
    const data = await api("/api/jobs");
    job = (data.jobs || []).find((item) => item.status === "running") || null;
    if (job) {
      state.activeJobId = job.id;
      localStorage.setItem("codexViewerActiveJobId", job.id);
    }
  }

  if (job) {
    renderJob(job);
    if (job.status !== "running") {
      state.activeJobId = job.id;
    }
  } else {
    renderJob(null);
  }
}

async function loadSessions() {
  const data = await api("/api/sessions");
  state.sessions = data.sessions || [];
  ensureSelectedSession();
  updateConversationActions();
  renderSessionList();
}

async function loadSelected() {
  if (!state.selectedId || state.loading) return;
  state.loading = true;

  try {
    const tools = els.tools.checked ? "1" : "0";
    const data = await api(`/api/session?id=${encodeURIComponent(state.selectedId)}&tools=${tools}`);
    const signature = JSON.stringify({
      id: data.session.id,
      updatedAt: data.session.updatedAt,
      count: data.messages.length,
      last: data.messages.at(-1)?.id || "",
      tools,
    });

    if (signature !== state.lastSignature) {
      state.lastSignature = signature;
      renderMessages(data);
      updateMeta(data);
      renderSessionList();
    }

    els.status.textContent = `已同步 ${formatTime(new Date().toISOString())}`;
  } catch (error) {
    els.status.textContent = error.message;
  } finally {
    state.loading = false;
  }
}

async function refreshAll() {
  try {
    await loadSessions();
    await loadSelected();
    await loadActiveJob();
  } catch (error) {
    els.status.textContent = error.message;
  }
}

els.search.addEventListener("input", () => {
  state.query = els.search.value;
  renderSessionList();
});

els.refresh.addEventListener("click", () => {
  state.lastSignature = "";
  refreshAll();
});

els.tools.addEventListener("change", () => {
  state.lastSignature = "";
  loadSelected();
});

function scrollToLatest() {
  window.scrollTo({ top: document.body.scrollHeight, behavior: "smooth" });
}

function conversationText() {
  const title = state.currentSessionTitle || "Codex 对话";
  const body = state.currentMessages
    .map((message) => {
      const time = formatTime(message.timestamp);
      const head = [roleLabel(message), time].filter(Boolean).join(" ");
      return `[${head}]\n${message.text}`;
    })
    .join("\n\n---\n\n");
  return `${title}\n\n${body}`.trim();
}

els.copyConversation.addEventListener("click", () => {
  copyText(conversationText(), "已复制全部对话");
});

els.jumpLatest.addEventListener("click", scrollToLatest);

els.toggleComposer.addEventListener("click", () => {
  setComposerOpen(true, { focus: true });
});

els.closeComposer.addEventListener("click", () => {
  setComposerOpen(false);
});

if (mobileQuery.addEventListener) {
  mobileQuery.addEventListener("change", syncComposerLayout);
} else {
  mobileQuery.addListener(syncComposerLayout);
}

els.composer.addEventListener("submit", async (event) => {
  event.preventDefault();

  const prompt = els.prompt.value.trim();
  if (!prompt) {
    els.jobStatus.textContent = "请输入内容";
    return;
  }
  if (!state.selectedId) {
    els.jobStatus.textContent = "请先选择一个对话";
    return;
  }

  try {
    els.jobStatus.textContent = "提交中...";
    els.sendPrompt.disabled = true;
    const data = await api("/api/run", {
      method: "POST",
      body: {
        sessionId: state.selectedId,
        prompt,
        sandbox: els.sandbox.value,
      },
    });
    state.activeJobId = data.job.id;
    localStorage.setItem("codexViewerActiveJobId", data.job.id);
    els.prompt.value = "";
    renderJob(data.job);
    if (isMobileLayout()) {
      setComposerOpen(false);
      scrollToLatest();
    }
  } catch (error) {
    els.jobStatus.textContent = error.message;
    renderJob(null);
  }
});

els.prompt.addEventListener("keydown", (event) => {
  if ((event.ctrlKey || event.metaKey) && event.key === "Enter") {
    els.composer.requestSubmit();
  }
});

els.cancelJob.addEventListener("click", async () => {
  if (!state.activeJobId) return;
  try {
    const data = await api("/api/cancel-job", {
      method: "POST",
      body: { id: state.activeJobId },
    });
    renderJob(data.job);
  } catch (error) {
    els.jobStatus.textContent = error.message;
  }
});

async function start() {
  syncComposerLayout();
  state.token = tokenFromLocation();

  try {
    const health = await api("/api/health");
    if (health.activeJobId && !state.activeJobId) {
      state.activeJobId = health.activeJobId;
      localStorage.setItem("codexViewerActiveJobId", health.activeJobId);
    }
    if (health.tokenRequired && !state.token) {
      els.status.textContent = "缺少 token";
      els.messages.innerHTML = '<div class="empty">请使用服务启动时输出的完整链接访问。</div>';
      updateConversationActions();
      return;
    }

    await refreshAll();
    window.setInterval(refreshAll, 2500);
  } catch (error) {
    els.status.textContent = error.message;
  }
}

start();
