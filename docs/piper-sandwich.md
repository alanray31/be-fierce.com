# Piper Sandwich

Piper's peanut butter and jelly brand on be-fierce.com: a landing page, the recipe blog and the Piper Sandwich
Shop. Keytouch.me links to it from a feature card on its homepage (branch `feature/piper-sandwich-card` in
`alanray31/keytouch.me`).

**Status: preview.** Every product is a draft. Checkout is off. No photo of Piper is published.

| Route | Source | What it is |
|---|---|---|
| `/piper-sandwich/` | `web/piper-sandwich/index.html` | Brand landing page |
| `/piper-sandwich/recipe/` | `web/piper-sandwich/recipe/`, `web/src/piper/recipe.ts` | "How to Make a Piper Sandwich": checklist, steps, allergens, hygiene, variations, gallery, FAQ, print layout |
| `/piper-sandwich/shop/` | `web/piper-sandwich/shop/`, `web/src/piper/shop.ts` | Piper Sandwich Shop: products, quantities, cart, checkout |
| `/piper-sandwich/order/` | `web/piper-sandwich/order/`, `web/src/piper/order.ts` | Order confirmation after Stripe Checkout |
| `/piper-sandwich/config.json` | `site/piper-sandwich/config.json` (hand-written) | The shop API address. Empty means preview mode |
| Shop API | `backend/piper-shop/`, `infra/piper-shop.tf` | Lambda: catalog, checkout, webhooks, inventory |

## How it fits together

```
Browser (be-fierce.com/piper-sandwich/shop/)
  | GET  /products            prices + stock (server's catalog.json + DynamoDB)
  | POST /checkout {sku,qty}  server prices it, reserves stock, creates Stripe Checkout Session
  v
Lambda piper-shop-staging (function URL, reserved concurrency 5)
  |-- DynamoDB piper-shop-staging   stock, orders, idempotency keys, processed events, rate counters
  |-- Secrets Manager be-fierce/piper-shop/staging   {"stripe_key": "sk_test_...", "webhook_secret": "whsec_..."}
  |-- CloudWatch logs (30 days, no customer data) + alarms (optional SNS topic)
  ^
Stripe (TEST mode) --> POST /webhook  checkout.session.completed / expired / async_payment_*  (signature checked)
```

It reuses what the site already has: the S3 bucket and CloudFront distribution, the GitHub deploy workflow,
the `web/` build, and the same Lambda function URL pattern as the Fierce Baller app API (`infra/app.tf`).
No API Gateway, no new bucket, no new distribution, no new repository and no new Terraform state.

### Safety switches (in code, not just settings)

- `CHECKOUT_MODE` must be `test`, or checkout answers "not taking orders yet". The Terraform default is `disabled`.
- The function accepts only `sk_test_` or `rk_test_` keys and refuses live webhook events. **Taking real orders
  needs a reviewed code change**, made only after the production readiness checklist below is complete.
- Drafts have no price outside test mode. `test_price_cents` and `test_stock` in `catalog.json` are placeholders.

### Security

| Requirement | How |
|---|---|
| Server-side price validation | Browser sends only `{sku, qty}` plus a checkout key. Prices come from `catalog.json` inside the Lambda package. Extra fields are rejected. Stripe's `amount_total` is compared with the stored order on every webhook |
| Verified webhook signatures | HMAC-SHA256 over `t.body`, constant-time compare, 5-minute tolerance, any `v1` may match |
| Idempotent orders | One checkout key per cart reuses one session; Stripe `Idempotency-Key` per order; processed event ids stored; every status change is a conditional DynamoDB transaction, so replays never move stock twice |
| Inventory | Stock is reserved at checkout in one transaction (all or nothing), returned on `expired` and `async_payment_failed`; a payment that arrives after expiry takes stock again or is flagged `refund_needed` with an alarm |
| Least privilege | Role can only read/write items in its own table, read its own secret, write its own logs |
| Secrets | Secrets Manager only. Never in Git, Terraform, `site/` or logs |
| Input validation, rate limits | Strict SKU, quantity, body-size and session-id checks; per-client limits per minute (checkout 10, order 60, products 120) keyed by a salted hash, never the raw IP; reserved concurrency 5 |
| Card data | Never touched. Stripe Checkout hosts payment |
| Logs | Order ids, event types, counts and amounts only. Tests assert no key, secret, IP or email is logged |
| Customer data | No accounts. No names, emails or addresses stored; nothing about children is collected |
| Admin access | No admin web page. `scripts/piper_inventory.py` runs in CloudShell as IAM user `alanray`, checks the account id, refuses root, and is a dry run unless `--execute` |

## Deploy to staging

