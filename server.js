const http = require("node:http");
const fs = require("node:fs");
const net = require("node:net");
const path = require("node:path");
const os = require("node:os");
const crypto = require("node:crypto");
const { spawn } = require("node:child_process");
const { URL } = require("node:url");
const { qrSvg } = require("./qr");

const HOST = process.env.HOST || "0.0.0.0";
const START_PORT = Number(process.env.PORT || 8787);
const CODEX_HOME = process.env.CODEX_HOME || path.join(os.homedir(), ".codex");
const SESSIONS_ROOT = path.join(CODEX_HOME, "sessions");
const ARCHIVED_SESSIONS_ROOT = path.join(CODEX_HOME, "archived_sessions");
const PUBLIC_ROOT = path.join(__dirname, "public");
const CONFIG_PATH = process.env.CODEX_VIEWER_CONFIG || path.join(__dirname, "viewer.config.json");
const TOKEN_DISABLED = process.env.CODEX_VIEWER_NO_TOKEN === "1";
const SESSION_LIMIT = Number(process.env.CODEX_VIEWER_SESSION_LIMIT || 0);
const CODEX_BIN = process.env.CODEX_BIN || "codex";
const DEFAULT_RUN_SANDBOX = process.env.CODEX_VIEWER_RUN_SANDBOX || "workspace-write";
const SEND_MODE =
  process.env.CODEX_VIEWER_SEND_MODE || (process.platform === "win32" ? "desktop-ipc" : "exec");
const POWERSHELL_BIN = process.env.CODEX_VIEWER_POWERSHELL || "powershell.exe";
const CODEX_IPC_PIPE =
  process.env.CODEX_VIEWER_IPC_PIPE ||
  (process.platform === "win32" ? "\\\\.\\pipe\\codex-ipc" : path.join(os.tmpdir(), "codex-ipc"));
const DESKTOP_FOCUS_DELAY_MS = Number(process.env.CODEX_VIEWER_DESKTOP_FOCUS_DELAY_MS || 1600);
const DESKTOP_IPC_OPEN_DELAY_MS = Number(
  process.env.CODEX_VIEWER_DESKTOP_IPC_OPEN_DELAY_MS || 1400
);
const DESKTOP_IPC_OWNER_TIMEOUT_MS = Number(
  process.env.CODEX_VIEWER_DESKTOP_IPC_OWNER_TIMEOUT_MS || 12000
);
const DESKTOP_IPC_REQUEST_TIMEOUT_MS = Number(
  process.env.CODEX_VIEWER_DESKTOP_IPC_REQUEST_TIMEOUT_MS || 15000
);
const DESKTOP_SEND_KEY = process.env.CODEX_VIEWER_DESKTOP_SEND_KEY || "enter";
const DESKTOP_VERIFY_TIMEOUT_MS = Number(
  process.env.CODEX_VIEWER_DESKTOP_VERIFY_TIMEOUT_MS || 15000
);
const MAX_PROMPT_CHARS = Number(process.env.CODEX_VIEWER_MAX_PROMPT_CHARS || 20000);
const MAX_JOB_OUTPUT_CHARS = Number(process.env.CODEX_VIEWER_MAX_JOB_OUTPUT_CHARS || 100000);
const OPEN_ON_START = process.env.CODEX_VIEWER_OPEN === "1";
const OPEN_PAGE = process.env.CODEX_VIEWER_OPEN_PAGE || "connect";
const SESSION_ROOTS = [
  { source: "active", label: "active", root: SESSIONS_ROOT },
  { source: "archived", label: "archived", root: ARCHIVED_SESSIONS_ROOT },
];
const VIEWER_CONFIG =
  TOKEN_DISABLED || process.env.CODEX_VIEWER_TOKEN ? loadViewerConfig() : loadOrCreateViewerConfig();
const TOKEN = TOKEN_DISABLED ? "" : process.env.CODEX_VIEWER_TOKEN || VIEWER_CONFIG.token;
const summaryCache = new Map();
const jobs = new Map();
let activeJobId = "";
let boundPort = START_PORT;

function loadViewerConfig() {
  try {
    return JSON.parse(fs.readFileSync(CONFIG_PATH, "utf8"));
  } catch {
    return {};
  }
}

function saveViewerConfig(config) {
  fs.mkdirSync(path.dirname(CONFIG_PATH), { recursive: true });
  fs.writeFileSync(CONFIG_PATH, `${JSON.stringify(config, null, 2)}\n`, "utf8");
}

function loadOrCreateViewerConfig() {
  const config = loadViewerConfig();
  if (typeof config.token === "string" && config.token.length >= 16) return config;

  const next = {
    ...config,
    token: crypto.randomBytes(12).toString("hex"),
    createdAt: config.createdAt || new Date().toISOString(),
  };

  try {
    saveViewerConfig(next);
  } catch {
    return next;
  }

  return next;
}

function sendJson(res, status, data) {
  const body = JSON.stringify(data);
  res.writeHead(status, {
    "content-type": "application/json; charset=utf-8",
    "cache-control": "no-store",
  });
  res.end(body);
}

function sendText(res, status, body) {
  res.writeHead(status, {
    "content-type": "text/plain; charset=utf-8",
    "cache-control": "no-store",
  });
  res.end(body);
}

function readRequestJson(req, maxBytes = 1024 * 1024) {
  return new Promise((resolve, reject) => {
    let body = "";
    let bytes = 0;

    req.setEncoding("utf8");
    req.on("data", (chunk) => {
      bytes += Buffer.byteLength(chunk, "utf8");
      if (bytes > maxBytes) {
        reject(new Error("Request body is too large"));
        req.destroy();
        return;
      }
      body += chunk;
    });
    req.on("end", () => {
      if (!body.trim()) return resolve({});
      try {
        resolve(JSON.parse(body));
      } catch {
        reject(new Error("Request body must be JSON"));
      }
    });
    req.on("error", reject);
  });
}

function isInside(parent, child) {
  const relative = path.relative(parent, child);
  return relative === "" || (!relative.startsWith("..") && !path.isAbsolute(relative));
}

function encodeId(source, relativePath) {
  return Buffer.from(`${source}:${relativePath}`, "utf8").toString("base64url");
}

