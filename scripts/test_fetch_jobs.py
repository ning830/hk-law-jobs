#!/usr/bin/env python3
"""Unit tests for HK Legal Radar fetch_jobs.py (stdlib unittest only)."""

import unittest
from pathlib import Path
import sys

sys.path.insert(0, str(Path(__file__).resolve().parent))
import fetch_jobs as fj


class TestHKLegalRadar(unittest.TestCase):
    def setUp(self) -> None:
        self.firms = fj.load_firms()

    def test_sixteen_core_firms_loaded(self) -> None:
        self.assertEqual(len(self.firms), 16)
        red = [f for f in self.firms if f["category"] == "red_circle"]
        intl = [f for f in self.firms if f["category"] == "international"]
        self.assertEqual(len(red), 8)
        self.assertEqual(len(intl), 8)

    def test_role_filtering(self) -> None:
        self.assertTrue(fj.is_target_legal_role("Corporate Paralegal (China Practice)", "Clifford Chance", trusted_law_firm=True))
        self.assertTrue(fj.is_target_legal_role("中国法顾问 / China Legal Consultant", "方达律师事务所", trusted_law_firm=False))
        self.assertFalse(fj.is_target_legal_role("Senior Associate (6+ PQE)", "Linklaters", trusted_law_firm=True))
        self.assertFalse(fj.is_target_legal_role("IT Support Engineer", "Skadden", trusted_law_firm=True))
        self.assertFalse(fj.is_target_legal_role("Paralegal", "Random Logistics Co Ltd", "warehouse shipping", trusted_law_firm=False))

    def test_scoring_differentiation(self) -> None:
        s_tier_job = fj.score_job(
            {
                "firm": "竞天公诚律师事务所 (Jingtian & Gongcheng LLP)",
                "title": "Capital Markets Paralegal (HK IPO · China Practice)",
                "description": "PRC Bar preferred, ACCA / financial verification for HK IPO prospectus, 0-2 years in-house transition welcome.",
                "experience_text": "0-2 years",
                "practice_area": "HK IPO / Capital Markets",
            },
            self.firms,
        )
        self.assertEqual(s_tier_job["match_tier"], "S")
        self.assertGreaterEqual(s_tier_job["match_score"], 90)
        self.assertFalse(s_tier_job["requires_pcll_or_hk_bar"])

        cautious_job = fj.score_job(
            {
                "firm": "Some Local Solicitors LLP",
                "title": "Junior Associate (Litigation)",
                "description": "HK admitted solicitor with PCLL essential, 4+ years PQE in civil litigation.",
                "experience_text": "4+ PQE",
                "practice_area": "Litigation",
            },
            self.firms,
        )
        self.assertLess(cautious_job["match_score"], s_tier_job["match_score"])
        self.assertTrue(cautious_job["requires_pcll_or_hk_bar"])
        self.assertGreater(len(cautious_job["risk_flags"]), 0)

    def test_linkedin_card_parsing(self) -> None:
        sample_html = """
        <li>
          <div class="base-card base-search-card">
            <a class="base-card__full-link" href="https://hk.linkedin.com/jobs/view/corporate-paralegal-123456?trk=abc"></a>
            <h3 class="base-search-card__title">Corporate Paralegal - Capital Markets</h3>
            <h4 class="base-search-card__subtitle">Latham &amp; Watkins</h4>
            <span class="job-search-card__location">Hong Kong SAR</span>
            <time datetime="2026-12-06">Today</time>
          </div>
        </li>
        """
        jobs = fj._parse_linkedin_cards(sample_html, self.firms)
        self.assertEqual(len(jobs), 1)
        self.assertEqual(jobs[0]["firm_id"], "latham")
        self.assertEqual(jobs[0]["firm_category"], "international")
        self.assertEqual(jobs[0]["posted_date"], "2026-12-06")
        self.assertTrue(jobs[0]["is_live"])


if __name__ == "__main__":
    unittest.main()
