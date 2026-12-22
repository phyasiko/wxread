import ObjectiveC.runtime
import SafariServices
import SwiftUI
import UIKit

/// 打开「设置 → Safari 浏览器 → 扩展」。
///
/// 关键结论（查证 apple 文档 + 社区）：
/// - iOS 26.2+ 苹果提供了官方 API `SFSafariSettings.openExtensionsSettings(forIdentifiers:completionHandler:)`，
///   传单个扩展标识符 → 直接进入该扩展的详情页；传多个 → 进入 Safari 扩展面板。
///   该 API 只能在前台调用，且有限流（约 60 秒内最多 2 次）。
/// - iOS 26 上 `prefs:root=SAFARI&path=WEB_EXTENSIONS` 这种私有 scheme 已失效（只会落到设置首页/应用列表），
///   社区实测各种 `&path=` 参数都没用，苹果从未公开过「Safari→扩展」的 scheme 路由。
///
/// 所以策略：能用官方 API 就用官方 API；老系统（没有该 API）退回私有 scheme + 本 App 设置页兜底。
/// 因为 Xcode 16.4 的 SDK（iphoneos 18.5）里没有 SFSafariSettings 符号，这里用 ObjC 运行时按 selector
/// 查找调用，编译期不依赖该符号，运行时系统有就能用。
func openSafariSettings() {
    if #available(iOS 26.2, *) {
        if let cls = NSClassFromString("SFSafariSettings") {
            let sel = NSSelectorFromString("openExtensionsSettingsForIdentifiers:completionHandler:")
            if class_respondsToSelector(object_getClass(cls), sel) {
                // 类方法：要取元类上的方法实现；闭包参数按 ObjC block 约定
                typealias Fn = @convention(c) (AnyClass, Selector, NSArray, @convention(block) (NSError?) -> Void) -> Void
                if let method = class_getClassMethod(cls, sel) {
                    let fn = unsafeBitCast(method_getImplementation(method), to: Fn.self)
                    let ids = ["com.phyasiko.wxreadbashext.extension"] as NSArray
                    fn(cls, sel, ids, { error in
                        // error == nil 表示已打开扩展设置；失败（含限流）时回退到私有 scheme
                        if error != nil {
                            DispatchQueue.main.async { openSafariSettingsLegacy() }
                        }
                    })
                    return
                }
            }
        }
    }
    openSafariSettingsLegacy()
}

/// 老系统回退：私有 scheme（iOS 18 及以下真机可用）；最终兜底是本 App 设置页。
private func openSafariSettingsLegacy() {
    let schemes = [
        "prefs:root=SAFARI&path=WEB_EXTENSIONS",
        "App-Prefs:root=SAFARI&path=WEB_EXTENSIONS",
        "prefs:root=SAFARI",
    ]
    tryOpenSettings(schemes, fallback: UIApplication.openSettingsURLString)
}

private func buildSettingsURL(_ raw: String) -> URL? {
    // 原样保留整串（包括 &path=...），不要让 Foundation 把 & 之后当查询参数丢掉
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
