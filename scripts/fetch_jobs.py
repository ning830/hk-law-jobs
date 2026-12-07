#!/usr/bin/env python3
"""HK Legal Radar — Zero-dependency daily job aggregator & PRC Bar + ACCA scorer.

Fetches Hong Kong law firm roles (Paralegal, China Legal Consultant, Junior Associate)
from three sources using Python 3 standard library only:
  1. Workday ATS JSON API (international law firms)
  2. LinkedIn HK Guest Jobs Search API
  3. JobsDB HK Search API

Scores each opportunity for a candidate profile:
  PRC Bar + ACCA (13 papers passed) · In-house Legal transitioning to Law Firm · 0-2 yrs / no prior law firm experience.

Outputs docs/data/jobs.json for the static GitHub Pages frontend.
"""

from __future__ import annotations

import argparse
import concurrent.futures
import datetime as dt
import hashlib
import html
import json
import logging
import re
import ssl
import sys
import time
import urllib.error
import urllib.parse
import urllib.request
from pathlib import Path
from typing import Any

ROOT_DIR = Path(__file__).resolve().parent.parent
FIRMS_PATH = ROOT_DIR / "docs" / "data" / "firms.json"
CURATED_PATH = ROOT_DIR / "data" / "curated_channels.json"
OUTPUT_PATH = ROOT_DIR / "docs" / "data" / "jobs.json"

HKT = dt.timezone(dt.timedelta(hours=8))
REQUEST_TIMEOUT = 14
USER_AGENT = (
    "Mozilla/5.0 (Windows NT 10.0; Win64; x64) "
    "AppleWebKit/537.36 (KHTML, like Gecko) "
    "Chrome/128.0.0.0 Safari/537.36"
)

logging.basicConfig(
    level=logging.INFO,
    format="%(asctime)s [%(levelname)s] %(message)s",
    datefmt="%H:%M:%S",
)
log = logging.getLogger("hk-legal-radar")

# Additional international law firms with Workday portals in HK (beyond the 16 core firms)
EXTRA_WORKDAY_FIRMS: list[dict[str, Any]] = [
    {
        "id": "bakermckenzie",
        "name_cn": "贝克·麦坚时律师事务所",
        "name_en": "Baker McKenzie",
        "category": "international",
        "workday": {
            "host": "bakermckenzie.wd3.myworkdayjobs.com",
            "tenant": "bakermckenzie",
            "sites": ["BakerMcKenzie", "External"],
        },
    },
    {
        "id": "dlapiper",
        "name_cn": "欧华律师事务所",
        "name_en": "DLA Piper",
        "category": "international",
        "workday": {
            "host": "dlapiper.wd1.myworkdayjobs.com",
            "tenant": "dlapiper",
            "sites": ["External", "DLAPiper"],
        },
    },
    {
        "id": "sidley",
        "name_cn": "盛德国际律师事务所",
        "name_en": "Sidley Austin",
        "category": "international",
        "workday": {
            "host": "sidley.wd1.myworkdayjobs.com",
            "tenant": "sidley",
            "sites": ["Sidley_External", "External"],
        },
    },
    {
        "id": "whitecase",
        "name_cn": "伟凯律师事务所",
        "name_en": "White & Case",
        "category": "international",
        "workday": {
            "host": "whitecase.wd3.myworkdayjobs.com",
            "tenant": "whitecase",
            "sites": ["External", "WhiteCase"],
        },
    },
    {
        "id": "hoganlovells",
        "name_cn": "霍金路伟律师事务所",
        "name_en": "Hogan Lovells",
        "category": "international",
        "workday": {
            "host": "hoganlovells.wd3.myworkdayjobs.com",
            "tenant": "hoganlovells",
            "sites": ["External", "HoganLovells"],
        },
    },
]

# Keywords used to identify legal target roles & exclude non-legal/too-senior noise
INCLUDE_TITLE_RE = re.compile(
    r"(paralegal|legal\s+assistant|legal\s+analyst|legal\s+executive|"
    r"legal\s+specialist|legal\s+manager|china\s+legal|prc\s+legal|"
    r"foreign\s+lawyer|registered\s+foreign|junior\s+associate|"
    r"associate|trainee\s+solicitor|law\s+clerk|corporate\s+secretar|"
    r"中国法|法律助理|法务助理|律师助理|初级律师|律师|顾问)",
    re.IGNORECASE,
)

EXCLUDE_TITLE_RE = re.compile(
    r"(^|\b)(partner|counsel|senior\s+associate|managing\s+associate|"
    r"head\s+of|director|vp|vice\s+president|chief\s+legal|general\s+counsel|"
    r"software|engineer|developer|it\s+support|receptionist|facilities|"
    r"marketing|business\s+development|human\s+resources|hr\s+|recruiter|"
    r"accountant|billing\s+clerk|payroll|secretary\s+to\s+partner|"
    r"legal\s+secretary|executive\s+assistant|office\s+assistant|"
    r"合伙人|资深律师|高级律师|法务总监|行政|前台|人事|财务出纳)(\b|$)",
    re.IGNORECASE,
)

