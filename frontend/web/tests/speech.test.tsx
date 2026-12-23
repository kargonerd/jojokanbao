import { StrictMode, useState } from "react";
import { act, cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { SpeechPlayer } from "../src/reading/SpeechPlayer";
import { ReadingBookshelfContext } from "../src/reading/ReadingBookshelfContext";
import { DEFAULT_SPEECH_PROVIDERS, speechSegments, splitSpeechText, speechKey, speechObjectBase } from "../src/reading/speech";
import { readSpeechProgress, saveSpeechProgress, speechFingerprint } from "../src/reading/speechProgress";
import { useAccountSessionStore } from "../src/account/session";

class AudioMock extends EventTarget {
  static instances: AudioMock[] = [];
  currentTime = 0;
  duration = 10;
  onended: (() => void) | null = null;
  onerror: (() => void) | null = null;
  ontimeupdate: (() => void) | null = null;
  onloadedmetadata: (() => void) | null = null;
  ondurationchange: (() => void) | null = null;
  playbackRate = 1;
  preload = "";
  readyState = 1;
  src: string;

  constructor(src: string) {
    super();
    this.src = src;
    if (src.includes("/speech/stream/?")) this.duration = Infinity;
    AudioMock.instances.push(this);
  }

  pause = vi.fn();
  load = vi.fn();
  removeAttribute = vi.fn((attribute: string) => { if (attribute === "src") this.src = ""; });
  play = vi.fn(async () => { this.onloadedmetadata?.(); });
}

const capabilities = { defaultProvider: "edge", requiresAuth: false, providers: [
  ...DEFAULT_SPEECH_PROVIDERS,
  { id: "mimo", label: "小米 MiMo", description: "精品音色", available: true,
    voices: [{ id: "冰糖", label: "冰糖", description: "普通话女声" }] },
] };
const fetchMock = vi.fn(async (input: RequestInfo | URL, _init?: RequestInit) => input === "/api/v1/speech/providers?v=2"
  ? Response.json(capabilities) : new Response(new Blob(["audio"]), {
  status: 200,
  headers: { "Content-Type": "audio/mpeg" },
}));

describe("reader speech", () => {
  it.each(["white", "ivory", "dark"] as const)("keeps the %s reader theme in portaled player and settings", async (paperColor) => {
    render(<ReadingBookshelfContext.Provider value={{ available: true, added: false, busy: false, toggle: vi.fn(), paperColor }}>
      <SpeechPlayer segments={["正文。"]} label="听本章" title="测试书" artworkUrl="https://example.test/cover.jpg" />
    </ReadingBookshelfContext.Provider>);
    fireEvent.click(screen.getByRole("button", { name: "打开听本章播放器" }));
    await waitFor(() => expect(AudioMock.instances[0]?.play).toHaveBeenCalledOnce());
    const player = screen.getByRole("dialog", { name: "听本章播放器" });
    expect(player.closest("[data-speech-theme]")?.getAttribute("data-speech-theme")).toBe(paperColor);
    expect(player.querySelector(".speech-player__ambience")).toBeNull();
    fireEvent.click(screen.getByRole("button", { name: "选择听读声音" }));
    expect(screen.getByRole("dialog", { name: "选择声音设置" }).closest("[data-speech-theme]")?.getAttribute("data-speech-theme")).toBe(paperColor);
    fireEvent.click(within(screen.getByRole("dialog", { name: "选择声音设置" })).getByRole("button", { name: "关闭设置" }));
    fireEvent.click(screen.getByRole("button", { name: "收起听读播放器" }));
    const mini = screen.getByRole("region", { name: "迷你听读播放器" });
    expect(mini.getAttribute("data-speech-theme")).toBe(paperColor);
    expect(mini.querySelector(".speech-player__ambience")).toBeNull();
  });

  it("changes the mini player theme without recreating the active audio", async () => {
    const content = (paperColor: "white" | "dark") => <ReadingBookshelfContext.Provider value={{ available: true, added: false, busy: false, toggle: vi.fn(), paperColor }}>
      <SpeechPlayer segments={["正文。"]} label="听本章" title="测试书" />
    </ReadingBookshelfContext.Provider>;
    const { rerender } = render(content("white"));
    fireEvent.click(screen.getByRole("button", { name: "打开听本章播放器" }));
    await waitFor(() => expect(AudioMock.instances[0]?.play).toHaveBeenCalledOnce());
    fireEvent.click(screen.getByRole("button", { name: "收起听读播放器" }));
    const audio = AudioMock.instances[0]!;
    rerender(content("dark"));
    expect(screen.getByRole("region", { name: "迷你听读播放器" }).getAttribute("data-speech-theme")).toBe("dark");
    expect(AudioMock.instances).toHaveLength(1);
    expect(audio.pause).not.toHaveBeenCalled();
  });

  it.each(["play", "voice"])("retries failed voice loading from the %s control and automatically plays", async (control) => {
    const providerResponses = vi.fn().mockResolvedValueOnce(new Response(null, { status: 503 }))
      .mockImplementation(async () => Response.json(capabilities));
    vi.stubGlobal("fetch", vi.fn(async (input: RequestInfo | URL) => String(input).includes("/providers")
      ? providerResponses() : new Response(new Blob(["audio"]), { headers: { "Content-Type": "audio/mpeg" } })));
    render(<SpeechPlayer segments={["正文。"]} label="听本章" />);
    fireEvent.click(screen.getByRole("button", { name: "打开听本章播放器" }));
    await waitFor(() => expect(screen.getByText("声音加载失败，请重试")).toBeTruthy());
    expect(screen.queryByRole("button", { name: "取消加载" })).toBeNull();
    expect(AudioMock.instances).toHaveLength(0);
    if (control === "voice") {
      fireEvent.click(screen.getByRole("button", { name: "选择听读声音" }));
      fireEvent.click(screen.getByRole("button", { name: "重试" }));
    } else fireEvent.click(screen.getByRole("button", { name: "开始听读" }));
    await waitFor(() => expect(AudioMock.instances[0]?.play).toHaveBeenCalledOnce());
    expect(providerResponses).toHaveBeenCalledTimes(2);
    expect(screen.queryByText("声音加载失败，请重试")).toBeNull();
  });

  it("plays an unknown-duration stream and resolves complete audio for a paused seek", async () => {
    const text = "这是一段需要流式播放的正文。";
    const key = await speechKey("mimo", "stream-test", "白桦", text);
    const requests: string[] = [];
    vi.stubGlobal("fetch", vi.fn(async (input: RequestInfo | URL) => {
      const url = String(input); requests.push(url);
      if (url.includes("/providers")) return Response.json({ defaultProvider: "mimo", defaultVoice: "白桦", cdnBase: "https://speech-test.example", providers: [{
        id: "mimo", available: true, streaming: true, cacheVersion: "stream-test", voices: [{ id: "白桦", label: "男声" }],
      }] });
      if (url.endsWith("?stream=true")) return Response.json({ formatVersion: "jojo-speech-stream/1", ticket: "a".repeat(100), expiresAt: Date.now() / 1000 + 900 });
      if (url === "/api/v1/speech") return Response.json({ formatVersion: "jojo-speech-segment/1", key,
        object: `${speechObjectBase("mimo", key)}/${"b".repeat(64)}.mp3`, duration: 10 });
      return new Response(null, { status: 404 });
    }));
    render(<SpeechPlayer segments={[text]} label="听本章" />);
    fireEvent.click(screen.getByRole("button", { name: "打开听本章播放器" }));
    await waitFor(() => expect(AudioMock.instances[0]?.play).toHaveBeenCalled());
    expect(AudioMock.instances[0]!.duration).toBe(Infinity);
    act(() => { AudioMock.instances[0]!.currentTime = 3; AudioMock.instances[0]!.ontimeupdate?.(); });
    fireEvent.click(screen.getByRole("button", { name: "暂停听读" }));
    fireEvent.click(screen.getByRole("button", { name: "继续听读" }));
    await waitFor(() => expect(AudioMock.instances[0]!.play).toHaveBeenCalledTimes(2));
    expect(AudioMock.instances).toHaveLength(1);
    fireEvent.click(screen.getByRole("button", { name: "暂停听读" }));
    fireEvent.click(screen.getByRole("button", { name: "前进15秒" }));
    await waitFor(() => expect(AudioMock.instances).toHaveLength(2));
    expect(requests.filter((url) => url.endsWith("?stream=true"))).toHaveLength(1);
    expect(requests).toContain("/api/v1/speech");
    expect(AudioMock.instances[1]!.currentTime).toBeCloseTo(9.95);
    expect(AudioMock.instances[1]!.play).not.toHaveBeenCalled();
    fireEvent.click(screen.getByRole("button", { name: "继续听读" }));
    await waitFor(() => expect(AudioMock.instances[1]!.play).toHaveBeenCalled());
  });
  it("reports the current speech location when audio advances and preserves it on pause", async () => {
    const segments = ["第一段。这里还有一句。", "第二段。接着朗读。"];
    const showSpeechLocation = vi.fn();
    render(<ReadingBookshelfContext.Provider value={{ available: false, added: false, busy: false, toggle: vi.fn(), getSpeechPosition: () => null, showSpeechLocation }}>
      <SpeechPlayer label="听本章" segments={segments} activeQueueId="one" />
    </ReadingBookshelfContext.Provider>);
    fireEvent.click(screen.getByRole("button", { name: "打开听本章播放器" }));
    await waitFor(() => expect(AudioMock.instances[0]?.play).toHaveBeenCalled());
    fireEvent.click(screen.getByRole("button", { name: "收起听读播放器" }));
    await waitFor(() => expect(showSpeechLocation).toHaveBeenLastCalledWith({ chapterId: "one", segments, index: 0 }, true));
    const updates = showSpeechLocation.mock.calls.length;
    act(() => { AudioMock.instances[0]!.currentTime = 5.1; AudioMock.instances[0]!.ontimeupdate?.(); });
    expect(showSpeechLocation).toHaveBeenCalledTimes(updates);
    fireEvent.click(screen.getByRole("button", { name: "暂停听读" }));
    expect(showSpeechLocation).toHaveBeenLastCalledWith({ chapterId: "one", segments, index: 0 }, false);
    fireEvent.click(screen.getByRole("button", { name: "继续听读" }));
    await waitFor(() => expect(AudioMock.instances[0]!.play).toHaveBeenCalledTimes(2));
    act(() => AudioMock.instances[0]!.onended?.());
    await waitFor(() => expect(showSpeechLocation).toHaveBeenLastCalledWith({ chapterId: "one", segments, index: 1 }, true));
    fireEvent.click(screen.getByRole("button", { name: "关闭迷你播放器" }));
    expect(showSpeechLocation).toHaveBeenLastCalledWith(null, false);
  });
  it("loads the next listening chapter independently of the chapter being browsed", async () => {
    const browse = vi.fn();
    const loadQueueItem = vi.fn(async () => ({ title: "第二章", segments: ["第二章的正文。"] }));
    const controls = { available: false, added: false, busy: false, toggle: vi.fn(), getSpeechPosition: () => null };
    const view = render(<ReadingBookshelfContext.Provider value={controls}><SpeechPlayer
      label="听本章" title="第一章" segments={["第一章的正文。"]} activeQueueId="one"
      queueItems={[{ id: "one", title: "第一章" }, { id: "two", title: "第二章" }]}
      loadQueueItem={loadQueueItem} onQueueItemChange={browse} /></ReadingBookshelfContext.Provider>);
    fireEvent.click(screen.getByRole("button", { name: "打开听本章播放器" }));
    await waitFor(() => expect(AudioMock.instances[0]?.play).toHaveBeenCalled());
    act(() => AudioMock.instances[0]!.onended?.());
    await waitFor(() => expect(AudioMock.instances[1]?.play).toHaveBeenCalled());
    expect(loadQueueItem).toHaveBeenCalledWith("two");
    expect(browse).not.toHaveBeenCalled();
    expect(screen.getByRole("heading", { name: "第二章" })).toBeTruthy();
    view.unmount();
  });

  it("starts at the reading position, then resumes the same audio after browsing another chapter", async () => {
    const getSpeechPosition = vi.fn(() => ({ text: "第一章前页。当前句子。接着朗读。", offset: 7 }));
    const showSpeechLocation = vi.fn();
    const controls = { available: false, added: false, busy: false, toggle: vi.fn(), getSpeechPosition, showSpeechLocation };
    const queues = [{ id: "one", title: "第一章" }, { id: "two", title: "第二章" }];
    const loadQueueItem = vi.fn(async () => ({ title: "第二章", segments: ["别章正文。"] }));
    const content = (id: string, segments: string[]) => <ReadingBookshelfContext.Provider value={controls}>
      <SpeechPlayer contentId="position-book" label="听本章" segments={segments} title={id === "one" ? "第一章" : "第二章"}
        activeQueueId={id} queueItems={queues} loadQueueItem={loadQueueItem} />
    </ReadingBookshelfContext.Provider>;
    const view = render(content("one", ["第一章", "前页。当前句子。接着朗读。"]));
    fireEvent.click(screen.getByRole("button", { name: "打开听本章播放器" }));
    await waitFor(() => expect(AudioMock.instances[0]?.play).toHaveBeenCalled());
    expect(fetchMock.mock.calls.filter(([url]) => url === "/api/v1/speech").map(([, init]) => JSON.parse(String(init!.body)).text)).toEqual(["接着朗读。"]);
    const audio = AudioMock.instances[0]!;
    act(() => { audio.currentTime = 4; audio.ontimeupdate?.(); });
    fireEvent.click(screen.getByRole("button", { name: "暂停听读" }));
    fireEvent.click(screen.getByRole("button", { name: "收起听读播放器" }));
    view.rerender(content("two", ["第二章", "别章正文。"]));
    fireEvent.click(screen.getByRole("button", { name: "继续听读" }));
    await waitFor(() => expect(audio.play).toHaveBeenCalledTimes(2));
    expect(audio.currentTime).toBe(4);
    expect(AudioMock.instances).toHaveLength(1);
    expect(getSpeechPosition).toHaveBeenCalledOnce();
    await waitFor(() => expect(showSpeechLocation).toHaveBeenLastCalledWith(expect.objectContaining({ chapterId: "one", index: 2 }), true));
    fireEvent.click(screen.getByRole("button", { name: "展开播放器：第一章" }));
    fireEvent.click(screen.getByRole("button", { name: "返回原文" }));
    expect(showSpeechLocation).toHaveBeenLastCalledWith(expect.objectContaining({ chapterId: "one", index: 2 }), true);
  });

  it("plays the preloaded audio element at the next segment and releases it on close", async () => {
    render(<SpeechPlayer label="听本章" segments={["第一段。", "第二段。", "第三段。"]} />);
    fireEvent.click(screen.getByRole("button", { name: "打开听本章播放器" }));
    await waitFor(() => expect(AudioMock.instances).toHaveLength(2));
    const [first, second] = AudioMock.instances;
    expect(second!.load).toHaveBeenCalledOnce();
    expect(second!.play).not.toHaveBeenCalled();
    act(() => first!.onended?.());
    await waitFor(() => expect(second!.play).toHaveBeenCalledOnce());
    expect(second!.src).not.toBe("");
    await waitFor(() => expect(AudioMock.instances).toHaveLength(3));
    fireEvent.click(screen.getByRole("button", { name: "收起听读播放器" }));
    fireEvent.click(screen.getByRole("button", { name: "关闭迷你播放器" }));
    expect(AudioMock.instances[2]!.src).toBe("");
  });
  it("shows the same loading bars immediately in the full and mini player and can cancel", async () => {
    fetchMock.mockImplementation(async (input) => input === "/api/v1/speech/providers?v=2"
      ? Response.json(capabilities) : new Promise<Response>(() => undefined));
    render(<SpeechPlayer label="听本章" segments={["测试正文。"]} />);
    fireEvent.click(screen.getByRole("button", { name: "打开听本章播放器" }));
    expect(screen.queryByText(/已有音频直接播放/u)).toBeNull();
    expect(document.querySelectorAll(".speech-loading i")).toHaveLength(3);
    fireEvent.click(screen.getByRole("button", { name: "收起听读播放器" }));
    expect(document.querySelectorAll(".speech-mini .speech-loading i")).toHaveLength(3);
    fireEvent.click(screen.getByRole("button", { name: "取消加载" }));
    await waitFor(() => expect(document.querySelector(".speech-loading")).toBeNull());
  });

  it("shows only logical voices and migrates the saved female choice", async () => {
    window.localStorage.setItem("jojo-reader-speech-voice:听本章:provider", JSON.stringify({ provider: "mimo", voice: "冰糖" }));
    fetchMock.mockImplementation(async (input) => input === "/api/v1/speech/providers?v=2"
      ? Response.json({ defaultProvider: "auto", defaultVoice: "male", requiresAuth: false, providers: DEFAULT_SPEECH_PROVIDERS })
      : new Response(new Blob(["audio"]), { headers: { "Content-Type": "audio/mpeg" } }));
    render(<SpeechPlayer label="听本章" segments={["测试正文。"]} />);
    fireEvent.click(screen.getByRole("button", { name: "打开听本章播放器" }));
    await waitFor(() => expect(fetchMock).toHaveBeenCalled());
    fireEvent.click(screen.getByRole("button", { name: "选择听读声音" }));
    const choices = within(screen.getByRole("group", { name: "声音选项" }));
    await waitFor(() => expect(choices.getByRole("button", { name: "女声" }).getAttribute("aria-pressed")).toBe("true"));
    expect(choices.getAllByRole("button")).toHaveLength(2);
    expect(choices.getByRole("button", { name: "男声" })).toBeTruthy();
  });

  beforeEach(() => {

    useAccountSessionStore.setState({ initialized: true, userId: "test-reader" });
    window.localStorage.clear();
    vi.stubGlobal("Audio", AudioMock);
    fetchMock.mockClear();
    AudioMock.instances = [];
    vi.stubGlobal("fetch", fetchMock);
    Object.defineProperty(URL, "createObjectURL", {
      configurable: true,
      value: vi.fn(() => "blob:speech"),
    });
    Object.defineProperty(URL, "revokeObjectURL", {
      configurable: true,
      value: vi.fn(() => undefined),
    });
  });

  afterEach(() => {
    cleanup();
    vi.restoreAllMocks();
    vi.unstubAllGlobals();
  });

  it("splits long text at sentence boundaries and respects the request limit", () => {
    const parts = splitSpeechText(`${"很长的一句话，".repeat(30)}结束。第二句话。`, 80);
    expect(parts.length).toBeGreaterThan(2);
    expect(parts.every((part) => part.length <= 80)).toBe(true);
    expect(parts.join("")).toContain("第二句话。");
  });

  it("requires login before opening listening controls or requesting audio", async () => {
    useAccountSessionStore.setState({ initialized: true, userId: null });
    render(<SpeechPlayer segments={["正文"]} label="听本章" />);
    fireEvent.click(screen.getByRole("button", { name: "打开听本章播放器" }));
    expect(screen.getByRole("dialog", { name: "登录后听读" })).toBeTruthy();
    expect(screen.queryByRole("button", { name: "开始听读" })).toBeNull();
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it("stops playback when the reader signs out", async () => {
    render(<SpeechPlayer segments={["正文"]} label="听本章" />);
    fireEvent.click(screen.getByRole("button", { name: "打开听本章播放器" }));
    await waitFor(() => expect(AudioMock.instances.at(-1)?.play).toHaveBeenCalled());
    const audio = AudioMock.instances.at(-1)!;
    act(() => useAccountSessionStore.setState({ userId: null }));
    expect(audio.pause).toHaveBeenCalled();
    expect(screen.queryByRole("button", { name: "暂停听读" })).toBeNull();
  });

  it("waits for delivery settings before the first audio request", async () => {
    let finish!: (value: Response) => void;
    fetchMock.mockImplementationOnce(() => new Promise((resolve) => { finish = resolve; }));
    render(<SpeechPlayer segments={["正文"]} label="听本章" />);
    fireEvent.click(screen.getByRole("button", { name: "打开听本章播放器" }));
    expect(fetchMock.mock.calls.some(([url]) => url === "/api/v1/speech")).toBe(false);
    await act(async () => finish(Response.json(capabilities)));
    await waitFor(() => expect(fetchMock.mock.calls.some(([url]) => url === "/api/v1/speech")).toBe(true));
  });

  it("extracts readable blocks while excluding figures and notes", () => {
    const parts = speechSegments("第一章", [
      "<p>这是第一段。</p>",
      "<figure><figcaption>图片说明</figcaption></figure>",
      "<p>这是第二段。<sup>1</sup></p>",
      '<p data-role="note">不应朗读的注释。</p>',
    ].join(""), "html");

    expect(parts).toEqual(["第一章", "这是第一段。这是第二段。"]);
  });

  it("requests and starts the selected paragraph", async () => {
    render(<StrictMode><SpeechPlayer segments={["标题", "正文第一段。"]} label="听本章" /></StrictMode>);

    fireEvent.click(screen.getByRole("button", { name: "打开听本章播放器" }));
    expect(screen.getByRole("dialog", { name: "听本章播放器" })).toBeTruthy();

    await waitFor(() => expect(fetchMock).toHaveBeenCalledWith("/api/v1/speech", expect.objectContaining({
      method: "POST",
    })));
    const request = fetchMock.mock.calls.find(([input]) => input === "/api/v1/speech")![1]!;
    expect(JSON.parse(String(request.body))).toEqual({
      text: "标题",
      voice: "male",
      provider: "auto",
    });
    expect((await screen.findAllByText("正在朗读")).length).toBeGreaterThan(0);
    expect(screen.getByRole("button", { name: "暂停听读" })).toBeTruthy();
  });

  it("opens the book chapter queue and selects another chapter", () => {
    const onChapterChange = vi.fn();
    render(<SpeechPlayer
      segments={["第一章", "正文第一段。"]}
      label="听本章"
      queueItems={[
        { id: "one", title: "第一章" },
        { id: "two", title: "第二章" },
      ]}
      activeQueueId="one"
      onQueueItemChange={onChapterChange}
    />);

    fireEvent.click(screen.getByRole("button", { name: "打开听本章播放器" }));
    expect(screen.queryByRole("complementary", { name: "章节列表" })).toBeNull();
    expect(screen.getAllByText("加载中").length).toBeGreaterThan(0);
    expect(screen.queryByText("在线生成")).toBeNull();
    const queueButton = screen.getByRole("button", { name: "打开章节列表" });
    fireEvent.click(queueButton);
    expect(screen.getByRole("complementary", { name: "章节列表" })).toBeTruthy();
    expect(queueButton.getAttribute("aria-expanded")).toBe("true");
    expect(screen.getByRole("button", { name: "关闭章节列表" })).toBeTruthy();
    fireEvent.click(screen.getByRole("button", { name: /02 第二章/ }));
    expect(onChapterChange).toHaveBeenCalledWith("two");
    expect(queueButton.getAttribute("aria-expanded")).toBe("false");
  });

  it("uses the reader bookshelf action inside the player", () => {
    const toggle = vi.fn();
    render(
      <ReadingBookshelfContext.Provider value={{ available: true, added: false, busy: false, toggle }}>
        <SpeechPlayer segments={["第一章", "正文第一段。"]} label="听本章" />
      </ReadingBookshelfContext.Provider>,
    );

    fireEvent.click(screen.getByRole("button", { name: "打开听本章播放器" }));
    fireEvent.click(screen.getByRole("button", { name: "加入书架" }));
    expect(toggle).toHaveBeenCalledOnce();
  });

  it("uses a custom timer sheet instead of a native select", () => {
    render(<SpeechPlayer segments={["第一章", "正文第一段。"]} label="听本章" />);

    fireEvent.click(screen.getByRole("button", { name: "打开听本章播放器" }));
    fireEvent.click(screen.getByRole("button", { name: "设置定时关闭" }));
    expect(screen.getByRole("dialog", { name: "定时关闭设置" })).toBeTruthy();
    fireEvent.click(screen.getByRole("button", { name: "15 分钟" }));

    expect(screen.queryByRole("dialog", { name: "定时关闭设置" })).toBeNull();
    expect(screen.getByRole("button", { name: "设置定时关闭" }).textContent).toContain("15 分钟");
    expect(screen.queryByRole("combobox")).toBeNull();
  });

  it("switches provider and sends MiMo voice without a client key", async () => {
    render(<SpeechPlayer segments={["测试原文"]} label="听本章" />);
    fireEvent.click(screen.getByRole("button", { name: "打开听本章播放器" }));
    fireEvent.click(screen.getByRole("button", { name: "选择听读声音" }));
    fireEvent.click(await screen.findByRole("button", { name: "冰糖 普通话女声" }));
    await waitFor(() => expect(fetchMock).toHaveBeenCalledWith("/api/v1/speech", expect.objectContaining({
      body: JSON.stringify({ text: "测试原文", voice: "冰糖", provider: "mimo" }),
    })));
    expect(window.localStorage.getItem("jojo-reader-speech-voice:听本章:provider")).toBe(JSON.stringify({ provider: "mimo", voice: "冰糖" }));
  });

  it("does not restart playback on a parent rerender or a timer setting", async () => {
    const view = render(<SpeechPlayer segments={["测试原文"]} label="听本章" onQueueItemChange={() => undefined} />);
    fireEvent.click(screen.getByRole("button", { name: "打开听本章播放器" }));
    await waitFor(() => expect(AudioMock.instances.at(-1)?.play).toHaveBeenCalled());
    const audio = AudioMock.instances.at(-1)!;
    audio.currentTime = 5;
    view.rerender(<SpeechPlayer segments={["测试原文"]} label="听本章" onQueueItemChange={() => undefined} />);
    fireEvent.click(screen.getByRole("button", { name: "设置定时关闭" }));
    fireEvent.click(screen.getByRole("button", { name: /本篇结束后停止/ }));
    expect(AudioMock.instances.at(-1)).toBe(audio);
    expect(audio.currentTime).toBe(5);
    expect(audio.pause).not.toHaveBeenCalled();
  });

  it("previous and next controls select chapters rather than synthesis chunks", () => {
    const select = vi.fn();
    render(<SpeechPlayer segments={["标题", "段落一", "段落二"]} label="听本章"
      queueItems={[{id:"a",title:"第一章"},{id:"b",title:"第二章"}]} activeQueueId="a" onQueueItemChange={select} />);
    fireEvent.click(screen.getByRole("button", { name: "打开听本章播放器" }));
    fireEvent.click(screen.getByRole("button", { name: "下一章" }));
    expect(select).toHaveBeenCalledWith("b");
  });

  it("returns focus to the mini player after Escape", () => {
    render(<SpeechPlayer segments={["测试"]} label="听本章" />);
    const launcher = screen.getByRole("button", { name: "打开听本章播放器" });
    fireEvent.click(launcher);
    fireEvent.keyDown(window, { key: "Escape" });
    expect(screen.queryByRole("dialog")).toBeNull();
    expect(document.activeElement).toBe(screen.getByRole("button", { name: "展开播放器：测试" }));
  });

  it("shows voice names without provider headings", async () => {
    render(<SpeechPlayer segments={["测试"]} label="听新闻" />);
    fireEvent.click(screen.getByRole("button", { name: "打开听新闻播放器" }));
    fireEvent.click(screen.getByRole("button", { name: "选择听读声音" }));
    await screen.findByRole("button", { name: "冰糖 普通话女声" });
    expect(screen.queryByText(/Microsoft|MiMo|未配置/)).toBeNull();
  });

  it("keeps audio when collapsed and pauses/resumes from the mini player", async () => {
    render(<SpeechPlayer contentId="mini" segments={["测试正文"]} label="听新闻" />);
    fireEvent.click(screen.getByRole("button", { name: "打开听新闻播放器" }));
    await waitFor(() => expect(AudioMock.instances.at(-1)?.play).toHaveBeenCalled());
    const audio = AudioMock.instances.at(-1)!;
    audio.currentTime = 4;
    fireEvent.click(screen.getByRole("button", { name: "收起听读播放器" }));
    expect(screen.getByRole("region", { name: "迷你听读播放器" })).toBeTruthy();
    expect(audio.pause).not.toHaveBeenCalled();
    fireEvent.click(screen.getByRole("button", { name: "暂停听读" }));
    expect(readSpeechProgress("mini")?.fraction).toBe(.4);
    fireEvent.click(screen.getByRole("button", { name: "继续听读" }));
    await waitFor(() => expect(AudioMock.instances.at(-1)?.play).toHaveBeenCalled());
    expect(AudioMock.instances).toHaveLength(1);
    fireEvent.click(screen.getByRole("button", { name: "关闭迷你播放器" }));
    expect(screen.queryByRole("region", { name: "迷你听读播放器" })).toBeNull();
    expect(document.body.dataset.speechMini).toBeUndefined();
  });

  it("hides reader mini chrome without stopping or recreating audio", async () => {
    const controls = { available: false, added: false, busy: false, toggle: () => undefined };
    const player = <SpeechPlayer contentId="reader-chrome" segments={["测试正文"]} label="听本章" />;
    const view = render(<ReadingBookshelfContext.Provider value={controls}>{player}</ReadingBookshelfContext.Provider>);
    fireEvent.click(screen.getByRole("button", { name: "打开听本章播放器" }));
    await waitFor(() => expect(AudioMock.instances[0]?.play).toHaveBeenCalled());
    const audio = AudioMock.instances[0]!;
    fireEvent.click(screen.getByRole("button", { name: "收起听读播放器" }));
    const pauses = audio.pause.mock.calls.length;

    view.rerender(<ReadingBookshelfContext.Provider value={{ ...controls, chromeHidden: true }}>{player}</ReadingBookshelfContext.Provider>);
    expect(screen.queryByRole("region", { name: "迷你听读播放器" })).toBeNull();
    expect(document.querySelector(".speech-mini")?.hasAttribute("inert")).toBe(true);
    expect(document.body.dataset.speechMini).toBe("reader");
    expect(audio.pause).toHaveBeenCalledTimes(pauses);
    expect(AudioMock.instances).toHaveLength(1);

    view.rerender(<ReadingBookshelfContext.Provider value={controls}>{player}</ReadingBookshelfContext.Provider>);
    expect(screen.getByRole("region", { name: "迷你听读播放器" })).toBeTruthy();
    expect(screen.getByRole("button", { name: "暂停听读" })).toBeTruthy();
    expect(audio.pause).toHaveBeenCalledTimes(pauses);
  });

  it("makes no network requests when a signed-out reader opens the login prompt", () => {
    useAccountSessionStore.setState({ userId: null });
    const { container } = render(<SpeechPlayer segments={["正文"]} label="听本章" />);
    expect(container.childElementCount).toBeGreaterThan(0);
    fireEvent.click(screen.getByRole("button", { name: "打开听本章播放器" }));
    expect(screen.getByRole("dialog", { name: "登录后听读" })).toBeTruthy();
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it("stops playback when the reader signs out", async () => {
    render(<SpeechPlayer segments={["正文"]} label="听本章" />);
    fireEvent.click(screen.getByRole("button", { name: "打开听本章播放器" }));
    await waitFor(() => expect(AudioMock.instances.at(-1)?.play).toHaveBeenCalled());
    const audio = AudioMock.instances.at(-1)!;
    act(() => useAccountSessionStore.setState({ userId: null }));
    expect(audio.pause).toHaveBeenCalled();
    expect(screen.queryByRole("button", { name: "暂停听读" })).toBeNull();
  });

  it("docks the mini player in its host without moving the full player or restarting audio", async () => {
    function DockedPlayer() {
      const [target, setTarget] = useState<HTMLDivElement | null>(null);
      return <section aria-label="文章正文">
        <div data-testid="article-scroll">
          <SpeechPlayer contentId="docked" segments={["测试正文"]} label="听新闻" miniPlayerTarget={target} />
        </div>
        <div ref={setTarget} data-testid="article-footer" />
      </section>;
    }
    render(<DockedPlayer />);
    const footer = screen.getByTestId("article-footer");
    expect(within(footer).getByRole("button", { name: "打开听新闻播放器" }).closest(".speech-player")?.classList.contains("is-docked")).toBe(true);
    fireEvent.click(screen.getByRole("button", { name: "打开听新闻播放器" }));
    expect(within(screen.getByRole("region", { name: "文章正文" })).queryByRole("dialog")).toBeNull();
    await waitFor(() => expect(AudioMock.instances.at(-1)?.play).toHaveBeenCalled());
    const audio = AudioMock.instances.at(-1)!;
    fireEvent.click(screen.getByRole("button", { name: "收起听读播放器" }));

    expect(within(footer).getByRole("region", { name: "迷你听读播放器" }).classList.contains("is-docked")).toBe(true);
    expect(within(footer).queryByRole("button", { name: "打开听新闻播放器" })).toBeNull();
    expect(within(screen.getByTestId("article-scroll")).queryByRole("region", { name: "迷你听读播放器" })).toBeNull();
    expect(document.body.dataset.speechMini).toBe("docked");
    expect(audio.pause).not.toHaveBeenCalled();
    fireEvent.click(within(footer).getByRole("button", { name: /展开播放器/ }));
    expect(within(footer).queryByRole("region", { name: "迷你听读播放器" })).toBeNull();
    expect(document.body.dataset.speechMini).toBeUndefined();
    fireEvent.click(screen.getByRole("button", { name: "收起听读播放器" }));
    expect(AudioMock.instances).toHaveLength(1);
    fireEvent.click(within(footer).getByRole("button", { name: "关闭迷你播放器" }));
    expect(within(footer).getByRole("button", { name: "打开听新闻播放器" })).toBeTruthy();
    expect(within(footer).queryByRole("region", { name: "迷你听读播放器" })).toBeNull();
    expect(document.body.dataset.speechMini).toBeUndefined();
  });

  it("restores listening position after remount and starts only when the user opens listening", async () => {
    const props = { contentId: "resume-book", segments: ["正文"], label: "听本章", activeQueueId: "one" };
    const view = render(<SpeechPlayer {...props} />);
    fireEvent.click(screen.getByRole("button", { name: "打开听本章播放器" }));
    await waitFor(() => expect(AudioMock.instances.at(-1)?.play).toHaveBeenCalled());
    const audio = AudioMock.instances.at(-1)!;
    audio.currentTime = 6;
    act(() => audio.ontimeupdate?.());
    view.unmount();
    render(<SpeechPlayer {...props} />);
    expect(AudioMock.instances).toHaveLength(1);
    fireEvent.click(screen.getByRole("button", { name: "打开听本章播放器" }));
    expect(screen.getByText("加载中")).toBeTruthy();
    await waitFor(() => expect(AudioMock.instances).toHaveLength(2));
    expect(AudioMock.instances.at(-1)?.currentTime).toBe(6);
  });

  it("returns to the last listened chapter only when the user opens listening", () => {
    saveSpeechProgress("book", { chapterId: "two", fingerprint: speechFingerprint("第二章"), segmentIndex: 0, fraction: .5, provider: "edge", voice: "zh-CN-XiaoxiaoNeural", updatedAt: Date.now() });
    const change = vi.fn();
    const view = render(<SpeechPlayer contentId="book" segments={["第一章"]} label="听本章" activeQueueId="one" queueItems={[{id:"one", title:"第一章"}, {id:"two", title:"第二章"}]} onQueueItemChange={change} />);
    expect(change).not.toHaveBeenCalled();
    fireEvent.click(screen.getByRole("button", { name: "打开听本章播放器" }));
    expect(change).toHaveBeenCalledWith("two");
    view.rerender(<SpeechPlayer contentId="book" segments={["第二章"]} label="听本章" activeQueueId="two" />);
    expect(screen.getByText("加载中")).toBeTruthy();
  });

  it("discards old progress when text changes or saved data is invalid", () => {
    saveSpeechProgress("updated", { fingerprint: speechFingerprint("旧内容"), segmentIndex: 0, fraction: .5, provider: "edge", voice: "zh-CN-XiaoxiaoNeural", updatedAt: Date.now() });
    render(<SpeechPlayer contentId="updated" segments={["新内容"]} label="听本章" />);
    fireEvent.click(screen.getByRole("button", { name: "打开听本章播放器" }));
    expect(screen.getByText("加载中")).toBeTruthy();
    localStorage.setItem("jojo-speech-progress:v1", '{"invalid":{"fraction":2}}');
    expect(readSpeechProgress("invalid")).toBeUndefined();
  });

  it("uses the news logo when the lead image fails", () => {
    render(<SpeechPlayer segments={["新闻"]} label="听新闻" collectionTitle="Reuters" artworkUrl="/lead.jpg" artworkFallbackUrl="/logo.png" />);
    fireEvent.click(screen.getByRole("button", { name: "打开听新闻播放器" }));
    const artwork = document.querySelector<HTMLImageElement>(".speech-player__artwork img")!;
    expect(artwork.getAttribute("src")).toBe("/lead.jpg");
    fireEvent.error(artwork);
    expect(artwork.getAttribute("src")).toBe("/logo.png");
    expect(artwork.parentElement?.classList.contains("is-logo")).toBe(true);
    expect(artwork.parentElement?.querySelector("b")?.textContent).toBe("Reuters");
    expect(document.querySelector(".speech-player__ambience img")?.getAttribute("src")).toBe("/logo.png");
    fireEvent.error(artwork);
    expect(document.querySelector(".speech-player__artwork img")).toBeNull();
    expect(screen.getAllByText("Reuters").length).toBeGreaterThan(0);
  });

  it("carries cover ambience into the mini player and follows its image fallback", () => {
    render(<SpeechPlayer segments={["新闻"]} label="听新闻" artworkUrl="/lead.jpg" artworkFallbackUrl="/logo.png" />);
    fireEvent.click(screen.getByRole("button", { name: "打开听新闻播放器" }));
    fireEvent.click(screen.getByRole("button", { name: "收起听读播放器" }));
    const ambience = document.querySelector(".speech-mini__ambience")!;
    expect(ambience.getAttribute("aria-hidden")).toBe("true");
    expect(ambience.querySelector("img")?.getAttribute("src")).toBe("/lead.jpg");
    fireEvent.error(document.querySelector(".speech-mini__cover img")!);
    expect(ambience.querySelector("img")?.getAttribute("src")).toBe("/logo.png");
    fireEvent.error(document.querySelector(".speech-mini__cover img")!);
    expect(document.querySelector(".speech-mini__ambience")).toBeNull();
    expect(screen.getByRole("button", { name: "取消加载" })).toBeTruthy();
  });

  it("marks launcher, mini player, and body when reader uses a bottom touch toolbar", async () => {
    const controls = { available: false, added: false, busy: false, toggle: () => undefined, bottomToolbar: true };
    const { unmount } = render(
      <ReadingBookshelfContext.Provider value={controls}>
        <SpeechPlayer contentId="tablet-speech" segments={["测试正文"]} label="听本章" />
      </ReadingBookshelfContext.Provider>,
    );

    const launcher = screen.getByRole("button", { name: "打开听本章播放器" });
    expect(launcher.closest(".speech-player")?.classList.contains("is-above-toolbar")).toBe(true);

    fireEvent.click(launcher);
    await waitFor(() => expect(AudioMock.instances[0]?.play).toHaveBeenCalled());
    fireEvent.click(screen.getByRole("button", { name: "收起听读播放器" }));

    const mini = screen.getByRole("region", { name: "迷你听读播放器" });
    expect(mini.classList.contains("is-reader")).toBe(true);
    expect(mini.classList.contains("is-above-toolbar")).toBe(true);
    expect(document.body.dataset.speechMini).toBe("reader");
    expect(document.body.dataset.speechReaderTouch).toBe("true");

    unmount();
    expect(document.body.dataset.speechMini).toBeUndefined();
    expect(document.body.dataset.speechReaderTouch).toBeUndefined();
  });

  it("synchronizes iOS lock-screen MediaSession metadata, position, and transport controls", async () => {
    const handlers = new Map<string, MediaSessionActionHandler | null>();
    const setPositionState = vi.fn();
    const mediaSessionMock = {
      metadata: null as unknown,
      playbackState: "none" as MediaSessionPlaybackState,
      setActionHandler: vi.fn((action: string, handler: MediaSessionActionHandler | null) => {
        handlers.set(action, handler);
      }),
      setPositionState,
    };
    class MediaMetadataMock {
      title: string;
      artist: string;
      album: string;
      artwork: MediaImage[];
      constructor(init: MediaMetadataInit) {
        this.title = init.title ?? "";
        this.artist = init.artist ?? "";
        this.album = init.album ?? "";
        this.artwork = [...(init.artwork ?? [])];
      }
    }
    vi.stubGlobal("MediaMetadata", MediaMetadataMock);
    Object.defineProperty(window.navigator, "mediaSession", {
      configurable: true,
      value: mediaSessionMock,
    });

    const { unmount } = render(
      <SpeechPlayer
        segments={["第一段朗读正文。", "第二段朗读正文。"]}
        label="听本章"
        title="第一章 引言"
        collectionTitle="测试馆藏"
        artworkUrl="/cover.png"
      />,
    );

    fireEvent.click(screen.getByRole("button", { name: "打开听本章播放器" }));
    await waitFor(() => {
      expect(AudioMock.instances[0]?.play).toHaveBeenCalled();
      expect(setPositionState).toHaveBeenCalled();
    });

    expect(mediaSessionMock.playbackState).toBe("playing");
    expect(mediaSessionMock.metadata).toMatchObject({
      title: "第一章 引言",
      artist: "测试馆藏",
    });
    expect((mediaSessionMock.metadata as MediaMetadataMock).artwork[0]?.src).toContain("/cover.png");
    expect(handlers.get("previoustrack")).toBeNull();
    expect(typeof handlers.get("nexttrack")).toBe("function");

    act(() => {
      handlers.get("pause")?.({ action: "pause" });
    });
    expect(AudioMock.instances[0]!.pause).toHaveBeenCalledOnce();
    expect(mediaSessionMock.playbackState).toBe("paused");

    act(() => {
      handlers.get("play")?.({ action: "play" });
    });
    await waitFor(() => expect(AudioMock.instances[0]!.play).toHaveBeenCalledTimes(2));

    act(() => {
      handlers.get("seekforward")?.({ action: "seekforward", seekOffset: 4 });
    });
    expect(AudioMock.instances[0]!.currentTime).toBe(4);

    act(() => {
      handlers.get("nexttrack")?.({ action: "nexttrack" });
    });
    await waitFor(() => expect(AudioMock.instances[1]?.play).toHaveBeenCalled());
    expect(typeof handlers.get("previoustrack")).toBe("function");

    unmount();
    expect(mediaSessionMock.playbackState).toBe("none");
    expect(mediaSessionMock.metadata).toBeNull();
  });
});
