import SwiftUI
import UIKit

/// 打开「设置 → Safari 浏览器 → 扩展」。
/// 真机验证可行的私有 scheme：prefs:root=SAFARI&path=WEB_EXTENSIONS（不带 `?`，&path 属于路径）。
/// 上一版跳不到扩展页，是因为 `URL(string:)` 把 &之后当成查询串（path 参数被拆掉），
/// 这里用 `URL(string: encodingInvalidCharacters: false)` 原样保留整串，再逐级回退。
func openSafariSettings() {
    let schemes = [
        "prefs:root=SAFARI&path=WEB_EXTENSIONS",
        "App-Prefs:root=SAFARI&path=WEB_EXTENSIONS",
        "prefs:root=SAFARI",
    ]
    tryOpenSettings(schemes, fallback: UIApplication.openSettingsURLString)
}

private func buildSettingsURL(_ raw: String) -> URL? {
    if let u = URL(string: raw, encodingInvalidCharacters: false), u.scheme != nil { return u }
    return URL(string: raw)
}

private func tryOpenSettings(_ schemes: [String], fallback: String) {
    guard let first = schemes.first else {
        if let fb = URL(string: fallback) {
            UIApplication.shared.open(fb)
        }
        return
    }
    guard let url = buildSettingsURL(first) else {
        tryOpenSettings(Array(schemes.dropFirst()), fallback: fallback)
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

            Text("在 Safari 打开 weread.qq.com 并登录电脑版后，阅读页 / 书架页右侧会出现悬浮球 ✦，点一下即可展开面板，监听、依次获取 3 个阅读页、逐字段比对并复制完整 Bash（含 Cookie）。")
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
