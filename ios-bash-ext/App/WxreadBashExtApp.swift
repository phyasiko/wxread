import SwiftUI
import UIKit

/// 直达「设置 → Safari 浏览器 → 扩展」；该 scheme 已真机确认可用，
/// 前面加一层前置判断兜底：若首发系统拒绝则退回 Safari 根页面，最后兜到本 App 设置页。
func openSafariSettings() {
    tryOpenSettings([
        "prefs:root=SAFARI&path=WEB_EXTENSIONS",
        "App-prefs:root=SAFARI&path=WEB_EXTENSIONS",
        "prefs:root=SAFARI",
    ], fallback: UIApplication.openSettingsURLString)
}

private func tryOpenSettings(_ schemes: [String], fallback: String) {
    guard let first = schemes.first, let url = URL(string: first) else {
        if let fb = URL(string: fallback) {
            UIApplication.shared.open(fb)
        }
        return
    }
    UIApplication.shared.open(url, options: [:]) { ok in
        if !ok {
            DispatchQueue.main.async {
                tryOpenSettings(Array(schemes.dropFirst()), fallback: fallback)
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

            Text("在 Safari 打开 weread.qq.com 并登录电脑版后，页面右侧会出现悬浮球 ✦，点一下即可展开面板，监听、依次获取 3 个阅读页、逐字段比对并复制完整 Bash（含 Cookie）。")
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