LAW_FIRM_HINT_RE = re.compile(
    r"(llp|solicitors|law\s+firm|law\s+office|attorneys|barristers|"
    r"partners\b|legal\s+services|律师事务所|律所|律师行|"
    r"clifford\s+chance|linklaters|freshfields|shearman|allen\s*&\s*overy|"
    r"latham|skadden|kirkland|herbert\s+smith|baker\s+mckenzie|dla\s+piper|"
    r"sidley|white\s*&\s*case|hogan\s+lovells|mayer\s+brown|deacons|"
    r"slaughter\s+and\s+may|davis\s+polk|simpson\s+thacher|sullivan\s*&\s*cromwell|"
    r"cleary\s+gottlieb|milbank|paul\s+weiss|weil\s+gotshal|morrison\s+foerster|"
    r"reed\s+smith|norton\s+rose|ashurst|clyde\s*&\s*co|simmons\s*&\s*simmons|"
    r"king\s*&\s*wood|fangda|zhong\s*lun|junhe|jingtian|haiwen|han\s*kun|"
    r"commerce\s*&\s*finance|guantao|allbright|grandall|deheng|yingke|"
    r"金杜|方达|中伦|君合|竞天公诚|海问|汉坤|通商|观韬|锦天城|国浩|德恒)",
    re.IGNORECASE,
)

HK_LOCATION_RE = re.compile(r"(hong\s*kong|\bhk\b|香港|central|admiralty|quarry\s*bay)", re.IGNORECASE)


def now_hkt() -> dt.datetime:
    return dt.datetime.now(HKT)


def strip_html(raw: str) -> str:
    if not raw:
        return ""
    text = re.sub(r"<[^>]+>", " ", raw)
    text = html.unescape(text)
    return re.sub(r"\s+", " ", text).strip()


def stable_id(prefix: str, firm: str, title: str, url: str = "") -> str:
    norm_firm = re.sub(r"[^a-z0-9\u4e00-\u9fff]+", "", firm.lower())
    norm_title = re.sub(r"[^a-z0-9\u4e00-\u9fff]+", "", title.lower())
    seed = f"{norm_firm}|{norm_title}" if norm_firm and norm_title else url
    digest = hashlib.sha1(seed.encode("utf-8")).hexdigest()[:12]
    return f"{prefix}-{digest}"


def http_request(
    url: str,
    *,
    method: str = "GET",
    data: bytes | None = None,
    headers: dict[str, str] | None = None,
    timeout: int = REQUEST_TIMEOUT,
) -> tuple[int, str]:
    req_headers = {
        "User-Agent": USER_AGENT,
        "Accept-Language": "en-US,en;q=0.9,zh-HK;q=0.8,zh-CN;q=0.7",
    }
    if headers:
        req_headers.update(headers)
    req = urllib.request.Request(url, data=data, headers=req_headers, method=method)
    ctx = ssl.create_default_context()
    try:
        with urllib.request.urlopen(req, timeout=timeout, context=ctx) as resp:
            raw = resp.read()
            charset = resp.headers.get_content_charset() or "utf-8"
            return resp.status, raw.decode(charset, errors="replace")
    except urllib.error.HTTPError as exc:
        return exc.code, ""
    except Exception:
        return 0, ""


def load_firms() -> list[dict[str, Any]]:
    if not FIRMS_PATH.exists():
        return []
    return json.loads(FIRMS_PATH.read_text(encoding="utf-8"))


def match_firm_metadata(firm_name: str, firms: list[dict[str, Any]]) -> dict[str, Any] | None:
    lower = firm_name.lower().strip()
    for f in firms:
        if f["name_en"].lower() in lower or f["name_cn"] in firm_name:
            return f
        for alias in f.get("aliases", []):
            if alias.lower() in lower:
                return f
    return None


def classify_firm_category(firm_name: str, firms: list[dict[str, Any]], default: str = "other") -> tuple[str, str | None]:
    matched = match_firm_metadata(firm_name, firms)
    if matched:
        return matched["category"], matched["id"]
    red_hints = ("金杜", "方达", "中伦", "君合", "竞天公诚", "海问", "汉坤", "通商", "观韬", "锦天城", "国浩", "德恒", "天元", "环球")
    if any(h in firm_name for h in red_hints):
        return "red_circle", None
    intl_hints = (
        "baker mckenzie", "dla piper", "sidley", "white & case", "hogan lovells",
        "mayer brown", "davis polk", "simpson thacher", "sullivan", "cleary",
        "milbank", "paul weiss", "weil", "morrison", "reed smith", "norton rose",
        "ashurst", "clyde", "simmons", "slaughter", "eversheds", "pinsent",
        "gibson dunn", "goodwin", "ropes", "proskauer", "cooley", "orrick",
        "morgan lewis", "akin gump", "debevoise", "fried frank", "k&l gates",
        "stephenson harwood", "withers", "harneys", "maples", "ogier", "walkerc",
    )
    lower = firm_name.lower()
    if any(h in lower for h in intl_hints):
        return "international", None
    return default, None


