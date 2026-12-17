# Agent onboarding and handover

Zero-context setup guide for any AI agent (Claude Code, Codex, Cursor, Windsurf, Devin) or human engineer picking up `a11-wild`. Read `AGENTS.md` first for the rules, then run this checklist.

## 1. Minute-1 readiness check

Run from the repository root:

```bash
npm ci
npm run doctor
npm run check
```

- `npm run doctor` is read-only. It checks Node.js, installed dependencies, Python pixel packages, Docker, git remotes, GitHub CLI (`gh`), AWS CLI login, and (when signed in to AWS) prints your local `<PublicOrigin>` and `<PublicOrigin>/mcp` addresses from CloudFormation without committing anything.
- `npm run check` runs ESLint, TypeScript typecheck, Vitest, the web build, CDK synth, and the public-repository leak check (`npm run check:public`).

## 2. Local toolchain prerequisites

| Tool | Required for | How to verify |
|---|---|---|
| Node.js `>= 22` and npm | All API, web, CDK, and test commands | `node -v` |
| Python `3.10+` with `Pillow`, `numpy`, `opencv-python` | `services/pixels` Python tests and `npm run bench:check` | `python3 -c "import PIL, numpy, cv2"` |
| AWS CLI v2 | Checking live stacks, DynamoDB inspection, manual CDK deploy, discovering `<PublicOrigin>` | `aws --version` |
| GitHub CLI (`gh`) | Opening/checking PRs and Actions runs | `gh auth status` |
| Docker | Only needed when running a manual `cdk deploy` (builds `services/pixels` container); GitHub Actions deploys run on the Avrea runner | `docker info` |

## 3. AWS sign-in (no static keys)

Never store or ask for static AWS access keys. Use short-lived browser sign-in (auto-rotates for up to 12 hours):

```bash
aws login --profile a11-wild
# or on a headless / remote machine:
aws login --remote --profile a11-wild
```

Verify the active session:

```bash
aws sts get-caller-identity --profile a11-wild
```

To print the live studio and MCP addresses locally (never commit or paste them into public issues or PRs):

```bash
npm run doctor -- --profile a11-wild
```

## 4. Connecting any MCP client to the live studio

The studio exposes a standard stateless Streamable HTTP MCP server at `<PublicOrigin>/mcp` using OAuth 2.1 + PKCE through Cognito.

1. Point your agent's MCP configuration at `<PublicOrigin>/mcp` (from `npm run doctor` or the owner's private handover sheet).
2. Complete the OAuth browser sign-in with the owner's Cognito account.
3. The first time a new MCP client connects, it enters a pending state until the owner clicks **Approve** once on the studio dashboard.
4. Confirm the connection by calling `rules_get` (for example `{ "role": "main", "kind": "v4" }`).

Always connect to the `a11-wild` MCP server. Never mix in legacy `a11-adgen` servers.

## 5. Where every account, key, and private asset lives

This repository is public. Live URLs, account IDs, Cognito pool IDs, emails, phone numbers, client links, and prospect spreadsheets are never stored here (`npm run check:public` blocks them).

| Asset | Where it lives | Notes for agents |
|---|---|---|
| Parallel and fal API keys | AWS SSM Parameter Store (`/a11-wild/keys/parallel`, `/a11-wild/keys/fal`) | Server-side only. Agents never need these keys locally. |
| Cost / notice email | AWS SSM Parameter Store (`/a11-wild/alert-email`) | Used by SNS and AWS Budgets. |
| AWS deploy credentials | GitHub Actions OIDC (`AWS_DEPLOY_ROLE_ARN` secret + `AWS_REGION` variable) | Merge to `main` deploys automatically via `.github/workflows/deploy.yml` on the Avrea runner. |
| Code review bot | Greptile GitHub App | Must finish with 0 new issues on the newest commit before merge (`AGENTS.md` section 7). |
| Owner dashboard & MCP sign-in | Amazon Cognito (`A11WildStudio` stack) | Invitation-only (`npm run user:invite`). |
| Outreach prospect workbook | Owner's private spreadsheet (`master-prospects-OUTREACH.xlsx`) | Provided privately by the owner per update; loaded via `outreach_load`. Never commit it. |
| Private handover sheet | Held by the owner off-repo (password manager / private notes) | Holds exact live URL, AWS profile/Region, DynamoDB table name, and standing owner preferences. |

## 6. Seeing what is on the table right now

Because live prospects, batches, and owner picks are private, check live studio state through MCP on minute 1 instead of expecting it in git:

1. `rules_get` — read the active house rules and current `rulesVersion`.
2. `outreach_next` — see which outreach brand is waiting for drafts, a pick, or a final (and its `batchId`).
3. `outreach_state` — see current prospect counts by stage.
4. `batch_get` / `brand_list` — inspect an active batch (using a `batchId` from `outreach_next`) or list saved brands.

For code and roadmap state, read `docs/progress.md` and the newest plan file in `docs/plans/`.

## 7. Git and pull request workflow

- Work on a focused branch (`feat/`, `fix/`, `docs/`, `chore/`, `ci/`). Never push development commits directly to `main`.
- When working from a fork, keep `origin` pointed at the fork and `upstream` pointed at the main repository (`hanlinC/a11-wild`). Fast-forward `main` from `upstream/main` and push `origin/main` after each merge.
- Run `npm run check` before every push. Include a **Security check** line in every PR body.
- Fix real bugs and security findings until Greptile reports 0 new issues on the newest commit.
