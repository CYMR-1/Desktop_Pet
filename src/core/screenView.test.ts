import { describe, expect, it } from "vitest";

import {
  SCREEN_CAPTURE_REUSE_MS,
  isScreenFrameFresh,
  isScreenFrameReusable,
  isScreenViewRequest,
  type ScreenFrameCache,
} from "./screenView";

describe("isScreenViewRequest 授权识别", () => {
  it("明确的当前屏幕查看请求应当命中", () => {
    expect(isScreenViewRequest("帮我看看我的屏幕")).toBe(true);
    expect(isScreenViewRequest("看一下当前屏幕")).toBe(true);
    expect(isScreenViewRequest("能不能看看我桌面上有什么")).toBe(true);
    expect(isScreenViewRequest("请查看屏幕")).toBe(true);
    // 「看」单独出现时带祈使语境也算显式请求
    expect(isScreenViewRequest("你能看我的屏幕吗")).toBe(true);
    // 屏幕指代与动词分处不同分句的兜底
    expect(isScreenViewRequest("屏幕上那个报错是什么意思，帮我看一下")).toBe(true);
  });

  it("否定指令不得被视为截屏授权，双询问词不被误判为拒绝", () => {
    expect(isScreenViewRequest("不要查看我的屏幕")).toBe(false);
    expect(isScreenViewRequest("别查看我的屏幕")).toBe(false);
    expect(isScreenViewRequest("不需要查看屏幕")).toBe(false);
    expect(isScreenViewRequest("我不想查看屏幕")).toBe(false);
    expect(isScreenViewRequest("别再截图了")).toBe(false);
    expect(isScreenViewRequest("不要看屏幕上的报错，帮我分析代码")).toBe(false);
    // 询问语气里的「要不要」以及多重询问词叠用均不是否定
    expect(isScreenViewRequest("要不要看看我的屏幕")).toBe(true);
    expect(isScreenViewRequest("是不是要不要看看我的屏幕")).toBe(true);
    expect(isScreenViewRequest("能不能不要查看我的屏幕")).toBe(false);
  });

  it("分析已粘贴的内容不得触发截屏", () => {
    expect(isScreenViewRequest("帮我分析下面粘贴的代码")).toBe(false);
    expect(isScreenViewRequest("看看这段代码有没有问题")).toBe(false);
    expect(isScreenViewRequest("这张截图有什么问题")).toBe(false);
    expect(isScreenViewRequest("这个报错怎么解决")).toBe(false);
    expect(isScreenViewRequest("帮我看下这个文档的错别字")).toBe(false);
    // 代码块与引用块属于贴进来的内容，即使句中出现「屏幕」也不构成授权
    expect(isScreenViewRequest("帮我看看屏幕 ```\nlet a = 1\n```")).toBe(false);
    expect(isScreenViewRequest("> 帮我看看屏幕\n这个报错怎么解")).toBe(false);
  });

  it("陈述已经看过屏幕不算请求", () => {
    expect(isScreenViewRequest("我刚才看了一下屏幕，没什么问题")).toBe(false);
    expect(isScreenViewRequest("")).toBe(false);
    expect(isScreenViewRequest("   ")).toBe(false);
    expect(isScreenViewRequest("今天天气不错")).toBe(false);
  });

  it("开关该能力本身的配置意图不算截屏授权", () => {
    expect(isScreenViewRequest("帮我关闭查看屏幕功能")).toBe(false);
    expect(isScreenViewRequest("打开屏幕截图功能")).toBe(false);
  });
});

describe("ScreenFrameCache 过期、时钟回拨与角色隔离", () => {
  const baseCache: ScreenFrameCache = {
    petId: "aemeath",
    displayId: "DISPLAY-1",
    imageBase64: "abc",
    width: 1920,
    height: 1080,
    capturedAt: 10_000,
  };

  it("时钟回拨导致 age < 0 时判过期", () => {
    expect(isScreenFrameFresh(baseCache, 9_999, "aemeath")).toBe(false);
    expect(isScreenFrameReusable(baseCache, "DISPLAY-1", 9_999, "aemeath")).toBe(false);
  });

  it("同角色同显示器在有效期内可复用，切角后隔离失效", () => {
    const validNow = 10_000 + SCREEN_CAPTURE_REUSE_MS;
    expect(isScreenFrameFresh(baseCache, validNow, "aemeath")).toBe(true);
    expect(isScreenFrameReusable(baseCache, "DISPLAY-1", validNow, "aemeath")).toBe(true);

    expect(isScreenFrameFresh(baseCache, validNow, "hutao")).toBe(false);
    expect(isScreenFrameReusable(baseCache, "DISPLAY-1", validNow, "hutao")).toBe(false);
  });
});