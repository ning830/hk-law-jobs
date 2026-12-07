#!/usr/bin/env node
/**
 * HK Legal Radar — Zero-Dependency AES-256-GCM Static Site Encryptor
 *
 * Reads docs/ (index.html, styles.css, app.js, data/firms.json, data/jobs.json)
 * and builds dist/ containing:
 *   - dist/index.html        (minimalist editorial password lock screen)
 *   - dist/vault.enc.json    (AES-256-GCM + PBKDF2-SHA256 encrypted app & data)
 *   - dist/robots.txt        (blocks search engine crawling)
 *   - dist/.nojekyll
 *
 * Password is supplied exclusively via process.env.SITE_PASSWORD (GitHub Secret).
 * If SITE_PASSWORD is not set, refuses to expose plaintext and outputs a setup notice.
 */

import crypto from "node:crypto";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const ROOT_DIR = path.resolve(__dirname, "..");
const DOCS_DIR = path.join(ROOT_DIR, "docs");
const DIST_DIR = path.join(ROOT_DIR, "dist");

const PBKDF2_ITERATIONS = 210_000;

function extractBodyHtml(fullHtml) {
  const match = fullHtml.match(/<body[^>]*>([\s\S]*?)<\/body>/i);
  if (!match) {
    throw new Error("Could not locate <body>...</body> in docs/index.html");
  }
  // Remove static ./app.js script tag because the decrypted JS is mounted explicitly
  return match[1].replace(/<script\s+src=["']\.\/app\.js["']><\/script>/i, "").trim();
}

export function encryptPayload(payloadObj, password) {
  const salt = crypto.randomBytes(16);
  const iv = crypto.randomBytes(12);
  const key = crypto.pbkdf2Sync(password, salt, PBKDF2_ITERATIONS, 32, "sha256");

  const cipher = crypto.createCipheriv("aes-256-gcm", key, iv);
  const plaintext = Buffer.from(JSON.stringify(payloadObj), "utf8");
  const encrypted = Buffer.concat([cipher.update(plaintext), cipher.final()]);
  const authTag = cipher.getAuthTag();
  // Web Crypto API expects ciphertext || authTag (16 bytes)
  const combined = Buffer.concat([encrypted, authTag]);

  return {
    v: 1,
    alg: "AES-256-GCM",
    kdf: "PBKDF2-SHA256",
    iter: PBKDF2_ITERATIONS,
    salt: salt.toString("base64"),
    iv: iv.toString("base64"),
    ct: combined.toString("base64"),
  };
}

function buildLockScreenHtml(isConfigured) {
  const setupNotice = `
    <div class="notice-box">
      <strong>尚未配置访问密码（已拦截明文部署）</strong>
      <p>为防止网站内容公开，当前页面已自动锁定。请按以下步骤设置你的专属密码：</p>
      <ol>
        <li>打开仓库 <strong>Settings → Secrets and variables → Actions</strong></li>
        <li>点击 <strong>New repository secret</strong>，名称填 <code>SITE_PASSWORD</code>，填入你想设置的密码并保存</li>
        <li>回到 <strong>Actions → Daily HK Law Jobs Radar &amp; Pages Deploy → Run workflow</strong> 重新运行一次即可生效</li>
      </ol>
    </div>
  `;

  const loginForm = `
    <form id="unlock-form" autocomplete="off">
      <div class="field">
        <label for="site-password">访问密码</label>
        <div class="input-wrap">
          <input
            id="site-password"
            type="password"
            placeholder="请输入访问密码"
            autocomplete="current-password"
            required
            autofocus
          />
          <button type="button" id="toggle-pw-btn" class="toggle-pw" aria-label="显示或隐藏密码">显示</button>
        </div>
      </div>

      <label class="remember-row">
        <input id="remember-device" type="checkbox" />
        <span>本设备记住解锁状态（可随时点右上角「锁定退出」）</span>
      </label>

      <div id="unlock-error" class="error-msg" role="alert" aria-live="polite"></div>

      <button id="unlock-submit" type="submit" class="submit-btn">解锁进入雷达</button>
    </form>
  `;

  const unlockScript = isConfigured
    ? `<script>
(() => {
  "use strict";
  const SESSION_KEY = "hk_radar_vault_key_session_v1";
  const PERSIST_KEY = "hk_radar_vault_key_persist_v1";
  let vaultPromise = null;

  function b64ToBytes(b64) {
    const bin = atob(b64);
    const out = new Uint8Array(bin.length);
    for (let i = 0; i < bin.length; i++) out[i] = bin.charCodeAt(i);
    return out;
  }

  function bytesToB64(bytes) {
    let bin = "";
    for (let i = 0; i < bytes.length; i++) bin += String.fromCharCode(bytes[i]);
    return btoa(bin);
  }

  async function loadVault() {
    if (!vaultPromise) {
      vaultPromise = fetch("./vault.enc.json?t=" + Math.floor(Date.now() / 60000)).then((r) => {
        if (!r.ok) throw new Error("Failed to fetch encrypted vault");
        return r.json();
      });
    }
    return vaultPromise;
  }

  async function deriveRawKey(password, saltBytes, iterations) {
    const enc = new TextEncoder();
    const baseKey = await crypto.subtle.importKey(
      "raw",
      enc.encode(password),
      { name: "PBKDF2" },
      false,
      ["deriveBits"]
    );
    const bits = await crypto.subtle.deriveBits(
      { name: "PBKDF2", salt: saltBytes, iterations, hash: "SHA-256" },
      baseKey,
      256
    );
    return new Uint8Array(bits);
  }

  async function decryptWithRawKey(vault, rawKeyBytes) {
    const cryptoKey = await crypto.subtle.importKey(
      "raw",
      rawKeyBytes,
      { name: "AES-GCM" },
      false,
      ["decrypt"]
    );
    const decrypted = await crypto.subtle.decrypt(
      { name: "AES-GCM", iv: b64ToBytes(vault.iv) },
      cryptoKey,
      b64ToBytes(vault.ct)
    );
    const jsonText = new TextDecoder().decode(decrypted);
    return JSON.parse(jsonText);
  }

  function mountApp(payload) {
    window.__HK_LEGAL_RADAR_PRELOADED__ = {
      firms: payload.firms,
      jobsData: payload.jobsData,
    };
    window.__HK_LEGAL_RADAR_LOCK__ = () => {
      try {
        sessionStorage.removeItem(SESSION_KEY);
        localStorage.removeItem(PERSIST_KEY);
      } catch {}
      location.reload();
    };

    document.title = payload.title || "HK Legal Radar";

    // Remove lock screen stylesheet & inject app fonts + styles
    document.querySelectorAll("style[data-lock-style]").forEach((s) => s.remove());

    const fontLink = document.createElement("link");
    fontLink.rel = "stylesheet";
    fontLink.href =
      "https://fonts.googleapis.com/css2?family=JetBrains+Mono:wght@500;600;700&family=Newsreader:opsz,wght@6..72,500;6..72,600&family=Noto+Sans+SC:wght@400;500;600;700&family=Plus+Jakarta+Sans:wght@400;500;600;700&display=swap";
    document.head.appendChild(fontLink);

    const styleEl = document.createElement("style");
    styleEl.textContent = payload.css;
    document.head.appendChild(styleEl);

    document.body.className = "";
    document.body.innerHTML = payload.bodyHtml;

    const scriptEl = document.createElement("script");
    scriptEl.textContent = payload.js;
    document.body.appendChild(scriptEl);
  }

  async function tryAutoUnlock() {
    let saved = null;
    try {
      saved = JSON.parse(sessionStorage.getItem(SESSION_KEY) || localStorage.getItem(PERSIST_KEY) || "null");
    } catch {
      saved = null;
    }
    if (!saved || !saved.key || !saved.salt) return;

    try {
      const vault = await loadVault();
      if (vault.salt !== saved.salt) {
        // Password or build salt rotated -> require fresh sign-in
        sessionStorage.removeItem(SESSION_KEY);
        localStorage.removeItem(PERSIST_KEY);
        return;
      }
      const payload = await decryptWithRawKey(vault, b64ToBytes(saved.key));
      mountApp(payload);
    } catch {
      sessionStorage.removeItem(SESSION_KEY);
      localStorage.removeItem(PERSIST_KEY);
    }
  }

  const form = document.getElementById("unlock-form");
  const pwInput = document.getElementById("site-password");
  const toggleBtn = document.getElementById("toggle-pw-btn");
  const rememberEl = document.getElementById("remember-device");
  const errEl = document.getElementById("unlock-error");
  const submitBtn = document.getElementById("unlock-submit");

  toggleBtn.addEventListener("click", () => {
    const showing = pwInput.type === "text";
    pwInput.type = showing ? "password" : "text";
    toggleBtn.textContent = showing ? "显示" : "隐藏";
  });

  form.addEventListener("submit", async (e) => {
    e.preventDefault();
    const password = pwInput.value;
    if (!password) return;

    errEl.textContent = "";
    submitBtn.disabled = true;
    submitBtn.textContent = "正在验证并解密...";

    try {
      const vault = await loadVault();
      const rawKey = await deriveRawKey(password, b64ToBytes(vault.salt), vault.iter);
      const payload = await decryptWithRawKey(vault, rawKey);

      const record = JSON.stringify({ salt: vault.salt, key: bytesToB64(rawKey) });
      try {
        sessionStorage.setItem(SESSION_KEY, record);
        if (rememberEl.checked) localStorage.setItem(PERSIST_KEY, record);
        else localStorage.removeItem(PERSIST_KEY);
      } catch {}

      mountApp(payload);
    } catch {
      errEl.textContent = "密码不正确，请重新输入。";
      submitBtn.disabled = false;
      submitBtn.textContent = "解锁进入雷达";
      pwInput.select();
      pwInput.focus();
    }
  });

  tryAutoUnlock();
})();
</script>`
    : "";

  return `<!DOCTYPE html>
<html lang="zh-HK">
<head>
  <meta charset="UTF-8" />
  <meta name="viewport" content="width=device-width, initial-scale=1.0" />
  <meta name="robots" content="noindex, nofollow, noarchive" />
  <title>私密访问 · HK Legal Radar</title>
  <style data-lock-style>
    :root {
      --bg: hsl(40, 27%, 95%);
      --card: #ffffff;
      --border: hsl(38, 16%, 84%);
      --ink: hsl(212, 52%, 14%);
      --muted: hsl(215, 16%, 45%);
      --navy: hsl(212, 52%, 18%);
      --navy-hover: hsl(212, 56%, 24%);
      --brass: hsl(38, 56%, 38%);
      --danger: hsl(350, 62%, 38%);
    }
    * { box-sizing: border-box; }
    body.lock-body {
      margin: 0;
      min-height: 100vh;
      display: flex;
      align-items: center;
      justify-content: center;
      padding: 24px;
      background: var(--bg);
      color: var(--ink);
      font-family: -apple-system, BlinkMacSystemFont, "PingFang SC", "Noto Sans SC", "Helvetica Neue", sans-serif;
      -webkit-font-smoothing: antialiased;
    }
    .lock-card {
      width: 100%;
      max-width: 420px;
      background: var(--card);
      border: 1px solid var(--border);
      border-radius: 14px;
      padding: 32px 28px 28px;
      box-shadow: 0 10px 30px rgba(16, 32, 51, 0.07);
    }
    .lock-kicker {
      font-size: 0.74rem;
      font-weight: 700;
      letter-spacing: 0.1em;
      text-transform: uppercase;
      color: var(--brass);
      margin-bottom: 6px;
    }
    .lock-title {
      margin: 0 0 6px;
      font-family: Georgia, "Noto Serif SC", serif;
      font-size: 1.55rem;
      font-weight: 600;
      letter-spacing: -0.02em;
    }
    .lock-desc {
      margin: 0 0 22px;
      font-size: 0.86rem;
      color: var(--muted);
      line-height: 1.55;
    }
    .field label {
      display: block;
      font-size: 0.8rem;
      font-weight: 600;
      margin-bottom: 6px;
      color: var(--ink);
    }
    .input-wrap {
      position: relative;
      display: flex;
      align-items: center;
    }
    .input-wrap input {
      width: 100%;
      padding: 11px 54px 11px 13px;
      border: 1px solid var(--border);
      border-radius: 8px;
      font-size: 0.94rem;
      color: var(--ink);
      background: #fff;
    }
    .input-wrap input:focus {
      outline: none;
      border-color: var(--navy);
      box-shadow: 0 0 0 3px rgba(16, 32, 51, 0.08);
    }
    .toggle-pw {
      position: absolute;
      right: 8px;
      border: none;
      background: transparent;
      color: var(--muted);
      font-size: 0.78rem;
      font-weight: 600;
      padding: 4px 6px;
      cursor: pointer;
    }
    .remember-row {
      display: flex;
      align-items: center;
      gap: 8px;
      margin: 14px 0 12px;
      font-size: 0.81rem;
      color: var(--muted);
      cursor: pointer;
      user-select: none;
    }
    .remember-row input {
      accent-color: var(--navy);
      width: 15px;
      height: 15px;
    }
    .error-msg {
      min-height: 20px;
      font-size: 0.82rem;
      font-weight: 600;
      color: var(--danger);
      margin-bottom: 10px;
    }
    .submit-btn {
      width: 100%;
      padding: 11px 16px;
      border: none;
      border-radius: 8px;
      background: var(--navy);
      color: #ffffff;
      font-size: 0.92rem;
      font-weight: 600;
      cursor: pointer;
      transition: background-color 150ms ease;
    }
    .submit-btn:hover { background: var(--navy-hover); }
    .submit-btn:disabled { opacity: 0.65; cursor: wait; }
    .lock-foot {
      margin-top: 18px;
      padding-top: 14px;
      border-top: 1px solid var(--border);
      font-size: 0.75rem;
      color: var(--muted);
      line-height: 1.5;
    }
    .notice-box {
      background: hsl(40, 48%, 95%);
      border-left: 3px solid var(--brass);
      border-radius: 0 8px 8px 0;
      padding: 14px 16px;
      font-size: 0.84rem;
      line-height: 1.6;
    }
    .notice-box ol {
      margin: 8px 0 0;
      padding-left: 18px;
    }
    .notice-box code {
      background: rgba(16, 32, 51, 0.08);
      padding: 1px 5px;
      border-radius: 4px;
      font-size: 0.8rem;
    }
  </style>
</head>
<body class="lock-body">
  <main class="lock-card">
    <div class="lock-kicker">Private Access · AES-256-GCM</div>
    <h1 class="lock-title">HK Legal Radar</h1>
    <p class="lock-desc">本站点已启用端到端静态加密，仅限授权密码解锁查看。</p>
    ${isConfigured ? loginForm : setupNotice}
    <div class="lock-foot">
      加密内容在浏览器本地通过 Web Crypto API 解密，个人投递看板与笔记仅保存于本机浏览器。
    </div>
  </main>
  ${unlockScript}
</body>
</html>
`;
}

export function buildEncryptedSite(password) {
  fs.rmSync(DIST_DIR, { recursive: true, force: true });
  fs.mkdirSync(DIST_DIR, { recursive: true });

  fs.writeFileSync(path.join(DIST_DIR, ".nojekyll"), "", "utf8");
  fs.writeFileSync(path.join(DIST_DIR, "robots.txt"), "User-agent: *\nDisallow: /\n", "utf8");

  if (!password || !password.trim()) {
    fs.writeFileSync(path.join(DIST_DIR, "index.html"), buildLockScreenHtml(false), "utf8");
    console.log("[encrypt_site] SITE_PASSWORD is not set; deployed setup-required lock screen (no plaintext leaked).");
    return { encrypted: false };
  }

  const indexHtml = fs.readFileSync(path.join(DOCS_DIR, "index.html"), "utf8");
  const stylesCss = fs.readFileSync(path.join(DOCS_DIR, "styles.css"), "utf8");
  const appJs = fs.readFileSync(path.join(DOCS_DIR, "app.js"), "utf8");
  const firms = JSON.parse(fs.readFileSync(path.join(DOCS_DIR, "data", "firms.json"), "utf8"));
  const jobsData = JSON.parse(fs.readFileSync(path.join(DOCS_DIR, "data", "jobs.json"), "utf8"));

  const titleMatch = indexHtml.match(/<title>([\s\S]*?)<\/title>/i);
  const payload = {
    title: titleMatch ? titleMatch[1].trim() : "HK Legal Radar",
    bodyHtml: extractBodyHtml(indexHtml),
    css: stylesCss,
    js: appJs,
    firms,
    jobsData,
  };

  const vault = encryptPayload(payload, password.trim());
  fs.writeFileSync(path.join(DIST_DIR, "vault.enc.json"), JSON.stringify(vault), "utf8");
  fs.writeFileSync(path.join(DIST_DIR, "index.html"), buildLockScreenHtml(true), "utf8");

  console.log(
    `[encrypt_site] Encrypted full site into dist/vault.enc.json (${Math.round(
      Buffer.byteLength(JSON.stringify(vault)) / 1024
    )} KB, AES-256-GCM + PBKDF2-SHA256 x ${PBKDF2_ITERATIONS}).`
  );
  return { encrypted: true, vault };
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  buildEncryptedSite(process.env.SITE_PASSWORD || "");
}
