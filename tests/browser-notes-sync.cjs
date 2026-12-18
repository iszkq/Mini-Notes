// Run against Vite on port 5173. Invoke this function with a Playwright page
// (or use playwright-cli run-code --filename tests/browser-notes-sync.cjs).
async (desktop) => {
  const assert = (condition, message) => { if (!condition) throw new Error(message); };
  const mobileContext = await desktop.context().browser().newContext({
    viewport: { width: 390, height: 844 }, isMobile: true, hasTouch: true
  });
  const mobile = await mobileContext.newPage();
  const user = { id: "sync-test-user", username: "sync-test", isAdmin: false };
  const makeNote = (id, title, body, sortOrder = 0) => ({
    id, title, icon: "📝", kind: "page", titleSize: "h1",
    titleSegments: [{ text: title, color: "default" }], parentId: null, sortOrder,
    isArchived: false, shareToken: null, sharedAt: null,
    content: [{ id: "body", type: "paragraph", content: [{ type: "text", text: body, styles: {} }] }],
    createdAt: "2026-01-01T00:00:00.000Z", updatedAt: "2026-01-01T00:00:00.000Z"
  });
  const original = makeNote("sync-note", "Original title", "Original body", 2);
  const removed = makeNote("removed-note", "Old sidebar item", "Old item");
  const cloud = [original, removed];
  let version = 0;
  let initialStatusReads = 0;
  let mobileListReads = 0;
  let mobileWrites = 0;
  let holdDetail = false;
  let releaseDetail;
  let detailReturned = false;
  let failList = false;
  const title = (page) => page.getByRole("textbox", { name: "页面标题", exact: true });
  const body = (page) => page.locator(".bn-editor[contenteditable=true]");
  const waitFor = async (condition, message) => {
    for (let i = 0; i < 100; i++) {
      if (condition()) return;
      await new Promise((resolve) => setTimeout(resolve, 50));
    }
    throw new Error(message);
  };
  const setVisible = (visible) => mobile.evaluate((value) => {
    Object.defineProperty(document, "visibilityState", { configurable: true, value: value ? "visible" : "hidden" });
    document.dispatchEvent(new Event("visibilitychange"));
  }, visible);
  const routeApi = (client) => async (route) => {
    const request = route.request();
    const path = new URL(request.url()).pathname;
    const send = (data, status = 200) => route.fulfill({ status, json: data });
    if (path === "/api/status") {
      initialStatusReads += 1;
      return send({ authenticated: true, hasUsers: true, user });
    }
    if (path === "/api/notes" && request.method() === "GET") {
      if (client === "mobile") {
        mobileListReads += 1;
        if (failList) return send({ error: "Temporary sync failure" }, 503);
      }
      return send(cloud.map(({ content, ...summary }) => summary));
    }
    if (path === "/api/notes" && request.method() === "POST") {
      cloud.push(makeNote("new-note", "New sidebar item", "New item", 1));
      return send(cloud.at(-1), 201);
    }
    const noteIndex = cloud.findIndex((note) => path === `/api/notes/${note.id}`);
    if (noteIndex < 0) return send({ error: "Not found" }, 404);
    const note = cloud[noteIndex];
    if (request.method() === "GET") {
      if (client === "mobile" && holdDetail) {
        holdDetail = false;
        const snapshot = structuredClone(note);
        await new Promise((resolve) => { releaseDetail = resolve; });
        await send(snapshot);
        detailReturned = true;
        return;
      }
      return send(note);
    }
    if (request.method() === "PATCH") {
      if (client === "mobile") mobileWrites += 1;
      const { expectedUpdatedAt, ...patch } = request.postDataJSON();
      if (expectedUpdatedAt !== note.updatedAt) return send({ error: "Version changed" }, 409);
      Object.assign(note, patch, { updatedAt: new Date(Date.UTC(2026, 0, 2, 0, 0, ++version)).toISOString() });
      return send(note);
    }
    if (request.method() === "DELETE") {
      cloud.splice(noteIndex, 1);
      return send({ ok: true });
    }
    return send({ error: "Unexpected API request" }, 400);
  };

  try {
    await desktop.route("**/api/**", routeApi("desktop"));
    await mobile.route("**/api/**", routeApi("mobile"));
    await Promise.all([desktop.goto("http://127.0.0.1:5173"), mobile.goto("http://127.0.0.1:5173")]);
    await Promise.all([title(desktop), title(mobile)].map((locator) => locator.filter({ hasText: "Original title" }).waitFor()));
    await body(mobile).getByText("Original body", { exact: true }).waitFor();
    const statusReadsAfterOpening = initialStatusReads;
    await setVisible(false);
    const listReadsBeforeHiddenEvents = mobileListReads;
    await mobile.evaluate(() => {
      window.dispatchEvent(new Event("focus"));
      window.dispatchEvent(new Event("online"));
    });
    assert(mobileListReads === listReadsBeforeHiddenEvents, "hidden mobile page polled");

    await title(desktop).fill("Updated on desktop");
    await body(desktop).fill("Updated desktop body");
    await desktop.getByText("已保存", { exact: true }).waitFor();
    await desktop.evaluate(async () => {
      await fetch("/api/notes", { method: "POST" });
      await fetch("/api/notes/removed-note", { method: "DELETE" });
    });
    assert((await title(mobile).textContent()) === "Original title", "hidden page did not retain its original view");
    await setVisible(true);
    await title(mobile).filter({ hasText: "Updated on desktop" }).waitFor();
    await body(mobile).getByText("Updated desktop body", { exact: true }).waitFor();
    assert(mobileWrites === 0, "reading remote content triggered autosave");
    await mobile.locator(".mobile-bottom-nav").getByRole("button", { name: "笔记", exact: true }).click();
    await mobile.getByText("New sidebar item", { exact: true }).waitFor();
    assert(await mobile.getByText("Old sidebar item", { exact: true }).count() === 0, "remote removal not reflected");

    // While the page stays visible, the timer should also fetch without a lifecycle event.
    await title(desktop).fill("Picked up by polling");
    await desktop.getByText("已保存", { exact: true }).waitFor();
    await title(mobile).filter({ hasText: "Picked up by polling" }).waitFor({ timeout: 22_000 });
    failList = true;
    await Promise.all([
      mobile.waitForResponse((response) => new URL(response.url()).pathname === "/api/notes" && response.status() === 503),
      mobile.evaluate(() => window.dispatchEvent(new Event("online")))
    ]);
    assert((await title(mobile).textContent()) === "Picked up by polling", "failed background request cleared the page");
    failList = false;

    // A server response that started while clean may complete after a local edit.
    await title(desktop).fill("Another cloud title");
    await desktop.getByText("已保存", { exact: true }).waitFor();
    holdDetail = true;
    await mobile.evaluate(() => window.dispatchEvent(new Event("online")));
    await waitFor(() => !!releaseDetail, "mobile detail read did not start");
    await mobile.keyboard.press("Escape");
    await title(mobile).fill("Unsaved mobile edit");
    releaseDetail();
    await waitFor(() => detailReturned, "held mobile detail read did not finish");
    await mobile.getByText("Version changed", { exact: true }).waitFor();
    await title(mobile).filter({ hasText: "Unsaved mobile edit" }).waitFor();
    assert(original.title === "Another cloud title", "the local edit overwrote the cloud version");
    assert(initialStatusReads === statusReadsAfterOpening, "a client reloaded or reauthenticated during refresh");
    return { result: "passed", checks: ["foreground list and body sync", "foreground polling", "hidden page", "network recovery", "draft conflict safety", "no re-login"] };
  } finally {
    releaseDetail?.();
    await mobileContext.close();
  }
}
