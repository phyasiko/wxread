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
    private static let keys = ["customAutoUrl0", "customAutoUrl1", "customAutoUrl2"]

    @State private var url0: String = UserDefaults.standard.string(forKey: "customAutoUrl0") ?? ""
    @State private var url1: String = UserDefaults.standard.string(forKey: "customAutoUrl1") ?? ""
    @State private var url2: String = UserDefaults.standard.string(forKey: "customAutoUrl2") ?? ""
    @State private var tip: String = ""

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

                VStack(alignment: .leading, spacing: 8) {
                    Text("获取时依次跳转的 3 个链接")
                        .font(.headline)
                    Text("留空就用默认链接；只填其中几个也可以，其余用默认。")
                        .font(.caption)
                        .foregroundStyle(.secondary)

                    TextField("第 1 个链接（留空用默认）", text: $url0)
                        .textFieldStyle(.roundedBorder)
                        .textInputAutocapitalization(.never)
                        .autocorrectionDisabled()
                        .keyboardType(.URL)
                    TextField("第 2 个链接（留空用默认）", text: $url1)
                        .textFieldStyle(.roundedBorder)
                        .textInputAutocapitalization(.never)
                        .autocorrectionDisabled()
                        .keyboardType(.URL)
                    TextField("第 3 个链接（留空用默认）", text: $url2)
                        .textFieldStyle(.roundedBorder)
                        .textInputAutocapitalization(.never)
                        .autocorrectionDisabled()
                        .keyboardType(.URL)

                    HStack(spacing: 12) {
                        Button("保存并应用") {
                            saveAndApply(urls: [url0, url1, url2])
                        }
                        .buttonStyle(.borderedProminent)

                        Button("恢复默认") {
                            url0 = ""
                            url1 = ""
                            url2 = ""
                            saveAndApply(urls: ["", "", ""])
                        }
                        .buttonStyle(.bordered)
                    }

                    if !tip.isEmpty {
                        Text(tip)
                            .font(.caption)
                            .foregroundStyle(.secondary)
                    }
                }
                .padding(14)
                .frame(maxWidth: .infinity, alignment: .leading)
                .background(Color(.secondarySystemBackground), in: RoundedRectangle(cornerRadius: 12, style: .continuous))

                Text("首次使用需在 设置 → Safari 浏览器 → 扩展 中启用本扩展，并允许访问 weread.qq.com；启用后点上方按钮在 Safari 打开微信读书，阅读页右下角会出现悬浮球。读取 HttpOnly Cookie 需 iOS 18 及以上。所有数据只在本机处理与复制，不向任何服务器发送。")
                    .font(.caption2)
                    .foregroundStyle(.tertiary)
                    .multilineTextAlignment(.center)
            }
            .padding(28)
        }
    }

    /// 保存到本 App 的 UserDefaults，并用 URL hash 把配置交给 Safari 扩展（不依赖 App Group，未签名侧载也生效）
    private func saveAndApply(urls: [String]) {
        let trimmed = urls.map { $0.trimmingCharacters(in: .whitespacesAndNewlines) }
        for (i, v) in trimmed.enumerated() {
            UserDefaults.standard.set(v, forKey: Self.keys[i])
        }
        guard let link = handoffURL(for: trimmed) else {
            tip = "链接格式有问题，未能打开 Safari"
            return
        }
        tip = "已保存，正在打开 Safari 同步给扩展…"
        UIApplication.shared.open(link, options: [:]) { ok in
            if !ok {
                DispatchQueue.main.async { tip = "已保存，但无法打开 Safari，请手动打开一次微信读书" }
            }
        }
    }

    private func handoffURL(for urls: [String]) -> URL? {
        guard let data = try? JSONSerialization.data(withJSONObject: urls, options: []),
              let json = String(data: data, encoding: .utf8) else { return nil }
        var b64 = Data(json.utf8).base64EncodedString()
        b64 = b64.replacingOccurrences(of: "+", with: "-")
            .replacingOccurrences(of: "/", with: "_")
            .replacingOccurrences(of: "=", with: "")
        return URL(string: "https://weread.qq.com/web/shelf#wxread-urls=\(b64)")
    }
}
