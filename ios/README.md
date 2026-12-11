# Fierce Baller for iPhone

A native SwiftUI app that bundles the same game and app files the website serves (`site/app`), so it works offline,
and sells the subscription with Apple In-App Purchase (StoreKit 2). The website keeps using Stripe; the two
subscriptions are separate.

- `project.yml` – XcodeGen spec (the `.xcodeproj` is generated, not committed)
- `FierceBowl/` – Swift code, Info.plist, privacy manifest, icon, StoreKit test configuration
- `AppStore/` – listing text, review notes and 6.9-inch screenshots
- `.github/workflows/ios.yml` – builds on every change; a manual run with **upload** signs and sends a build to App Store Connect

Build locally (Mac with Xcode 16 or newer): `brew install xcodegen && xcodegen generate --spec ios/project.yml && open ios/FierceBowl.xcodeproj`.
In Xcode the scheme uses `FierceBowl.storekit`, so purchases can be tested in the simulator without App Store Connect.

## Launch checklist (only the account owner can do these)

1. **Join the Apple Developer Program** ($99 a year) at developer.apple.com/programs, as an individual or as a business
   (a business needs a D-U-N-S number). Note your **Team ID** (Membership details).
2. In **App Store Connect › Business**, accept the Paid Apps agreement and add tax and bank details. Subscriptions
   can't be sold until this is done. Consider the App Store Small Business Program (15% instead of 30%).
3. **App Store Connect › Apps › +**: new iOS app, name *Fierce Baller*, bundle ID `com.befierce.fiercebowl`
   (register it under Certificates, Identifiers & Profiles if it isn't offered), SKU `fiercebowl-ios-1`.
4. Create the subscription exactly as in `AppStore/listing.md` (product ID `com.befierce.fiercebowl.monthly`,
   $0.99/month, 1-week free trial).
5. **Users and Access › Integrations › App Store Connect API**: create a key with the **App Manager** role.
   Download the `.p8` file (only once).
6. In GitHub (alanray31/be-fierce.com › Settings › Environments) create environment **app-store** with secrets:
   `APPLE_TEAM_ID`, `ASC_KEY_ID`, `ASC_ISSUER_ID`, `ASC_KEY_P8` (the whole contents of the .p8 file).
7. Run **Actions › iOS app › Run workflow** with *upload* ticked. The build appears in TestFlight in 10–30 minutes.
8. Install it with TestFlight on your iPhone and try a sandbox purchase.
9. Fill in the listing, privacy answers and screenshots from `AppStore/`, attach the subscription to the version,
   paste `AppStore/review-notes.md`, and **Submit for Review** (usually 1–2 days).
10. When it's live, add the official "Download on the App Store" badge to `site/app/install.html`.

Each later release: change `MARKETING_VERSION` in `project.yml` when the version changes, then run the workflow again
(build numbers come from the workflow run number).
