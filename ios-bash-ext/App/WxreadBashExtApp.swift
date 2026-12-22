import Foundation
import SwiftUI
import UIKit

/// 打开「设置 → Safari 浏览器 → 扩展」。
///
/// 真机（iOS 26.5）实测：`prefs:root=SAFARI&path=WEB_EXTENSIONS` 用「打开 URL」能直达扩展设置页，
/// 所以这里优先用它，并且用 `URL(string:encodingInvalidCharacters: false)` 原样保留 `&path=...`
/// （避免 Foundation 把 `&` 之后当作查询串拆掉）。打不开时再逐级回退。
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

                Text("在 Safari 打开 weread.qq.com 并登录电脑版后，阅读页 / 书架页右侧会出现悬浮球 ✦，点一下即可展开面板，监听、依次获取 3 个阅读页、逐字段比对并复制完整 Bash（含 Cookie）。")
                    .font(.callout)
                    .multilineTextAlignment(.center)
                    .foregroundStyle(.secondary)

                Button("打开 Safari 扩展设置") {
                    openSafariSettings()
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

                Text("需在 设置 → Safari 浏览器 → 扩展 中启用本扩展，并允许访问 weread.qq.com。读取 HttpOnly Cookie 需 iOS 18 及以上。所有数据只在本机处理与复制，不向任何服务器发送。")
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
