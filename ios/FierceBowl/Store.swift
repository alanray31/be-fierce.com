import StoreKit
import UIKit

/// The Fierce Baller subscription, sold through Apple In-App Purchase (StoreKit 2).
/// Apple checks and signs every transaction on the device, so no server is needed.
@MainActor
final class Store: ObservableObject {
    static let productID = "com.befierce.fiercebowl.monthly"

    @Published private(set) var product: Product?
    @Published private(set) var active = false
    @Published private(set) var inTrial = false
    @Published private(set) var expires: Date?
    @Published private(set) var willRenew = true
    @Published private(set) var trialEligible = true

    private var updates: Task<Void, Never>?
    var onChange: (@MainActor () -> Void)?

    func start() async {
        if updates == nil {
            updates = Task { [weak self] in
                for await result in Transaction.updates {
                    if case .verified(let transaction) = result { await transaction.finish() }
                    await self?.refresh()
                }
            }
        }
        do { product = try await Product.products(for: [Self.productID]).first } catch { product = nil }
        await refresh()
    }

    func refresh() async {
        var isActive = false, trial = false, until: Date?
        for await result in Transaction.currentEntitlements {
            guard case .verified(let t) = result, t.productID == Self.productID, t.revocationDate == nil else { continue }
            if let exp = t.expirationDate, exp < Date() { continue }
            isActive = true
            until = t.expirationDate
            if #available(iOS 17.2, *) { trial = t.offer?.type == .introductory } else { trial = t.offerType == .introductory }
        }
        active = isActive; inTrial = trial; expires = until
        if let sub = product?.subscription {
            trialEligible = await sub.isEligibleForIntroOffer
            if let status = try? await sub.status.first, case .verified(let info) = status.renewalInfo { willRenew = info.willAutoRenew }
        }
        onChange?()
    }

    enum Outcome: String { case purchased, pending, cancelled, failed, unavailable }

    func buy() async -> Outcome {
        guard let product else { return .unavailable }
        do {
            switch try await product.purchase() {
            case .success(let verification):
                guard case .verified(let t) = verification else { return .failed }
                await t.finish(); await refresh(); return .purchased
            case .pending: return .pending
            case .userCancelled: return .cancelled
            @unknown default: return .failed
            }
        } catch { return .failed }
    }

    func restore() async -> Bool {
        try? await AppStore.sync()
        await refresh()
        return active
    }

    func manage() async {
        guard let scene = UIApplication.shared.connectedScenes.first(where: { $0.activationState == .foregroundActive }) as? UIWindowScene else { return }
        try? await AppStore.showManageSubscriptions(in: scene)
        await refresh()
    }

    /// What the web layer needs to draw the Account tab and unlock games.
    var state: [String: Any] {
        var s: [String: Any] = ["active": active, "trial": inTrial, "willRenew": willRenew, "trialEligible": trialEligible,
                                "productLoaded": product != nil]
        if let product {
            s["price"] = product.displayPrice
            if let intro = product.subscription?.introductoryOffer, intro.paymentMode == .freeTrial {
                s["trialDays"] = intro.period.unit == .week ? 7 * intro.period.value : intro.period.value
            }
        }
        if let expires { s["expires"] = expires.timeIntervalSince1970 }
        return s
    }
}
