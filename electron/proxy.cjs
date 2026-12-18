"use strict";

/**
 * 为 Electron 启动的后端 Node 进程解析出站代理环境。
 *
 * 为什么需要：从 Finder 启动的 macOS app 不继承终端里的 http_proxy/https_proxy，
 * 而 Node 的 fetch 只有在 NODE_USE_ENV_PROXY=1 时才会读这些变量。结果就是终端里
 * QA 能连 api.venice.ai，用户从 Finder 打开 app 却 fetch failed。这里读取 macOS
 * 系统代理并在 spawn 后端时注入环境变量，同时保留显式 NGPLUS_PROXY 覆盖。
 */

const { execFileSync } = require("node:child_process");

/** 解析 macOS scutil --proxy 输出；只处理 HTTP/HTTPS 代理（Node env proxy 支持的类型）。 */
function parseScutilProxy(text) {
  if (!text) return "";
  const val = (name) => {
    const m = String(text).match(new RegExp("^\\s*" + name + "\\s*:\\s*(.+?)\\s*$", "m"));
    return m ? m[1].replace(/^"|"$/g, "").trim() : "";
  };
  let host = "";
  let port = "";
  if (val("HTTPSEnable") === "1" && val("HTTPSProxy") && val("HTTPSPort")) {
    host = val("HTTPSProxy");
    port = val("HTTPSPort");
  } else if (val("HTTPEnable") === "1" && val("HTTPProxy") && val("HTTPPort")) {
    host = val("HTTPProxy");
    port = val("HTTPPort");
  }
  if (!host || !port) return "";
  const h = host.includes(":") && !host.startsWith("[") ? "[" + host + "]" : host;
  return "http://" + h + ":" + port;
}

function readScutilProxyText() {
  if (process.platform !== "darwin") return "";
  try {
    return execFileSync("/usr/sbin/scutil", ["--proxy"], {
      encoding: "utf8",
      timeout: 3000,
      stdio: ["ignore", "pipe", "ignore"],
    });
  } catch {
    return "";
  }
}

function normalizeProxyUrl(raw) {
  const s = String(raw || "").trim();
  if (!s) return "";
  const withScheme = /^[a-z][a-z0-9+.-]*:\/\//i.test(s) ? s : "http://" + s;
  try {
    const u = new URL(withScheme);
    if ((u.protocol === "http:" || u.protocol === "https:") && u.hostname) return withScheme;
  } catch { /* ignore */ }
  return "";
}

function proxyLabel(url) {
  try { return new URL(url).host; } catch { return ""; }
}

/**
 * 返回后端子进程要追加的环境变量。
 * 优先级：NGPLUS_PROXY（envFile/env）→ 已存在的 HTTP(S)_PROXY → macOS 系统代理。
 * 没有任何代理时返回空 env，保持直连。
 */
function resolveBackendProxyEnv({ env = process.env, envFile = {}, scutilText } = {}) {
  const explicit = String(envFile.NGPLUS_PROXY || env.NGPLUS_PROXY || "").trim();
  if (["off", "none", "direct", "0"].includes(explicit.toLowerCase())) {
    return { env: {}, source: "disabled", label: "" };
  }
  const fromFile = envFile.HTTPS_PROXY || envFile.https_proxy || envFile.HTTP_PROXY || envFile.http_proxy || "";
  const fromEnv = env.HTTPS_PROXY || env.https_proxy || env.HTTP_PROXY || env.http_proxy || "";
  let url = normalizeProxyUrl(explicit) || normalizeProxyUrl(fromFile) || normalizeProxyUrl(fromEnv);
  let source = url ? (explicit ? "NGPLUS_PROXY" : "environment") : "";

  if (!url) {
    const text = scutilText === undefined ? readScutilProxyText() : scutilText;
    const sys = parseScutilProxy(text);
    if (sys) {
      url = sys;
      source = "system";
    }
  }
  if (!url) return { env: {}, source: "", label: "" };
  return {
    env: {
      NODE_USE_ENV_PROXY: "1",
      HTTP_PROXY: url,
      HTTPS_PROXY: url,
      http_proxy: url,
      https_proxy: url,
      NO_PROXY: "localhost,127.0.0.1,::1",
      no_proxy: "localhost,127.0.0.1,::1",
    },
    source,
    label: proxyLabel(url),
  };
}

module.exports = { parseScutilProxy, readScutilProxyText, normalizeProxyUrl, resolveBackendProxyEnv };
