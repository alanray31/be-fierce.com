import SwiftUI

@main
struct FierceBowlApp: App {
    @StateObject private var store = Store()

    var body: some Scene {
        WindowGroup {
            GameView(store: store)
                .ignoresSafeArea()
                .background(Color(red: 0.043, green: 0.059, blue: 0.102))
                .preferredColorScheme(.dark)
                .task { await store.start() }
        }
    }
}