def detect_role_track(title: str, description: str = "") -> str:
    t = title.lower()
    if any(k in t for k in ("china legal", "prc legal", "中国法", "foreign lawyer", "registered foreign", "legal consultant", "legal manager")):
        return "中国法顾问"
    if any(k in t for k in ("paralegal", "legal assistant", "legal analyst", "legal executive", "law clerk", "legal specialist", "律师助理", "法律助理", "法务助理")):
        return "Paralegal"
    if any(k in t for k in ("junior associate", "nq", "newly qualified", "trainee", "associate", "初级律师", "律师")):
        return "Junior Associate"
    d = description.lower()
    if "中国法" in d or "prc legal" in d:
        return "中国法顾问"
    return "Paralegal"


def is_target_legal_role(title: str, firm: str, description: str = "", trusted_law_firm: bool = False) -> bool:
    if not title or len(title) < 3:
        return False
    if EXCLUDE_TITLE_RE.search(title):
        # Allow if explicitly junior/assistant despite containing excluded word
        if not re.search(r"(junior|paralegal|assistant|中国法顾问|法律助理)", title, re.IGNORECASE):
            return False
    if not INCLUDE_TITLE_RE.search(title):
        return False
    # Reject high PQE titles right away (e.g. "5+ PQE", "4-7 PQE", "6 years")
    if re.search(r"\b([4-9]|1[0-5])\+?\s*(years?|yrs?|pqe)\b", title, re.IGNORECASE):
        return False
    if trusted_law_firm:
        return True
    combined = f"{firm} {title} {description[:240]}"
    return bool(LAW_FIRM_HINT_RE.search(combined))


def score_job(job: dict[str, Any], firms: list[dict[str, Any]]) -> dict[str, Any]:
    """Compute transparent 0-100 PRC Bar + ACCA 13-paper match score."""
    title = job.get("title", "")
    desc = job.get("description", "")
    firm = job.get("firm", "")
    exp_text = job.get("experience_text", "")
    practice = job.get("practice_area", "")
    text = f"{title} {practice} {exp_text} {desc}".lower()

    firm_category, firm_id = classify_firm_category(firm, firms, job.get("firm_category", "other"))
    role_track = job.get("role_track") or detect_role_track(title, desc)

    reasons: list[str] = []
    risks: list[str] = []

    # 1. Role Entry Fit (max 30)
    role_fit = 16
    t_lower = title.lower()
    if any(k in t_lower for k in ("paralegal", "legal assistant", "legal analyst", "law clerk", "律师助理", "法律助理")):
        role_fit = 29 if firm_category == "red_circle" else 27
        reasons.append("Paralegal/助理切入点，适合无所经验转轨")
    elif any(k in t_lower for k in ("china legal", "prc", "中国法", "foreign lawyer", "legal consultant", "legal manager")):
        role_fit = 30
        reasons.append("中国法顾问路径，直接变现 PRC Bar 资格")
    elif any(k in t_lower for k in ("junior associate", "nq", "newly qualified", "trainee", "初级律师")):
        role_fit = 23
        reasons.append("Junior Associate 初级律师通道")
    elif "associate" in t_lower:
        role_fit = 19

    # 2. PRC Bar & Greater China / Bilingual Fit (max 25)
    prc_fit = 6
    has_prc = bool(re.search(r"(prc\s*bar|prc\s*qualif|chinese\s*law|prc\s*law|中国法|法律职业资格|中国执业)", text))
    has_mandarin = bool(re.search(r"(mandarin|putonghua|simplified\s*chinese|bilingual|greater\s*china|china\s*practice|普通话|中文|中英双语|中资)", text))
    if has_prc:
        prc_fit += 13
        reasons.append("PRC Bar / 中国法背景强相关")
    if has_mandarin:
        prc_fit += 6
        if not has_prc:
            reasons.append("大中华/中英双语业务需求")
    elif firm_category == "red_circle":
        prc_fit += 8
        reasons.append("红圈所香港分所天然契合中国法背景")
    prc_fit = min(25, prc_fit)

    # 3. ACCA 13-Paper / Financial Synergy (max 20)
    acca_fit = 5
    strong_fin = bool(re.search(
        r"(acca|cpa|accounting|audit|financial\s*statement|ifrs|valuation|tax|"
        r"ipo|capital\s*markets?|prospectus|verification|dcm|ecm|listing\s*rules|"
        r"招股书|财务|审计|资本市场|上市|发债|税务)",
        text,
    ))
    medium_fin = bool(re.search(
        r"(m&a|merger|private\s*equity|\bpe\b|fund|banking|finance|restructuring|"
        r"insolvency|regulatory|compliance|corporate\s*finance|securities|"
        r"并购|私募|基金|融资|重组|金融监管|合规|尽调|尽职调查)",
        text,
    ))
    if strong_fin:
        acca_fit += 15
        reasons.append("IPO/财务核查或财税属性，ACCA 13门显著加分")
    elif medium_fin:
        acca_fit += 10
        reasons.append("交易/金融合规业务线，ACCA 商业财务背景加分")
    acca_fit = min(20, acca_fit)

    # 4. In-House Transition & 0-2yr Friendliness (max 15)
    experience_fit = 9
    if re.search(r"(0[\-–~至]2|0[\-–~至]1|1[\-–~至]2|1[\-–~至]3|entry[\-\s]*level|junior|fresh|in[\-\s]*house|无律所经验|法务转|接受法务|初级)", text):
        experience_fit = 15 if re.search(r"(in[\-\s]*house|无律所经验|法务转|接受法务|alt)", text) else 13
        reasons.append("0–2年 / 法务转型友好窗口")
    elif re.search(r"\b(3[\-–+]?\s*(years?|yrs?|pqe)|3年以上)\b", text):
        experience_fit = 7
        risks.append("经验要求可能接近 3 年，建议重点强调法务实务折算")
    elif re.search(r"\b([4-9]|1[0-5])\+?\s*(years?|yrs?|pqe)\b", text):
        experience_fit = 2
        risks.append("标注较高 PQE / 经验门槛，可作为备选冲刺")

    # Check PCLL / HK Solicitor hard blocker flags
    requires_hk_bar = bool(re.search(r"(hk\s*admitted|hong\s*kong\s*qualified|hong\s*kong\s*solicitor|pcll\s*(is\s*)?(essential|required|mandatory)|common[\-\s]*law\s*admission|香港执业律师资格)", text))
    if requires_hk_bar:
        experience_fit = max(3, experience_fit - 5)
        risks.append("可能要求 PCLL 或普通法/香港执业资格，投递前请核对 JD 细则")
    elif role_track == "Junior Associate" and firm_category == "international":
        risks.append("外所 Junior Associate 通常看重普通法执业资格与英文起草深度")

    # 5. Target Firm Tier (max 10)
    if firm_category == "red_circle":
        firm_fit = 10
    elif firm_category == "international":
        firm_fit = 9
    else:
        firm_fit = 6

    total = max(0, min(100, role_fit + prc_fit + acca_fit + experience_fit + firm_fit))
    if total >= 86:
        tier = "S"
    elif total >= 72:
        tier = "A"
    elif total >= 56:
        tier = "B"
    else:
        tier = "C"

    # Build a tailored 1-line pitch tip for this specific opportunity
    if strong_fin:
        pitch_tip = (
            "简历首屏突出「PRC Bar + ACCA 13门全科」，重点强调你能独立读懂财务报表/审计附注并协助招股书核查（Verification）或交易财务尽调。"
        )
    elif role_track == "中国法顾问":
        pitch_tip = (
            "定位「中国法实务 + 商业财务双语桥梁」，用公司法务期间经手的跨境合规、合同谈判或外部律所协作案例证明即战力。"
        )
    elif firm_category == "international":
        pitch_tip = (
            "外所投递务必提交精炼全英文 CV，突出中英双语文件校对准确率、企业法务商业视角与 ACCA 财务素养，主动表达长期深耕律所意愿。"
        )
    else:
        pitch_tip = (
            "突出企业法务期间处理高并发业务、风险识别与跨部门沟通能力，并说明 ACCA 13门对理解客户财务及交易结构的直接帮助。"
        )

    enriched = dict(job)
    enriched.update(
        {
            "firm_id": firm_id or job.get("firm_id"),
            "firm_category": firm_category,
            "role_track": role_track,
            "match_score": total,
            "match_tier": tier,
            "score_breakdown": {
                "role_fit": role_fit,
                "prc_fit": prc_fit,
                "acca_fit": acca_fit,
                "experience_fit": experience_fit,
                "firm_fit": firm_fit,
            },
            "match_reasons": reasons[:4],
            "risk_flags": risks[:3],
            "requires_pcll_or_hk_bar": requires_hk_bar,
            "pitch_tip": pitch_tip,
        }
    )
    return enriched


