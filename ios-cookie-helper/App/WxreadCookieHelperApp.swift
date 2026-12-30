import SwiftUI
import UIKit

@main
struct WxreadCookieHelperApp: App {
    var body: some Scene {
        WindowGroup {
            ContentView()
        }
    }
}

struct ContentView: View {
    var body: some View {
        VStack(spacing: 16) {
            Image(systemName: "key.horizontal.fill")
                .font(.system(size: 44))
                .foregroundStyle(.tint)

            Text("微信读书 Cookie 助手")
                .font(.title2.weight(.semibold))

            Text("在 Safari 打开 weread.qq.com 并登录后，点地址栏的扩展按钮，选择本扩展，即可读取完整 Cookie（含 HttpOnly 的 wr_vid / wr_rt）并一键复制模板。")
                .font(.callout)
                .multilineTextAlignment(.center)
                .foregroundStyle(.secondary)

            Button("打开系统设置") {
                if let url = URL(string: UIApplication.openSettingsURLString) {
                    UIApplication.shared.open(url)
                }
            }
            .buttonStyle(.borderedProminent)

            Text("本扩展只在你点击时读取 weread.qq.com 的 Cookie，并在本机显示和复制，不向任何服务器发送。")
                .font(.caption2)
                .foregroundStyle(.tertiary)
                .multilineTextAlignment(.center)
        }
        .padding(28)
    }
}
