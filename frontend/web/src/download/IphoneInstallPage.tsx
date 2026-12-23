import { useEffect, useRef, useState } from "react";
import { Link } from "react-router-dom";
import { detectIosInAppBrowser, isIpadDevice, isStandaloneWebApp } from "../pwa/standalone";
import "./download.css";

function copyOriginText(text: string): Promise<boolean> {
  if (typeof navigator !== "undefined" && navigator.clipboard?.writeText) {
    return navigator.clipboard.writeText(text).then(() => true).catch(() => fallbackCopy(text));
  }
  return Promise.resolve(fallbackCopy(text));
}

function fallbackCopy(text: string): boolean {
  if (typeof document === "undefined") return false;
  try {
    const input = document.createElement("textarea");
    input.value = text;
    input.setAttribute("readonly", "true");
    input.style.position = "fixed";
    input.style.opacity = "0";
    document.body.append(input);
    input.select();
    const copied = document.execCommand("copy");
    input.remove();
    return copied;
  } catch {
    return false;
  }
}

export function IphoneInstallPage() {
  const headingRef = useRef<HTMLHeadingElement>(null);
  const [copied, setCopied] = useState(false);
  const ipad = isIpadDevice();
  const inApp = detectIosInAppBrowser();
  const installed = isStandaloneWebApp();
  const deviceLabel = ipad ? "在 iPad 上" : "在 iPhone 上";

  useEffect(() => {
    const previousTitle = document.title;
    document.title = `${ipad ? "iPad" : "iPhone"} 安装说明 · JOJO 看报`;
    headingRef.current?.focus({ preventScroll: true });
    headingRef.current?.scrollIntoView?.({ block: "start" });
    return () => { document.title = previousTitle; };
  }, [ipad]);

  const handleCopyUrl = () => {
    const siteUrl = typeof window !== "undefined" ? `${window.location.origin}/` : "https://reader.jojokanbao.cn/";
    void copyOriginText(siteUrl).then((ok) => {
      if (ok) setCopied(true);
    });
  };

  return (
    <main className="client-download-page iphone-install-page">
      <section className="web-app-install" aria-labelledby="web-app-install-title">
        <header>
          <h1 id="web-app-install-title" ref={headingRef} tabIndex={-1}>
            <span className="iphone-install-device">{deviceLabel}</span>
            添加到主屏幕
          </h1>
          <p className="iphone-install-subtitle">
            支持 iPhone 与 iPad，无需 App Store 安装；从桌面图标打开后可在书架离线下载整本书。
          </p>
        </header>

        {installed ? (
          <div className="iphone-install-installed" role="status">
            <p>当前已在主屏幕独立应用中运行，可直接在书架下载书籍离线阅读。</p>
            <Link to="/bookshelf">前往我的书架 →</Link>
          </div>
        ) : inApp ? (
          <div className="iphone-install-inapp" role="alert">
            <strong>
              {inApp === "wechat" ? "当前在微信内打开，无法直接添加到主屏幕" : "当前在内置浏览器中打开，无法直接添加到主屏幕"}
            </strong>
            <p>请先点右上角“···”菜单，选择“在默认浏览器中打开”（Safari），再按下方步骤添加。</p>
            <button type="button" className="iphone-install-copy" onClick={handleCopyUrl}>
              {copied ? "已复制本站网址，请前往 Safari 粘贴打开" : "复制本站网址"}
            </button>
          </div>
        ) : null}

        <ol role="list">
          <li>
            <span className="iphone-install-number" aria-hidden="true">01</span>
            <div>
              <h2>打开 Safari</h2>
              <p>{ipad ? "用 iPad 的 Safari 打开本站。" : "用 iPhone 或 iPad 的 Safari 打开本站。"}</p>
            </div>
          </li>
          <li>
            <span className="iphone-install-number" aria-hidden="true">02</span>
            <div>
              <h2>打开分享菜单</h2>
              <p>
                {ipad
                  ? "点按屏幕右上角地址栏旁的分享按钮（若未直接看到，先点“···”打开共享），在菜单上滑或点“显示更多”，选择“添加到主屏幕”。"
                  : "点按 Safari 底部或地址栏旁的分享按钮（新系统若未看到，点右下角“···”→“共享”），上滑菜单或点“显示更多”，选择“添加到主屏幕”。"}
              </p>
            </div>
          </li>
          <li>
            <span className="iphone-install-number" aria-hidden="true">03</span>
            <div>
              <h2>确认添加</h2>
              <p>如果看到“打开为 Web App”，保持开启，再点“添加”。以后直接从主屏幕图标打开即可。</p>
            </div>
          </li>
        </ol>
      </section>
    </main>
  );
}