# ---------------------------------------------------------------------------
# Source 1: Workday ATS JSON API
# ---------------------------------------------------------------------------

def _fetch_single_workday_firm(firm_cfg: dict[str, Any]) -> tuple[list[dict[str, Any]], str]:
    wd = firm_cfg.get("workday")
    if not wd:
        return [], "skipped"

    host = wd["host"]
    tenant = wd["tenant"]
    sites = wd.get("sites", ["External"])
    firm_display = f"{firm_cfg['name_en']} ({firm_cfg['name_cn']})"
    results: list[dict[str, Any]] = []

    for site in sites:
        endpoint = f"https://{host}/wday/cxs/{tenant}/{site}/jobs"
        payload = json.dumps(
            {
                "appliedFacets": {},
                "limit": 20,
                "offset": 0,
                "searchText": "Hong Kong",
            }
        ).encode("utf-8")
        status, body = http_request(
            endpoint,
            method="POST",
            data=payload,
            headers={
                "Content-Type": "application/json",
                "Accept": "application/json",
            },
        )
        if status != 200 or not body:
            continue

        try:
            parsed = json.loads(body)
        except json.JSONDecodeError:
            continue

        postings = parsed.get("jobPostings") or []
        today_str = now_hkt().strftime("%Y-%m-%d")
        for p in postings:
            title = strip_html(str(p.get("title") or ""))
            loc = strip_html(str(p.get("locationsText") or ""))
            bullet_fields = " ".join(str(x) for x in (p.get("bulletFields") or []))
            if not HK_LOCATION_RE.search(f"{loc} {title} {bullet_fields}"):
                continue
            if not is_target_legal_role(title, firm_display, bullet_fields, trusted_law_firm=True):
                continue

            ext_path = str(p.get("externalPath") or "")
            if ext_path.startswith("http"):
                job_url = ext_path
            else:
                job_url = f"https://{host}/en-US/{site}{ext_path}"

            posted_on = strip_html(str(p.get("postedOn") or ""))
            posted_date = _parse_relative_date(posted_on, today_str)
            desc = (
                f"{firm_display} Hong Kong Workday official posting. "
                f"Location: {loc or 'Hong Kong'}. {bullet_fields}".strip()
            )
            results.append(
                {
                    "id": stable_id("wd", firm_cfg["name_en"], title, job_url),
                    "firm_id": firm_cfg.get("id"),
                    "firm": firm_display,
                    "firm_category": firm_cfg.get("category", "international"),
                    "title": title,
                    "location": loc or "Hong Kong",
                    "experience_text": _extract_experience_hint(f"{title} {bullet_fields}"),
                    "practice_area": _extract_practice_area(f"{title} {bullet_fields}"),
                    "posted_date": posted_date,
                    "posted_label": posted_on or posted_date,
                    "url": job_url,
                    "source": "workday",
                    "source_label": "Workday ATS",
                    "is_live": True,
                    "description": desc,
                    "requirements_summary": f"Workday 官网直抓 · {loc or 'Hong Kong'}",
                }
            )
        return results, "ok"

    return [], "unreachable"


