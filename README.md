# HK Legal Radar — 香港律所每日招聘聚合雷达

覆盖**香港红圈内所分所**与**英美魔术圈 / 华尔街外所**的每日招聘聚合网站，专为 **「PRC Bar + ACCA 13门全科 · 企业法务转律所 · 0–2年/无律所经验」** 背景定制，聚焦 **Paralegal / 中国法顾问 / Junior Associate** 岗位。

在线访问地址（启用 GitHub Pages 后）：  
**https://ning830.github.io/hk-law-jobs/**

---

## 核心功能

1. **每日 08:30 HKT 自动抓取（零第三方依赖 Python）**
   - 脚本 [`scripts/fetch_jobs.py`](scripts/fetch_jobs.py) 仅使用 Python 3 标准库，无需安装任何 pip 包：
     - **Workday ATS JSON API**：直连多家英美外所香港招聘端口
     - **LinkedIn HK Guest Jobs API**：按香港法律关键词（Paralegal / China Legal / PRC Legal / Junior Associate）抓取
     - **JobsDB HK API**：检索香港律所初级法律岗位
   - 自动去重、过滤高 PQE/非法律噪音、保留最近 14 天有效岗位，并内置 16 家核心律所官网直达通道作为兜底基线。
   - 由 [`.github/workflows/daily-update.yml`](.github/workflows/daily-update.yml) 每日 `00:30 UTC`（即 **08:30 HKT**）自动运行并同步部署到 GitHub Pages。

2. **PRC Bar + ACCA 13门 匹配度评分引擎（0–100 分）**
   - **角色切入契合度（30分）**：优先 Paralegal / 中国法顾问 / Junior Associate
   - **PRC Bar 与中国业务（25分）**：识别中国法、China Practice、普通话/双语与红圈所背景
   - **ACCA 13门财务协同（20分）**：识别港股 IPO、招股书核查（Verification）、发债、并购 PE、审计财税与金融监管
   - **法务转型 & 0–2年友好度（15分）**：识别初级/无律所经验友好岗位，并对标注强制要求 PCLL / 香港执业资格的岗位自动预警
   - **目标律所层级（10分）**：红圈内所与英美顶级外所加权

3. **个人投递追踪看板（本地持久化 + 备份导出）**
   - 支持**看板视图（Kanban）**与**清单表格**切换（待投递 → 已投递 → 笔试/面试 → Offer → 归档）
   - 记录投递日期、跟进提醒日期、HR/猎头联系人与面试复盘笔记
   - 支持一键**导出/导入 JSON 备份**以及**导出 Excel 兼容 CSV**

4. **手动录入岗位（实时计算匹配度）**
   - 遇到公众号、猎头微信或校友内推 JD，随时点右上角「+ 手动录入岗位」粘贴原文，页面前端实时算出 5 维匹配度与风险预警，并一键同步进追踪看板。

5. **16 家核心律所直达库**
   - **红圈内所香港分所（8家）**：金杜 KWM、方达、中伦、君合、竞天公诚、海问、汉坤、通商
   - **英美外所香港分所（8家）**：Clifford Chance、Linklaters、Freshfields、A&O Shearman、Latham & Watkins、Skadden、Kirkland & Ellis、Herbert Smith Freehills
   - 每家均附双证适配指数、法务转型切入策略、官网招聘页 + LinkedIn + JobsDB 直达入口。

6. **端到端 AES-256-GCM 访问密码保护 + 防搜索收录**
   - 部署时由 [`scripts/encrypt_site.mjs`](scripts/encrypt_site.mjs) 使用 GitHub Secret `SITE_PASSWORD` 将整站页面与数据加密为 `dist/vault.enc.json`（`PBKDF2-SHA256` 210,000 次迭代 + `AES-256-GCM`），同时输出 `robots.txt` 与 `noindex` 阻止搜索引擎收录。
   - 若未设置 `SITE_PASSWORD`，工作流会自动拦截明文部署并仅展示提示页。

---

## 本地运行与测试

```bash
# 1. 运行零依赖单元测试（抓取 + Web Crypto 加密）
python3 scripts/test_fetch_jobs.py
node scripts/test_encrypt_site.mjs

# 2. 执行抓取并更新 docs/data/jobs.json（可选 --offline 仅重算本地基线）
python3 scripts/fetch_jobs.py

# 3. 本地预览静态页面
python3 -m http.server 8000 --directory docs
```
