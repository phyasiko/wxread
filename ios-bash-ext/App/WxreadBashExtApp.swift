import SwiftUI
import UIKit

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

            Text("在 Safari 打开 weread.qq.com 并登录后，点地址栏的扩展按钮，选择「· ✦ ·」，即可监听、依次获取 3 个阅读页、逐字段比对并复制完整 Bash（含 Cookie）。")
                .font(.callout)
                .multilineTextAlignment(.center)
                .foregroundStyle(.secondary)

            Button("打开系统设置") {
                if let url = URL(string: UIApplication.openSettingsURLString) {
                    UIApplication.shared.open(url)
                }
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