def fetch_workday_jobs(firms: list[dict[str, Any]]) -> tuple[list[dict[str, Any]], dict[str, Any]]:
    targets = [f for f in firms if f.get("workday")] + EXTRA_WORKDAY_FIRMS
    all_jobs: list[dict[str, Any]] = []
    ok_tenants = 0
    failed_tenants = 0

    with concurrent.futures.ThreadPoolExecutor(max_workers=6) as pool:
        future_map = {pool.submit(_fetch_single_workday_firm, f): f for f in targets}
        for fut in concurrent.futures.as_completed(future_map):
            try:
                jobs, status = fut.result()
                all_jobs.extend(jobs)
                if status == "ok":
                    ok_tenants += 1
                else:
                    failed_tenants += 1
            except Exception as exc:
                failed_tenants += 1
                log.debug("Workday worker error: %s", exc)

    meta = {
        "name": "Workday ATS",
        "status": "ok" if ok_tenants > 0 else "degraded",
        "fetched": len(all_jobs),
        "tenants_ok": ok_tenants,
        "tenants_checked": len(targets),
        "note": f"已检查 {len(targets)} 家律所 Workday 端口，{ok_tenants} 家响应正常",
    }
    log.info("Workday ATS: %d target HK jobs (%d/%d tenants ok)", len(all_jobs), ok_tenants, len(targets))
    return all_jobs, meta


# ---------------------------------------------------------------------------
# Source 2: LinkedIn HK Guest Jobs Search API
# ---------------------------------------------------------------------------

LINKEDIN_QUERIES = [
    "Paralegal law firm",
    "China Legal Consultant",
    "PRC legal Hong Kong",
    "Junior Associate law firm",
    "Corporate Paralegal Mandarin",
]

LI_CARD_RE = re.compile(
    r'<div[^>]*class="[^"]*base-card[^"]*"[^>]*>(.*?)</li>',
    re.DOTALL | re.IGNORECASE,
)


def _parse_linkedin_cards(html_text: str, firms: list[dict[str, Any]]) -> list[dict[str, Any]]:
    jobs: list[dict[str, Any]] = []
    today_str = now_hkt().strftime("%Y-%m-%d")

    blocks = re.split(r"<li[^>]*>", html_text)
    for block in blocks[1:]:
        title_m = re.search(r'base-search-card__title[^>]*>(.*?)</h', block, re.DOTALL | re.IGNORECASE)
        company_m = re.search(r'base-search-card__subtitle[^>]*>(.*?)</h', block, re.DOTALL | re.IGNORECASE)
        loc_m = re.search(r'job-search-card__location[^>]*>(.*?)</span>', block, re.DOTALL | re.IGNORECASE)
        url_m = re.search(r'href="(https://[^"]*linkedin\.com/jobs/view/[^"?]+)', block, re.IGNORECASE)
        date_m = re.search(r'datetime="(\d{4}-\d{2}-\d{2})"', block, re.IGNORECASE)

        if not (title_m and company_m and url_m):
            continue

        title = strip_html(title_m.group(1))
        company = strip_html(company_m.group(1))
        location = strip_html(loc_m.group(1)) if loc_m else "Hong Kong SAR"
        url = html.unescape(url_m.group(1)).split("?")[0]
        posted_date = date_m.group(1) if date_m else today_str

        if not HK_LOCATION_RE.search(location):
            continue

        matched_firm = match_firm_metadata(company, firms)
        trusted = matched_firm is not None
        if not is_target_legal_role(title, company, "", trusted_law_firm=trusted):
            continue

        firm_display = (
            f"{matched_firm['name_en']} ({matched_firm['name_cn']})"
            if matched_firm
            else company
        )
        category, firm_id = classify_firm_category(company, firms)
        jobs.append(
            {
                "id": stable_id("li", company, title, url),
                "firm_id": firm_id,
                "firm": firm_display,
                "firm_category": category,
                "title": title,
                "location": location or "Hong Kong SAR",
                "experience_text": _extract_experience_hint(title),
                "practice_area": _extract_practice_area(title),
                "posted_date": posted_date,
                "posted_label": posted_date,
                "url": url,
                "source": "linkedin",
                "source_label": "LinkedIn HK",
                "is_live": True,
                "description": f"LinkedIn Hong Kong 实时抓取岗位：{firm_display} — {title}（{location}）。点击原岗位直达查看完整职责与申请要求。",
                "requirements_summary": f"LinkedIn HK 实时抓取 · {location}",
            }
        )
    return jobs