function decodeId(id) {
  return Buffer.from(id, "base64url").toString("utf8");
}

function readJsonl(filePath) {
  const text = fs.readFileSync(filePath, "utf8");
  const rows = [];
  let parseErrors = 0;

  for (const line of text.split(/\r?\n/)) {
    if (!line.trim()) continue;
    try {
      rows.push(JSON.parse(line));
    } catch {
      parseErrors += 1;
    }
  }

  return { rows, parseErrors };
}

function textFromContent(content) {
  if (!Array.isArray(content)) return "";

  return content
    .map((part) => {
      if (!part) return "";
      if (typeof part === "string") return part;
      if (typeof part.text === "string") return part.text;
      if (typeof part.input_text === "string") return part.input_text;
      if (typeof part.output_text === "string") return part.output_text;
      if (part.type === "input_image" || part.type === "image") return "[image]";
      return "";
    })
    .filter(Boolean)
    .join("\n")
    .trim();
}

function isInternalUserText(text) {
  const trimmed = text.trimStart();
  return (
    trimmed.startsWith("<environment_context>") ||
    trimmed.startsWith("<permissions instructions>") ||
    trimmed.startsWith("<collaboration_mode>") ||
    trimmed.startsWith("# Instructions")
  );
}

function summarizeSession(filePath, relativePath, stat, source) {
  const cacheKey = `${source}:${filePath}`;
  const cached = summaryCache.get(cacheKey);
  if (cached && cached.mtimeMs === stat.mtimeMs && cached.size === stat.size) {
    return cached.value;
  }

  let title = "";
  let lastMessage = "";
  let messageCount = 0;
  let parseErrors = 0;
  let sessionId = "";
  let cwd = "";

  try {
    const parsed = readJsonl(filePath);
    parseErrors = parsed.parseErrors;

    for (const row of parsed.rows) {
      const payload = row.payload || {};
      if (row.type === "session_meta") {
        sessionId = payload.id || sessionId;
        cwd = payload.cwd || cwd;
        continue;
      }

      if (row.type !== "response_item" || payload.type !== "message") continue;
      if (payload.role !== "user" && payload.role !== "assistant") continue;

      const text = textFromContent(payload.content);
      if (!text || (payload.role === "user" && isInternalUserText(text))) continue;

      messageCount += 1;
      lastMessage = text;
      if (!title && payload.role === "user") {
        title = text.split(/\r?\n/)[0].slice(0, 80);
      }
    }
  } catch {
    parseErrors += 1;
  }

  if (!title) title = path.basename(filePath, ".jsonl");

  const value = {
    id: encodeId(source, relativePath),
    source,
    relativePath,
    sessionId,
    cwd,
    title,
    updatedAt: stat.mtime.toISOString(),
    size: stat.size,
    messageCount,
    parseErrors,
    lastMessage: lastMessage.slice(0, 180),
  };
  summaryCache.set(cacheKey, { mtimeMs: stat.mtimeMs, size: stat.size, value });
  return value;
}

function walkSessionFiles(rootInfo, dir = rootInfo.root, out = []) {
  if (!fs.existsSync(dir)) return out;

  for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
    const fullPath = path.join(dir, entry.name);
    if (entry.isDirectory()) {
      walkSessionFiles(rootInfo, fullPath, out);
    } else if (entry.isFile() && entry.name.endsWith(".jsonl")) {
      const stat = fs.statSync(fullPath);
      const relativePath = path.relative(rootInfo.root, fullPath).split(path.sep).join("/");
      out.push({ fullPath, relativePath, stat, source: rootInfo.source });
    }
  }

  return out;
}

function listSessions() {
  const files = SESSION_ROOTS.flatMap((rootInfo) => walkSessionFiles(rootInfo));
  const sorted = files.sort((a, b) => b.stat.mtimeMs - a.stat.mtimeMs);
  const limited = SESSION_LIMIT > 0 ? sorted.slice(0, SESSION_LIMIT) : sorted;

  return limited.map(({ fullPath, relativePath, stat, source }) =>
    summarizeSession(fullPath, relativePath, stat, source)
  );
}

function fileForSessionId(id) {
  const decoded = decodeId(id);
  const separator = decoded.indexOf(":");
  const source = separator === -1 ? "active" : decoded.slice(0, separator);
  const relativePath = separator === -1 ? decoded : decoded.slice(separator + 1);
  const rootInfo = SESSION_ROOTS.find((item) => item.source === source);

  if (!rootInfo) throw new Error("Invalid session source");

  const fullPath = path.resolve(rootInfo.root, relativePath);
  const root = path.resolve(rootInfo.root);

  if (!isInside(root, fullPath) || !fullPath.endsWith(".jsonl")) {
    throw new Error("Invalid session id");
  }

  return { fullPath, relativePath, source };
}

function parseSession(filePath, relativePath, source, includeTools) {
  const stat = fs.statSync(filePath);
  const parsed = readJsonl(filePath);
  const messages = [];
  let sessionMeta = {};
  let toolIndex = 0;

  for (const row of parsed.rows) {
    const payload = row.payload || {};

    if (row.type === "session_meta") {
      sessionMeta = payload;
      continue;
    }

    if (row.type === "response_item" && payload.type === "message") {
      if (payload.role !== "user" && payload.role !== "assistant") continue;
      const text = textFromContent(payload.content);
      if (!text || (payload.role === "user" && isInternalUserText(text))) continue;

      messages.push({
        id: `${row.timestamp || stat.mtimeMs}-${messages.length}`,
        timestamp: row.timestamp || null,
        role: payload.role,
        phase: payload.phase || null,
        text,
      });
      continue;
    }

    if (includeTools && row.type === "response_item" && payload.type === "function_call") {
      messages.push({
        id: `${row.timestamp || stat.mtimeMs}-tool-${toolIndex++}`,
        timestamp: row.timestamp || null,
        role: "tool",
        phase: "call",
        title: payload.name || "tool",
        text: payload.arguments || "",
      });
      continue;
    }

    if (
      includeTools &&
      row.type === "response_item" &&
      payload.type === "function_call_output"
    ) {
      messages.push({
        id: `${row.timestamp || stat.mtimeMs}-tool-${toolIndex++}`,
        timestamp: row.timestamp || null,
        role: "tool",
        phase: "output",
        title: payload.call_id || "tool output",
        text: typeof payload.output === "string" ? payload.output : JSON.stringify(payload.output),
      });
    }
  }

  return {
    session: summarizeSession(filePath, relativePath, stat, source),
    meta: {
      id: sessionMeta.id || "",
      cwd: sessionMeta.cwd || "",
      source: sessionMeta.source || "",
      modelProvider: sessionMeta.model_provider || "",
      cliVersion: sessionMeta.cli_version || "",
      updatedAt: stat.mtime.toISOString(),
      parseErrors: parsed.parseErrors,
    },
    messages,
  };
}