Do these in order, in CloudShell, signed in as IAM user `alanray` in account 856551316572 (us-east-1).

1. **Preflight.** `aws sts get-caller-identity` must show account `856551316572` and `user/alanray`. Stop if not.
2. **Merge the site branch only when you want the pages live.** Merging `feature/piper-sandwich` to `main` deploys
   the pages through the existing Deploy workflow, in preview mode (no API, checkout closed). This is a production
   deployment of the pages.
3. **Infrastructure (needs your approval).**
   ```bash
   cd be-fierce.com
   python3 scripts/package_piper_shop.py
   terraform -chdir=infra init
   terraform -chdir=infra fmt -check && terraform -chdir=infra validate
   terraform -chdir=infra plan -out=piper.tfplan            # review: only piper-* resources should be added
   ./scripts/terraform-apply.sh                              # or: terraform -chdir=infra apply piper.tfplan
   ```
   Creates: 1 DynamoDB table, 1 secret (empty), 1 Lambda + function URL, 1 IAM role, 1 log group, 3 alarms and
   1 log metric filter. It changes nothing that exists.
4. **Secret.** In the Stripe Dashboard, switch to **Test mode**. Create a restricted key with Checkout Sessions write.
   Add a webhook endpoint at the `piper_shop_webhook_url` output for `checkout.session.completed`,
   `checkout.session.expired`, `checkout.session.async_payment_succeeded` and `checkout.session.async_payment_failed`.
   Then in Secrets Manager set `be-fierce/piper-shop/staging` to
   `{"stripe_key": "rk_test_...", "webhook_secret": "whsec_..."}`.
5. **Test stock.** `python3 scripts/piper_inventory.py seed-test` (dry run), then add `--execute`.
6. **Turn on test checkout.** `terraform -chdir=infra apply -var piper_checkout_mode=test` (plan first).
7. **Point a staging page at it.** Put the `piper_shop_api_url` output in `site/piper-sandwich/config.json` on a
   branch and test from a local preview (`npx vite preview --outDir ../site`). Putting it on `main` would make the
   public page use the test-mode shop; only do that if you want visitors to see Stripe test checkout.
8. **Check.** `curl $API/health` returns `{"mode": "test", "configured": true}`. Pay with card 4242 4242 4242 4242.
   Use `stripe trigger checkout.session.expired` or let a session lapse to see stock come back.

### Environment variables (Lambda, set by Terraform)

| Name | Value |
|---|---|
| `TABLE_NAME` | `piper-shop-staging` |
| `SECRET_ID` | `be-fierce/piper-shop/staging` |
| `CHECKOUT_MODE` | `disabled` (default) or `test` |
| `SITE_URL` | `https://be-fierce.com` (Stripe success and cancel pages) |

Terraform variables: `piper_checkout_mode`, and `piper_alarm_topic_arn` (optional existing SNS topic encrypted with
a customer managed key; without it the alarms show in the CloudWatch console only).

### Rollback

- **Pages:** revert the merge commit on `main`; the Deploy workflow republishes the previous files. To hide only
  the nav link, revert `web/src/partials/nav.html` and run `npm --prefix web run build:site`.
- **Checkout:** `terraform -chdir=infra apply -var piper_checkout_mode=disabled` (instant: checkout closes,
  catalog stays readable). Or empty `site/piper-sandwich/config.json` to put the page back in preview mode.
- **API:** set the Lambda's reserved concurrency to 0 to stop all traffic immediately.
- **Infrastructure:** the table has deletion protection and point-in-time recovery. Removing the resources is a
  deliberate, approved change: turn off deletion protection, then remove `infra/piper-shop.tf`, plan and apply.
- **Keytouch card:** revert the `feature/piper-sandwich-card` merge in `alanray31/keytouch.me`.

### Estimated AWS cost (staging, light testing)

| Item | Estimate |
|---|---|
| Lambda, function URL | $0 (well within the free tier at test volumes) |
| DynamoDB on-demand + PITR | under $0.25/month for a table this small |
| Secrets Manager | $0.40/month per secret |
| CloudWatch alarms | $0.30/month (3 standard alarms); logs a few cents |
| **Total** | **about $1/month**. Stripe test mode is free; live card payments would pay Stripe's standard per-transaction fee |

## Images

### Approved for the public site now

Original illustrations in `web/public/piper-sandwich/img/` (SVG, no people, no metadata): `hero-sandwich`,
`classic`, `strawberry`, `grape`, `two-pack`, `party-pack`, and `step-1` to `step-6` for the recipe steps.

### Still needed (photo slots)

No reference photo of Piper arrived with the brief, and no approved image-generation tool was available, so no
photo of Piper was generated or published. Each slot shows an illustration until its photo is approved.
Slots are marked `data-slot="..."` in the HTML.