def fetch_linkedin_jobs(firms: list[dict[str, Any]]) -> tuple[list[dict[str, Any]], dict[str, Any]]:
    all_jobs: list[dict[str, Any]] = []
    ok_queries = 0
    rate_limited = False

    for kw in LINKEDIN_QUERIES:
        params = urllib.parse.urlencode(
            {
                "keywords": kw,
                "location": "Hong Kong",
                "f_TPR": "r1209600",  # last 14 days
                "start": "0",
            }
        )
        url = f"https://www.linkedin.com/jobs-guest/jobs/api/seeMoreJobPostings/search?{params}"
        status, body = http_request(
            url,
            headers={
                "Accept": "text/html,application/xhtml+xml,application/xml;q=0.9,*/*;q=0.8",
                "Referer": "https://www.linkedin.com/jobs/search/",
            },
        )
        if status == 200 and body:
            ok_queries += 1
            all_jobs.extend(_parse_linkedin_cards(body, firms))
        elif status in (429, 999):
            rate_limited = True
            break
        time.sleep(0.6)

    meta = {
        "name": "LinkedIn HK",
        "status": "ok" if ok_queries > 0 else ("rate_limited" if rate_limited else "degraded"),
        "fetched": len(all_jobs),
        "queries_ok": ok_queries,
        "queries_total": len(LINKEDIN_QUERIES),
        "note": (
            f"已完成 {ok_queries}/{len(LINKEDIN_QUERIES)} 组香港法律关键词抓取"
            if ok_queries > 0
            else ("遇到 LinkedIn 限流 (HTTP 429)，已保留历史有效岗位" if rate_limited else "本次未获取到响应")
        ),
    }
    log.info("LinkedIn HK: %d jobs (%d/%d queries ok)", len(all_jobs), ok_queries, len(LINKEDIN_QUERIES))
    return all_jobs, meta


# ---------------------------------------------------------------------------
# Source 3: JobsDB HK Search API
# ---------------------------------------------------------------------------

JOBSDB_QUERIES = [
    "paralegal law firm",
    "china legal",
    "junior associate law firm",
    "legal assistant law firm",
]


def fetch_jobsdb_jobs(firms: list[dict[str, Any]]) -> tuple[list[dict[str, Any]], dict[str, Any]]:
    all_jobs: list[dict[str, Any]] = []
    ok_queries = 0
    today_str = now_hkt().strftime("%Y-%m-%d")

    for kw in JOBSDB_QUERIES:
        params = urllib.parse.urlencode(
            {
                "siteKey": "HK-Main",
                "sourcesystem": "houston",
                "where": "Hong Kong",
                "keywords": kw,
                "pageSize": "25",
                "page": "1",
                "locale": "en-HK",
            }
        )
        url = f"https://hk.jobsdb.com/api/chalice-search/v4/search?{params}"
        status, body = http_request(
            url,
            headers={
                "Accept": "application/json",
                "Referer": "https://hk.jobsdb.com/",
            },
        )
        if status != 200 or not body:
            time.sleep(0.4)
            continue

        try:
            payload = json.loads(body)
        except json.JSONDecodeError:
            continue

        ok_queries += 1
        items = payload.get("data") or []
        for item in items:
            title = strip_html(str(item.get("title") or ""))
            advertiser = item.get("advertiser") or {}
            company = strip_html(str(advertiser.get("description") or item.get("companyName") or ""))
            teaser = strip_html(str(item.get("teaser") or ""))
            bullets = " ".join(strip_html(str(b)) for b in (item.get("bulletPoints") or []))
            desc = f"{teaser} {bullets}".strip()
            raw_locs = item.get("locations") or []
            loc_from_list = raw_locs[0].get("label", "") if raw_locs and isinstance(raw_locs[0], dict) else ""
            location = strip_html(str(loc_from_list or item.get("location") or "Hong Kong"))
            job_id = str(item.get("id") or "")
            if not (title and company and job_id):
                continue

            matched_firm = match_firm_metadata(company, firms)
            trusted = matched_firm is not None
            if not is_target_legal_role(title, company, desc, trusted_law_firm=trusted):
                continue

            listing_date = str(item.get("listingDate") or "")[:10] or today_str
            job_url = f"https://hk.jobsdb.com/job/{job_id}"
            firm_display = (
                f"{matched_firm['name_en']} ({matched_firm['name_cn']})"
                if matched_firm
                else company
            )
            category, firm_id = classify_firm_category(company, firms)
            all_jobs.append(
                {
                    "id": stable_id("jdb", company, title, job_url),
                    "firm_id": firm_id,
                    "firm": firm_display,
                    "firm_category": category,
                    "title": title,
                    "location": location or "Hong Kong",
                    "experience_text": _extract_experience_hint(f"{title} {desc}"),
                    "practice_area": _extract_practice_area(f"{title} {desc}"),
                    "posted_date": listing_date,
                    "posted_label": strip_html(str(item.get("listingDateDisplay") or listing_date)),
                    "url": job_url,
                    "source": "jobsdb",
                    "source_label": "JobsDB HK",
                    "is_live": True,
                    "description": desc or f"JobsDB HK 实时抓取岗位：{firm_display} — {title}。",
                    "requirements_summary": f"JobsDB HK 实时抓取 · {location}",
                }
            )
        time.sleep(0.5)

    meta = {
        "name": "JobsDB HK",
        "status": "ok" if ok_queries > 0 else "degraded",
        "fetched": len(all_jobs),
        "queries_ok": ok_queries,
        "queries_total": len(JOBSDB_QUERIES),
        "note": (
            f"已完成 {ok_queries}/{len(JOBSDB_QUERIES)} 组 JobsDB 香港检索"
            if ok_queries > 0
            else "本次 JobsDB API 未返回数据（可能触发 Cloudflare 保护），已保留历史有效岗位"
        ),
    }
    log.info("JobsDB HK: %d jobs (%d/%d queries ok)", len(all_jobs), ok_queries, len(JOBSDB_QUERIES))
    return all_jobs, meta