function normalizeMessageText(value) {
  return String(value || "").replace(/\r\n/g, "\n").trim();
}

function sessionHasUserMessage(filePath, text, notBeforeIso) {
  const notBefore = Date.parse(notBeforeIso) - 30000;
  const expected = normalizeMessageText(text);
  const parsed = readJsonl(filePath);

  for (const row of parsed.rows) {
    const payload = row.payload || {};
    if (row.type !== "response_item" || payload.type !== "message") continue;
    if (payload.role !== "user") continue;

    const timestamp = Date.parse(row.timestamp || "");
    if (Number.isFinite(notBefore) && Number.isFinite(timestamp) && timestamp < notBefore) {
      continue;
    }

    if (normalizeMessageText(textFromContent(payload.content)) === expected) return true;
  }

  return false;
}

function waitForUserMessage(filePath, text, notBeforeIso, timeoutMs, signal) {
  return new Promise((resolve, reject) => {
    const deadline = Date.now() + timeoutMs;
    let timer = null;
    const cleanup = () => {
      if (timer) clearTimeout(timer);
      signal?.removeEventListener("abort", abort);
    };
    const abort = () => {
      cleanup();
      reject(new Error("Job cancelled"));
    };

    if (signal?.aborted) {
      abort();
      return;
    }
    signal?.addEventListener("abort", abort, { once: true });

    const check = () => {
      try {
        if (sessionHasUserMessage(filePath, text, notBeforeIso)) {
          cleanup();
          resolve();
          return;
        }
      } catch (error) {
        cleanup();
        reject(error);
        return;
      }

      if (Date.now() >= deadline) {
        cleanup();
        reject(new Error("Desktop send was not reflected in the Codex session file"));
        return;
      }

      timer = setTimeout(check, 500);
    };

    check();
  });
}

function normalizeSandbox(value) {
  const sandbox = value || DEFAULT_RUN_SANDBOX;
  if (sandbox === "read-only" || sandbox === "workspace-write") return sandbox;
  return "workspace-write";
}

function normalizeSendMode(value) {
  const mode = value || SEND_MODE;
  if (mode === "desktop-ipc" || mode === "desktop-ui" || mode === "exec") return mode;
  return process.platform === "win32" ? "desktop-ipc" : "exec";
}

function appendJobOutput(job, field, chunk) {
  job[field] += chunk.toString();
  if (job[field].length > MAX_JOB_OUTPUT_CHARS) {
    job[field] = job[field].slice(-MAX_JOB_OUTPUT_CHARS);
    job.outputTruncated = true;
  }
}

function publicJob(job) {
  if (!job) return null;
  return {
    id: job.id,
    viewerSessionId: job.viewerSessionId,
    codexSessionId: job.codexSessionId,
    mode: job.mode,
    desktopUrl: job.desktopUrl,
    status: job.status,
    prompt: job.prompt,
    sandbox: job.sandbox,
    startedAt: job.startedAt,
    endedAt: job.endedAt,
    exitCode: job.exitCode,
    signal: job.signal,
    error: job.error,
    stdout: job.stdout,
    stderr: job.stderr,
    outputTruncated: job.outputTruncated,
    verified: Boolean(job.verified),
    verification: job.verification || "",
  };
}

function recentJobs() {
  return [...jobs.values()]
    .sort((a, b) => new Date(b.startedAt).getTime() - new Date(a.startedAt).getTime())
    .slice(0, 20)
    .map(publicJob);
}

function runnableSessionForId(id) {
  const { fullPath, relativePath, source } = fileForSessionId(id);
  const stat = fs.statSync(fullPath);
  const summary = summarizeSession(fullPath, relativePath, stat, source);

  if (!summary.sessionId) {
    throw new Error("Selected conversation has no resumable session id");
  }

  return { fullPath, relativePath, source, summary };
}

function createBaseJob({ viewerSessionId, prompt, sandbox, mode, summary }) {
  return {
    id: crypto.randomUUID(),
    viewerSessionId,
    codexSessionId: summary.sessionId,
    mode,
    desktopUrl: "",
    status: "running",
    prompt,
    sandbox,
    startedAt: new Date().toISOString(),
    endedAt: "",
    exitCode: null,
    signal: null,
    error: "",
    stdout: "",
    stderr: "",
    outputTruncated: false,
    child: null,
    cancel: null,
    verified: false,
    verification: "",
  };
}

function powerShellString(value) {
  return `'${String(value).replace(/'/g, "''")}'`;
}

function desktopSendKeys() {
  const key = DESKTOP_SEND_KEY.toLowerCase();
  if (key === "ctrl-enter" || key === "control-enter") return "^{ENTER}";
  if (key === "shift-enter") return "+{ENTER}";
  return "{ENTER}";
}

function delay(ms, signal) {
  return new Promise((resolve, reject) => {
    let timer = null;
    const cleanup = () => {
      if (timer) clearTimeout(timer);
      signal?.removeEventListener("abort", abort);
    };
    const abort = () => {
      cleanup();
      reject(new Error("Job cancelled"));
    };

    if (signal?.aborted) {
      abort();
      return;
    }

    signal?.addEventListener("abort", abort, { once: true });
    timer = setTimeout(() => {
      cleanup();
      resolve();
    }, ms);
  });
}

const CODEX_IPC_METHOD_VERSIONS = {
  initialize: 0,
  "thread-follower-start-turn": 1,
};

function codexIpcMethodVersion(method) {
  return CODEX_IPC_METHOD_VERSIONS[method] ?? 0;
}

