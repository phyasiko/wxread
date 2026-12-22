import SwiftUI

@main
struct WxreadBashExtApp: App {
    var body: some Scene {
        WindowGroup {
            ContentView()
        }
    }
}

/// App 首页：只展示本扩展的简介与启用说明（不放任何会跳出 App 的按钮）。
struct ContentView: View {
    private let gradientStart = Color.accentColor.opacity(0.95)
    private let gradientEnd = Color.accentColor.opacity(0.70)

    var body: some View {
        ScrollView {
            VStack(spacing: 18) {
                appIcon
                titleBlock
                stepsCard
                Text("所有数据只在本机处理与复制，不向任何服务器发送；扩展已打开时悬浮球只负责弹出操作窗。")
                    .font(.caption2)
                    .foregroundStyle(.tertiary)
                    .multilineTextAlignment(.center)
                    .padding(.top, 4)
            }
            .padding(28)
            .frame(maxWidth: .infinity)
        }
    }

    private var appIcon: some View {
        ZStack {
            Circle()
                .fill(
                    LinearGradient(
                        colors: [gradientStart, gradientEnd],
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
        .accessibilityHidden(true)
    }

    private var titleBlock: some View {
        VStack(spacing: 10) {
            Text("Build Bash")
                .font(.title2.weight(.semibold))

            Text("在 Safari 打开 weread.qq.com 并登录电脑版后，阅读页 / 书架页右侧会出现悬浮球 ✦，点一下即可打开扩展弹窗，监听、依次获取 3 个阅读页、逐字段比对并复制完整 Bash（含 Cookie）。")
                .font(.callout)
                .multilineTextAlignment(.center)
                .foregroundStyle(.secondary)
        }
    }

    private var stepsCard: some View {
        VStack(alignment: .leading, spacing: 10) {
            sectionTitle("首次使用")
            stepRow(number: "1", text: "在 设置 → Safari 浏览器 → 扩展 中启用本扩展")
            stepRow(number: "2", text: "允许扩展访问 weread.qq.com")
            stepRow(number: "3", text: "在 Safari 里手动打开微信读书并登录电脑版")
            stepRow(number: "4", text: "阅读页 / 书架页右下角出现悬浮球，点一下即可操作")
            Divider().padding(.vertical, 2)
            Text("读取 HttpOnly Cookie 需 iOS 18 及以上；低于 iOS 18.4 时自动改用页面回退通道。")
                .font(.footnote)
                .foregroundStyle(.secondary)
        }
        .padding(16)
        .frame(maxWidth: 340, alignment: .leading)
        .background(.quaternary.opacity(0.5), in: RoundedRectangle(cornerRadius: 16, style: .continuous))
    }

    private func sectionTitle(_ text: String) -> some View {
        Text(text)
            .font(.footnote.weight(.semibold))
            .foregroundStyle(.primary)
    }

    private func stepRow(number: String, text: String) -> some View {
        HStack(alignment: .firstTextBaseline, spacing: 10) {
            Text(number)
                .font(.caption.weight(.bold))
                .foregroundStyle(.white)
                .frame(width: 20, height: 20)
                .background(Color.accentColor, in: Circle())
            Text(text)
                .font(.footnote)
                .foregroundStyle(.secondary)
                .fixedSize(horizontal: false, vertical: true)
        }
    }
}
