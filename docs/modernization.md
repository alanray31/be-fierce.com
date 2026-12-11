# Be Fierce modernization: batch 1 report

Repository `alanray31/be-fierce.com` · branch `feature/modernization-batch1` · December 9, 2026

This work first went to `alanray31/awsrepo` (PR #5, now closed). Discovery then found that the deploy role
trusts only this repository, which also holds the site, the NFL backend and the `infra/` Terraform, so it
was moved here and wired into the existing pipeline.

## Summary

Batch 1 delivers the new design system, the cinematic homepage, About, Privacy and
Accessibility pages, and **Fierce Polly**, a complete 3D endless platform game. Source is in
`web/`; its build is committed in `site/` and listed in `deploy.json`, so the existing GitHub OIDC
pipeline deploys it on merge. **Nothing has been deployed and no AWS or Terraform change has been
made.** The NFL Predictor redesign is batch 2.

## Discovery

| Item | Finding |
|---|---|
| Repository | `alanray31/be-fierce.com`: `site/` (live files), `backend/nfl-predictor/` (Lambda), `infra/` (Terraform), `scripts/deploy.py` and `deploy.json`. Every push to `main` deploys through `deploy.yml` |
| AWS identity | Account `856551316572`, IAM user `alanray`, approved for this work |
| Terraform | `infra/` with state at `tfstate-856551316572-us-east-1/be-fierce.com/terraform.tfstate`: deploy role, certificate and renewal records, www redirect function, archive bucket. The site bucket and CloudFront `E6YH1B970LP8F` are not managed by Terraform (documented in the README) |
| Hosting | CloudFront with OAC to S3; folder pages work because `nfl` and `nfl/` are stored as objects. Generated pages use the same pattern |
| Live homepage | Personal portfolio; its content now lives at `/about/` with the same photos |
| Polly | Original Polly is a hairless cat. Classic game at `/image/index.html`, kept unchanged |
| Contact | `befiercesports@gmail.com`, already published on the classic Polly page, is used for the new Contact section |

## What was built

**Design system** (`src/styles/tokens.css`, `base.css`): obsidian, graphite, silver, the
maroon of the original FIERCE SPORTS mark, electric orange and red accents; self-hosted Bebas
Neue and Inter; spacing, radius and motion tokens with reduced-motion overrides; shared nav
with mobile menu, buttons, cards, skeletons and footer as build-time partials.

**Homepage**: full-screen hero with three parallax layers (light beams, stadium silhouette
and light towers, the foreground logo), canvas embers that pause off-screen, a vector
emblem and metallic wordmark with entrance animation and cursor tilt on desktop. Sections:
NFL Predictor (live upcoming matchups from `/nfl/data.json`, loaded only when the section
nears view, with feed age and model version, and a clear message if the feed is down);
Fierce Polly (interactive Polly that tracks the pointer and jumps on tap, an animated
gameplay strip, your real best score); ecosystem cards; community (personal bests and
achievements from this device; leaderboards marked "Coming soon" with no invented data);
footer. No player counts, testimonials or statistics are invented.

**Fierce Polly**: see `web/README.md` for controls, generation, worlds, scoring
and performance design. Seven worlds, moving platforms, bridges, hills and valleys, four
power-ups, seven original enemy types, spikes, checkpoints, 3 lives, combos, ten
achievements, four unlockable looks, start, pause, confirm-restart, game-over and settings
screens, keyboard, mouse camera and multi-touch controls, sound, vibration, quality presets
and full screen.

## Tests executed (all passing)

| Suite | Result |
|---|---|
| TypeScript strict type check | Pass |
| Course generator: 200 seeds × 57 chunks (1.5 world cycles) | 19,000 chunks, 119,764 required platforms, 0 unreachable |
| Physics bot: the real integrator jumps every hop of 25 seeds × 3.5 km, both ends of every moving platform | 9,868 hops, 0 failures |
| Physics: max allowed gap at every world gravity; over-long gap fails; step-up; walls; riding movers | Pass |
| NFL preview helpers | Pass |
| Playwright desktop + Pixel 7 (26 tests, against the whole `site/` folder): every page loads with no console errors and no horizontal overflow; homepage never requests Three.js; live matchups render; feed outage handled; links resolve; keyboard reach; mobile menu; reduced motion stops the animation loop; game start, movement, jump, scoring; pause, resume and confirmed restart; two-finger touch play without page scroll | 26 passed, 6 skipped (device-specific) |
| Long session: 70 chunks (3.5 km) through all 7 worlds | Chunk window stays 4–5; geometries 41 → 73 (first use of each world's models); no texture growth; no errors |
| `npm audit` | 0 vulnerabilities (vitest upgraded to 5.1.2, released Nov 25) |
| `actionlint`, Checkov (GitHub Actions) | Pass (136 checks, 0 failed) |
| `shellcheck` on deploy scripts | Pass |
| Repository checks: `deploy.py check`, 90 Python tests (including the link checker over every deployed page), `trivy fs` secrets and misconfiguration, `actionlint`, `shellcheck` | Pass. `terraform validate` runs in CI; Terraform could not be downloaded here, and no `.tf` file changed |

## Measurements (local production build, Lighthouse 12, headless Chrome, no GPU)

| Page | Mobile perf / a11y / BP / SEO | Desktop | LCP (mobile) | CLS | TBT |
|---|---|---|---|---|---|
| `/` | 100 / 100 / 100 / 100 | 100 / 100 / 100 / 100 | 1.5 s | 0–0.05 | 0–60 ms |
| `/about/` | 99 / 100 / 100 / 92* | 100 / 100 / 100 / 92* | 1.7 s | 0.05 | 0 ms |
| `/fierce-polly/` | 88 / 100 / 100 / 100 | 70 / 100 / 100 / 100 | 2.5 s | 0 | 370 ms / 18.5 s |

\*Measured before `robots.txt` was added; that was the only SEO failure.
Photos were stubbed in this environment, so `/about/` LCP on the live site will depend on the
existing 977 KB `alan-hero.jpeg`.

The game's desktop TBT comes from WebGL running in software (SwiftShader) in this sandbox,
which has no GPU; frame rates here (about 30 FPS at reduced resolution) say nothing about real
devices. **Game performance on real iPhone, iPad, Android and desktop hardware has not been
measured yet.** Homepage JS: about 12 KB gzipped; Three.js chunk (game only): 124 KB gzipped.

## Infrastructure

No change is needed to ship batch 1: the deploy role already allows writing any key except
`nfl/data.json`. Still open from the README (not done, needs an approved Terraform plan or console change):
`www.be-fierce.com` alias, certificate and redirect function on the distribution, 403/404 to `/Error.html`,
a response headers policy (CSP in report-only first), removing the unused origin, S3 Block Public Access,
and bringing the distribution and site bucket into Terraform with `import` blocks.

Estimated incremental AWS cost: about 1.4 MB more storage and roughly 140 KB gzipped transfer per game
visit. Under $1 a month at current traffic. No new services.

## Security findings

* Publicly reachable through CloudFront today, though not linked from the site: a 28 MB AWS
  SysOps course PDF in `image/`, the NFL predictor release source and deploy script under
  `assets/Be fiercely/`, root `deploy.sh` and `README.txt`, old HTML backups. Recommend
  removing them from the live bucket; copies are already in the archive (needs approval: it deletes from the site bucket).
* `alanray` is a long-lived IAM user with administrator access; turn on MFA for it if it isn't already.
* The new pages make no third-party requests and store only game records in
  `localStorage`. No secrets in the code; the test fixture is labelled test data.

## Imagery audit

| Asset | Status |
|---|---|
| `image/Befierce` (FIERCE SPORTS logo, 985×1309 JPEG with diagonal text) | Kept; its palette and wordmark inspired a new vector emblem. The original stays in the bucket |
| `assets/alan-hero.jpeg` 977 KB, `alan-profile.jpeg` 270 KB, `maggie.jpeg` 325 KB | Used on `/about/` with dimensions and lazy loading. **Recommend** AVIF/WebP versions at 640/1280 px (needs the originals; not converted here) |
| `image/IMG_045x.jpeg`, `BrooksSlab1`, `Mahommesrc`, `JudeA` (8.4 MB) | Not used by the new pages. The large ones should be resized if still used by `/image/index.html` |
| New | `brand/emblem.svg`, inline SVG scenery and Polly, `img/og-home.png`, `img/og-polly.png` (original, generated in code) |

## Production readiness

Blockers cleared: approved AWS identity (`alanray`), the right repository and pipeline, contact address,
CI coverage for the new code. **Remaining before release:** your approval to merge (merging deploys to the
live site) and a play test on real devices (iPhone Safari, Android Chrome, a desktop GPU), which can't
be done from this environment.

## Rollback

Revert the merge commit and merge the revert: the pipeline restores the previous `index.html`. Files the
batch added (`about/`, `fierce-polly/`, `static/` and so on) stay in S3 but are no longer linked. S3
versioning keeps every earlier object version.

## Batch 2 backlog

1. NFL Predictor redesign on the shared design system: matchup explorer with comparison
   charts, QB and injury impact, weather, calibration and Brier/log-loss views from data
   already in `data.json`. Keep the model, the data and the history unchanged.
2. The infrastructure items above, through a reviewed Terraform plan.
3. Responsive AVIF/WebP photos; staging environment; Lighthouse CI.
4. Game: configurable key bindings, gamepad, optional music, an accessible assist mode, and
   a server-validated leaderboard only if wanted (rate-limited, verified scores marked).

## Batch 1.1 (December 11, 2026)

- Merged the open work into `main`: this batch, the professor portal (#8, code and Terraform only; its Lambda is not in
  `deploy.json` until the Terraform apply creates it) and the shared Stripe key for the app (#14; the IAM read access
  takes effect only when the Terraform is applied).
- Homepage: Fierce Polly plays in place; Fierce Baller, NFL email alerts and the family photos from the previous
  homepage are carried over (photos on `/about/`).
- NFL Predictor: one section group at a time with a drop-down, a next-kickoff countdown, "Beat the model" pick'em,
  QB scenarios folded into each card, Fierce Baller playable at the bottom.
- Tests: 42 browser tests (desktop and phone), including Fierce Baller on keyboard and touch, Fierce Polly on the
  homepage, and the predictor's drop-down and pick'em, run against a trimmed copy of the live feed.