function writeIpcFrame(socket, message) {
  const body = Buffer.from(JSON.stringify(message), "utf8");
  const header = Buffer.alloc(4);
  header.writeUInt32LE(body.length, 0);
  socket.write(Buffer.concat([header, body]));
}

class CodexIpcClient {
  constructor({ clientType = "codex-lan-viewer" } = {}) {
    this.clientType = clientType;
    this.clientId = "initializing-client";
    this.socket = null;
    this.buffer = Buffer.alloc(0);
    this.pendingResponses = new Map();
    this.disposed = false;
  }

  async connect() {
    if (this.socket?.writable) return;

    await new Promise((resolve, reject) => {
      const socket = net.connect(CODEX_IPC_PIPE);
      let settled = false;
      const settle = (callback, value) => {
        if (settled) return;
        settled = true;
        socket.off("connect", onConnect);
        socket.off("error", onError);
        callback(value);
      };
      const onConnect = () => {
        this.socket = socket;
        this.attachSocket(socket);
        settle(resolve);
      };
      const onError = (error) => settle(reject, error);

      socket.once("connect", onConnect);
      socket.once("error", onError);
    });

    const response = await this.sendRequest(
      "initialize",
      { clientType: this.clientType },
      { timeoutMs: Math.max(3000, DESKTOP_IPC_REQUEST_TIMEOUT_MS) }
    );
    if (response.resultType !== "success" || response.method !== "initialize") {
      throw new Error(`Codex IPC initialize failed: ${response.error || "unexpected response"}`);
    }
    this.clientId = response.result?.clientId || this.clientId;
  }

  attachSocket(socket) {
    socket.on("data", (chunk) => this.handleData(chunk));
    socket.on("close", () => this.rejectPending(new Error("Codex IPC connection closed")));
    socket.on("error", (error) => this.rejectPending(error));
  }

  handleData(chunk) {
    this.buffer = Buffer.concat([this.buffer, chunk]);

    while (this.buffer.length >= 4) {
      const frameLength = this.buffer.readUInt32LE(0);
      if (frameLength > 268435456) {
        this.socket?.destroy(new Error("Codex IPC frame is too large"));
        return;
      }
      if (this.buffer.length < frameLength + 4) return;

      const frame = this.buffer.subarray(4, frameLength + 4);
      this.buffer = this.buffer.subarray(frameLength + 4);

      try {
        this.handleMessage(JSON.parse(frame.toString("utf8")));
      } catch (error) {
        this.socket?.destroy(error);
        return;
      }
    }
  }

  handleMessage(message) {
    if (message.type === "response") {
      const pending = this.pendingResponses.get(message.requestId);
      if (!pending) return;
      this.pendingResponses.delete(message.requestId);
      clearTimeout(pending.timer);
      pending.resolve(message);
      return;
    }

    if (message.type === "client-discovery-request") {
      writeIpcFrame(this.socket, {
        type: "client-discovery-response",
        requestId: message.requestId,
        response: { canHandle: false },
      });
      return;
    }

    if (message.type === "request") {
      writeIpcFrame(this.socket, {
        type: "response",
        requestId: message.requestId,
        resultType: "error",
        error: "no-handler-for-request",
      });
    }
  }

  sendRequest(method, params, { timeoutMs = DESKTOP_IPC_REQUEST_TIMEOUT_MS } = {}) {
    if (!this.socket?.writable) {
      return Promise.reject(new Error("Codex IPC pipe is not connected"));
    }
    if (this.clientId === "initializing-client" && method !== "initialize") {
      return Promise.reject(new Error("Codex IPC client is not initialized"));
    }

    const requestId = crypto.randomUUID();
    const message = {
      type: "request",
      requestId,
      sourceClientId: this.clientId,
      version: codexIpcMethodVersion(method),
      method,
      params,
    };

    return new Promise((resolve, reject) => {
      const timer = setTimeout(() => {
        this.pendingResponses.delete(requestId);
        reject(new Error(`Codex IPC request timed out for ${method}`));
      }, Math.max(1000, timeoutMs));

      this.pendingResponses.set(requestId, { resolve, reject, timer });

      try {
        writeIpcFrame(this.socket, message);
      } catch (error) {
        clearTimeout(timer);
        this.pendingResponses.delete(requestId);
        reject(error);
      }
    });
  }

  rejectPending(error) {
    for (const [requestId, pending] of this.pendingResponses.entries()) {
      clearTimeout(pending.timer);
      pending.reject(error);
      this.pendingResponses.delete(requestId);
    }
  }

  dispose() {
    this.disposed = true;
    this.rejectPending(new Error("Codex IPC client disposed"));
    this.socket?.destroy();
    this.socket = null;
  }
}

function openCodexDesktopThread(threadId) {
  const url = `codex://threads/${threadId}`;
  if (process.platform !== "win32") {
    return Promise.resolve({ url, stdout: "", stderr: "" });
  }

  return new Promise((resolve, reject) => {
    const child = spawn(
      POWERSHELL_BIN,
      [
        "-NoLogo",
        "-NoProfile",
        "-ExecutionPolicy",
        "Bypass",
        "-Command",
        `Start-Process -FilePath ${powerShellString(url)}`,
      ],
      {
        cwd: process.cwd(),
        windowsHide: true,
        env: { ...process.env },
        stdio: ["ignore", "pipe", "pipe"],
      }
    );

    let stdout = "";
    let stderr = "";
    child.stdout.on("data", (chunk) => {
      stdout += chunk.toString();
    });
    child.stderr.on("data", (chunk) => {
      stderr += chunk.toString();
    });
    child.on("error", reject);
    child.on("close", (code) => {
      if (code === 0) {
        resolve({ url, stdout, stderr });
      } else {
        reject(new Error(stderr.trim() || `Failed to open ${url}`));
      }
    });
  });
}

function buildDesktopIpcTurnStartParams({ summary, text }) {
  return {
    threadId: summary.sessionId,
    input: [{ type: "text", text, text_elements: [] }],
    cwd: summary.cwd || null,
    model: null,
    effort: null,
    collaborationMode: null,
    attachments: [],
  };
}

