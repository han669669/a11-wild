# Project Progress and Handoff

Durable state tracker for `a11-wild`. Any agent resuming after a context wipe should read `AGENTS.md`, `docs/onboarding.md`, this file, and the newest plan in `docs/plans/` before taking action.

**Last updated:** 17-12-2026 SGT
**Active branch:** `main` (no open PRs or open issues; fork and upstream synced at `28a459b`)
**Active plan:** `docs/plans/2026-12-09-1600-feat-v4-reference-remake-plan.md`
**Live deployed baseline:** `main` (`PRs #88–#100` merged and deployed to AWS, `rulesVersion: 2026-12-10.1`, deploy probes passing)

---

## Completed Tracks

### 1. Golden Engine v2 Port & Isolated Engine v4 Foundation (`PRs #88–#89`)
- Ported all 6 remaining `a11-adgen` Python pixel scripts (`lock_measure`, `print_patch`, `paper_clean`, `detail_merge`, `patch_merge`, `tone_match`) + `headline.logo_check` into `services/pixels/` and wired them through Lambda, API, and MCP.
- Ported creative guides (`creative-playbook.md`, `render-checklist.md`, `taste-seed.md`, `canon-seed.json`, `docs/guides/{writer,critic,art-director}.md`).
- Built isolated Engine v4 (`V4_SWIPE` DynamoDB store + `v4-swipe/` S3 prefix, `v4_swipe_search`, `v4_swipe_get`, `scripts/import-v4-swipe.mjs`) and ingested all 544 static ads + linked logos into AWS with zero leakage into v1/v2/v3 `swipe_search`.

### 2. Graphic-Native Engine v4 & Reference Remake (`PRs #90–#100`)
- **`PR #90`–`#95`:** Rebuilt Engine v4 as a graphic-native code layout engine (`layout_build` in `services/pixels/graphic_layout.py`, zero image-model calls; `render_submit` and `skeleton_make` refuse v4), added dash ban across all engines, measured real pixels under `type_set`, hardened cutout edges/shadows/logo spacing, and removed decorative pointer lines, dots, and accent rules.
- **`PR #96`–`#100`:** Tagged all 544 references in `services/api/src/taste/v4-swipe-tags.ts` (298 buildable honestly), wired reference-remake selection by kind of thought, required `carries` on remake ideas (`rulesVersion: 2026-12-10.1`), added plain-copy pass, normalised whole prices with cents, enforced circle-edge clearance (`>= 3%`), and centred letters (not line boxes) inside pills and panels.
- **Code review transition (09-12-2026):** Greptile replaced Devin Review across all repositories (`AGENTS.md` section 7).

---

## On the Table Right Now

- **Engine v4 outreach batches:** Live prospect and batch state is private (never kept in this public repo). Run `outreach_next`, `outreach_state`, and `batch_get` (with any returned `batchId`) through the live `a11-wild` MCP server to see which brands are waiting for fresh drafts, owner picks, or finals (`layout_build({ fromId })`).
- **Outreach CRM syncs:** Apply owner workbook updates via `outreach_load` following the row-targeted diff rules in `docs/pitfalls-and-conventions.md` (zero audit jargon in UI fields; workflow state untouched).
- **No other feature work is currently queued** unless directed by the owner.

---

## Key Rules for Any Incoming Agent

- Start with `npm ci && npm run doctor` (`docs/onboarding.md`) to verify local tools, AWS sign-in, and the live `<PublicOrigin>/mcp` address.
- Connect to the live `a11-wild` MCP server (`<PublicOrigin>/mcp`, OAuth 2.1 + PKCE, one-time owner approval on the dashboard). Never mix in legacy `a11-adgen` servers.
- Run `npm run check` before every push; fix real findings until Greptile reports 0 new issues on the newest commit.
- Update this file at every major milestone, PR merge, deploy, or pause boundary.
