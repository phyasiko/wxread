import Foundation
import SwiftUI
import UIKit

/// 在 Safari 中打开微信读书电脑版书架。
///
/// 说明：iOS 17+ 已不允许第三方 App 用 `prefs:root=SAFARI&path=WEB_EXTENSIONS` 这类私有
/// scheme 直达「设置 → Safari → 扩展」（实测只会落到设置首页/本应用页）；
/// 所以这里改为直接打开 Safari，让用户在 Safari 里继续（首次用到时按提示在
/// 设置 → Safari 浏览器 → 扩展 中启用本扩展即可）。
func openSafariWeread() {
    if let url = URL(string: "https://weread.qq.com/web/shelf") {
        UIApplication.shared.open(url)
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
        ScrollView {
            VStack(spacing: 16) {
                Image(systemName: "text.badge.checkmark")
                    .font(.system(size: 44))
                    .foregroundStyle(.tint)

                Text("微信读书 Bash")
                    .font(.title2.weight(.semibold))

                Text("在 Safari 打开 weread.qq.com 并登录电脑版后，阅读页 / 书架页右侧会出现悬浮球 ✦，点一下即可打开扩展弹窗，监听、依次获取 3 个阅读页、逐字段比对并复制完整 Bash（含 Cookie）。")
                    .font(.callout)
                    .multilineTextAlignment(.center)
                    .foregroundStyle(.secondary)

                Button("打开 Safari 微信读书") {
                    openSafariWeread()
                }
                .buttonStyle(.borderedProminent)

                Text("首次使用需在 设置 → Safari 浏览器 → 扩展 中启用本扩展，并允许访问 weread.qq.com；启用后点上方按钮在 Safari 打开微信读书，电脑版页面右下角会出现悬浮球。读取 HttpOnly Cookie 需 iOS 18 及以上。所有数据只在本机处理与复制，不向任何服务器发送。")
                    .font(.caption2)
                    .foregroundStyle(.tertiary)
                    .multilineTextAlignment(.center)
            }
            .padding(28)
        }
    }
}