function ipcResponseError(response) {
  const error = response?.error || "unexpected response";
  const resultType = response?.resultType ? ` (${response.resultType})` : "";
  return `Codex IPC send failed${resultType}: ${error}`;
}

function isRetryableIpcSendError(error) {
  return /no-client-found|client-cannot-handle-request|ECONNREFUSED|ENOENT|not-connected|not initialized/i.test(
    error.message
  );
}

async function submitCodexDesktopIpcTurn({ summary, text }) {
  const client = new CodexIpcClient();
  try {
    await client.connect();
    const response = await client.sendRequest(
      "thread-follower-start-turn",
      {
        conversationId: summary.sessionId,
        turnStartParams: buildDesktopIpcTurnStartParams({ summary, text }),
      },
      { timeoutMs: Math.max(3000, DESKTOP_IPC_REQUEST_TIMEOUT_MS) }
    );

    if (response.resultType !== "success") {
      throw new Error(ipcResponseError(response));
    }

    return response;
  } finally {
    client.dispose();
  }
}

async function submitCodexDesktopIpcTurnWithRetry({ summary, text }) {
  const deadline = Date.now() + Math.max(1000, DESKTOP_IPC_OWNER_TIMEOUT_MS);
  let lastError = null;

  do {
    try {
      return await submitCodexDesktopIpcTurn({ summary, text });
    } catch (error) {
      lastError = error;
      if (!isRetryableIpcSendError(error) || Date.now() >= deadline) {
        throw error;
      }
      await delay(500);
    }
  } while (Date.now() < deadline);

  throw lastError || new Error("Codex IPC send failed");
}

function buildDesktopSubmitScript({ threadId, prompt }) {
  const promptBase64 = Buffer.from(prompt, "utf16le").toString("base64");
  const url = `codex://threads/${threadId}`;
  const focusDelay = Number.isFinite(DESKTOP_FOCUS_DELAY_MS)
    ? Math.max(200, DESKTOP_FOCUS_DELAY_MS)
    : 1600;
  const sendKeys = desktopSendKeys();

  return `
$ErrorActionPreference = 'Stop'
Add-Type -AssemblyName System.Windows.Forms
Add-Type @"
using System;
using System.Runtime.InteropServices;
public static class CodexViewerWin32 {
  [DllImport("user32.dll")]
  public static extern bool SetForegroundWindow(IntPtr hWnd);
  [DllImport("user32.dll")]
  public static extern bool ShowWindowAsync(IntPtr hWnd, int nCmdShow);
  [DllImport("user32.dll")]
  public static extern bool GetWindowRect(IntPtr hWnd, out RECT rect);
  [DllImport("user32.dll")]
  public static extern bool SetCursorPos(int x, int y);
  [DllImport("user32.dll")]
  public static extern void mouse_event(uint dwFlags, uint dx, uint dy, uint dwData, UIntPtr dwExtraInfo);
  [StructLayout(LayoutKind.Sequential)]
  public struct RECT {
    public int Left;
    public int Top;
    public int Right;
    public int Bottom;
  }
}
"@

$url = ${powerShellString(url)}
$prompt = [System.Text.Encoding]::Unicode.GetString([Convert]::FromBase64String(${powerShellString(promptBase64)}))

Start-Process $url
Start-Sleep -Milliseconds ${focusDelay}

$deadline = (Get-Date).AddSeconds(8)
$window = $null
while ((Get-Date) -lt $deadline) {
  $window = Get-Process -Name Codex -ErrorAction SilentlyContinue |
    Where-Object { $_.MainWindowHandle -ne 0 } |
    Sort-Object StartTime -Descending |
    Select-Object -First 1
  if ($null -ne $window) { break }
  Start-Sleep -Milliseconds 200
}
if ($null -eq $window) {
  throw 'Codex desktop window was not found'
}

$shell = New-Object -ComObject WScript.Shell
$activated = $shell.AppActivate($window.Id)
if (-not $activated) {
  $activated = $shell.AppActivate('Codex')
}
if (-not $activated) {
  throw 'Codex desktop window could not be activated'
}
[CodexViewerWin32]::ShowWindowAsync($window.MainWindowHandle, 9) | Out-Null
[CodexViewerWin32]::SetForegroundWindow($window.MainWindowHandle) | Out-Null
Start-Sleep -Milliseconds 450

$rect = New-Object CodexViewerWin32+RECT
if ([CodexViewerWin32]::GetWindowRect($window.MainWindowHandle, [ref]$rect)) {
  $x = [int](($rect.Left + $rect.Right) / 2)
  $y = [int]($rect.Bottom - 96)
  [CodexViewerWin32]::SetCursorPos($x, $y) | Out-Null
  Start-Sleep -Milliseconds 120
  [CodexViewerWin32]::mouse_event(0x0002, 0, 0, 0, [UIntPtr]::Zero)
  Start-Sleep -Milliseconds 60
  [CodexViewerWin32]::mouse_event(0x0004, 0, 0, 0, [UIntPtr]::Zero)
  Start-Sleep -Milliseconds 260
}

$oldClipboardText = $null
$hadClipboardText = $false
try {
  if ([System.Windows.Forms.Clipboard]::ContainsText()) {
    $oldClipboardText = [System.Windows.Forms.Clipboard]::GetText()
    $hadClipboardText = $true
  }
} catch {}

[System.Windows.Forms.Clipboard]::SetText($prompt)
Start-Sleep -Milliseconds 120
[System.Windows.Forms.SendKeys]::SendWait('^v')
Start-Sleep -Milliseconds 180
[System.Windows.Forms.SendKeys]::SendWait(${powerShellString(sendKeys)})
Start-Sleep -Milliseconds 180

if ($hadClipboardText) {
  try { [System.Windows.Forms.Clipboard]::SetText($oldClipboardText) } catch {}
}

Write-Output "Opened $url"
Write-Output "Submitted prompt through Codex desktop automation."
`.trimStart();
}