# ---------------------------------------------------------------------------
# Helpers & Merge Pipeline
# ---------------------------------------------------------------------------

def _parse_relative_date(text: str, fallback: str) -> str:
    lower = text.lower()
    today = now_hkt().date()
    if "today" in lower or "just" in lower:
        return today.strftime("%Y-%m-%d")
    if "yesterday" in lower:
        return (today - dt.timedelta(days=1)).strftime("%Y-%m-%d")
    m = re.search(r"(\d+)\+?\s*day", lower)
    if m:
        days = min(60, int(m.group(1)))
        return (today - dt.timedelta(days=days)).strftime("%Y-%m-%d")
    iso_m = re.search(r"(\d{4}-\d{2}-\d{2})", text)
    if iso_m:
        return iso_m.group(1)
    return fallback


def _extract_experience_hint(text: str) -> str:
    m = re.search(r"(\d+\s*[-–~to]+\s*\d+\s*(?:years?|yrs?|pqe))", text, re.IGNORECASE)
    if m:
        return m.group(1)
    m2 = re.search(r"(\d+\+?\s*(?:years?|yrs?|pqe))", text, re.IGNORECASE)
    if m2:
        return m2.group(1)
    if re.search(r"(junior|entry|fresh|paralegal|assistant|analyst)", text, re.IGNORECASE):
        return "0–2 years / Junior 适配"
    return "未标明（建议核对原 JD）"


def _extract_practice_area(text: str) -> str:
    lower = text.lower()
    tags: list[str] = []
    mapping = [
        ("资本市场 / IPO", r"(capital\s*markets?|ipo|ecm|dcm|listing|prospectus|资本市场|上市|发债)"),
        ("跨境并购 M&A", r"(m&a|merger|acquisition|corporate|并购|公司业务)"),
        ("私募基金 PE/VC", r"(private\s*equity|\bpe\b|fund|venture|私募|基金)"),
        ("银行与金融", r"(banking|finance|loan|credit|restructuring|银行|融资|重组)"),
        ("金融监管与合规", r"(regulatory|compliance|investigation|enforcement|antitrust|合规|监管|反垄断)"),
        ("争议解决 / 仲裁", r"(dispute|litigation|arbitration|争议|诉讼|仲裁)"),
        ("中国业务组", r"(china\s*practice|greater\s*china|prc|中国法)"),
    ]
    for label, pattern in mapping:
        if re.search(pattern, lower):
            tags.append(label)
    return " / ".join(tags[:3]) if tags else "综合公司 / 跨境法律业务"


def load_previous_live_jobs() -> dict[str, dict[str, Any]]:
    if not OUTPUT_PATH.exists():
        return {}
    try:
        data = json.loads(OUTPUT_PATH.read_text(encoding="utf-8"))
    except Exception:
        return {}
    cutoff = (now_hkt() - dt.timedelta(days=14)).strftime("%Y-%m-%d")
    prev: dict[str, dict[str, Any]] = {}
    for j in data.get("jobs", []):
        if not j.get("is_live"):
            continue
        last_seen = str(j.get("last_seen") or j.get("posted_date") or "")
        if last_seen >= cutoff:
            prev[j["id"]] = j
    return prev


def load_curated_channels() -> list[dict[str, Any]]:
    if not CURATED_PATH.exists():
        return []
    return json.loads(CURATED_PATH.read_text(encoding="utf-8"))


