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

/// 在 Safari 中打开微信读书电脑版书架（已登录则直接进书架）。
private func openWeread() {
    if let url = URL(string: "https://weread.qq.com/web/shelf") {
        UIApplication.shared.open(url)
    }
}

struct ContentView: View {
    var body: some View {
        ScrollView {
            VStack(spacing: 18) {
                ZStack {
                    Circle()
                        .fill(
                            LinearGradient(
                                colors: [Color.accentColor.opacity(0.95), Color.accentColor.opacity(0.70)],
                                startPoint: .topLeading,
                                endPoint: .bottomTrailing
                            )
                        )
                        .frame(width: 72, height: 72)
                        .shadow(color: Color.accentColor.opacity(0.28), radius: 14, x: 0, y: 6)
                    Image(systemName: "text.badge.checkmark")
                        .font(.system(size: 32, weight: .semibold))
                        .foregroundStyle(.white)
                }
                .padding(.top, 8)

                Text("Build Bash")
                    .font(.title2.weight(.semibold))

                Text("在 Safari 打开 weread.qq.com 并登录电脑版后，阅读页 / 书架页右侧会出现悬浮球 ✦，点一下即可打开扩展弹窗，监听、依次获取 3 个阅读页、逐字段比对并复制完整 Bash（含 Cookie）。")
                    .font(.callout)
                    .multilineTextAlignment(.center)
                    .foregroundStyle(.secondary)

                Button(action: openWeread) {
                    HStack(spacing: 8) {
                        Image(systemName: "safari.fill")
                            .font(.system(size: 15, weight: .semibold))
                        Text("打开 Safari 微信读书")
                            .font(.system(size: 15, weight: .semibold))
                    }
                    .frame(maxWidth: 280)
                    .padding(.vertical, 13)
                    .background(
                        LinearGradient(
                            colors: [Color.accentColor, Color.accentColor.opacity(0.82)],
                            startPoint: .topLeading,
                            endPoint: .bottomTrailing
                        ),
                        in: RoundedRectangle(cornerRadius: 14, style: .continuous)
                    )
                    .foregroundStyle(.white)
                    .shadow(color: Color.accentColor.opacity(0.25), radius: 10, x: 0, y: 4)
                }
                .buttonStyle(.plain)
                .accessibilityLabel("打开 Safari 微信读书")
                .padding(.top, 2)

                Text("首次使用需在 设置 → Safari 浏览器 → 扩展 中启用本扩展，并允许访问 weread.qq.com；启用后在 Safari 里手动打开微信读书，电脑版页面右下角会出现悬浮球。读取 HttpOnly Cookie 需 iOS 18 及以上。所有数据只在本机处理与复制，不向任何服务器发送。")
                    .font(.caption2)
                    .foregroundStyle(.tertiary)
                    .multilineTextAlignment(.center)
                    .padding(.top, 4)
            }
            .padding(28)
            .frame(maxWidth: .infinity)
        }
    }
}