function startExecJob({ viewerSessionId, text, sandbox, summary }) {
  const normalizedSandbox = normalizeSandbox(sandbox);
  const job = createBaseJob({
    viewerSessionId,
    prompt: text,
    sandbox: normalizedSandbox,
    mode: "exec",
    summary,
  });
  const args = [
    "exec",
    "resume",
    "--all",
    "--skip-git-repo-check",
    "-c",
    `sandbox_mode="${normalizedSandbox}"`,
    summary.sessionId,
    "-",
  ];

  const child = spawn(CODEX_BIN, args, {
    cwd: process.cwd(),
    windowsHide: true,
    env: {
      ...process.env,
      CODEX_HOME,
      NO_COLOR: "1",
    },
    stdio: ["pipe", "pipe", "pipe"],
  });

  job.child = child;
  jobs.set(job.id, job);
  activeJobId = job.id;

  child.stdout.on("data", (chunk) => appendJobOutput(job, "stdout", chunk));
  child.stderr.on("data", (chunk) => appendJobOutput(job, "stderr", chunk));
  child.on("error", (error) => {
    job.status = "failed";
    job.error = error.message;
    job.endedAt = new Date().toISOString();
    if (activeJobId === job.id) activeJobId = "";
  });
  child.on("close", (code, signal) => {
    job.exitCode = code;
    job.signal = signal;
    if (job.status !== "cancelled") {
      job.status = code === 0 ? "completed" : "failed";
    }
    job.endedAt = new Date().toISOString();
    job.child = null;
    if (activeJobId === job.id) activeJobId = "";
  });

  child.stdin.end(text);

  return job;
}

function startDesktopUiJob({ viewerSessionId, text, sandbox, summary, fullPath }) {
  if (process.platform !== "win32") {
    throw new Error("Desktop UI send mode is only supported on Windows");
  }
  if (summary.source === "archived") {
    throw new Error("Archived conversations can be viewed, but desktop-synced sending needs an active conversation");
  }

  const normalizedSandbox = normalizeSandbox(sandbox);
  const desktopUrl = `codex://threads/${summary.sessionId}`;
  const job = createBaseJob({
    viewerSessionId,
    prompt: text,
    sandbox: normalizedSandbox,
    mode: "desktop-ui",
    summary,
  });
  job.desktopUrl = desktopUrl;

  const child = spawn(
    POWERSHELL_BIN,
    ["-NoLogo", "-NoProfile", "-STA", "-ExecutionPolicy", "Bypass", "-Command", "-"],
    {
      cwd: process.cwd(),
      windowsHide: true,
      env: { ...process.env },
      stdio: ["pipe", "pipe", "pipe"],
    }
  );

  job.child = child;
  jobs.set(job.id, job);
  activeJobId = job.id;

  child.stdout.on("data", (chunk) => appendJobOutput(job, "stdout", chunk));
  child.stderr.on("data", (chunk) => appendJobOutput(job, "stderr", chunk));
  child.on("error", (error) => {
    job.status = "failed";
    job.error = error.message;
    job.endedAt = new Date().toISOString();
    if (activeJobId === job.id) activeJobId = "";
  });
  child.on("close", async (code, signal) => {
    job.exitCode = code;
    job.signal = signal;
    if (job.status !== "cancelled") {
      if (code === 0) {
        try {
          await waitForUserMessage(
            fullPath,
            text,
            job.startedAt,
            Math.max(3000, DESKTOP_VERIFY_TIMEOUT_MS)
          );
          job.status = "completed";
          job.verified = true;
          job.verification = "session-file";
          appendJobOutput(job, "stdout", "Verified prompt in Codex session file.\n");
        } catch (error) {
          job.status = "failed";
          job.error = error.message;
        }
      } else {
        job.status = "failed";
      }
    }
    job.endedAt = new Date().toISOString();
    job.child = null;
    if (activeJobId === job.id) activeJobId = "";
  });

  child.stdin.end(buildDesktopSubmitScript({ threadId: summary.sessionId, prompt: text }));

  return job;
}

function startDesktopIpcJob({ viewerSessionId, text, sandbox, summary, fullPath }) {
  if (process.platform !== "win32") {
    throw new Error("Desktop IPC send mode is only supported on Windows");
  }
  if (summary.source === "archived") {
    throw new Error("Archived conversations can be viewed, but desktop-synced sending needs an active conversation");
  }

  const normalizedSandbox = normalizeSandbox(sandbox);
  const desktopUrl = `codex://threads/${summary.sessionId}`;
  const job = createBaseJob({
    viewerSessionId,
    prompt: text,
    sandbox: normalizedSandbox,
    mode: "desktop-ipc",
    summary,
  });
  job.desktopUrl = desktopUrl;
  const controller = new AbortController();
  job.cancel = () => controller.abort();
  jobs.set(job.id, job);
  activeJobId = job.id;

  (async () => {
    try {
      await openCodexDesktopThread(summary.sessionId);
      appendJobOutput(job, "stdout", `Opened ${desktopUrl}\n`);
      appendJobOutput(job, "stdout", `Submitting prompt through Codex desktop IPC (${CODEX_IPC_PIPE}).\n`);
      await delay(Math.max(100, DESKTOP_IPC_OPEN_DELAY_MS), controller.signal);
      await submitCodexDesktopIpcTurnWithRetry({ summary, text });
      appendJobOutput(job, "stdout", "Submitted prompt through Codex desktop IPC.\n");
      await waitForUserMessage(
        fullPath,
        text,
        job.startedAt,
        Math.max(3000, DESKTOP_VERIFY_TIMEOUT_MS),
        controller.signal
      );
      job.status = "completed";
      job.verified = true;
      job.verification = "desktop-ipc/session-file";
      appendJobOutput(job, "stdout", "Verified prompt in Codex session file.\n");
    } catch (error) {
      if (job.status !== "cancelled") {
        job.status = "failed";
        job.error = error.message;
      }
    } finally {
      job.endedAt = new Date().toISOString();
      job.child = null;
      job.cancel = null;
      if (activeJobId === job.id) activeJobId = "";
    }
  })();

  return job;
}

