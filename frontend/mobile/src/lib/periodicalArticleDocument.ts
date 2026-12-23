import type { JojoArticleDescriptor, JojoCanonicalPage, JojoFragment } from "@jojo/content";
import { createBookChapterMarkup } from "./bookDocument";

function escapeHtml(value: string): string {
  return value
    .replaceAll("&", "&amp;")
    .replaceAll("<", "&lt;")
    .replaceAll(">", "&gt;")
    .replaceAll('"', "&quot;")
    .replaceAll("'", "&#39;");
}

export function formatPeriodicalArticlePageLabel(
  article: JojoArticleDescriptor,
  pagesByNumber: ReadonlyMap<number, JojoCanonicalPage>,
): string {
  if (article.pageLabel) return article.pageLabel;
  if (typeof article.page === "number") {
    return pagesByNumber.get(article.page)?.label || `第 ${article.page} 版`;
  }
  return "";
}

export interface PeriodicalArticleDocumentOptions {
  descriptor: JojoArticleDescriptor;
  fragment: JojoFragment;
  assetUrls: Record<string, string>;
  pageLabel: string;
  prevArticle: JojoArticleDescriptor | null;
  nextArticle: JojoArticleDescriptor | null;
  textScale: number;
  eInk: boolean;
}

export function createPeriodicalArticleDocument({
  descriptor,
  fragment,
  assetUrls,
  pageLabel,
  prevArticle,
  nextArticle,
  textScale,
  eInk,
}: PeriodicalArticleDocumentOptions): string {
  const effectiveFragment: JojoFragment = fragment.title
    ? fragment
    : { ...fragment, title: descriptor.title || "" };
  const chapterMarkup = createBookChapterMarkup(effectiveFragment, assetUrls);
  const authorsText = descriptor.authors?.length ? `作者：${descriptor.authors.join("、")}` : "";
  const colors = eInk
    ? { ink: "#000000", muted: "#333333", red: "#000000", rule: "#888888", paper: "#ffffff", soft: "#f5f5f5" }
    : { ink: "#202020", muted: "#68645f", red: "#8b1a1a", rule: "#d8d4cf", paper: "#ffffff", soft: "#f7f5f1" };

  const metaParts: string[] = [];
  if (pageLabel) metaParts.push(`<span>${escapeHtml(pageLabel)}</span>`);
  if (authorsText) metaParts.push(`<span>${escapeHtml(authorsText)}</span>`);
  const metaHtml = metaParts.length > 0 ? `<div class="meta">${metaParts.join("")}</div>` : "";

  const navHtml = prevArticle || nextArticle
    ? `<nav class="article-nav" aria-label="上下篇导航">
        ${prevArticle
          ? `<button type="button" class="nav-btn prev" data-nav-article="${escapeHtml(prevArticle.id)}">
              <span class="nav-kicker">上一篇</span>
              <span class="nav-title">← ${escapeHtml(prevArticle.title || `第 ${prevArticle.order} 篇`)}</span>
            </button>`
          : ""}
        ${nextArticle
          ? `<button type="button" class="nav-btn next" data-nav-article="${escapeHtml(nextArticle.id)}">
              <span class="nav-kicker">下一篇</span>
              <span class="nav-title">${escapeHtml(nextArticle.title || `第 ${nextArticle.order} 篇`)} →</span>
            </button>`
          : ""}
      </nav>`
    : "";

  const baseFontPx = Math.round(17 * textScale * 10) / 10;

  return `<!doctype html>
<html lang="zh-CN">
<head>
  <meta charset="utf-8">
  <meta name="viewport" content="width=device-width,initial-scale=1,maximum-scale=4,user-scalable=yes">
  <meta http-equiv="Content-Security-Policy" content="default-src 'none'; img-src data: https:; style-src 'unsafe-inline'; script-src 'unsafe-inline';">
  <style>
    :root{color-scheme:light;--ink:${colors.ink};--muted:${colors.muted};--red:${colors.red};--rule:${colors.rule};--paper:${colors.paper};--soft:${colors.soft}}
    *{box-sizing:border-box}
    html,body{margin:0;background:var(--paper);color:var(--ink)}
    body{padding:20px 18px 48px;font-family:"Noto Serif SC","Source Han Serif SC",serif;font-size:${baseFontPx}px;line-height:1.9;-webkit-text-size-adjust:100%;overflow-wrap:anywhere}
    .page-shell{width:100%;max-width:720px;margin:0 auto}
    .meta{display:flex;flex-wrap:wrap;gap:6px 12px;margin:0 0 10px;color:var(--muted);font-family:sans-serif;font-size:12px;font-weight:600;line-height:1.5}
    #article-body{-webkit-user-select:text;user-select:text}
    #article-body article > h1{margin:0 0 18px;padding-bottom:14px;border-bottom:1px solid var(--rule);font-size:1.32em;line-height:1.38;font-weight:900;color:var(--ink)}
    #article-body [data-book-content] h1,#article-body [data-book-content] h2,#article-body [data-book-content] h3,#article-body [data-book-content] h4{color:var(--ink);line-height:1.42;margin:1.5em 0 .6em;font-weight:800}
    #article-body [data-book-content] h1{font-size:1.26em}
    #article-body [data-book-content] h2{font-size:1.15em}
    #article-body [data-book-content] h3{font-size:1.06em}
    #article-body p{margin:1em 0;text-align:justify;text-indent:2em}
    #article-body blockquote{margin:1.3em 0;padding-left:14px;border-left:2px solid var(--red);color:var(--muted)}
    #article-body figure{margin:1.6em 0;text-align:center}
    #article-body img{display:block;max-width:100%;height:auto;margin:0 auto;${eInk ? "filter:grayscale(1) contrast(1.15);" : ""}}
    #article-body figcaption{margin-top:8px;color:var(--muted);font-family:sans-serif;font-size:12px;line-height:1.5;text-align:center}
    #article-body table{width:100%;border-collapse:collapse;margin:1.2em 0;font-size:.9em}
    #article-body th,#article-body td{border:1px solid var(--rule);padding:6px 8px;text-align:left}
    #article-body a{color:var(--red);text-decoration:none;border-bottom:1px solid var(--red)}
    #article-body sup a{font-family:sans-serif;font-size:.75em;font-weight:700;padding:0 1px;border-bottom:0}
    #article-body section.notes{margin-top:32px;padding-top:18px;border-top:1px solid var(--rule);color:var(--muted);font-size:.86em;line-height:1.75}
    #article-body section.notes h2{margin:0 0 10px;color:var(--red);font-family:sans-serif;font-size:12px;font-weight:800;letter-spacing:.06em}
    #article-body section.notes p{margin:8px 0;padding-left:10px;border-left:1px solid var(--rule);text-indent:0}
    #article-body section.notes strong{margin-right:6px;color:var(--red)}
    .article-nav{margin-top:34px;padding-top:18px;border-top:1px solid var(--rule);display:flex;flex-direction:column;gap:10px}
    .nav-btn{appearance:none;width:100%;border:1px solid var(--rule);background:var(--soft);padding:10px 12px;text-align:left;font-family:inherit;color:var(--ink);border-radius:0}
    .nav-btn.next{text-align:right}
    .nav-btn:active{border-color:var(--red)}
    .nav-kicker{display:block;font-family:sans-serif;font-size:11px;font-weight:700;color:var(--muted)}
    .nav-title{display:block;margin-top:3px;font-size:14px;font-weight:700;color:var(--ink);white-space:nowrap;overflow:hidden;text-overflow:ellipsis}
    ::selection{background:${eInk ? "#cccccc" : "rgba(139,26,26,.18)"}}
  </style>
</head>
<body>
  <div class="page-shell">
    <div id="article-body">${metaHtml}${chapterMarkup}</div>
    ${navHtml}
  </div>
  <script>
    (function(){
      var timer=0;
      var root=document.getElementById('article-body');
      function sendSelection(){
        clearTimeout(timer);
        timer=setTimeout(function(){
          var sel=window.getSelection();
          var text=sel&&sel.toString().replace(/\\s+/g,' ').trim();
          if(!text||!sel.rangeCount||!root||!root.contains(sel.getRangeAt(0).commonAncestorContainer)){
            window.ReactNativeWebView&&window.ReactNativeWebView.postMessage(JSON.stringify({type:'selectionDismissed'}));
            return;
          }
          var rect=sel.getRangeAt(0).getBoundingClientRect();
          window.ReactNativeWebView&&window.ReactNativeWebView.postMessage(JSON.stringify({
            type:'selection',
            text:text.slice(0,3000),
            rect:{left:rect.left,top:rect.top,right:rect.right,bottom:rect.bottom},
            viewport:{width:window.innerWidth,height:window.innerHeight}
          }));
        },80);
      }
      window.__jojoClearPeriodicalSelection=function(){
        var sel=window.getSelection();
        if(sel)sel.removeAllRanges();
      };
      document.addEventListener('selectionchange',sendSelection,{passive:true});
      window.addEventListener('scroll',sendSelection,{passive:true});
      window.addEventListener('resize',sendSelection,{passive:true});
      document.addEventListener('contextmenu',function(e){e.preventDefault();});
      document.addEventListener('click',function(e){
        var navBtn=e.target&&e.target.closest&&e.target.closest('button[data-nav-article]');
        if(navBtn){
          e.preventDefault();
          var targetId=navBtn.getAttribute('data-nav-article')||'';
          if(targetId&&window.ReactNativeWebView){
            window.ReactNativeWebView.postMessage(JSON.stringify({type:'selectArticle',articleId:targetId}));
          }
          return;
        }
        var link=e.target&&e.target.closest&&e.target.closest('a[href]');
        if(link){
          var rawHref=link.getAttribute('href')||'';
          if(rawHref.startsWith('#'))return;
          e.preventDefault();
          window.ReactNativeWebView&&window.ReactNativeWebView.postMessage(JSON.stringify({type:'externalLink',url:link.href}));
        }
      });
    })();
  </script>
</body>
</html>`;
}

export function createClearPeriodicalSelectionScript(): string {
  return "window.__jojoClearPeriodicalSelection && window.__jojoClearPeriodicalSelection(); true;";
}