def build_dataset(*, offline: bool = False) -> dict[str, Any]:
    firms = load_firms()
    curated = load_curated_channels()
    previous_live = load_previous_live_jobs()
    today_str = now_hkt().strftime("%Y-%m-%d")
    now_str = now_hkt().strftime("%Y-%m-%d %H:%M HKT")

    sources_meta: dict[str, Any] = {}
    live_raw: list[dict[str, Any]] = []

    if offline:
        sources_meta = {
            "workday": {"name": "Workday ATS", "status": "offline", "fetched": 0, "note": "离线模式跳过抓取"},
            "linkedin": {"name": "LinkedIn HK", "status": "offline", "fetched": 0, "note": "离线模式跳过抓取"},
            "jobsdb": {"name": "JobsDB HK", "status": "offline", "fetched": 0, "note": "离线模式跳过抓取"},
        }
    else:
        wd_jobs, wd_meta = fetch_workday_jobs(firms)
        li_jobs, li_meta = fetch_linkedin_jobs(firms)
        jdb_jobs, jdb_meta = fetch_jobsdb_jobs(firms)
        live_raw = wd_jobs + li_jobs + jdb_jobs
        sources_meta = {
            "workday": wd_meta,
            "linkedin": li_meta,
            "jobsdb": jdb_meta,
        }

    # Deduplicate live jobs by canonical id & normalized (firm, title)
    merged_live: dict[str, dict[str, Any]] = {}
    seen_keys: set[str] = set()

    for item in live_raw:
        dedup_key = stable_id("k", item.get("firm", ""), item.get("title", ""), item.get("url", ""))
        if dedup_key in seen_keys:
            continue
        seen_keys.add(dedup_key)

        prev = previous_live.get(item["id"])
        first_seen = prev.get("first_seen", today_str) if prev else today_str
        item["first_seen"] = first_seen
        item["last_seen"] = today_str
        item["is_new"] = first_seen == today_str
        merged_live[item["id"]] = score_job(item, firms)

    # Retain recent live postings (last 14 days) if a source had a temporary hiccup
    for jid, prev_item in previous_live.items():
        if jid in merged_live:
            continue
        dedup_key = stable_id("k", prev_item.get("firm", ""), prev_item.get("title", ""), prev_item.get("url", ""))
        if dedup_key in seen_keys:
            continue
        seen_keys.add(dedup_key)
        prev_item["is_new"] = False
        merged_live[jid] = score_job(prev_item, firms)

    # Score curated official firm channels (clearly labeled as official_channel, non-live)
    scored_channels: list[dict[str, Any]] = []
    for ch in curated:
        ch_copy = dict(ch)
        ch_copy.setdefault("posted_date", today_str)
        ch_copy.setdefault("posted_label", "常年开放官网通道")
        ch_copy.setdefault("first_seen", today_str)
        ch_copy.setdefault("last_seen", today_str)
        ch_copy["is_new"] = False
        scored_channels.append(score_job(ch_copy, firms))

    all_jobs = list(merged_live.values()) + scored_channels
    all_jobs.sort(
        key=lambda x: (
            1 if x.get("is_live") else 0,
            x.get("match_score", 0),
            x.get("posted_date", ""),
        ),
        reverse=True,
    )

    live_count = sum(1 for j in all_jobs if j.get("is_live"))
    s_tier_count = sum(1 for j in all_jobs if j.get("match_tier") == "S")
    red_circle_count = sum(1 for j in all_jobs if j.get("firm_category") == "red_circle")
    intl_count = sum(1 for j in all_jobs if j.get("firm_category") == "international")

    return {
        "meta": {
            "app": "HK Legal Radar",
            "candidate_profile": "PRC Bar + ACCA 13门 · 法务转律所 · 0–2年/无律所经验",
            "target_roles": ["Paralegal", "中国法顾问", "Junior Associate"],
            "updated_at_hkt": now_str,
            "updated_date": today_str,
            "schedule_hkt": "每日 08:30 HKT (00:30 UTC)",
            "sources": sources_meta,
            "stats": {
                "total_entries": len(all_jobs),
                "live_jobs": live_count,
                "official_channels": len(scored_channels),
                "s_tier_count": s_tier_count,
                "red_circle_count": red_circle_count,
                "international_count": intl_count,
                "core_firms_count": len(firms),
            },
        },
        "jobs": all_jobs,
    }


def main() -> int:
    parser = argparse.ArgumentParser(description="Fetch and score HK law firm jobs.")
    parser.add_argument("--offline", action="store_true", help="Skip network requests and rebuild from local curated/cached data.")
    parser.add_argument("--dry-run", action="store_true", help="Run pipeline and print summary without writing output file.")
    args = parser.parse_args()

    dataset = build_dataset(offline=args.offline)
    stats = dataset["meta"]["stats"]
    log.info(
        "Dataset ready: %d total (%d live scraped, %d official channels, %d S-tier)",
        stats["total_entries"],
        stats["live_jobs"],
        stats["official_channels"],
        stats["s_tier_count"],
    )

    if args.dry_run:
        print(json.dumps(dataset["meta"], ensure_ascii=False, indent=2))
        return 0

    OUTPUT_PATH.parent.mkdir(parents=True, exist_ok=True)
    OUTPUT_PATH.write_text(
        json.dumps(dataset, ensure_ascii=False, indent=2) + "\n",
        encoding="utf-8",
    )
    log.info("Wrote %s", OUTPUT_PATH)
    return 0


if __name__ == "__main__":
    sys.exit(main())