function startCodexJob({ viewerSessionId, prompt, sandbox, mode }) {
  if (activeJobId) {
    const active = jobs.get(activeJobId);
    if (active && active.status === "running") {
      throw new Error("A Codex job is already running");
    }
    activeJobId = "";
  }

  const text = String(prompt || "").trim();
  if (!text) throw new Error("Prompt is empty");
  if (text.length > MAX_PROMPT_CHARS) {
    throw new Error(`Prompt is too long; max ${MAX_PROMPT_CHARS} characters`);
  }
  if (!viewerSessionId) throw new Error("No conversation selected");

  const { fullPath, summary } = runnableSessionForId(viewerSessionId);
  const sendMode = normalizeSendMode(mode);
  if (sendMode === "desktop-ipc") {
    return startDesktopIpcJob({ viewerSessionId, text, sandbox, summary, fullPath });
  }
  if (sendMode === "desktop-ui") {
    return startDesktopUiJob({ viewerSessionId, text, sandbox, summary, fullPath });
  }
  return startExecJob({ viewerSessionId, text, sandbox, summary });
}

function hasValidToken(requestUrl, req) {
  if (TOKEN_DISABLED) return true;
  const queryToken = requestUrl.searchParams.get("token");
  const headerToken = req.headers["x-viewer-token"];
  return queryToken === TOKEN || headerToken === TOKEN;
}

function urlFor(host, port, pathname = "/") {
  const url = new URL(`http://${host}:${port}${pathname}`);
  if (!TOKEN_DISABLED) url.searchParams.set("token", TOKEN);
  return url.toString();
}

function shareInfo(port = boundPort) {
  const lanUrls = lanAddresses(port);
  const localUrl = urlFor("localhost", port, "/");
  const localConnectUrl = urlFor("localhost", port, "/connect.html");
  return {
    appName: "Codex LAN Viewer",
    tokenRequired: !TOKEN_DISABLED,
    token: TOKEN_DISABLED ? "" : TOKEN,
    configPath: CONFIG_PATH,
    localUrl,
    localConnectUrl,
    lanUrls,
    primaryLanUrl: lanUrls[0] || localUrl,
    connectUrls: lanUrls.map((url) => {
      const parsed = new URL(url);
      parsed.pathname = "/connect.html";
      return parsed.toString();
    }),
  };
}

function countSessionFiles(root) {
  if (!fs.existsSync(root)) return 0;
  let count = 0;
  for (const entry of fs.readdirSync(root, { withFileTypes: true })) {
    const fullPath = path.join(root, entry.name);
    if (entry.isDirectory()) count += countSessionFiles(fullPath);
    else if (entry.isFile() && entry.name.endsWith(".jsonl")) count += 1;
  }
  return count;
}

async function probeCodexIpc() {
  if (process.platform !== "win32") {
    return { ok: false, error: "Codex Desktop IPC is currently implemented for Windows only" };
  }

  const client = new CodexIpcClient({ clientType: "codex-lan-viewer-diagnostics" });
  try {
    await client.connect();
    return { ok: true, pipe: CODEX_IPC_PIPE, clientId: client.clientId };
  } catch (error) {
    return { ok: false, pipe: CODEX_IPC_PIPE, error: error.message };
  } finally {
    client.dispose();
  }
}

async function diagnostics() {
  const ipc = await probeCodexIpc();
  return {
    ok: true,
    platform: process.platform,
    nodeVersion: process.version,
    pid: process.pid,
    sendMode: normalizeSendMode(),
    host: HOST,
    port: boundPort,
    configPath: CONFIG_PATH,
    tokenRequired: !TOKEN_DISABLED,
    codexHome: { path: CODEX_HOME, exists: fs.existsSync(CODEX_HOME) },
    sessionsRoot: {
      path: SESSIONS_ROOT,
      exists: fs.existsSync(SESSIONS_ROOT),
      count: countSessionFiles(SESSIONS_ROOT),
    },
    archivedSessionsRoot: {
      path: ARCHIVED_SESSIONS_ROOT,
      exists: fs.existsSync(ARCHIVED_SESSIONS_ROOT),
      count: countSessionFiles(ARCHIVED_SESSIONS_ROOT),
    },
    desktopIpc: ipc,
    share: shareInfo(),
  };
}

