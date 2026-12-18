# Piper Sandwich

A family-friendly peanut butter and jelly brand at **be-fierce.com/piper-sandwich/**, with Piper as the face
of the brand. It includes a recipe blog, a photo gallery and the Piper Sandwich Shop. Keytouch.me links to it
from a feature card on its homepage.

**Current state: preview only.** Every product is a draft with no price. Checkout is switched off in three
independent places, and the shop API is not deployed yet. No photo of Piper is published: the gallery shows
empty "approved photo goes here" slots.

| Route | File | What it is |
|---|---|---|
| `/piper-sandwich/` | `site/piper-sandwich/index.html` | Brand home: hero, flavors, gallery, links |
| `/piper-sandwich/recipe/` | `site/piper-sandwich/recipe/index.html` | "How to Make a Piper Sandwich" blog, printable |
| `/piper-sandwich/shop/` | `site/piper-sandwich/shop/index.html` | Piper Sandwich Shop: product cards, cart drawer |
| `/piper-sandwich/shop/thanks/` | `site/piper-sandwich/shop/thanks/index.html` | Order confirmation after Stripe Checkout |

Shared files: `piper.css` (brand styles and print layout), `site.js` (scroll reveal, recipe checklist,
print button), `shop.js` (catalog, cart, checkout hand-off), `products.json` (names, ingredients and allergens
only, never prices) and `img/` (all illustrations, drawn by `scripts/piper_art.py`).

## How the shop is built

```
Browser ──GET /products──────────► Lambda function URL (be-fierce-piper-shop) ──► DynamoDB piper-shop
        ──POST /checkout {ids,qty}─►   reads prices + reserves stock ──────────► Stripe Checkout Session
Stripe  ──POST /webhook (signed)──►   paid / expired / failed / refunded ──────► order status, stock release
Thanks  ──GET /order?session_id──►   status + items only (no customer data)
Admin   ──IAM in CloudShell──────► scripts/piper_shop_admin.py (prices, stock, status, orders)
```

- **Server-side prices.** The browser sends only product ids and quantities. Prices and stock come from
  DynamoDB. `products.json` never has prices.
- **Stock.** Stock is reserved with a conditional write before Stripe is called. It's released if Stripe
  fails, the session expires (30 minutes) or an async payment fails. The last item sells only once.
- **Webhooks.** Every webhook has its Stripe signature checked (HMAC-SHA256, 5-minute window). Orders move
  only through conditional state changes (`pending → paid | canceled`, `paid → refunded`), so replayed or
  duplicate events are harmless.
- **No customer data.** Nothing about customers is stored or logged. Stripe keeps the email, address and
  card. The client IP is hashed for the per-minute rate limit and expires in 2 minutes.
- **Least privilege.** The function can reach only its own table, its own secret
  (`be-fierce/piper-shop`) and its own log group. It can't read the shared live Stripe key.
- **Admin.** There is no admin web page. Admin access is your IAM sign-in, and the script refuses root and
  the wrong account.

### Three locks on live sales

| Lock | Where | Opens when |
|---|---|---|
| `piper_sales_enabled = false` | Terraform → `SALES_ENABLED` | Food sales are approved for the delivery area |
| `piper_allow_live_keys = false` | Terraform → `ALLOW_LIVE_KEYS` | Live payments are approved (test keys only until then) |
| Products are `draft` with no price | DynamoDB | You set real prices, stock and `active` per product |

The page also shows "Coming soon" until `/products` reports `sales_enabled: true`.

## Staging preview

A private preview of the pages (no backend, checkout off) is published as a Claude artifact. Its link is in
the chat where this was built. To preview locally:

```bash
cd web && npm ci && npx vite preview --port 4173 --outDir ../site
# open http://localhost:4173/piper-sandwich/
```

Merging to `main` deploys `site/` to production through `.github/workflows/deploy.yml`. Merge only when the
pages are approved.

## Deployment

### 1. Pages (GitHub)

Merge `feature/piper-sandwich` into `main`. The Deploy workflow uploads the 30 `piper-sandwich*` objects
in `deploy.json`, plus the rebuilt home, About, Privacy and Accessibility pages with the new nav link. Its
smoke tests check the three new routes.

On Keytouch, merge `feature/piper-sandwich` in `alanray31/keytouch.me`. It adds only the homepage section and
`img/piper-sandwich.svg`.

### 2. Shop API (Terraform, CloudShell as IAM user alanray)

```bash
cd be-fierce.com && git pull
./scripts/terraform-apply.sh      # checks identity = alanray in 856551316572, packages, plans, asks for APPLY
```

The plan should add about 14 resources: the table, secret, role, policy, log group, function, URL, two
permissions, KMS key and alias, SNS topic, two alarms, and the optional email subscription. It must destroy nothing. The
script stops if it would.

Then:

1. **Secret.** In Secrets Manager, open `be-fierce/piper-shop` and set the value (test mode):
   `{"stripe_secret_key": "sk_test_...", "stripe_webhook_secret": "whsec_..."}`.
   A restricted key (`rk_test_...`) with write access to **Checkout Sessions** only is preferred.
2. **Webhook.** In the Stripe Dashboard (Test mode) go to Developers → Webhooks → Add endpoint. The URL is
   `terraform -chdir=infra output -raw piper_shop_url` followed by `webhook`. Choose the events
   `checkout.session.completed`, `checkout.session.expired`, `checkout.session.async_payment_succeeded`,
   `checkout.session.async_payment_failed` and `charge.refunded`. Copy its signing secret into the secret
   above.
3. **Products.** Run `python3 scripts/piper_shop_admin.py seed`. This creates the five drafts.
4. **Connect the pages.** Put the function URL in `<meta name="piper-api" content="...">` in
   `site/piper-sandwich/shop/index.html` and `shop/thanks/index.html`, then merge. Until then the shop runs
   in preview mode.

### Environment variables (set by Terraform)

| Name | Default | Purpose |
|---|---|---|
| `TABLE_NAME` | `piper-shop` | Products, orders, events, rate-limit counters |
| `SECRET_ID` | `be-fierce/piper-shop` | Stripe key and webhook signing secret |
| `SITE_URL` | `https://be-fierce.com` | Stripe success and cancel URLs |
| `SALES_ENABLED` | `false` | Checkout on or off |
| `ALLOW_LIVE_KEYS` | `false` | Refuse `sk_live_`/`rk_live_` keys unless `true` |
| `SHIP_COUNTRIES` | empty | For example `US`, so Stripe collects a delivery address. Empty collects none |
| `AUTOMATIC_TAX` | `false` | Stripe Tax, once tax registrations are set up |

### Stripe test checkout (staging)

1. Set `piper_sales_enabled = true` in a local `terraform.tfvars` and apply. Keep `piper_allow_live_keys`
   false.
2. Give one product a test price and stock:
   `python3 scripts/piper_shop_admin.py set classic --price 6.50 --stock 3 --status active`.
3. Buy it with card `4242 4242 4242 4242`, any future date, and any CVC.
4. Try a failed payment with `4000 0000 0000 0002`. Let one session expire, or expire it in the Dashboard,
   and check that its stock comes back.
5. To test replays, find the event under Developers → Events → *event* → **Resend**. The order and stock
   must not change.
6. Run `python3 scripts/piper_shop_admin.py orders`, then set the product back to `draft` and
   `piper_sales_enabled` back to `false`.

## Photos of Piper ("photo slots")

The pages have three photo slots (`data-photo-slot="spreading" | "jelly" | "presenting"`). They're marked in
`index.html` and `recipe/index.html` and currently show `img/slot-*.svg`.

**Rules**

- Keep originals private. Never commit them to Git or put them in a public bucket.
- Publish only images a parent has approved for marketing.
- Remove all metadata before upload, including GPS, device and time.
- Never publish names of schools, locations, ages or other personal details.

**To add an approved image**

```bash
# strip metadata and make a web copy (Pillow; re-encoding drops EXIF/GPS)
python3 -c "from PIL import Image; im=Image.open('approved.jpg').convert('RGB'); im.thumbnail((1600,1600)); im.save('site/piper-sandwich/img/piper-spreading.jpg', quality=85)"
exiftool -a -G1 site/piper-sandwich/img/piper-spreading.jpg | grep -iE 'gps|serial|make|model|date' || echo "clean"
```

Then replace the slot's `src` and `alt`, add the file to `deploy.json` (content type `image/jpeg`), and open
a pull request.

**Image prompts.** Use these with an approved image tool. Use the approved reference photo only, and remove
FaceTime overlays, picture-in-picture windows and phone UI. Generated images of Piper need the same parental
approval as photos.

1. *Spreading:* "Bright modern kitchen, soft morning light, the child from the reference photo (same face,
   natural skin tone, hair, age-appropriate clothing and appearance) spreading creamy peanut butter on white
   sandwich bread with a butter knife, warm cream and caramel palette with raspberry-pink accents, shallow
   depth of field, professional food-lifestyle photography, no text, no phone interface elements."
2. *Jelly:* the same setting, "adding raspberry jelly to the other slice, smiling, jars labelled with plain
   cream labels."
3. *Presenting:* the same setting, "proudly holding a plate with a finished PB&J cut corner to corner,
   looking at the camera."
4. *Product:* "Professional overhead food photograph of a peanut butter and raspberry jelly sandwich on
   soft white bread cut diagonally, jelly glistening at the cut, white ceramic plate on a warm cream
   surface, grape-purple linen napkin, soft daylight, magazine style, no people, no text."

## Fulfillment, refunds and food safety

Physical food sales stay **off** until all of these are confirmed in writing for the intended sales area:

- The food business licence or permit, and whether a homemade (cottage) operation may sell assembled,
  ready-to-eat sandwiches at all. Ask the local public health district. Don't assume PB&J sandwiches
  qualify, and don't assume they can be shipped.
- Approved preparation kitchen, food handler training, storage temperatures and holding times.
- Labels with product name, ingredients in descending order, allergen statement (peanuts, wheat, soy and
  anything else in the actual bread, spread and jelly), net quantity, business name and address, and any
  required "made in a home kitchen" wording.
- A delivery or pickup method that keeps sandwiches safe, and a local-only delivery area if required.
  Then set `SHIP_COUNTRIES` and review the Stripe Checkout fields.
- Product liability insurance.

**Order procedure:** paid orders appear in `piper_shop_admin.py orders --status paid`, and Stripe emails a
receipt. Prepare fresh, label, and deliver within the approved window. Before fulfilling any order flagged
`NEEDS REVIEW` (the Stripe amount differed from the order), compare it in the Dashboard.

**Refunds:** issue them in the Stripe Dashboard (Payments → the payment → Refund). The `charge.refunded`
webhook marks the order `refunded` or `partially_refunded`. Food is never returned or restocked. The shop
page states the policy: contact us within 24 hours for a refund or replacement.

## Estimated AWS cost

At small-shop volume (a few hundred visits and a few dozen orders a month):

| Item | Estimate |
|---|---|
| Lambda (arm64, 256 MB) | Within the free tier, otherwise cents |
| DynamoDB on-demand + point-in-time recovery | Under $0.25 |
| Secrets Manager (1 secret) | $0.40 |
| CloudWatch Logs (30-day retention) + 2 alarms | Under $0.30 |
| SNS email | Free tier |
| KMS key for the alarm topic (CloudWatch can't publish to a topic using the AWS managed SNS key) | $1.00 |
| S3 / CloudFront for the pages | Already part of be-fierce.com; adds about 100 KB of assets |
| **Total** | **About $2 a month** |

Stripe charges its standard processing fee per successful card payment. Check the current rate in the
Stripe Dashboard.

## Rollback

- **Pages:** revert the merge commit on `main` (`git revert -m 1 <merge>`) and push. Deploy restores the
  previous pages and nav. The `piper-sandwich*` S3 objects stay but are no longer linked. Delete them with
  `aws s3 rm s3://be-fierce.com/piper-sandwich --recursive` and the three folder keys if wanted.
- **Checkout only:** set `piper_sales_enabled = false` and apply. This takes effect at once and leaves
  orders intact.
- **API:** remove `infra/piper-shop.tf` and apply. Deletion protection on the table stops the apply.
  Export orders first, then set `deletion_protection_enabled = false` deliberately, or keep the table.
- **Keytouch:** revert its merge commit.

## Production readiness checklist

- [ ] Parent approves every published image of Piper, and metadata is stripped (see above).
- [ ] Food business requirements verified for the sales area (licence, kitchen, labels, storage, delivery,
      insurance).
- [ ] Real ingredients and allergens from the actual supplier labels replace the proposals in
      `products.json`.
- [ ] Prices, stock and packaging set with `piper_shop_admin.py`, and each product reviewed before
      `--status active`.
- [ ] Stripe test checkout, failed payment, expiry and webhook replay tested (steps above).
- [ ] Shop policy page reviewed: refunds, delivery area, contact, privacy wording for orders.
- [ ] Stripe Tax registrations decided, and `AUTOMATIC_TAX` set if needed.
- [ ] Live restricted key (`rk_live_`, Checkout Sessions write only) and a live webhook endpoint created.
      Then set `piper_allow_live_keys = true` and `piper_sales_enabled = true` together.
- [ ] Alarm email confirmed (`piper_alarm_email`).
- [ ] One small live purchase and refund made end to end.
