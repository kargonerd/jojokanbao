import { describe, expect, it } from "vitest";
import * as cheerio from "cheerio";
import { convertWereadChapter } from "../src";

describe("WeRead semantic HTML", () => {
  it("strips printed paper page numbers from headings but keeps years and body text", () => {
    const result = convertWereadChapter({
      id: "chapter:page-numbers", sourceCid: "page-numbers", sourceFiles: [],
      title: "关于读书的建议", order: 1, level: 1, contentType: "application/xhtml+xml",
      content: `<html><body>
        <h2>三 关于社会主义制度下的价值法则问题 (16)</h2>
        <h2>实践论（1937）</h2>
        <p>正文里的（16）不是标题，应保留。</p>
      </body></html>`,
    }, []);
    const $ = cheerio.load(result.chapter.body.value);
    expect($("h2").first().text()).toBe("三 关于社会主义制度下的价值法则问题");
    expect($("h2").eq(1).text()).toBe("实践论（1937）");
    expect($("p").first().text()).toBe("正文里的（16）不是标题，应保留。");
  });

  it("keeps editorial stars on prose containing references instead of moving the prose into a note", () => {
    const result = convertWereadChapter({
      id: "chapter:star-prose", sourceCid: "star-prose", sourceFiles: [], title: "国内危机", order: 1, level: 1,
      contentType: "application/xhtml+xml",
      content: '<html><body><h1>国内危机</h1><p>**兰开夏郡12月15日。正文<a id="ref" href="#note"><sup>[1]</sup></a>应当在这里。</p><p id="note">注释说明。</p><p>*4月4日寄自莱茵。消息正文。</p></body></html>',
    }, []);
    const $ = cheerio.load(result.chapter.body.value);
    expect($("p").first().text()).toBe("**兰开夏郡12月15日。正文[1]应当在这里。");
    expect($("#ref").attr("href")).toBe("#note");
    expect(result.annotations).toEqual([]);
    expect($("p").last().text()).toBe("*4月4日寄自莱茵。消息正文。");
  });
  it("keeps adjacent div endnotes in separate paragraphs with their return links", () => {
    const result = convertWereadChapter({
      id: "chapter:div-notes", sourceCid: "div-notes", sourceFiles: [],
      title: "谈话", order: 1, level: 1, contentType: "application/xhtml+xml",
      content: `<html><body><p>正文<a id="ref1" href="#note1">[1]</a>继续<a id="ref2" href="#note2">[2]</a></p>
        <p>注释</p><div><a id="note1" href="#ref1">[1]</a>第一条说明。</div>
        <div><a id="note2" href="#ref2">[2]</a>第二条<strong>说明</strong>。</div></body></html>`,
    }, []);
    const $ = cheerio.load(result.chapter.body.value);
    expect($('p[data-role="note"]').map((_index, e) => $(e).text()).get()).toEqual(["[1]第一条说明。", "[2]第二条说明。"]);
    expect($("#note1").parent().attr("data-indent")).toBe("none");
    expect($("#note2").attr("href")).toBe("#ref2");
    expect($("#ref2").attr("href")).toBe("#note2");
    expect($("#note2").parent().find("strong").text()).toBe("说明");
    expect(result.annotations).toEqual([]);
  });

  it("preserves leaf div paragraphs without nesting existing blocks or treating numbered links as notes", () => {
    const result = convertWereadChapter({
      id: "chapter:div-paragraphs", sourceCid: "div-paragraphs", sourceFiles: [],
      title: "段落", order: 1, level: 1, contentType: "application/xhtml+xml",
      content: `<html><body><div><h2>小标题</h2><div style="text-align:right">第一段。</div><div>第二段。</div>
        <p>已有段落。</p><div><a id="index" href="#destination">[1]</a>普通目录。</div></div></body></html>`,
    }, []);
    const $ = cheerio.load(result.chapter.body.value);
    expect($("p").map((_index, e) => $(e).text()).get()).toEqual(["第一段。", "第二段。", "已有段落。", "[1]普通目录。"]);
    expect($("p").first().attr("data-align")).toBe("right");
    expect($("h2").text()).toBe("小标题");
    expect($("p p, p h2, [data-role='note']")).toHaveLength(0);
  });

  it("removes source CSS and scripts while preserving semantic content", () => {
    const diagnostics: Parameters<typeof convertWereadChapter>[1] = [];
    const result = convertWereadChapter({
      id: "chapter:1",
      sourceCid: "cid",
      sourceFiles: [],
      title: "第一章",
      order: 1,
      level: 1,
      contentType: "application/xhtml+xml",
      content: `<html><head><style>.red{color:red}</style></head><body>
        <div class="red"><h2 id="section">标题</h2><p onclick="evil()">正文<script>alert(1)</script></p></div>
        <span data-wr-footernote="脚注内容"></span>
        <p><img src="https://res.weread.qq.com/image.png" alt="插图"/></p>
      </body></html>`,
    }, diagnostics);
    expect(result.chapter.body.value).toContain('<h2 id="section">标题</h2>');
    expect(result.chapter.body.value).toContain("正文");
    expect(result.chapter.body.value).not.toMatch(/style=|class=|onclick|script|alert/);
    expect(result.annotations).toHaveLength(1);
    expect(result.chapter.body.value).toContain(`data-annotation-id="${result.annotations[0]!.id}"`);
    expect(result.assets).toHaveLength(1);
    expect(result.chapter.body.value).toContain(`data-asset-id="${result.assets[0]!.id}"`);
    expect(diagnostics).toEqual([]);
  });

  it("converts source alignment into a safe semantic attribute", () => {
    const diagnostics: Parameters<typeof convertWereadChapter>[1] = [];
    const result = convertWereadChapter({
      id: "chapter:poem",
      sourceCid: "poem",
      sourceFiles: [],
      title: "忆秦娥·娄山关",
      order: 1,
      level: 1,
      contentType: "application/xhtml+xml",
      content: `<html><body>
        <p class="content-right">1935年2月</p>
        <p style="color:red; text-align: center" onclick="evil()">题记</p>
        <p class="copyright" data-align="wide">普通正文<span data-align="right">内文</span></p>
        <p data-role="evil" data-font="comic" data-size="huge" data-width="999" data-break-before="screen">非法属性</p>
      </body></html>`,
    }, diagnostics);

    expect(result.chapter.body.value).toMatch(/<p (?=[^>]*data-align="right")(?=[^>]*data-font="kai")[^>]*>1935年2月<\/p>/);
    expect(result.chapter.body.value).toContain('<p data-align="center">题记</p>');
    expect(result.chapter.body.value).toContain("<p>普通正文内文</p>");
    expect(result.chapter.body.value).toContain("<p>非法属性</p>");
    expect(result.chapter.body.value.match(/data-align=/g)).toHaveLength(2);
    expect(result.chapter.body.value).not.toMatch(/class=|style=|onclick/);
    expect(diagnostics).toEqual([]);
  });

  it("normalizes common publisher classes into source-independent semantics", () => {
    const diagnostics: Parameters<typeof convertWereadChapter>[1] = [];
    const result = convertWereadChapter({
      id: "chapter:semantics",
      sourceCid: "semantics",
      sourceFiles: [],
      title: "语义章",
      order: 1,
      level: 1,
      contentType: "application/xhtml+xml",
      content: `<html><body>
        <p><span class="bold">重点</span><span class="italic">外文</span><span class="underline">下划线</span><span class="linethrough">删除</span>H<span class="sub">2</span>O<span class="super">2</span></p>
        <p class="quotation">块引用</p><p class="quotation-right">右侧引文</p><p><span class="quotation-inline">行内引用</span></p>
        <p class="poemContent-3-fangsong-topbot">诗行</p>
        <p class="wr-translation content-noindent">译文</p>
        <p class="contentCR">居中</p><p class="content_r">右对齐</p>
        <p><span class="kaiti">楷体编者文字</span></p><div class="bgColor">提示内容</div>
        <h1 class="titleUnderline">带线标题</h1><p><span class="xiao wrTitleBold">小号重点</span></p>
      </body></html>`,
    }, diagnostics);

    expect(result.chapter.body.value).toContain("<strong>重点</strong><em>外文</em><u>下划线</u><s>删除</s>H<sub>2</sub>O<sup>2</sup>");
    expect(result.chapter.body.value).toContain('<blockquote data-font="kai">块引用</blockquote>');
    expect(result.chapter.body.value).toMatch(/<blockquote (?=[^>]*data-font="kai")(?=[^>]*data-align="right")[^>]*>右侧引文<\/blockquote>/);
    expect(result.chapter.body.value).toContain('<q data-font="kai">行内引用</q>');
    expect(result.chapter.body.value).toContain('<p data-role="poem" data-indent="none" data-font="fang-song">诗行</p>');
    expect(result.chapter.body.value).toContain('<p data-role="translation" data-indent="none">译文</p>');
    expect(result.chapter.body.value).toContain('<p data-align="center">居中</p>');
    expect(result.chapter.body.value).toContain('<p data-align="right">右对齐</p>');
    expect(result.chapter.body.value).toContain('<span data-font="kai">楷体编者文字</span>');
    expect(result.chapter.body.value).toContain('<blockquote data-role="aside">提示内容</blockquote>');
    expect(result.chapter.body.value).toContain('<h1><u>带线标题</u></h1>');
    expect(result.chapter.body.value).toContain('<strong data-size="small">小号重点</strong>');
    expect(result.chapter.body.value).not.toMatch(/class=|style=/);
    expect(diagnostics).toEqual([]);
  });

  it("preserves legacy alignment, typography, document roles, and page breaks", () => {
    const result = convertWereadChapter({
      id: "chapter:legacy-semantics",
      sourceCid: "legacy-semantics",
      sourceFiles: [],
      title: "旧版排版",
      order: 1,
      level: 1,
      contentType: "application/xhtml+xml",
      content: `<html><body>
        <h1 class="thirdTitle title-c force-page-break">第一章</h1>
        <h2 class="fourthTitle title-l">第一节</h2>
        <p class="bodyContent-1-c"><b>一九五八年二月十九日</b></p>
        <p class="bodyContent-3-kaiti-top-2"><i>楷体来信</i></p>
        <p class="content-b">内容提要</p><p class="content_b">一、外交方针</p>
        <p class="content-0">（1901—1904年）</p>
        <p class="author">署名</p>
        <p class="letters">同志：</p>
        <p class="text-letters">书信正文</p>
        <p class="biaozhu">（A产品在本领域消费）</p>
      </body></html>`,
    }, []);

    expect(result.chapter.body.value).toMatch(/<h1 (?=[^>]*data-align="center")(?=[^>]*data-break-before="page")[^>]*>第一章<\/h1>/);
    expect(result.chapter.body.value).toContain('<h2 data-align="left">第一节</h2>');
    expect(result.chapter.body.value).toContain('<p data-align="center"><strong>一九五八年二月十九日</strong></p>');
    expect(result.chapter.body.value).toContain('<p data-font="kai"><em>楷体来信</em></p>');
    expect(result.chapter.body.value).toContain('<p data-role="subheading" data-indent="none">内容提要</p>');
    expect(result.chapter.body.value).toContain('<p data-role="subheading" data-indent="none">一、外交方针</p>');
    expect(result.chapter.body.value).toMatch(/<p (?=[^>]*data-role="subheading")(?=[^>]*data-align="center")(?=[^>]*data-indent="none")[^>]*>（1901—1904年）<\/p>/);
    expect(result.chapter.body.value).toMatch(/<p (?=[^>]*data-role="attribution")(?=[^>]*data-align="right")(?=[^>]*data-indent="none")[^>]*>署名<\/p>/);
    expect(result.chapter.body.value).toMatch(/<p (?=[^>]*data-role="salutation")(?=[^>]*data-indent="none")[^>]*>同志：<\/p>/);
    expect(result.chapter.body.value).toContain('<p data-role="letter">书信正文</p>');
    expect(result.chapter.body.value).toMatch(/<p (?=[^>]*data-role="annotation")(?=[^>]*data-indent="none")[^>]*>（A产品在本领域消费）<\/p>/);
    expect(result.chapter.body.value).not.toMatch(/class=|<b>|<i>/);
  });

  it("pairs parenthesized publisher notes without treating ordinary parentheses as notes", () => {
    const diagnostics: Parameters<typeof convertWereadChapter>[1] = [];
    const result = convertWereadChapter({
      id: "chapter:linked-note",
      sourceCid: "linked-note",
      sourceFiles: [],
      title: "带编者注的正文",
      order: 1,
      level: 1,
      contentType: "application/xhtml+xml",
      content: `<html><body>
        <p>正文<a href="#note-1"><span class="super">(1)</span></a>，后文。</p>
        <p>（2）这是正文，不应被移走。</p>
        <p class="content-k"><a id="note-1" href="#back-1">(1)</a> 第一条编者注。</p>
      </body></html>`,
    }, diagnostics);

    expect(result.annotations).toMatchObject([{ label: "1", body: { value: "第一条编者注。" } }]);
    expect(result.chapter.body.value).toContain("正文<sup data-annotation-id=");
    expect(result.chapter.body.value).not.toContain('<a href="#note-1">');
    expect(result.chapter.body.value).toContain("（2）这是正文，不应被移走。");
    expect(result.chapter.body.value).not.toContain("第一条编者注");
  });

  it("converts fnContent endnotes and their printed markers into annotations", () => {
    const result = convertWereadChapter({
      id: "chapter:fncontent",
      sourceCid: "fncontent",
      sourceFiles: [],
      title: "回忆录",
      order: 1,
      level: 1,
      contentType: "application/xhtml+xml",
      content: `<html><body>
        <p>派珀<a href="#jz_1_1"><sup>(1)</sup></a>飞机从上空盘旋。</p>
        <hr/>
        <p class="fnContent-1-6"><a href="#jzyy_1_1">(1)</a> Piper，美国飞机制造公司名。</p>
      </body></html>`,
    }, []);

    expect(result.annotations).toMatchObject([{
      label: "1",
      body: { format: "text", value: "Piper，美国飞机制造公司名。" },
    }]);
    expect(result.chapter.body.value).toContain("派珀<sup data-annotation-id=");
    expect(result.chapter.body.value).toContain("</sup>飞机从上空盘旋。");
    expect(result.chapter.body.value).not.toMatch(/fnContent|jz_1_1|jzyy_1_1|美国飞机制造公司名/);
  });

  it("keeps inline glyph images inline and binds image descriptions to figures", () => {
    const diagnostics: Parameters<typeof convertWereadChapter>[1] = [];
    const result = convertWereadChapter({
      id: "chapter:images",
      sourceCid: "images",
      sourceFiles: [],
      title: "图片章",
      order: 1,
      level: 1,
      contentType: "application/xhtml+xml",
      content: `<html><body>
        <p>公式前<img class="h-pic" src="https://example.com/glyph.png"/>公式后</p>
        <div class="qrbodyPic"><img class="width70" src="https://example.com/photo.png"/><p class="imgtitle">图片说明</p></div>
        <p class="signImg"><img src="https://example.com/signature.png" alt="作者签名"/></p>
      </body></html>`,
    }, diagnostics);

    expect(result.chapter.body.value).toMatch(/公式前<span (?=[^>]*data-role="inline-image")(?=[^>]*data-asset-id="asset:image-[^"]+")[^>]*><\/span>公式后/);
    expect(result.chapter.body.value).toMatch(/<figure data-asset-id="asset:image-[^"]+" data-width="70"><figcaption>图片说明<\/figcaption><\/figure>/);
    expect(result.chapter.body.value).toMatch(/<figure data-asset-id="asset:image-[^"]+" data-width="30" data-role="signature"><figcaption>作者签名<\/figcaption><\/figure>/);
    expect(result.assets.map(({ role, caption }) => [role, caption])).toEqual([
      ["inline", null],
      ["content", "图片说明"],
      ["signature", null],
    ]);
    expect(diagnostics).toEqual([]);
  });

  it("normalizes cover, full-width, table, and variant image containers", () => {
    const result = convertWereadChapter({
      id: "chapter:image-roles",
      sourceCid: "image-roles",
      sourceFiles: [],
      title: "图片语义",
      order: 1,
      level: 1,
      contentType: "application/xhtml+xml",
      content: `<html><body>
        <h1 class="frontCover"><img src="https://example.com/cover.jpg" alt="封面"/></h1>
        <img class="qqreader-fullimg" src="https://example.com/full.jpg"/>
        <p class="bleed-pic1"><img src="https://example.com/bleed.png"/></p>
        <p class="pic_table"><img src="https://example.com/table.png" alt="table"/></p>
        <div class="bodPic"><img src="https://example.com/body.jpg"/><p class="biaozhu">图内标注</p></div>
        <div class="qrbodyPic1"><img src="https://example.com/variant.jpg"/></div>
      </body></html>`,
    }, []);

    expect(result.assets.map((asset) => asset.role)).toEqual([
      "cover", "full-width", "full-width", "table", "content", "content",
    ]);
    expect(result.chapter.body.value.match(/data-role="cover"/g)).toHaveLength(1);
    expect(result.chapter.body.value.match(/data-role="full-width"/g)).toHaveLength(2);
    expect(result.chapter.body.value.match(/data-role="table-image"/g)).toHaveLength(1);
    expect(result.chapter.body.value).toContain('<p data-role="annotation" data-indent="none">图内标注</p>');
    expect(result.chapter.body.value.match(/<figure/g)).toHaveLength(6);
    expect(result.chapter.body.value).not.toMatch(/<figure[^>]*>\s*<figure/);
    expect(result.chapter.body.value).not.toMatch(/class=|<figcaption>(?:封面|table)<\/figcaption>/);
  });

  it("does not let empty body metadata or empty figures swallow later content", () => {
    const result = convertWereadChapter({
      id: "chapter:empty-elements",
      sourceCid: "empty-elements",
      sourceFiles: [],
      title: "空元素",
      order: 1,
      level: 1,
      contentType: "application/xhtml+xml",
      content: `<html><body><title></title>
        <img class="qqreader-fullimg" src="https://example.com/full.jpg"/>
        <p class="biaozhu">第一条标注</p><p class="biaozhu">第二条标注</p>
      </body></html>`,
    }, []);

    expect(result.chapter.body.value).toContain('<figure data-asset-id=');
    expect(result.chapter.body.value).toContain('</figure>');
    expect(result.chapter.body.value.match(/data-role="annotation"/g)).toHaveLength(2);
    expect(result.chapter.body.value).not.toContain("&lt;p");
  });

  it("keeps every body when an exporter concatenates XHTML files into one chapter", () => {
    const diagnostics: Parameters<typeof convertWereadChapter>[1] = [];
    const result = convertWereadChapter({
      id: "chapter:joined",
      sourceCid: "joined",
      sourceFiles: ["heading.xhtml", "content.xhtml"],
      title: "合并章",
      order: 1,
      level: 1,
      contentType: "application/xhtml+xml",
      content: `<html><head><title>标题页</title></head><body><h1>合并章</h1></body></html>
        <html><head><title>正文页</title></head><body><p>不能丢失的正文</p><p>第二段</p></body></html>`,
    }, diagnostics);

    expect(result.chapter.body.value).toContain("<h1>合并章</h1>");
    expect(result.chapter.body.value).toContain("<p>不能丢失的正文</p>");
    expect(result.chapter.body.value).toContain("<p>第二段</p>");
    expect(diagnostics).toEqual([]);
  });

  it("separates repeated anchors in concatenated bodies and preserves local links", () => {
    const result = convertWereadChapter({
      id: "chapter:joined", sourceCid: "joined", sourceFiles: [], title: "合并章", order: 1, level: 1,
      contentType: "application/xhtml+xml",
      content: `<html><body id="cid"><h1 id="section">标题页</h1><h2 id="section">标题副行</h2><a href="#section">标题链接</a></body></html>
        <html><body id="cid"><p id="section">完整正文</p><p id="jojo-body-2-section">保留原有 ID</p>
        <a href="#section">正文链接</a><a href="#cid">本页开头</a>
        <a data-target-id="chapter:other" data-anchor-id="section">跨章链接</a></body></html>`,
    }, []);
    const $ = cheerio.load(result.chapter.body.value);
    const ids = $("[id]").map((_index, element) => $(element).attr("id")!).get();
    expect(new Set(ids).size).toBe(ids.length);
    expect($("a").eq(0).attr("href")).toBe("#section");
    expect($("a").eq(1).attr("href")).toBe("#jojo-body-2-section-2");
    expect($("#jojo-body-2-section-2").text()).toBe("完整正文");
    expect($("a").eq(2).attr("href")).toBe("#jojo-body-2-cid");
    expect($("a").eq(3).attr("data-anchor-id")).toBe("section");
  });

  it("keeps page destinations neutral without swallowing text or stripping real links", () => {
    const result = convertWereadChapter({
      id: "chapter:pages", sourceCid: "pages", sourceFiles: [], title: "页码锚点", order: 1, level: 1,
      contentType: "application/xhtml+xml",
      content: `<html><body><p>因为有矛盾存<a id="page16"></a>在。</p>
        <p><a id="page17"/>后续正文。</p><p><a id="section">定位范围内的正文。</a></p>
        <a href="#page16">回到页码</a><a href="https://example.com">外部链接</a>
        <a data-target-id="chapter:other" data-anchor-id="section">跨章链接</a></body></html>`,
    }, []);
    const $ = cheerio.load(result.chapter.body.value);
    expect($("#page16").prop("tagName")).toBe("SPAN");
    expect($("#page16").text()).toBe("");
    expect($("#page17").text()).toBe("");
    expect($("p").eq(0).text()).toBe("因为有矛盾存在。");
    expect($("p").eq(1).text()).toBe("后续正文。");
    expect($("#section").prop("tagName")).toBe("SPAN");
    expect($("#section").text()).toBe("定位范围内的正文。");
    expect($("a[href='#page16']").text()).toBe("回到页码");
    expect($("a[href='https://example.com']").text()).toBe("外部链接");
    expect($("a[data-target-id='chapter:other']").text()).toBe("跨章链接");
  });

  it("does not create nested superscripts when source markup is already semantic", () => {
    const result = convertWereadChapter({
      id: "chapter:sup",
      sourceCid: "sup",
      sourceFiles: [],
      title: "上标",
      order: 1,
      level: 1,
      contentType: "application/xhtml+xml",
      content: '<html><body><p>正文<sup><span class="super">1</span></sup></p></body></html>',
    }, []);

    expect(result.chapter.body.value).toContain("正文<sup>1</sup>");
    expect(result.chapter.body.value).not.toContain("<sup><sup>");
  });

  it("unwraps invalid style spans around blocks without losing their text", () => {
    const result = convertWereadChapter({
      id: "chapter:block-span",
      sourceCid: "block-span",
      sourceFiles: [],
      title: "非法外层",
      order: 1,
      level: 1,
      contentType: "application/xhtml+xml",
      content: '<html><body><span class="kaiti"><p>第一段</p><p>第二段</p></span><span class="quotation-inline"><p>整段引文</p></span></body></html>',
    }, []);

    expect(result.chapter.body.value).toContain('<p data-font="kai">第一段</p><p data-font="kai">第二段</p>');
    expect(result.chapter.body.value).toContain('<blockquote data-font="kai">整段引文</blockquote>');
    expect(result.chapter.body.value).not.toMatch(/<span[^>]*><p/);
  });

  it("drops the exporter footnote icon instead of treating it as a content asset", () => {
    const diagnostics: Parameters<typeof convertWereadChapter>[1] = [];
    const result = convertWereadChapter({
      id: "chapter:1",
      sourceCid: "cid",
      sourceFiles: [],
      title: "第一章",
      order: 1,
      level: 1,
      contentType: "application/xhtml+xml",
      content: '<html><body><img class="qqreader-footnote" src="../Images/note.png" data-wr-footernote="注释"/></body></html>',
    }, diagnostics);
    expect(result.annotations).toHaveLength(1);
    expect(result.assets).toEqual([]);
    expect(diagnostics).toEqual([]);
  });

  it("preserves an explicit EPUB footnote label and removes unsafe relative links", () => {
    const diagnostics: Parameters<typeof convertWereadChapter>[1] = [];
    const result = convertWereadChapter({
      id: "chapter:epub",
      sourceCid: "epub",
      sourceFiles: [],
      title: "第一章",
      order: 1,
      level: 1,
      contentType: "application/xhtml+xml",
      content: `<html><body><p>正文<span data-wr-footernote="原注内容" data-jojo-footnote-label="12"></span></p>
        <p><a href="part0047.html#note_12">遗留内部链接</a></p>
        <p><img src="https://example.com/image.png" alt="Image"/></p></body></html>`,
    }, diagnostics);

    expect(result.annotations).toMatchObject([{ label: "12", body: { value: "原注内容" } }]);
    expect(result.chapter.body.value).not.toContain("part0047.html");
    expect(result.chapter.body.value).not.toContain("<figcaption>Image</figcaption>");
    expect(result.assets).toMatchObject([{ alt: null, caption: null }]);
  });

  it("keeps title notes outside the numbered footnote sequence", () => {
    const diagnostics: Parameters<typeof convertWereadChapter>[1] = [];
    const result = convertWereadChapter({
      id: "chapter:1",
      sourceCid: "cid",
      sourceFiles: [],
      title: "湖南农民运动考察报告",
      order: 1,
      level: 1,
      contentType: "application/xhtml+xml",
      content: `<html><body>
        <h3 class="chapterTitle">湖南农民运动考察报告<img class="qqreader-footnote" src="../Images/note.png" alt="篇名编者注"/></h3>
        <p>湖南<img class="qqreader-footnote" src="../Images/note.png" alt="湖南注"/>正文</p>
        <p>辛亥革命<img class="qqreader-footnote" src="../Images/note.png" alt="辛亥革命注"/>正文</p>
      </body></html>`,
    }, diagnostics);

    expect(result.annotations.map(({ label, body }) => [label, body.value])).toEqual([
      ["*", "篇名编者注"],
      ["1", "湖南注"],
      ["2", "辛亥革命注"],
    ]);
  });

  it("restarts numbering when one decoded file contains another article", () => {
    const diagnostics: Parameters<typeof convertWereadChapter>[1] = [];
    const result = convertWereadChapter({
      id: "chapter:1",
      sourceCid: "cid",
      sourceFiles: [],
      title: "合并章节",
      order: 1,
      level: 1,
      contentType: "application/xhtml+xml",
      content: `<html><body>
        <h3 class="chapterTitle">第一篇</h3>
        <p>甲<img class="qqreader-footnote" src="../Images/note.png" alt="第一篇注一"/></p>
        <p>乙<img class="qqreader-footnote" src="../Images/note.png" alt="第一篇注二"/></p>
        <h3 class="chapterTitle">第二篇</h3>
        <p>丙<img class="qqreader-footnote" src="../Images/note.png" alt="第二篇注一"/></p>
      </body></html>`,
    }, diagnostics);

    expect(result.annotations.map((annotation) => annotation.label)).toEqual(["1", "2", "1"]);
  });

  it("preserves prose nested by malformed non-void footnote markup", () => {
    const diagnostics: Parameters<typeof convertWereadChapter>[1] = [];
    const result = convertWereadChapter({
      id: "chapter:1",
      sourceCid: "cid",
      sourceFiles: [],
      title: "第一章",
      order: 1,
      level: 1,
      contentType: "application/xhtml+xml",
      content: '<html><body><p>辛亥革命<img class="qqreader-footnote" src="../Images/note.png" alt="注释">，后续正文</img></p></body></html>',
    }, diagnostics);

    expect(result.chapter.body.value).toContain("</sup>，后续正文");
    expect(result.annotations).toHaveLength(1);
  });

  it("normalizes reliably paired plain-text footnotes and adjacent markers", () => {
    const diagnostics: Parameters<typeof convertWereadChapter>[1] = [];
    const result = convertWereadChapter({
      id: "chapter:plain",
      sourceCid: "plain",
      sourceFiles: [],
      title: "纯文本章",
      order: 1,
      level: 1,
      contentType: "text/plain",
      content: "甲[1][2]乙\n\n[1] 第一条注释\n\n[2] 第二条注释",
    }, diagnostics);

    expect(result.annotations.map(({ label, body }) => [label, body.value])).toEqual([
      ["1", "第一条注释"],
      ["2", "第二条注释"],
    ]);
    expect(result.chapter.body.value).not.toContain("第一条注释");
    expect(result.chapter.body.value.match(/data-annotation-id=/g)).toHaveLength(2);
  });

  it("preserves plain-text source lines as paragraphs and keeps intentional blank lines", () => {
    const result = convertWereadChapter({
      id: "chapter:chronicle",
      sourceCid: "chronicle",
      sourceFiles: [],
      title: "1964年 七十一岁",
      order: 1,
      level: 1,
      contentType: "text/plain",
      content: "    同日 会见代表团。\r\n    7月9日 下午，发表谈话。\r\n\r\n    7月10日 接见外宾。\r\n",
    }, []);

    expect(result.chapter.body.value).toBe(
      "<p>同日 会见代表团。</p><p>7月9日 下午，发表谈话。</p><p><br /></p><p>7月10日 接见外宾。</p>",
    );
  });

  it("turns a leading-star editor note into an annotation", () => {
    const diagnostics: Parameters<typeof convertWereadChapter>[1] = [];
    const result = convertWereadChapter({
      id: "chapter:star",
      sourceCid: "star",
      sourceFiles: [],
      title: "中国人民站起来了",
      order: 1,
      level: 1,
      contentType: "application/xhtml+xml",
      content: "<html><body><p>（一九四九年九月二十一日）</p><p>*这是编者注</p><p>正文</p></body></html>",
    }, diagnostics);

    expect(result.annotations).toMatchObject([{ kind: "editor-note", label: "*", body: { value: "这是编者注" } }]);
    expect(result.chapter.body.value).not.toContain("这是编者注");
    expect(result.chapter.body.value).toContain("data-annotation-id=");
  });

  it("separates an editor note joined to the date paragraph", () => {
    const diagnostics: Parameters<typeof convertWereadChapter>[1] = [];
    const result = convertWereadChapter({
      id: "chapter:inline-star",
      sourceCid: "inline-star",
      sourceFiles: [],
      title: "三大运动的伟大胜利",
      order: 1,
      level: 1,
      contentType: "application/xhtml+xml",
      content: "<html><body><p>（一九五一年十月二十三日）*这是开会词。</p><p>正文</p></body></html>",
    }, diagnostics);

    expect(result.annotations).toMatchObject([{ kind: "editor-note", body: { value: "这是开会词。" } }]);
    expect(result.chapter.body.value).toContain("（一九五一年十月二十三日）<sup");
    expect(result.chapter.body.value).not.toContain("这是开会词");
  });
});
