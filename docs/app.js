/* ==========================================================================
   HK Legal Radar — Frontend Logic (Zero External Dependencies)
   - Daily Job Radar + Multi-dimensional Filters + 5-Dimension Score Breakdown
   - Real-time PRC Bar + ACCA 13-Paper Client Scorer for Manual Job Entry
   - Personal Application Tracker (Kanban + Table + JSON/CSV Backup)
   - 16 Core Law Firms Directory + Daily Sync Telemetry
   ========================================================================== */

(() => {
  "use strict";

  const STORAGE_KEYS = {
    TRACKER: "hk_legal_radar_tracker_v1",
    MANUAL_JOBS: "hk_legal_radar_manual_jobs_v1",
  };

  const TRACKER_STAGES = [
    { id: "wishlist", label: "待投递", short: "待投递" },
    { id: "applied", label: "已投递", short: "已投递" },
    { id: "interview", label: "笔试 / 面试", short: "笔试/面试" },
    { id: "offer", label: "Offer / 录用", short: "Offer" },
    { id: "archived", label: "暂缓 / 归档", short: "已归档" },
  ];

  const state = {
    meta: null,
    remoteJobs: [],
    firms: [],
    manualJobs: loadStorage(STORAGE_KEYS.MANUAL_JOBS, []),
    tracker: loadStorage(STORAGE_KEYS.TRACKER, {}),
    activeTab: "radar",
    trackerView: "kanban",
    expandedJobIds: new Set(),
    filters: {
      search: "",
      category: "all",
      track: "all",
      tier: "all",
      source: "all",
      sort: "score_desc",
      hidePcll: false,
      firmId: null,
    },
    firmFilters: {
      search: "",
      category: "all",
    },
  };

  /* ------------------------------------------------------------------------
     Utilities
     ------------------------------------------------------------------------ */

  function loadStorage(key, fallback) {
    try {
      const raw = localStorage.getItem(key);
      return raw ? JSON.parse(raw) : fallback;
    } catch {
      return fallback;
    }
  }

  function saveStorage(key, value) {
    try {
      localStorage.setItem(key, JSON.stringify(value));
    } catch {
      showToast("本地存储空间不足，建议导出 JSON 备份");
    }
  }

  function escapeHtml(str) {
    return String(str ?? "")
      .replace(/&/g, "&amp;")
      .replace(/</g, "&lt;")
      .replace(/>/g, "&gt;")
      .replace(/"/g, "&quot;")
      .replace(/'/g, "&#39;");
  }

  function safeUrl(url) {
    if (!url) return "";
    const trimmed = String(url).trim();
    if (/^(https?:\/\/|mailto:)/i.test(trimmed)) return trimmed;
    return "";
  }

  function todayIso() {
    const now = new Date();
    const y = now.getFullYear();
    const m = String(now.getMonth() + 1).padStart(2, "0");
    const d = String(now.getDate()).padStart(2, "0");
    return `${y}-${m}-${d}`;
  }

  let toastTimer = null;
  function showToast(message) {
    const el = document.getElementById("toast");
    if (!el) return;
    el.textContent = message;
    el.classList.add("show");
    clearTimeout(toastTimer);
    toastTimer = setTimeout(() => el.classList.remove("show"), 2600);
  }

  /* ------------------------------------------------------------------------
     Client-Side PRC Bar + ACCA 13-Paper Match Scoring Engine
     (Mirrors scripts/fetch_jobs.py for Manual Job Entry & Real-time Preview)
     ------------------------------------------------------------------------ */

  function matchFirmByName(firmName) {
    const lower = String(firmName || "").toLowerCase().trim();
    if (!lower) return null;
    for (const f of state.firms) {
      if (f.name_en.toLowerCase().includes(lower) || lower.includes(f.name_en.toLowerCase())) {
        return f;
      }
      if (f.name_cn && firmName.includes(f.name_cn)) return f;
      for (const alias of f.aliases || []) {
        if (lower.includes(alias.toLowerCase())) return f;
      }
    }
    return null;
  }

  function scoreJobClient(job) {
    const title = job.title || "";
    const desc = job.description || "";
    const firm = job.firm || "";
    const expText = job.experience_text || "";
    const practice = job.practice_area || "";
    const text = `${title} ${practice} ${expText} ${desc}`.toLowerCase();

    const matchedFirm = matchFirmByName(firm);
    const firmCategory = job.firm_category || (matchedFirm ? matchedFirm.category : "other");
    const roleTrack = job.role_track || detectTrackClient(title, desc);

    const reasons = [];
    const risks = [];

    // 1. Role Entry Fit (max 30)
    let roleFit = 16;
    const tLower = title.toLowerCase();
    if (/(paralegal|legal assistant|legal analyst|law clerk|律师助理|法律助理)/.test(tLower)) {
      roleFit = firmCategory === "red_circle" ? 29 : 27;
      reasons.push("Paralegal/助理切入点，适合无所经验转轨");
    } else if (/(china legal|prc|中国法|foreign lawyer|legal consultant|legal manager)/.test(tLower)) {
      roleFit = 30;
      reasons.push("中国法顾问路径，直接变现 PRC Bar 资格");
    } else if (/(junior associate|nq|newly qualified|trainee|初级律师)/.test(tLower)) {
      roleFit = 23;
      reasons.push("Junior Associate 初级律师通道");
    } else if (tLower.includes("associate")) {
      roleFit = 19;
    }

    // 2. PRC Bar & China Practice (max 25)
    let prcFit = 6;
    const hasPrc = /(prc\s*bar|prc\s*qualif|chinese\s*law|prc\s*law|中国法|法律职业资格|中国执业)/.test(text);
    const hasMandarin = /(mandarin|putonghua|simplified\s*chinese|bilingual|greater\s*china|china\s*practice|普通话|中文|中英双语|中资)/.test(text);
    if (hasPrc) {
      prcFit += 13;
      reasons.push("PRC Bar / 中国法背景强相关");
    }
    if (hasMandarin) {
      prcFit += 6;
      if (!hasPrc) reasons.push("大中华/中英双语业务需求");
    } else if (firmCategory === "red_circle") {
      prcFit += 8;
      reasons.push("红圈所香港分所天然契合中国法背景");
    }
    prcFit = Math.min(25, prcFit);

    // 3. ACCA 13-Paper Financial Synergy (max 20)
    let accaFit = 5;
    const strongFin = /(acca|cpa|accounting|audit|financial\s*statement|ifrs|valuation|tax|ipo|capital\s*markets?|prospectus|verification|dcm|ecm|listing\s*rules|招股书|财务|审计|资本市场|上市|发债|税务)/.test(text);
    const mediumFin = /(m&a|merger|private\s*equity|\bpe\b|fund|banking|finance|restructuring|insolvency|regulatory|compliance|corporate\s*finance|securities|并购|私募|基金|融资|重组|金融监管|合规|尽调|尽职调查)/.test(text);
    if (strongFin) {
      accaFit += 15;
      reasons.push("IPO/财务核查或财税属性，ACCA 13门显著加分");
    } else if (mediumFin) {
      accaFit += 10;
      reasons.push("交易/金融合规业务线，ACCA 商业财务背景加分");
    }
    accaFit = Math.min(20, accaFit);

    // 4. In-House Transition & 0-2yr Friendliness (max 15)
    let expFit = 9;
    if (/(0[-–~至]2|0[-–~至]1|1[-–~至]2|1[-–~至]3|entry[-\s]*level|junior|fresh|in[-\s]*house|无律所经验|法务转|接受法务|初级)/.test(text)) {
      expFit = /(in[-\s]*house|无律所经验|法务转|接受法务|alt)/.test(text) ? 15 : 13;
      reasons.push("0–2年 / 法务转型友好窗口");
    } else if (/\b(3[-–+]?\s*(years?|yrs?|pqe)|3年以上)\b/.test(text)) {
      expFit = 7;
      risks.push("经验要求可能接近 3 年，建议重点强调法务实务折算");
    } else if (/\b([4-9]|1[0-5])\+?\s*(years?|yrs?|pqe)\b/.test(text)) {
      expFit = 2;
      risks.push("标注较高 PQE / 经验门槛，可作为备选冲刺");
    }

    const requiresHkBar = /(hk\s*admitted|hong\s*kong\s*qualified|hong\s*kong\s*solicitor|pcll\s*(is\s*)?(essential|required|mandatory)|common[-\s]*law\s*admission|香港执业律师资格)/.test(text);
    if (requiresHkBar) {
      expFit = Math.max(3, expFit - 5);
      risks.push("可能要求 PCLL 或普通法/香港执业资格，投递前请核对 JD 细则");
    } else if (roleTrack === "Junior Associate" && firmCategory === "international") {
      risks.push("外所 Junior Associate 通常看重普通法执业资格与英文起草深度");
    }

    // 5. Firm Tier (max 10)
    const firmFit = firmCategory === "red_circle" ? 10 : firmCategory === "international" ? 9 : 6;
    const total = Math.max(0, Math.min(100, roleFit + prcFit + accaFit + expFit + firmFit));
    const tier = total >= 86 ? "S" : total >= 72 ? "A" : total >= 56 ? "B" : "C";

    let pitchTip = "突出企业法务期间处理高并发业务、风险识别与跨部门沟通能力，并说明 ACCA 13门对理解客户财务及交易结构的直接帮助。";
    if (strongFin) {
      pitchTip = "简历首屏突出「PRC Bar + ACCA 13门全科」，重点强调你能独立读懂财务报表/审计附注并协助招股书核查（Verification）或交易财务尽调。";
    } else if (roleTrack === "中国法顾问") {
      pitchTip = "定位「中国法实务 + 商业财务双语桥梁」，用公司法务期间经手的跨境合规、合同谈判或外部律所协作案例证明即战力。";
    } else if (firmCategory === "international") {
      pitchTip = "外所投递务必提交精炼全英文 CV，突出中英双语文件校对准确率、企业法务商业视角与 ACCA 财务素养。";
    }

    return {
      ...job,
      firm_id: matchedFirm ? matchedFirm.id : job.firm_id || null,
      firm_category: firmCategory,
      role_track: roleTrack,
      match_score: total,
      match_tier: tier,
      score_breakdown: {
        role_fit: roleFit,
        prc_fit: prcFit,
        acca_fit: accaFit,
        experience_fit: expFit,
        firm_fit: firmFit,
      },
      match_reasons: reasons.slice(0, 4),
      risk_flags: risks.slice(0, 3),
      requires_pcll_or_hk_bar: requiresHkBar,
      pitch_tip: pitchTip,
    };
  }

  function detectTrackClient(title, desc = "") {
    const t = title.toLowerCase();
    if (/(china legal|prc legal|中国法|foreign lawyer|legal consultant|legal manager)/.test(t)) return "中国法顾问";
    if (/(paralegal|legal assistant|legal analyst|law clerk|律师助理|法律助理)/.test(t)) return "Paralegal";
    if (/(junior associate|nq|trainee|associate|初级律师|律师)/.test(t)) return "Junior Associate";
    return /中国法|prc legal/i.test(desc) ? "中国法顾问" : "Paralegal";
  }

  /* ------------------------------------------------------------------------
     Combined Data Accessors
     ------------------------------------------------------------------------ */

  function getAllJobs() {
    const scoredManual = state.manualJobs.map((j) => scoreJobClient({ ...j, source: "manual", is_manual: true }));
    return [...scoredManual, ...state.remoteJobs];
  }

  function getJobById(jobId) {
    return getAllJobs().find((j) => j.id === jobId) || null;
  }

  /* ------------------------------------------------------------------------
     Rendering: Summary Metrics & Navigation Badges
     ------------------------------------------------------------------------ */

  function renderGlobalCounts() {
    const allJobs = getAllJobs();
    const trackedCount = Object.keys(state.tracker).length;

    document.getElementById("nav-count-radar").textContent = String(allJobs.length);
    document.getElementById("nav-count-tracker").textContent = String(trackedCount);
    document.getElementById("nav-count-firms").textContent = String(state.firms.length);

    const liveCount = allJobs.filter((j) => j.is_live).length;
    const channelCount = allJobs.filter((j) => j.source === "official_channel").length;
    const manualCount = state.manualJobs.length;
    const sTierCount = allJobs.filter((j) => j.match_tier === "S").length;
    const redCount = allJobs.filter((j) => j.firm_category === "red_circle").length;
    const intlCount = allJobs.filter((j) => j.firm_category === "international").length;

    document.getElementById("stat-total-jobs").textContent = String(allJobs.length);
    document.getElementById("stat-live-breakdown").textContent =
      `实时抓取 ${liveCount} · 官网通道 ${channelCount} · 手动录入 ${manualCount}`;
    document.getElementById("stat-s-tier").textContent = String(sTierCount);
    document.getElementById("stat-firm-split").textContent = `${redCount} / ${intlCount}`;

    const updatedAt = state.meta?.updated_at_hkt || "尚未自动抓取";
    document.getElementById("stat-updated-at").textContent = updatedAt;
    document.getElementById("footer-sync-meta").textContent =
      `最近同步：${updatedAt} · 定时计划：${state.meta?.schedule_hkt || "每日 08:30 HKT"}`;
  }

  /* ------------------------------------------------------------------------
     Rendering: Tab 1 — Job Radar
     ------------------------------------------------------------------------ */

  function getFilteredJobs() {
    const f = state.filters;
    const q = f.search.trim().toLowerCase();

    let list = getAllJobs().filter((job) => {
      if (f.firmId) {
        const matched = job.firm_id === f.firmId || (job.firm || "").toLowerCase().includes(f.firmId);
        if (!matched) return false;
      }
      if (f.category !== "all" && job.firm_category !== f.category) return false;
      if (f.track !== "all" && job.role_track !== f.track) return false;
      if (f.tier === "S" && job.match_tier !== "S") return false;
      if (f.tier === "A_PLUS" && job.match_score < 72) return false;
      if (f.tier === "ACCA_HIGH" && (job.score_breakdown?.acca_fit || 0) < 16) return false;
      if (f.source === "live" && !job.is_live) return false;
      if (f.source === "official_channel" && job.source !== "official_channel") return false;
      if (f.source === "manual" && job.source !== "manual") return false;
      if (f.hidePcll && job.requires_pcll_or_hk_bar) return false;

      if (q) {
        const hay = [
          job.firm,
          job.title,
          job.practice_area,
          job.description,
          job.location,
          job.experience_text,
          ...(job.match_reasons || []),
        ]
          .join(" ")
          .toLowerCase();
        if (!hay.includes(q)) return false;
      }
      return true;
    });

    list.sort((a, b) => {
      if (f.sort === "date_desc") {
        const dCmp = String(b.posted_date || "").localeCompare(String(a.posted_date || ""));
        return dCmp !== 0 ? dCmp : (b.match_score || 0) - (a.match_score || 0);
      }
      if (f.sort === "red_first") {
        const rA = a.firm_category === "red_circle" ? 1 : 0;
        const rB = b.firm_category === "red_circle" ? 1 : 0;
        return rB - rA || (b.match_score || 0) - (a.match_score || 0);
      }
      if (f.sort === "intl_first") {
        const iA = a.firm_category === "international" ? 1 : 0;
        const iB = b.firm_category === "international" ? 1 : 0;
        return iB - iA || (b.match_score || 0) - (a.match_score || 0);
      }
      // score_desc: prioritize manual/live slightly on tie, primary by match_score
      const sDiff = (b.match_score || 0) - (a.match_score || 0);
      if (sDiff !== 0) return sDiff;
      const liveDiff = (b.is_live ? 1 : 0) - (a.is_live ? 1 : 0);
      if (liveDiff !== 0) return liveDiff;
      return String(b.posted_date || "").localeCompare(String(a.posted_date || ""));
    });

    return list;
  }

  function renderJobRadar() {
    const jobs = getFilteredJobs();
    const total = getAllJobs().length;
    const summaryEl = document.getElementById("radar-result-summary");
    summaryEl.textContent = `当前筛选显示 ${jobs.length} 条机会（共 ${total} 条）`;

    const firmSlot = document.getElementById("active-firm-filter-slot");
    if (state.filters.firmId) {
      const firmObj = state.firms.find((x) => x.id === state.filters.firmId);
      const label = firmObj ? `${firmObj.name_cn} (${firmObj.name_en})` : state.filters.firmId;
      firmSlot.innerHTML = `
        <span class="active-firm-pill">
          仅看律所：${escapeHtml(label)}
          <button type="button" id="clear-firm-filter-btn" aria-label="取消律所筛选">&times;</button>
        </span>
      `;
      document.getElementById("clear-firm-filter-btn").addEventListener("click", () => {
        state.filters.firmId = null;
        renderJobRadar();
      });
    } else {
      firmSlot.innerHTML = "";
    }

    const container = document.getElementById("job-list-container");
    if (!jobs.length) {
      container.innerHTML = `
        <div class="empty-state">
          <h3>没有符合当前筛选条件的岗位</h3>
          <p>可以放宽筛选条件，或点击右上角「+ 手动录入岗位」把你在公众号/猎头看到的 JD 录入并即时评分。</p>
          <button type="button" class="btn btn-secondary btn-sm" id="empty-reset-btn">重置所有筛选</button>
        </div>
      `;
      document.getElementById("empty-reset-btn")?.addEventListener("click", resetFilters);
      return;
    }

    container.innerHTML = jobs.map(renderJobCardHtml).join("");
  }

  function categoryBadgeHtml(cat) {
    if (cat === "red_circle") return `<span class="badge badge-red">红圈内所</span>`;
    if (cat === "international") return `<span class="badge badge-intl">英美外所</span>`;
    return `<span class="badge badge-other">香港律所</span>`;
  }

  function sourceBadgeHtml(job) {
    if (job.source === "manual") {
      return `<span class="badge badge-source">${escapeHtml(job.source_label || "手动录入")}</span>`;
    }
    if (job.is_live) {
      return `<span class="badge badge-live">实时 · ${escapeHtml(job.source_label || job.source)}</span>`;
    }
    return `<span class="badge badge-source">${escapeHtml(job.source_label || "律所官网直达通道")}</span>`;
  }

  function renderJobCardHtml(job) {
    const tracked = state.tracker[job.id];
    const currentStage = tracked ? tracked.status : "";
    const isExpanded = state.expandedJobIds.has(job.id);
    const link = safeUrl(job.url);
    const bd = job.score_breakdown || { role_fit: 0, prc_fit: 0, acca_fit: 0, experience_fit: 0, firm_fit: 0 };

    const reasonsHtml = (job.match_reasons || [])
      .map((r) => `<span class="reason-pill">✓ ${escapeHtml(r)}</span>`)
      .join("");

    const risksHtml = (job.risk_flags || [])
      .map((r) => `<div class="risk-note">⚠ ${escapeHtml(r)}</div>`)
      .join("");

    const stageOptions = [
      `<option value="">+ 加入投递追踪看板</option>`,
      ...TRACKER_STAGES.map(
        (s) => `<option value="${s.id}" ${currentStage === s.id ? "selected" : ""}>追踪中：${s.label}</option>`
      ),
    ].join("");

    return `
      <article class="job-card" data-job-id="${escapeHtml(job.id)}">
        <div class="job-card-main">
          <div class="score-box tier-${escapeHtml(job.match_tier || "C")}" title="PRC Bar + ACCA 13门综合匹配度">
            <span class="score-number">${Number(job.match_score || 0)}</span>
            <span class="score-tier-label">${escapeHtml(job.match_tier || "C")} 级匹配</span>
          </div>

          <div class="job-body">
            <div class="job-meta-top">
              <span class="firm-name">${escapeHtml(job.firm)}</span>
              ${categoryBadgeHtml(job.firm_category)}
              <span class="badge badge-track">${escapeHtml(job.role_track || "Paralegal")}</span>
              ${sourceBadgeHtml(job)}
              ${job.is_new ? `<span class="badge badge-new">NEW</span>` : ""}
            </div>

            <h3 class="job-title">
              ${
                link
                  ? `<a href="${escapeHtml(link)}" target="_blank" rel="noopener noreferrer">${escapeHtml(job.title)}</a>`
                  : escapeHtml(job.title)
              }
            </h3>

            <div class="job-facts">
              <span>📍 ${escapeHtml(job.location || "Hong Kong")}</span>
              <span>💼 ${escapeHtml(job.practice_area || "跨境法律业务")}</span>
              <span>⏱ ${escapeHtml(job.experience_text || "0–2 years 适配")}</span>
              <span>🗓 ${escapeHtml(job.posted_label || job.posted_date || "")}</span>
            </div>

            ${reasonsHtml ? `<div class="job-reasons">${reasonsHtml}</div>` : ""}
            ${risksHtml}
          </div>

          <div class="job-actions-col">
            <select
              class="tracker-select ${currentStage ? "tracked" : ""}"
              data-action="track-status"
              data-job-id="${escapeHtml(job.id)}"
              aria-label="设置投递追踪状态"
            >
              ${stageOptions}
            </select>

            <div class="job-secondary-actions">
              <button
                type="button"
                class="btn btn-ghost btn-sm"
                data-action="toggle-details"
                data-job-id="${escapeHtml(job.id)}"
              >
                ${isExpanded ? "收起详情" : "评分拆解与建议"}
              </button>
              ${
                link
                  ? `<a class="btn btn-secondary btn-sm" href="${escapeHtml(link)}" target="_blank" rel="noopener noreferrer">原岗直达 ↗</a>`
                  : ""
              }
              ${
                job.source === "manual"
                  ? `<button type="button" class="btn btn-ghost btn-sm" data-action="edit-manual" data-job-id="${escapeHtml(job.id)}">编辑</button>
                     <button type="button" class="btn btn-danger-ghost" data-action="delete-manual" data-job-id="${escapeHtml(job.id)}">删除</button>`
                  : ""
              }
            </div>
          </div>
        </div>

        <div class="job-details-drawer ${isExpanded ? "open" : ""}">
          <div>
            <h4 class="detail-section-title">岗位摘要 / JD 说明</h4>
            <p class="job-desc-text">${escapeHtml(job.description || "暂无详细描述，请点击原岗直达查看官网原文。")}</p>
            <div class="pitch-callout">
              <strong>PRC Bar + ACCA 13门 简历切入建议</strong>
              ${escapeHtml(job.pitch_tip || "")}
            </div>
          </div>

          <div>
            <h4 class="detail-section-title">5 维匹配度拆解（总分 ${Number(job.match_score || 0)}/100）</h4>
            <div class="breakdown-list">
              ${renderBreakdownRow("角色切入契合度", bd.role_fit, 30)}
              ${renderBreakdownRow("PRC Bar 与中国业务", bd.prc_fit, 25)}
              ${renderBreakdownRow("ACCA 13门财务协同", bd.acca_fit, 20)}
              ${renderBreakdownRow("法务转型 & 0–2年友好", bd.experience_fit, 15)}
              ${renderBreakdownRow("目标律所层级", bd.firm_fit, 10)}
            </div>
          </div>
        </div>
      </article>
    `;
  }

  function renderBreakdownRow(label, val, max) {
    const pct = Math.max(0, Math.min(100, Math.round(((val || 0) / max) * 100)));
    return `
      <div class="breakdown-item">
        <div class="breakdown-head">
          <span>${escapeHtml(label)}</span>
          <span>${Number(val || 0)} / ${max}</span>
        </div>
        <div class="bar-track"><div class="bar-fill" style="width:${pct}%"></div></div>
      </div>
    `;
  }

  /* ------------------------------------------------------------------------
     Rendering: Tab 2 — Personal Application Tracker (Kanban & Table)
     ------------------------------------------------------------------------ */

  function getTrackedRecords() {
    return Object.entries(state.tracker).map(([jobId, entry]) => {
      const liveJob = getJobById(jobId);
      const snapshot = liveJob || entry.snapshot || {
        id: jobId,
        firm: "已保存岗位",
        title: "未知岗位",
        match_score: 0,
        match_tier: "C",
        role_track: "Paralegal",
        url: "",
      };
      return {
        jobId,
        ...entry,
        job: snapshot,
      };
    });
  }

  function renderTracker() {
    const records = getTrackedRecords();
    const total = records.length;
    const wishlist = records.filter((r) => r.status === "wishlist").length;
    const active = records.filter((r) => r.status === "applied" || r.status === "interview").length;
    const offers = records.filter((r) => r.status === "offer").length;

    document.getElementById("tracker-stat-total").textContent = String(total);
    document.getElementById("tracker-stat-wishlist").textContent = String(wishlist);
    document.getElementById("tracker-stat-active").textContent = String(active);
    document.getElementById("tracker-stat-offer").textContent = String(offers);

    const container = document.getElementById("tracker-container");
    if (!records.length) {
      container.innerHTML = `
        <div class="empty-state">
          <h3>你的个人投递追踪看板还是空的</h3>
          <p>在「每日岗位雷达」中将目标岗位切换为「待投递 / 已投递」，或直接手动录入公众号/猎头岗位，即可在这里管理投递时间线、跟进提醒和面试复盘。</p>
          <button type="button" class="btn btn-primary btn-sm" id="tracker-go-radar-btn">前往每日岗位雷达挑选岗位</button>
        </div>
      `;
      document.getElementById("tracker-go-radar-btn")?.addEventListener("click", () => switchTab("radar"));
      return;
    }

    if (state.trackerView === "table") {
      container.innerHTML = renderTrackerTableHtml(records);
    } else {
      container.innerHTML = renderTrackerKanbanHtml(records);
    }
  }

  function renderTrackerKanbanHtml(records) {
    return `
      <div class="kanban-board">
        ${TRACKER_STAGES.map((stage, stageIdx) => {
          const items = records
            .filter((r) => r.status === stage.id)
            .sort((a, b) => (b.job.match_score || 0) - (a.job.match_score || 0));

          const cardsHtml = items
            .map((rec) => {
              const j = rec.job;
              const link = safeUrl(j.url);
              const prevStage = stageIdx > 0 ? TRACKER_STAGES[stageIdx - 1].id : "";
              const nextStage = stageIdx < TRACKER_STAGES.length - 1 ? TRACKER_STAGES[stageIdx + 1].id : "";

              return `
                <div class="kanban-card">
                  <div class="kanban-card-top">
                    <span class="kanban-firm">${escapeHtml(j.firm)}</span>
                    <span class="kanban-score tier-${escapeHtml(j.match_tier || "C")}">${Number(j.match_score || 0)}分</span>
                  </div>
                  <h4 class="kanban-title">
                    ${
                      link
                        ? `<a href="${escapeHtml(link)}" target="_blank" rel="noopener noreferrer">${escapeHtml(j.title)}</a>`
                        : escapeHtml(j.title)
                    }
                  </h4>
                  <div class="kanban-meta">
                    <span>方向：${escapeHtml(j.role_track || "Paralegal")}</span>
                    ${rec.appliedDate ? `<span>投递：${escapeHtml(rec.appliedDate)}</span>` : ""}
                    ${rec.followupDate ? `<span>跟进：${escapeHtml(rec.followupDate)}</span>` : ""}
                    ${rec.contact ? `<span>联系人：${escapeHtml(rec.contact)}</span>` : ""}
                  </div>
                  ${rec.note ? `<div class="kanban-note-preview">${escapeHtml(rec.note)}</div>` : ""}
                  <div class="kanban-card-footer">
                    <div class="kanban-move-btns">
                      ${
                        prevStage
                          ? `<button type="button" class="icon-btn" title="移回上一阶段" data-action="move-stage" data-job-id="${escapeHtml(rec.jobId)}" data-stage="${prevStage}">←</button>`
                          : ""
                      }
                      ${
                        nextStage
                          ? `<button type="button" class="icon-btn" title="推进到下一阶段" data-action="move-stage" data-job-id="${escapeHtml(rec.jobId)}" data-stage="${nextStage}">→</button>`
                          : ""
                      }
                    </div>
                    <button type="button" class="btn btn-ghost btn-sm" data-action="edit-note" data-job-id="${escapeHtml(rec.jobId)}">
                      笔记 / 进度
                    </button>
                  </div>
                </div>
              `;
            })
            .join("");

          return `
            <div class="kanban-col">
              <div class="kanban-col-header">
                <span class="kanban-col-title">${escapeHtml(stage.label)}</span>
                <span class="kanban-col-count">${items.length}</span>
              </div>
              ${cardsHtml || `<div style="font-size:0.78rem; color:var(--ink-muted); padding:8px 4px;">暂无岗位</div>`}
            </div>
          `;
        }).join("")}
      </div>
    `;
  }

  function renderTrackerTableHtml(records) {
    const rows = records
      .sort((a, b) => (b.job.match_score || 0) - (a.job.match_score || 0))
      .map((rec) => {
        const j = rec.job;
        const link = safeUrl(j.url);
        const options = TRACKER_STAGES.map(
          (s) => `<option value="${s.id}" ${rec.status === s.id ? "selected" : ""}>${s.label}</option>`
        ).join("");
        return `
          <tr>
            <td><strong>${escapeHtml(j.firm)}</strong></td>
            <td>
              ${
                link
                  ? `<a href="${escapeHtml(link)}" target="_blank" rel="noopener noreferrer" style="text-decoration:underline; text-underline-offset:2px;">${escapeHtml(j.title)}</a>`
                  : escapeHtml(j.title)
              }
            </td>
            <td style="font-family:var(--font-mono); font-weight:700;">${Number(j.match_score || 0)} (${escapeHtml(j.match_tier || "C")})</td>
            <td>
              <select class="filter-select" style="min-height:32px; padding:4px 8px;" data-action="track-status" data-job-id="${escapeHtml(rec.jobId)}">
                ${options}
              </select>
            </td>
            <td style="font-family:var(--font-mono); font-size:0.8rem;">${escapeHtml(rec.appliedDate || "—")}</td>
            <td style="font-family:var(--font-mono); font-size:0.8rem;">${escapeHtml(rec.followupDate || "—")}</td>
            <td style="max-width:220px; font-size:0.8rem; color:var(--ink-secondary);">${escapeHtml(rec.note || rec.contact || "—")}</td>
            <td>
              <button type="button" class="btn btn-secondary btn-sm" data-action="edit-note" data-job-id="${escapeHtml(rec.jobId)}">编辑</button>
            </td>
          </tr>
        `;
      })
      .join("");

    return `
      <div class="tracker-table-wrap">
        <table class="tracker-table">
          <thead>
            <tr>
              <th>律所</th>
              <th>岗位</th>
              <th>匹配分</th>
              <th>阶段</th>
              <th>投递日期</th>
              <th>下次跟进</th>
              <th>联系人 / 笔记</th>
              <th>操作</th>
            </tr>
          </thead>
          <tbody>${rows}</tbody>
        </table>
      </div>
    `;
  }

  /* ------------------------------------------------------------------------
     Rendering: Tab 3 — 16 Core Law Firms Directory
     ------------------------------------------------------------------------ */

  function renderFirmsDirectory() {
    const q = state.firmFilters.search.trim().toLowerCase();
    const cat = state.firmFilters.category;
    const allJobs = getAllJobs();

    const filtered = state.firms.filter((f) => {
      if (cat !== "all" && f.category !== cat) return false;
      if (q) {
        const hay = [
          f.name_cn,
          f.name_en,
          f.sub_tier,
          f.fit_summary,
          f.transition_tip,
          ...(f.hk_focus || []),
          ...(f.entry_roles || []),
        ]
          .join(" ")
          .toLowerCase();
        if (!hay.includes(q)) return false;
      }
      return true;
    });

    const container = document.getElementById("firms-grid-container");
    if (!filtered.length) {
      container.innerHTML = `<div class="empty-state"><h3>未找到匹配的律所</h3><p>试试搜索「IPO」「并购」「魔术圈」「红圈」或律所英文简称。</p></div>`;
      return;
    }

    container.innerHTML = filtered
      .map((f) => {
        const relatedCount = allJobs.filter((j) => j.firm_id === f.id).length;
        const focusTags = (f.hk_focus || [])
          .map((t) => `<span class="reason-pill">${escapeHtml(t)}</span>`)
          .join("");
        const rolesTags = (f.entry_roles || [])
          .map((r) => `<span class="badge badge-track">${escapeHtml(r)}</span>`)
          .join("");

        return `
          <article class="firm-card">
            <div class="firm-card-header">
              <div>
                <div style="display:flex; align-items:center; gap:8px; flex-wrap:wrap; margin-bottom:4px;">
                  ${categoryBadgeHtml(f.category)}
                  <span class="badge badge-source">${escapeHtml(f.sub_tier)}</span>
                  ${f.ats_type === "workday" ? `<span class="badge badge-live">Workday 自动监测</span>` : ""}
                </div>
                <h3 class="firm-name-cn">${escapeHtml(f.name_cn)}</h3>
                <div class="firm-name-en">${escapeHtml(f.name_en)}</div>
              </div>
              <div class="firm-fit-badge">
                <div class="firm-fit-num">${Number(f.prc_acca_fit || 85)}/100</div>
                <div class="firm-fit-label">双证适配指数</div>
              </div>
            </div>

            <div class="firm-tags">${rolesTags}</div>
            <div class="firm-tags">${focusTags}</div>

            <p class="firm-summary">${escapeHtml(f.fit_summary)}</p>
            <div class="firm-tip">
              <strong>法务转型切入策略：</strong>${escapeHtml(f.transition_tip)}
            </div>

            <div class="firm-links">
              <a class="btn btn-primary btn-sm" href="${escapeHtml(safeUrl(f.careers_url))}" target="_blank" rel="noopener noreferrer">
                官网招聘直达 ↗
              </a>
              <a class="btn btn-secondary btn-sm" href="${escapeHtml(safeUrl(f.linkedin_search_url))}" target="_blank" rel="noopener noreferrer">
                LinkedIn 在招 ↗
              </a>
              <a class="btn btn-secondary btn-sm" href="${escapeHtml(safeUrl(f.jobsdb_search_url))}" target="_blank" rel="noopener noreferrer">
                JobsDB 直搜 ↗
              </a>
              <button
                type="button"
                class="btn btn-ghost btn-sm"
                data-action="filter-by-firm"
                data-firm-id="${escapeHtml(f.id)}"
              >
                雷达相关机会 (${relatedCount})
              </button>
            </div>
          </article>
        `;
      })
      .join("");
  }

  /* ------------------------------------------------------------------------
     Rendering: Tab 4 — Telemetry
     ------------------------------------------------------------------------ */

  function renderTelemetry() {
    const listEl = document.getElementById("telemetry-sources-list");
    const sources = state.meta?.sources || {};
    const entries = Object.values(sources);

    if (!entries.length) {
      listEl.innerHTML = `<div class="source-status-row"><div class="source-name">等待首次 GitHub Actions 自动运行</div></div>`;
      return;
    }

    listEl.innerHTML = entries
      .map((src) => {
        const badgeClass =
          src.status === "ok" ? "badge-live" : src.status === "rate_limited" ? "badge-track" : "badge-source";
        const statusLabel =
          src.status === "ok"
            ? `正常 · ${src.fetched || 0} 条`
            : src.status === "rate_limited"
            ? "触发限流（已保留缓存）"
            : src.status === "offline"
            ? "等待 Actions 云端抓取"
            : `已降级 · ${src.fetched || 0} 条`;
        return `
          <div class="source-status-row">
            <div>
              <div class="source-name">${escapeHtml(src.name)}</div>
              <div class="source-note">${escapeHtml(src.note || "")}</div>
            </div>
            <span class="badge ${badgeClass}">${escapeHtml(statusLabel)}</span>
          </div>
        `;
      })
      .join("");
  }

  /* ------------------------------------------------------------------------
     Tracker Actions & Modals
     ------------------------------------------------------------------------ */

  function setTrackerStatus(jobId, status) {
    if (!status) {
      delete state.tracker[jobId];
      saveStorage(STORAGE_KEYS.TRACKER, state.tracker);
      renderAll();
      showToast("已从投递追踪看板移除");
      return;
    }

    const job = getJobById(jobId);
    const existing = state.tracker[jobId] || {};
    const nextAppliedDate =
      status === "applied" && !existing.appliedDate ? todayIso() : existing.appliedDate || "";

    state.tracker[jobId] = {
      status,
      appliedDate: nextAppliedDate,
      followupDate: existing.followupDate || "",
      contact: existing.contact || "",
      note: existing.note || "",
      updatedAt: todayIso(),
      snapshot: job || existing.snapshot,
    };

    saveStorage(STORAGE_KEYS.TRACKER, state.tracker);
    renderAll();

    const stageObj = TRACKER_STAGES.find((s) => s.id === status);
    showToast(`已更新至「${stageObj ? stageObj.label : status}」`);
  }

  function openTrackerNoteModal(jobId) {
    const rec = state.tracker[jobId];
    if (!rec) return;
    const job = getJobById(jobId) || rec.snapshot || {};

    document.getElementById("note-job-id").value = jobId;
    document.getElementById("note-job-summary").textContent = `${job.firm || ""} · ${job.title || ""}`;
    document.getElementById("note-status").value = rec.status || "wishlist";
    document.getElementById("note-applied-date").value = rec.appliedDate || "";
    document.getElementById("note-followup-date").value = rec.followupDate || "";
    document.getElementById("note-contact").value = rec.contact || "";
    document.getElementById("note-text").value = rec.note || "";

    openModal("tracker-note-modal");
  }

  /* ------------------------------------------------------------------------
     Manual Job Entry Modal + Real-Time Score Preview
     ------------------------------------------------------------------------ */

  function populateCoreFirmsDatalist() {
    const dl = document.getElementById("core-firms-datalist");
    if (!dl) return;
    dl.innerHTML = state.firms
      .map((f) => `<option value="${escapeHtml(`${f.name_cn} (${f.name_en})`)}"></option>`)
      .join("");
  }

  function readManualFormDraft() {
    return {
      firm: document.getElementById("manual-firm").value.trim(),
      firm_category: document.getElementById("manual-firm-category").value,
      title: document.getElementById("manual-title").value.trim(),
      role_track: document.getElementById("manual-track").value,
      experience_text: document.getElementById("manual-exp").value.trim() || "0–2 years",
      practice_area: document.getElementById("manual-practice").value.trim() || "跨境法律业务",
      source_label: document.getElementById("manual-source-note").value.trim() || "手动录入",
      url: document.getElementById("manual-url").value.trim(),
      description: document.getElementById("manual-desc").value.trim(),
      location: "Hong Kong",
    };
  }

  function updateManualScorePreview() {
    const draft = readManualFormDraft();
    const box = document.getElementById("preview-score-box");
    const numEl = document.getElementById("preview-score-num");
    const tierEl = document.getElementById("preview-score-tier");
    const reasonsEl = document.getElementById("preview-reasons-text");
    const riskEl = document.getElementById("preview-risk-badge");

    if (!draft.title && !draft.description) {
      box.className = "score-box tier-B";
      numEl.textContent = "--";
      tierEl.textContent = "待测算";
      reasonsEl.textContent = "输入岗位名称或粘贴 JD 原文，即刻得出 5 维评分与风险提示";
      riskEl.innerHTML = "";
      return;
    }

    const scored = scoreJobClient(draft);
    box.className = `score-box tier-${scored.match_tier}`;
    numEl.textContent = String(scored.match_score);
    tierEl.textContent = `${scored.match_tier} 级`;
    reasonsEl.textContent =
      scored.match_reasons.length > 0
        ? scored.match_reasons.join(" · ")
        : "基础匹配完成，粘贴更多 JD 关键词可提升精准度";
    riskEl.innerHTML =
      scored.risk_flags.length > 0
        ? `<span class="risk-note" style="margin-top:0;">⚠ ${escapeHtml(scored.risk_flags[0])}</span>`
        : `<span class="badge badge-live">无明显门槛冲突</span>`;
  }

  function openManualModal(editJobId = null) {
    const form = document.getElementById("manual-job-form");
    form.reset();
    document.getElementById("manual-job-id").value = "";
    document.getElementById("manual-source-note").value = "手动录入";
    document.getElementById("manual-auto-track").checked = true;

    if (editJobId) {
      const existing = state.manualJobs.find((j) => j.id === editJobId);
      if (existing) {
        document.getElementById("manual-modal-title").textContent = "编辑手动录入岗位";
        document.getElementById("manual-job-id").value = existing.id;
        document.getElementById("manual-firm").value = existing.firm || "";
        document.getElementById("manual-firm-category").value = existing.firm_category || "red_circle";
        document.getElementById("manual-title").value = existing.title || "";
        document.getElementById("manual-track").value = existing.role_track || "Paralegal";
        document.getElementById("manual-exp").value = existing.experience_text || "";
        document.getElementById("manual-practice").value = existing.practice_area || "";
        document.getElementById("manual-source-note").value = existing.source_label || "手动录入";
        document.getElementById("manual-url").value = existing.url || "";
        document.getElementById("manual-desc").value = existing.description || "";
        document.getElementById("manual-auto-track").checked = Boolean(state.tracker[existing.id]);
      }
    } else {
      document.getElementById("manual-modal-title").textContent =
        "手动录入岗位（实时计算 PRC Bar + ACCA 匹配度）";
    }

    updateManualScorePreview();
    openModal("manual-job-modal");
  }

  function deleteManualJob(jobId) {
    if (!confirm("确定删除这条手动录入的岗位吗？")) return;
    state.manualJobs = state.manualJobs.filter((j) => j.id !== jobId);
    saveStorage(STORAGE_KEYS.MANUAL_JOBS, state.manualJobs);
    if (state.tracker[jobId]) {
      delete state.tracker[jobId];
      saveStorage(STORAGE_KEYS.TRACKER, state.tracker);
    }
    renderAll();
    showToast("已删除手动录入岗位");
  }

  /* ------------------------------------------------------------------------
     Backup Export / Import (JSON + CSV)
     ------------------------------------------------------------------------ */

  function exportBackupJson() {
    const payload = {
      app: "HK Legal Radar",
      exported_at: new Date().toISOString(),
      manualJobs: state.manualJobs,
      tracker: state.tracker,
    };
    const blob = new Blob([JSON.stringify(payload, null, 2)], { type: "application/json;charset=utf-8" });
    triggerDownload(blob, `hk-legal-radar-backup-${todayIso()}.json`);
    showToast("已导出 JSON 备份文件");
  }

  function exportTrackerCsv() {
    const records = getTrackedRecords();
    if (!records.length) {
      showToast("追踪看板暂无可导出的数据");
      return;
    }
    const headers = ["律所", "律所类型", "岗位名称", "方向", "匹配分", "评级", "当前阶段", "投递日期", "下次跟进", "联系人", "笔记", "岗位链接"];
    const stageMap = Object.fromEntries(TRACKER_STAGES.map((s) => [s.id, s.label]));
    const rows = records.map((r) => [
      r.job.firm || "",
      r.job.firm_category === "red_circle" ? "红圈内所" : r.job.firm_category === "international" ? "英美外所" : "香港律所",
      r.job.title || "",
      r.job.role_track || "",
      r.job.match_score ?? "",
      r.job.match_tier || "",
      stageMap[r.status] || r.status,
      r.appliedDate || "",
      r.followupDate || "",
      r.contact || "",
      r.note || "",
      r.job.url || "",
    ]);

    const csvLines = [headers, ...rows].map((row) =>
      row.map((cell) => `"${String(cell).replace(/"/g, '""')}"`).join(",")
    );
    const bom = "\uFEFF";
    const blob = new Blob([bom + csvLines.join("\r\n")], { type: "text/csv;charset=utf-8" });
    triggerDownload(blob, `hk-legal-radar-tracker-${todayIso()}.csv`);
    showToast("已导出 Excel 兼容 CSV 文件");
  }

  function triggerDownload(blob, filename) {
    const url = URL.createObjectURL(blob);
    const a = document.createElement("a");
    a.href = url;
    a.download = filename;
    document.body.appendChild(a);
    a.click();
    a.remove();
    URL.revokeObjectURL(url);
  }

  function handleImportJsonFile(file) {
    if (!file) return;
    const reader = new FileReader();
    reader.onload = () => {
      try {
        const parsed = JSON.parse(String(reader.result || "{}"));
        if (Array.isArray(parsed.manualJobs)) {
          state.manualJobs = parsed.manualJobs;
          saveStorage(STORAGE_KEYS.MANUAL_JOBS, state.manualJobs);
        }
        if (parsed.tracker && typeof parsed.tracker === "object") {
          state.tracker = parsed.tracker;
          saveStorage(STORAGE_KEYS.TRACKER, state.tracker);
        }
        renderAll();
        showToast("已成功恢复投递追踪与手动岗位备份");
      } catch {
        showToast("导入失败：JSON 文件格式不正确");
      }
    };
    reader.readAsText(file, "utf-8");
  }

  /* ------------------------------------------------------------------------
     Modal & Tab Navigation Helpers
     ------------------------------------------------------------------------ */

  function openModal(id) {
    const el = document.getElementById(id);
    if (el) el.classList.add("open");
  }

  function closeModal(id) {
    const el = document.getElementById(id);
    if (el) el.classList.remove("open");
  }

  function switchTab(tabName) {
    state.activeTab = tabName;
    document.querySelectorAll(".nav-tab").forEach((btn) => {
      btn.classList.toggle("active", btn.dataset.tab === tabName);
    });
    document.querySelectorAll(".tab-panel").forEach((panel) => {
      panel.classList.toggle("active", panel.id === `panel-${tabName}`);
    });
  }

  function resetFilters() {
    state.filters = {
      search: "",
      category: "all",
      track: "all",
      tier: "all",
      source: "all",
      sort: "score_desc",
      hidePcll: false,
      firmId: null,
    };
    document.getElementById("filter-search").value = "";
    document.getElementById("filter-track").value = "all";
    document.getElementById("filter-tier").value = "all";
    document.getElementById("filter-source").value = "all";
    document.getElementById("filter-sort").value = "score_desc";
    document.getElementById("filter-hide-pcll").checked = false;
    document.querySelectorAll("#filter-category-group .seg-btn").forEach((b) => {
      b.classList.toggle("active", b.dataset.category === "all");
    });
    renderJobRadar();
  }

  function renderAll() {
    renderGlobalCounts();
    renderJobRadar();
    renderTracker();
    renderFirmsDirectory();
    renderTelemetry();
  }

  /* ------------------------------------------------------------------------
     Event Binding
     ------------------------------------------------------------------------ */

  function bindEvents() {
    // Top tabs
    document.querySelectorAll(".nav-tab").forEach((btn) => {
      btn.addEventListener("click", () => switchTab(btn.dataset.tab));
    });

    // Open Manual Job modal
    document.getElementById("open-manual-modal-btn").addEventListener("click", () => openManualModal());
    document.getElementById("tracker-add-manual-btn").addEventListener("click", () => openManualModal());

    // Close modals
    document.querySelectorAll("[data-close-modal]").forEach((btn) => {
      btn.addEventListener("click", () => closeModal(btn.dataset.closeModal));
    });
    document.querySelectorAll(".modal-backdrop").forEach((backdrop) => {
      backdrop.addEventListener("click", (e) => {
        if (e.target === backdrop) closeModal(backdrop.id);
      });
    });
    document.addEventListener("keydown", (e) => {
      if (e.key === "Escape") {
        closeModal("manual-job-modal");
        closeModal("tracker-note-modal");
      }
    });

    // Radar filters
    document.getElementById("filter-search").addEventListener("input", (e) => {
      state.filters.search = e.target.value;
      renderJobRadar();
    });

    document.querySelectorAll("#filter-category-group .seg-btn").forEach((btn) => {
      btn.addEventListener("click", () => {
        state.filters.category = btn.dataset.category;
        document.querySelectorAll("#filter-category-group .seg-btn").forEach((b) => {
          b.classList.toggle("active", b === btn);
        });
        renderJobRadar();
      });
    });

    document.getElementById("filter-track").addEventListener("change", (e) => {
      state.filters.track = e.target.value;
      renderJobRadar();
    });
    document.getElementById("filter-tier").addEventListener("change", (e) => {
      state.filters.tier = e.target.value;
      renderJobRadar();
    });
    document.getElementById("filter-source").addEventListener("change", (e) => {
      state.filters.source = e.target.value;
      renderJobRadar();
    });
    document.getElementById("filter-sort").addEventListener("change", (e) => {
      state.filters.sort = e.target.value;
      renderJobRadar();
    });
    document.getElementById("filter-hide-pcll").addEventListener("change", (e) => {
      state.filters.hidePcll = e.target.checked;
      renderJobRadar();
    });
    document.getElementById("reset-filters-btn").addEventListener("click", resetFilters);

    // Delegated actions inside Job Radar & Tracker & Firms
    document.getElementById("job-list-container").addEventListener("click", (e) => {
      const btn = e.target.closest("[data-action]");
      if (!btn) return;
      const { action, jobId } = btn.dataset;
      if (action === "toggle-details") {
        if (state.expandedJobIds.has(jobId)) state.expandedJobIds.delete(jobId);
        else state.expandedJobIds.add(jobId);
        renderJobRadar();
      } else if (action === "edit-manual") {
        openManualModal(jobId);
      } else if (action === "delete-manual") {
        deleteManualJob(jobId);
      }
    });

    document.getElementById("job-list-container").addEventListener("change", (e) => {
      const sel = e.target.closest('[data-action="track-status"]');
      if (!sel) return;
      setTrackerStatus(sel.dataset.jobId, sel.value);
    });

    // Tracker views & backups
    document.getElementById("tracker-view-kanban").addEventListener("click", () => {
      state.trackerView = "kanban";
      document.getElementById("tracker-view-kanban").classList.add("active");
      document.getElementById("tracker-view-table").classList.remove("active");
      renderTracker();
    });
    document.getElementById("tracker-view-table").addEventListener("click", () => {
      state.trackerView = "table";
      document.getElementById("tracker-view-table").classList.add("active");
      document.getElementById("tracker-view-kanban").classList.remove("active");
      renderTracker();
    });
    document.getElementById("export-json-btn").addEventListener("click", exportBackupJson);
    document.getElementById("export-csv-btn").addEventListener("click", exportTrackerCsv);
    document.getElementById("import-json-btn").addEventListener("click", () => {
      document.getElementById("import-json-input").click();
    });
    document.getElementById("import-json-input").addEventListener("change", (e) => {
      handleImportJsonFile(e.target.files?.[0]);
      e.target.value = "";
    });

    document.getElementById("tracker-container").addEventListener("click", (e) => {
      const btn = e.target.closest("[data-action]");
      if (!btn) return;
      const { action, jobId, stage } = btn.dataset;
      if (action === "move-stage") {
        setTrackerStatus(jobId, stage);
      } else if (action === "edit-note") {
        openTrackerNoteModal(jobId);
      }
    });

    document.getElementById("tracker-container").addEventListener("change", (e) => {
      const sel = e.target.closest('[data-action="track-status"]');
      if (!sel) return;
      setTrackerStatus(sel.dataset.jobId, sel.value);
    });

    // Firms Directory filters & jump to radar
    document.getElementById("firms-search").addEventListener("input", (e) => {
      state.firmFilters.search = e.target.value;
      renderFirmsDirectory();
    });
    document.querySelectorAll("#firms-category-group .seg-btn").forEach((btn) => {
      btn.addEventListener("click", () => {
        state.firmFilters.category = btn.dataset.firmCat;
        document.querySelectorAll("#firms-category-group .seg-btn").forEach((b) => {
          b.classList.toggle("active", b === btn);
        });
        renderFirmsDirectory();
      });
    });
    document.getElementById("firms-grid-container").addEventListener("click", (e) => {
      const btn = e.target.closest('[data-action="filter-by-firm"]');
      if (!btn) return;
      state.filters.firmId = btn.dataset.firmId;
      switchTab("radar");
      renderJobRadar();
      window.scrollTo({ top: 0, behavior: "smooth" });
    });

    // Manual Job Form live scoring & submission
    const manualFirmInput = document.getElementById("manual-firm");
    manualFirmInput.addEventListener("input", () => {
      const matched = matchFirmByName(manualFirmInput.value);
      if (matched) {
        document.getElementById("manual-firm-category").value = matched.category;
      }
      updateManualScorePreview();
    });

    [
      "manual-firm-category",
      "manual-title",
      "manual-track",
      "manual-exp",
      "manual-practice",
      "manual-desc",
    ].forEach((id) => {
      document.getElementById(id).addEventListener("input", updateManualScorePreview);
      document.getElementById(id).addEventListener("change", updateManualScorePreview);
    });

    document.getElementById("manual-job-form").addEventListener("submit", (e) => {
      e.preventDefault();
      const editId = document.getElementById("manual-job-id").value;
      const draft = readManualFormDraft();
      if (!draft.firm || !draft.title) return;

      const jobId = editId || `manual-${Date.now()}`;
      const record = {
        ...draft,
        id: jobId,
        source: "manual",
        is_live: false,
        is_new: true,
        posted_date: todayIso(),
        posted_label: `${todayIso()} 手动录入`,
      };

      const idx = state.manualJobs.findIndex((j) => j.id === jobId);
      if (idx >= 0) state.manualJobs[idx] = record;
      else state.manualJobs.unshift(record);
      saveStorage(STORAGE_KEYS.MANUAL_JOBS, state.manualJobs);

      const autoTrack = document.getElementById("manual-auto-track").checked;
      if (autoTrack && !state.tracker[jobId]) {
        const scored = scoreJobClient(record);
        state.tracker[jobId] = {
          status: "wishlist",
          appliedDate: "",
          followupDate: "",
          contact: "",
          note: "",
          updatedAt: todayIso(),
          snapshot: scored,
        };
        saveStorage(STORAGE_KEYS.TRACKER, state.tracker);
      }

      closeModal("manual-job-modal");
      renderAll();
      showToast(editId ? "已更新手动录入岗位" : "岗位已录入并完成 PRC Bar + ACCA 评分");
    });

    // Tracker Note Form submission & remove
    document.getElementById("tracker-note-form").addEventListener("submit", (e) => {
      e.preventDefault();
      const jobId = document.getElementById("note-job-id").value;
      const existing = state.tracker[jobId] || {};
      const status = document.getElementById("note-status").value;
      let appliedDate = document.getElementById("note-applied-date").value;
      if (status === "applied" && !appliedDate) appliedDate = todayIso();

      state.tracker[jobId] = {
        ...existing,
        status,
        appliedDate,
        followupDate: document.getElementById("note-followup-date").value,
        contact: document.getElementById("note-contact").value.trim(),
        note: document.getElementById("note-text").value.trim(),
        updatedAt: todayIso(),
        snapshot: getJobById(jobId) || existing.snapshot,
      };
      saveStorage(STORAGE_KEYS.TRACKER, state.tracker);
      closeModal("tracker-note-modal");
      renderAll();
      showToast("投递进度笔记已保存");
    });

    document.getElementById("note-remove-tracker-btn").addEventListener("click", () => {
      const jobId = document.getElementById("note-job-id").value;
      closeModal("tracker-note-modal");
      setTrackerStatus(jobId, "");
    });
  }

  /* ------------------------------------------------------------------------
     Bootstrap
     ------------------------------------------------------------------------ */

  async function init() {
    bindEvents();

    // If unlocked from AES-256-GCM vault, add a quick Lock button in header
    if (typeof window.__HK_LEGAL_RADAR_LOCK__ === "function") {
      const actions = document.querySelector(".header-actions");
      if (actions && !document.getElementById("lock-site-btn")) {
        const lockBtn = document.createElement("button");
        lockBtn.id = "lock-site-btn";
        lockBtn.type = "button";
        lockBtn.className = "btn btn-secondary btn-sm";
        lockBtn.textContent = "锁定退出";
        lockBtn.addEventListener("click", () => window.__HK_LEGAL_RADAR_LOCK__());
        actions.appendChild(lockBtn);
      }
    }

    if (window.__HK_LEGAL_RADAR_PRELOADED__) {
      const pre = window.__HK_LEGAL_RADAR_PRELOADED__;
      state.firms = Array.isArray(pre.firms) ? pre.firms : [];
      state.meta = pre.jobsData?.meta || null;
      state.remoteJobs = Array.isArray(pre.jobsData?.jobs) ? pre.jobsData.jobs : [];
      populateCoreFirmsDatalist();
      renderAll();
      return;
    }

    const cacheBust = `t=${Math.floor(Date.now() / 60000)}`;

    try {
      const [firmsResp, jobsResp] = await Promise.all([
        fetch(`./data/firms.json?${cacheBust}`),
        fetch(`./data/jobs.json?${cacheBust}`),
      ]);
      if (firmsResp.ok) {
        state.firms = await firmsResp.json();
      }
      if (jobsResp.ok) {
        const jobsData = await jobsResp.json();
        state.meta = jobsData.meta || null;
        state.remoteJobs = Array.isArray(jobsData.jobs) ? jobsData.jobs : [];
      }
    } catch (err) {
      console.error("Failed to load HK Legal Radar data:", err);
      showToast("数据加载失败，请稍后刷新页面");
    }

    populateCoreFirmsDatalist();
    renderAll();
  }

  if (document.readyState === "loading") {
    document.addEventListener("DOMContentLoaded", init);
  } else {
    init();
  }
})();