async function handleApi(req, res, requestUrl) {
  if (requestUrl.pathname === "/api/health") {
    return sendJson(res, 200, {
      ok: true,
      tokenRequired: !TOKEN_DISABLED,
      sessionsRoot: SESSIONS_ROOT,
      archivedSessionsRoot: ARCHIVED_SESSIONS_ROOT,
      canRunCodex: true,
      sendMode: normalizeSendMode(),
      activeJobId,
    });
  }

  if (!hasValidToken(requestUrl, req)) {
    return sendJson(res, 401, { error: "Missing or invalid token" });
  }

  if (requestUrl.pathname === "/api/share") {
    return sendJson(res, 200, shareInfo());
  }

  if (requestUrl.pathname === "/api/diagnostics") {
    return sendJson(res, 200, await diagnostics());
  }

  if (requestUrl.pathname === "/api/qr") {
    const target = requestUrl.searchParams.get("target") || "app";
    const info = shareInfo();
    const text =
      target === "connect"
        ? info.connectUrls[0] || info.localConnectUrl
        : info.primaryLanUrl || info.localUrl;
    try {
      res.writeHead(200, {
        "content-type": "image/svg+xml; charset=utf-8",
        "cache-control": "no-store",
      });
      res.end(qrSvg(text));
    } catch (error) {
      return sendJson(res, 400, { error: error.message });
    }
    return;
  }

  if (requestUrl.pathname === "/api/config") {
    return sendJson(res, 200, {
      tokenRequired: !TOKEN_DISABLED,
      codexHome: CODEX_HOME,
      sessionsRoot: SESSIONS_ROOT,
      archivedSessionsRoot: ARCHIVED_SESSIONS_ROOT,
      sessionLimit: SESSION_LIMIT,
      codexBin: CODEX_BIN,
      sendMode: normalizeSendMode(),
      codexIpcPipe: CODEX_IPC_PIPE,
      desktopFocusDelayMs: DESKTOP_FOCUS_DELAY_MS,
      desktopIpcOpenDelayMs: DESKTOP_IPC_OPEN_DELAY_MS,
      desktopIpcOwnerTimeoutMs: DESKTOP_IPC_OWNER_TIMEOUT_MS,
      desktopIpcRequestTimeoutMs: DESKTOP_IPC_REQUEST_TIMEOUT_MS,
      desktopSendKey: DESKTOP_SEND_KEY,
      desktopVerifyTimeoutMs: DESKTOP_VERIFY_TIMEOUT_MS,
      defaultRunSandbox: normalizeSandbox(),
      maxPromptChars: MAX_PROMPT_CHARS,
    });
  }

  if (requestUrl.pathname === "/api/sessions") {
    const sessions = listSessions();
    return sendJson(res, 200, { sessions, total: sessions.length });
  }

  if (requestUrl.pathname === "/api/session") {
    const sessions = listSessions();
    const id = requestUrl.searchParams.get("id") || sessions[0]?.id;
    if (!id) return sendJson(res, 404, { error: "No sessions found" });

    try {
      const { fullPath, relativePath, source } = fileForSessionId(id);
      const includeTools = requestUrl.searchParams.get("tools") === "1";
      return sendJson(res, 200, parseSession(fullPath, relativePath, source, includeTools));
    } catch (error) {
      return sendJson(res, 400, { error: error.message });
    }
  }

  if (requestUrl.pathname === "/api/jobs") {
    return sendJson(res, 200, { jobs: recentJobs(), activeJobId });
  }

  if (requestUrl.pathname === "/api/job") {
    const id = requestUrl.searchParams.get("id");
    if (!id) return sendJson(res, 400, { error: "Missing job id" });
    const job = jobs.get(id);
    if (!job) return sendJson(res, 404, { error: "Job not found" });
    return sendJson(res, 200, { job: publicJob(job) });
  }

  if (requestUrl.pathname === "/api/run") {
    if (req.method !== "POST") {
      return sendJson(res, 405, { error: "Use POST for /api/run" });
    }

    try {
      const body = await readRequestJson(req);
      const job = startCodexJob({
        viewerSessionId: body.sessionId,
        prompt: body.prompt,
        sandbox: body.sandbox,
        mode: body.mode,
      });
      return sendJson(res, 202, { job: publicJob(job) });
    } catch (error) {
      return sendJson(res, 400, { error: error.message });
    }
  }

  if (requestUrl.pathname === "/api/cancel-job") {
    if (req.method !== "POST") {
      return sendJson(res, 405, { error: "Use POST for /api/cancel-job" });
    }

    try {
      const body = await readRequestJson(req);
      const job = jobs.get(body.id || activeJobId);
      if (!job) return sendJson(res, 404, { error: "Job not found" });
      if (job.status !== "running") {
        return sendJson(res, 409, { error: "Job is not running" });
      }
      job.status = "cancelled";
      job.endedAt = new Date().toISOString();
      if (typeof job.cancel === "function") job.cancel();
      if (job.child) job.child.kill();
      if (activeJobId === job.id) activeJobId = "";
      return sendJson(res, 200, { job: publicJob(job) });
    } catch (error) {
      return sendJson(res, 400, { error: error.message });
    }
  }

  return sendJson(res, 404, { error: "Unknown API route" });
}

function contentTypeFor(filePath) {
  const ext = path.extname(filePath).toLowerCase();
  return (
    {
      ".html": "text/html; charset=utf-8",
      ".js": "text/javascript; charset=utf-8",
      ".css": "text/css; charset=utf-8",
      ".json": "application/json; charset=utf-8",
      ".svg": "image/svg+xml",
      ".png": "image/png",
      ".ico": "image/x-icon",
    }[ext] || "application/octet-stream"
  );
}

function serveStatic(res, requestPath) {
  const pathname = requestPath === "/" ? "/index.html" : requestPath;
  const decoded = decodeURIComponent(pathname);
  const fullPath = path.resolve(PUBLIC_ROOT, `.${decoded}`);
  const publicRoot = path.resolve(PUBLIC_ROOT);

  if (!isInside(publicRoot, fullPath)) {
    return sendText(res, 403, "Forbidden");
  }

  fs.readFile(fullPath, (error, data) => {
    if (error) return sendText(res, 404, "Not found");
    res.writeHead(200, {
      "content-type": contentTypeFor(fullPath),
      "cache-control": "no-store",
    });
    res.end(data);
  });
}

function handleRequest(req, res) {
  const requestUrl = new URL(req.url, `http://${req.headers.host || "localhost"}`);

  if (requestUrl.pathname.startsWith("/api/")) {
    handleApi(req, res, requestUrl).catch((error) => {
      sendJson(res, 500, { error: error.message });
    });
    return;
  }

  return serveStatic(res, requestUrl.pathname);
}

function lanAddresses(port) {
  const urls = [];

  for (const entries of Object.values(os.networkInterfaces())) {
    for (const entry of entries || []) {
      if (entry.family === "IPv4" && !entry.internal) {
        urls.push(urlFor(entry.address, port, "/"));
      }
    }
  }

  return urls;
}

function openBrowser(url) {
  if (!OPEN_ON_START) return;
  const command =
    process.platform === "win32"
      ? ["cmd.exe", ["/c", "start", "", url]]
      : process.platform === "darwin"
        ? ["open", [url]]
        : ["xdg-open", [url]];
  try {
    spawn(command[0], command[1], {
      cwd: process.cwd(),
      detached: true,
      stdio: "ignore",
      windowsHide: true,
    }).unref();
  } catch {}
}

function start(port) {
  const server = http.createServer(handleRequest);

  server.on("error", (error) => {
    if (error.code === "EADDRINUSE") {
      return start(port + 1);
    }
    console.error(error);
    process.exitCode = 1;
  });

  server.listen(port, HOST, () => {
    boundPort = port;
    const info = shareInfo(port);
    const openUrl = OPEN_PAGE === "app" ? info.localUrl : info.localConnectUrl;
    console.log("Codex LAN Viewer is running");
    console.log(`Local: ${info.localUrl}`);
    console.log(`Connect: ${info.localConnectUrl}`);
    for (const url of info.lanUrls) console.log(`LAN:   ${url}`);
    console.log(`Sessions: ${SESSIONS_ROOT}`);
    console.log(`Archived: ${ARCHIVED_SESSIONS_ROOT}`);
    console.log(`Config: ${CONFIG_PATH}`);
    if (!TOKEN_DISABLED) console.log("Token is embedded in the URLs above.");
    openBrowser(openUrl);
  });
}

start(START_PORT);