| Slot | Where | Shot |
|---|---|---|
| `piper-spreading` | Home "Meet the sandwich maker", recipe gallery | Piper spreading peanut butter on bread |
| `piper-jelly` | Recipe gallery | Piper adding jelly to the sandwich |
| `piper-presenting` | Recipe header, recipe gallery | Piper proudly presenting the finished sandwich |
| `product-sliced` | Recipe gallery; product cards | Professional product photo of a sliced PB&J |

Prompts (use with the original photo as the identity reference, in an approved tool):

- *Shared direction:* "Bright, modern home kitchen with warm daylight from a window, cream and soft caramel
  tones, raspberry-pink and grape-purple accents (a tea towel, a jar lid). Clean white countertop, wooden cutting
  board. Professional food-magazine photography, 50mm, shallow depth of field, natural colors. Preserve the girl's
  facial identity, natural skin tone, hair and age-appropriate appearance exactly as in the reference photo.
  Modest, age-appropriate everyday clothing. No text, logos, phone interfaces, FaceTime notifications,
  picture-in-picture windows or watermarks. No other people."
- *piper-spreading:* "She is spreading creamy peanut butter on a slice of white bread with a butter knife, focused
  and smiling, second slice beside it, jars of peanut butter and raspberry jelly nearby."
- *piper-jelly:* "She is spreading raspberry jelly on the second slice with the back of a spoon, peanut-butter
  slice beside it, a little jelly on the spoon, cheerful expression."
- *piper-presenting:* "She is proudly holding a plate toward the camera with a peanut butter and jelly sandwich
  cut corner to corner into two triangles, big genuine smile, kitchen softly blurred behind her."
- *product-sliced:* "Studio product photograph, no people: a peanut butter and jelly sandwich on soft white bread,
  cut diagonally, one half resting on the other to show thick creamy peanut butter and glossy raspberry jelly,
  on a white plate on a cream background, soft shadow, appetizing, high detail."

### Before any photo of Piper goes public

1. A parent approves each final image in writing (a dated note in the PR is enough).
2. Keep originals private: not in Git, not in the public bucket. Store them in the private, versioned archive
   bucket under `be-fierce.com/piper-sandwich/originals/`.
3. Strip metadata from every public copy: `exiftool -all= -overwrite_original FILE` (or `magick FILE -strip OUT`),
   then check with `exiftool FILE` that no GPS, device or date fields remain.
4. Publish only resized WebP/JPEG copies (max 1600 px) in `web/public/piper-sandwich/img/`, swap the `src` and
   `alt` of the matching `data-slot` figures, run `npm --prefix web run build:site`, and add any new hand-written
   files to `deploy.json` (generated files are added by the build).
5. Never publish her full name, age, school, location or other personal details. Captions stay about sandwiches.

## Production readiness checklist

Live food sales stay off until every item is done and the code change that allows live keys is reviewed.

- [ ] Food business rules confirmed for the sales area (Idaho cottage food rules and any county or city
      requirements; a homemade PB&J may not qualify for home production or delivery without a licensed kitchen).
- [ ] Licensed or permitted preparation, storage and transport; temperature and time limits decided.
- [ ] Final product names, prices, exact ingredient brands and full allergen labels; label wording reviewed.
- [ ] Packaging chosen; labels printed with ingredients, allergens, preparer and date.
- [ ] Fulfillment decided (pickup or local delivery only; no mail shipping), delivery area, lead time, order cutoff.
- [ ] Refund and cancellation policy finalized and shown on the shop page and Stripe Checkout.
- [ ] Sales tax handled (Stripe Tax registration, or confirmed not required).
- [ ] Stripe live account and live webhook ready; live restricted key stored in a new prod secret.
- [ ] Production Terraform stage (table, secret, function) planned and approved; alarm notifications wired to an encrypted SNS topic.
- [ ] Code change: allow live mode behind an explicit flag, with tests, reviewed and merged.
- [ ] Marketing photos approved by a parent, metadata stripped, originals private.
- [ ] Privacy page reviewed; contact details for orders confirmed.
- [ ] End-to-end test on iPhone Safari and desktop against staging; webhook replay and expiry tested live in test mode.

## Tests

```bash
python3 -m unittest discover -s tests                       # includes tests/test_piper_shop.py
pip install "moto[dynamodb]" boto3 && python3 -m unittest tests.test_piper_shop_moto   # same tests on moto DynamoDB
npm --prefix web test                                        # cart rules (tests/unit/piper-cart.test.ts)
npm --prefix web run test:e2e                                # tests/e2e/piper-sandwich.spec.ts and the rest of the site
```
