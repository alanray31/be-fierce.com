import SwiftUI

@main
struct FierceBowlApp: App {
    @StateObject private var store = Store()

    var body: some Scene {
        WindowGroup {
            GameView(store: store)
                .ignoresSafeArea()
                .background(Color(red: 0.090, green: 0.071, blue: 0.090))
                .preferredColorScheme(.dark)
                .task { await store.start() }
        }
    }
}
