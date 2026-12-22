import SwiftUI
import UIKit

/// 优先直达「设置 → Safari 浏览器」，不可用时退回本 App 设置页。
func openSafariSettings() {
    tryOpenSettings(["App-prefs:root=SAFARI", "prefs:root=SAFARI"])
}

private func tryOpenSettings(_ schemes: [String]) {
    guard let first = schemes.first, let url = URL(string: first) else {
        if let fallback = URL(string: UIApplication.openSettingsURLString) {
            UIApplication.shared.open(fallback)
        }
        return
    }
    UIApplication.shared.open(url, options: [:]) { ok in
        if !ok {
            DispatchQueue.main.async {
                tryOpenSettings(Array(schemes.dropFirst()))
            }
        }
    }
}

@main
struct WxreadBashExtApp: App {
    var body: some Scene {
        WindowGroup {
            ContentView()
        }
    }
}

struct ContentView: View {
    var body: some View {
        VStack(spacing: 16) {
            Image(systemName: "text.badge.checkmark")
                .font(.system(size: 44))
                .foregroundStyle(.tint)

            Text("微信读书 Bash")
                .font(.title2.weight(.semibold))

            Text("在 Safari 打开 weread.qq.com 并登录电脑版后，页面右侧会出现悬浮球 ✦，点开即可监听、依次获取 3 个阅读页、逐字段比对并复制完整 Bash（含 Cookie）。")
                .font(.callout)
                .multilineTextAlignment(.center)
                .foregroundStyle(.secondary)

            Button("打开 Safari 扩展设置") {
                openSafariSettings()
            }
            .buttonStyle(.borderedProminent)

            Text("需在 设置 → Safari 浏览器 → 扩展 中启用本扩展，并允许访问 weread.qq.com。读取 HttpOnly Cookie 需 iOS 18 及以上。所有数据只在本机处理与复制，不向任何服务器发送。")
                .font(.caption2)
                .foregroundStyle(.tertiary)
                .multilineTextAlignment(.center)
        }
        .padding(28)
    }
}
