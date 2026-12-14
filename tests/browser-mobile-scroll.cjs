// Run against the local Vite server with:
// playwright-cli run-code --filename tests/browser-mobile-scroll.cjs
async (page) => {
  const base = "http://127.0.0.1:5173";
  const user = { id: "scroll-test-user", username: "scroll-test", isAdmin: false };
  const lastLine = "这是正文最后一行，滑到底后应完整可见。";
  const paragraphs = [
    ...Array.from({ length: 28 }, () => "这是一段用于测试手机端滚动的长正文。".repeat(5)),
    lastLine
  ];
  const makeNote = (id, title, sortOrder, fields = {}) => ({
    id, title, sortOrder, icon: "📝", kind: "page", titleSize: "h1",
    titleSegments: [{ text: title, color: "default" }], parentId: null,
    isArchived: false, shareToken: null, sharedAt: null,
    createdAt: "2026-01-01T00:00:00.000Z", updatedAt: "2026-01-01T00:00:00.000Z",
    content: [], ...fields
  });
  const content = paragraphs.map((text) => ({ type: "paragraph", content: text }));
  const note = makeNote("own-note", "我的笔记", 1, { content, shareToken: "example-share" });
  const folder = makeNote("folder", "测试分类", 2, { kind: "category" });
  const child = makeNote("folder-note", "分类里的笔记", 1, { content, parentId: folder.id });
  const fillers = Array.from({ length: 14 }, (_, index) => makeNote(`note-${index}`, `笔记 ${index + 1}`, index + 3));
  const notes = [note, folder, child, ...fillers];
  const lesson = { id: "scroll-lesson", name: "滚动测试", title: "滚动测试", sections: [{ title: "结论", paragraphs }] };
  const bookName = "创世记";
  const verses = paragraphs.map((content, index) => ({
    content, bookName, id: `verse-${index}`, covenant: "old", covenantLabel: "旧约",
    chapterNumber: 1, verseNumber: index + 1, order: index + 1
  }));
  await page.setViewportSize({ width: 390, height: 844 });
  await page.route("**/api/**", async (route) => {
    const path = new URL(route.request().url()).pathname;
    const send = (json) => route.fulfill({ json });
    if (path === "/api/status") return send({ authenticated: true, hasUsers: true, user });
    if (path === "/api/notes") return send(notes.map(({ content, ...summary }) => summary));
    if (path.startsWith("/api/notes/")) {
      const target = notes.find((note) => path === `/api/notes/${note.id}`);
      if (target) return send(target);
    }
    if (path === `/api/public/notes/${note.shareToken}`) return send(note);
    if (path === "/api/ten-minute") return send({
      lessons: [lesson],
      settings: { nameSidebarVisible: false, lineSpacing: "normal", textAlign: "left", textSize: "normal", textWeight: "regular" }
    });
    if (path === `/api/ten-minute/lessons/${lesson.id}/document`) return send({ blocks: [], updatedAt: null });
    if (path === "/api/bible") return send({ booksByCovenant: { old: [bookName], new: [] }, chaptersByBook: { [bookName]: [1] } });
    if (path === "/api/bible/chapter") return send({ verses });
    if (path === "/api/bible/notes") return send([]);
    return route.fulfill({ status: 404, json: { error: `Unhandled fixture: ${path}` } });
  });
  await page.goto(base);

  const checks = [];
  async function assertFullyVisible(label, target, container = ".workspace") {
    await target.waitFor();
    // Let the page transition finish and the scrollport settle at its actual limit.
    const bounds = await target.evaluate(async (el, selector) => {
      const scrollport = el.closest(selector);
      await Promise.all(scrollport.getAnimations({ subtree: true })
        .filter((animation) => animation.effect.getComputedTiming().iterations !== Infinity)
        .map((animation) => animation.finished.catch(() => {})));
      scrollport.scrollTo({ top: scrollport.scrollHeight, behavior: "instant" });
      const nav = document.querySelector(".mobile-bottom-nav");
      const header = scrollport.querySelector(".topbar");
      return {
        scrollTop: scrollport.scrollTop,
        scrollportBottom: scrollport.getBoundingClientRect().bottom,
        headerBottom: header?.getBoundingClientRect().bottom ?? 0,
        visibleBottom: nav?.getBoundingClientRect().top ?? window.innerHeight,
        targetTop: el.getBoundingClientRect().top,
        targetBottom: el.getBoundingClientRect().bottom
      };
    }, container);
    if (bounds.scrollTop <= 0 || Math.abs(bounds.scrollportBottom - bounds.visibleBottom) > 1 ||
        bounds.targetTop < bounds.headerBottom || bounds.targetBottom > bounds.visibleBottom - 8) {
      throw new Error(`${label}: not fully visible at maximum scroll: ${JSON.stringify(bounds)}`);
    }
    checks.push(label);
  }

  const personalLine = page.locator(".page .note-editor").getByText(lastLine, { exact: true });
  await assertFullyVisible("个人笔记", personalLine);
  const nav = page.getByRole("navigation", { name: "移动端主导航" });
  await nav.getByRole("button", { name: "首页", exact: true }).click();
  await assertFullyVisible("笔记列表", page.locator(".notes-overview-card").last());
  await page.locator(`[data-overview-record-id='${folder.id}'] .notes-overview-card__open`).click();
  await page.locator(`[data-overview-record-id='${child.id}'] .notes-overview-card__open`).click();
  await page.locator(".title-input").filter({ hasText: /^分类里的笔记$/ }).waitFor();
  await assertFullyVisible("分类里的笔记", personalLine);

  await nav.getByRole("button", { name: "读经", exact: true }).click();
  await assertFullyVisible("读经", page.locator(".bible-reader-verse-text").getByText(lastLine, { exact: true }));
  await page.getByRole("button", { name: "打开页面列表", exact: true }).click();
  await page.locator(".sidebar-view-button[title='10分钟']").click();
  const lessonLine = page.locator(".ten-minute-editor").getByText(lastLine, { exact: true });
  await assertFullyVisible("10分钟", lessonLine);

  // Simulate the taller navigation bar of a device with a bottom safe area.
  await page.locator(".app-shell").evaluate((el) => el.style.setProperty("--mobile-bottom-nav-height", "102px"));
  await page.setViewportSize({ width: 320, height: 568 });
  await assertFullyVisible("窄屏与底部安全区", lessonLine);

  await page.setViewportSize({ width: 1280, height: 900 });
  await page.waitForFunction(() => {
    const nav = document.querySelector(".mobile-bottom-nav");
    const workspace = document.querySelector(".workspace");
    return getComputedStyle(nav).display === "none" &&
      Math.abs(workspace.getBoundingClientRect().height - window.innerHeight) <= 1;
  }, undefined, { timeout: 3000 });
  checks.push("桌面布局");

  await page.setViewportSize({ width: 390, height: 844 });
  await page.goto(`${base}/share/${note.shareToken}`);
  await assertFullyVisible("公开分享笔记", page.locator(".public-note .note-editor").getByText(lastLine, { exact: true }), ".public-shell");
  return { result: "passed", checks };
}
