// 使用真实 IndexedDB 和 Web Locks。所有接口请求由本页的合成响应处理。
import L from "leaflet";
import { createApp, h } from "vue";
import MapView from "@/components/MapView.vue";
import { accountScope, readAccountValue, setAccountScope, withSessionLock, writeAccountValue } from "@/adapters/web/account";
import { gatedFetch, gatePaused, GATE_MESSAGE } from "@/adapters/web/gate";
import { discardUnsent, localStore, unsentCount } from "@/adapters/web/store";
import { ApiError, api, cityRead } from "@/api/client";
import { mediaExpired } from "@/api/media";
import { login, logout, pickRole, session, setCity } from "@/session";
import { closeDialog, dialog, ic, toast } from "@/ui";
import { enqueue, flush, photoBlobKey, retrySync, startSync, sync, waitFor } from "@/sales/outbox";

const output = document.getElementById("result");
const checks = [];
function assert(ok, label) {
  if (!ok) throw new Error(label);
  checks.push(`通过 ${label}`);
}
const prefix = `self-check-${crypto.randomUUID()}`;
const a = `${prefix}-A`, b = `${prefix}-B`;
const role = 101, role2 = 102;
let online = false, account = a, roleId = role, disabled = false;
let meGate = false, meGateHits = 0, loginHits = 0, logoutHits = 0, batchHits = 0;
Object.defineProperty(navigator, "onLine", { configurable: true, get: () => online });
let ticketMode = "", tickets = 0, puts = 0, submissions = 0;
let expectedType = "image/jpeg", expectedPurpose = "checkin";
const mutations = [];
const ticketHeaders = { "content-type": "", "x-oss-forbid-overwrite": "true", "x-self-check": "from-ticket" };
const json = (value, status = 200) => Response.json(value, { status });
const deniedByGate = () => new Response("<p>访问门</p>", { status: 401, headers: { "content-type": "text/html" } });
const delay = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

let mapReads = 0, failRead = false;
globalThis.fetch = async (path, init) => {
  if (path === "/api/me?cities=1") path = "/api/me"; // 模拟仍需回退到 /cities 的旧后端
  if (path.startsWith("/api/stores?")) {
    mapReads++;
    return failRead ? json({ message: "模拟失败" }, 503) : json([mapReads]);
  }
  if (path === "/api/mock-write") return json({ ok: true });
  if (init.signal?.aborted) throw init.signal.reason;
  if (path.startsWith("/batch/")) {
    batchHits++;
    if (path === "/batch/slow") await delay(420);
    return deniedByGate();
  }
  if (path === "/api/auth/login") {
    loginHits++;
    const { phone, pendingAccount } = JSON.parse(init.body);
    if (pendingAccount && pendingAccount !== phone) return json({ error: "pending_account", message: "请登录原账号，上传后再换账号" }, 409);
    account = phone; disabled = false;
    return json({});
  }
  if (path === "/api/auth/logout") { logoutHits++; account = null; return json({ ok: true }); }
  if (path === "/api/auth/role") { roleId = JSON.parse(init.body).roleId; return json({ ok: true }); }
  if (path === "/api/time") return json({ serverTime: new Date().toISOString() });
  if (path === "/api/cities") return json([{ code: "city-A", name: "A" }, { code: "city-B", name: "B" }]);
  if (path === "/api/me" && meGate) { meGateHits++; return deniedByGate(); }
  if (path === "/api/me" && !account) return json({ error: "unauthenticated", message: "请先登录" }, 401);
  if (path === "/api/me") return disabled ? json({ error: "unauthenticated", message: "账号已停用" }, 401)
    : json({ user: { code: account, phone: account }, activeRoleId: roleId, actor: { role: "sales" },
      roles: [{ id: role, role: "sales", label: "销售甲" }, { id: role2, role: "sales", label: "销售乙" }], mustChange: false });
  if (path === "/api/media/photo/123") return json({ error: "expired" }, 410);
  if (path === "/api/sales/uploads") {
    mutations.push([account, roleId, path]);
    const body = JSON.parse(init.body);
    if (body.kind !== "photo" || body.contentType !== expectedType || body.purpose !== expectedPurpose ||
        (expectedPurpose === "checkin" ? body.store !== "self-check-store" : body.reportClientId !== "self-check-report")) {
      throw new ApiError(400, "invalid_ticket_request", "票据请求类型、用途或目标有误");
    }
    ++tickets;
    const expiresAt = ticketMode === "expired" && tickets === 1 ? Date.now() - 1_000 : Date.now() + 900_000;
    return json({ uploadId: `ticket-${tickets}`, expiresAt: new Date(expiresAt).toISOString(), method: "PUT",
      url: "https://signed.invalid/photo", headers: { ...ticketHeaders, "content-type": expectedType } });
  }
  if (path === "https://signed.invalid/photo") {
    mutations.push([account, roleId, "PUT"]);
    if (init.method !== "PUT" || !(init.body instanceof Blob) ||
        JSON.stringify(init.headers) !== JSON.stringify({ ...ticketHeaders, "content-type": expectedType })) {
      return json({ error: "invalid_headers" }, 400);
    }
    ++puts;
    return new Response(null, { status: ticketMode === "put403" ? 403 : 204 });
  }
  if (path === "/api/sales/checkins" || path === "/api/sales/store-reports") {
    mutations.push([account, roleId, path]); ++submissions;
    const body = JSON.parse(init.body);
    if ((body.photos?.[0]?.id ?? body.photo?.id) !== `ticket-${tickets}`) {
      return json({ error: "invalid_photo_id", message: "提交未使用 uploadId" }, 400);
    }
    if (ticketMode === "collision") return json({ error: "conflict", message: "这条上报编号已被占用" }, 409);
    if (ticketMode === "lost_after_put" && submissions === 1) return json({}, 503);
    if (ticketMode === "missing" && submissions === 1) return json({ error: "photo_missing" }, 409);
    return json({ ok: true });
  }
  throw new ApiError(400, "unexpected_request", `未预期的请求 ${path}`);
};


const jpeg = new Blob([new Uint8Array([0xff, 0xd8, 0xff, 0xe0])], { type: "image/jpeg" });
const png = new Blob([new Uint8Array([0x89, 0x50, 0x4e, 0x47, 13, 10, 26, 10])]);
const webp = new Blob(["RIFF0000WEBP"]);
const heic = new Blob([new Uint8Array([0, 0, 0, 16]), "ftypheic0000"], { type: "image/heif" });
const photo = { id: "local-photo", takenAt: null, source: "picker" };
const fileKey = photoBlobKey(photo.id);
function checkin() {
  return enqueue({ kind: "checkin", label: "A 的打卡", body: { store: "self-check-store", photos: [{ ...photo, size: jpeg.size }] } }, { key: fileKey, data: jpeg });
}
function report(blob) {
  return enqueue({ kind: "store-report", label: "A 的新店上报", body: { clientId: "self-check-report", photo: { ...photo, size: blob.size } } }, { key: fileKey, data: blob });
}

async function pendingDialog() {
  const deadline = Date.now() + 2000;
  while (!dialog.ask && Date.now() < deadline) await new Promise((resolve) => setTimeout(resolve, 10));
  if (dialog.ask?.title !== "还有 1 条没上传") throw new Error("没有显示待上传确认框");
}

async function checkMapText() {
  const text = "<b>示例</b> A & B";
  const [lng, lat] = [116.7, 39.6];
  const node = document.createElement("div");
  document.body.append(node);
  const layers = [];
  const bindTooltip = L.Layer.prototype.bindTooltip, createTile = L.TileLayer.prototype.createTile;
  L.Layer.prototype.bindTooltip = function (...args) {
    layers.push(this);
    return bindTooltip.apply(this, args);
  };
  L.TileLayer.prototype.createTile = () => document.createElement("div");
  const map = createApp({ render: () => h(MapView, {
    style: { width: "300px", height: "200px" }, center: [lng, lat], still: true, zoomControl: false,
    areas: [{ code: "A", rings: [[[lng, lat], [lng + 0.01, lat], [lng, lat + 0.01]]], center: [lng, lat], color: "#888", label: text }],
    dots: [{ id: "dot", lng, lat, tooltip: text }],
    pins: [{ id: "pin", lng, lat, tooltip: text, color: "#888", text },
      { id: "icon", lng, lat, color: "#888", iconHtml: ic("check", 14) }],
  }) });
  try {
    map.mount(node);
    const label = node.querySelector(".alabel"), pin = node.querySelector(".pin");
    assert(label?.textContent === text && !label.children.length && pin?.textContent === text && !pin.children.length, "区县标签和普通图钉按原样显示纯文本");
    assert(node.querySelector(".pin svg"), "完成图钉仍渲染内置 SVG");
    for (const layer of layers) layer.openTooltip();
    const tooltips = [...node.querySelectorAll(".leaflet-tooltip")];
    assert(tooltips.length === 2 && tooltips.every((el) => el.textContent === text && !el.children.length), "区块点和图钉气泡按原样显示纯文本");
  } finally {
    await new Promise((resolve) => requestAnimationFrame(resolve));
    map.unmount();
    node.remove();
    L.Layer.prototype.bindTooltip = bindTooltip;
    L.TileLayer.prototype.createTile = createTile;
  }
}

async function main() {
  if (!navigator.locks || !indexedDB) throw new Error("请用支持 IndexedDB 和 Web Locks 的浏览器打开本页");
  await checkMapText();
  const batch = await Promise.all(["one", "two", "slow", "four"].map((key) => gatedFetch(`/batch/${key}`)));
  assert(batch.every((r) => r.status === 401) && batchHits === 5 && gatePaused.value, "四个并发访问门拒绝合计五次请求，含一个延迟返回的请求");
  await retrySync();
  await login(a, "synthetic");
  const scopeA = accountScope.value;
  const points = () => cityRead("/stores", "city-A", "map");
  const [firstMap, parallel] = await Promise.all([points(), points()]);
  assert(firstMap === parallel && firstMap === await points() && mapReads === 1, "地图并发和短时间重访只下载一次");
  await cityRead("/stores", "city-A");
  await cityRead("/stores", "city-B", "map");
  assert(mapReads === 3, "地图和完整目录、不同城市分开缓存");
  await api.post("/mock-write");
  failRead = true;
  await points().catch(() => {});
  failRead = false;
  await points();
  assert(mapReads === 5, "写入后失效，失败请求不缓存");
  setCity("city-B");
  await points();
  assert(mapReads === 6, "切换城市清除旧缓存");
  const id = await checkin();
  const result = waitFor(id, 5000, scopeA);
  await flush();
  assert(mutations.length === 0 && sync.pending === 1, "离线打卡落盘，未请求票据或上传");
  await scopeA.store.set("sales-home", { private: "A" });
  setCity("city-A");

  disabled = true; online = true;
  await flush();
  assert(globalThis.testRoute === "/login" && !session.me && !accountScope.value && await unsentCount(a) === 1, "停用 401 清理会话，保留 A 的待发记录");
  assert(await result === null && sync.pending === 0, "停用后清理内存队列和等待中的回调");
  disabled = false;

  account = b;
  setAccountScope(b, role);
  await flush();
  await points();
  assert(mapReads === 7, "换账号不复用旧地图");
  const storeB = accountScope.value.store;
  assert(!(await storeB.jobs.all()).length && !(await storeB.getBlob(fileKey)), "B 读不到 A 的发件箱和照片");
  assert(!(await storeB.get("sales-home")) && !readAccountValue(b, "city"), "B 读不到 A 的路线和城市");
  assert(mutations.length === 0, "B 连网后未发送 A 的条目");

  account = a; roleId = role2;
  setAccountScope(a, role2);
  await points();
  assert(mapReads === 8, "另一个身份重新获取地图");
  await flush();
  assert(sync.pending === 0 && mutations.length === 0 && await unsentCount(a) === 1, "同账号的另一身份读不到该待发条目");

  roleId = role;
  setAccountScope(a, role);
  await withSessionLock(async () => { account = b; });
  await flush();
  assert(!accountScope.value && mutations.length === 0 && await unsentCount(a) === 1, "Cookie 与缓存归属不符时停止发件，保留 A 的条目");

  account = a;
  setAccountScope(a, role);
  const recovered = waitFor(id, 5000);
  ticketMode = "missing";
  await flush();
  assert((await recovered)?.ok && tickets === 2 && puts === 2 && submissions === 2, "A 恢复后遇到 photo_missing 换票重传，提交使用新 uploadId");
  assert(mutations.every(([owner, id]) => owner === a && id === role), "全部写请求只在 A 的原身份发出");
  assert(await unsentCount(a) === 0 && !(await scopeA.store.getBlob(fileKey)), "提交成功后一起移除条目和照片");

  expectedPurpose = "store_report";
  for (const [type, blob] of [["image/png", png], ["image/webp", webp], ["image/heic", heic]]) {
    expectedType = type;
    ticketMode = "expired"; tickets = puts = submissions = 0;
    const reportId = await report(blob);
    const finished = waitFor(reportId, 5000);
    await flush();
    assert((await finished)?.ok && tickets === 2 && puts === 1 && submissions === 1, `新店上报识别 ${type}，过期票据不发 PUT`);
  }
  expectedType = "image/png"; ticketMode = "lost_after_put"; tickets = puts = submissions = 0;
  await report(png);
  await flush();
  assert(tickets === 1 && puts === 1 && submissions === 1 && await unsentCount(a) === 1, "提交暂时失败后保留原件和上传编号");
  const realNow = Date.now;
  try {
    Date.now = () => realNow() + 16 * 60_000;
    await flush();
  } finally { Date.now = realNow; }
  assert(tickets === 2 && puts === 2 && submissions === 2 && await unsentCount(a) === 0, "缓存的票据超时后重新获取并上传");
  expectedType = "image/png"; ticketMode = "put403"; tickets = puts = submissions = 0;
  const badId = await report(png);
  const failed = waitFor(badId, 5000);
  await flush();
  assert((await failed)?.dead?.includes("已达上限") && tickets === 3 && puts === 3 && submissions === 0, "PUT 403 重传有上限，出错条目保留");
  await discardUnsent(a, role);
  assert(await unsentCount(a) === 0 && !(await scopeA.store.getBlob(fileKey)), "放弃时清除待发条目和照片");

  ticketMode = "collision"; tickets = puts = submissions = 0;
  const conflictId = await report(png);
  const conflict = waitFor(conflictId, 5000);
  await flush();
  assert((await conflict)?.dead === "这条上报编号已被占用" && tickets === 1 && submissions === 1, "普通上报 409 不触发换票重传");
  // 模拟会话先失效，再用真实登录入口验证切换前的待上传确认。
  account = a;
  await login(a, "synthetic");
  disabled = true; online = false;
  const leave = logout();
  await pendingDialog();
  closeDialog("alt");
  await leave;
  assert(!session.me && await unsentCount(a) === 1, "退出时收到账号已停用，保留本机数据");
  const loginsBeforeSwitch = loginHits;
  const first = login(b, "synthetic").catch((e) => e);
  await pendingDialog();
  assert(!dialog.ask.alt && dialog.ask.ok === "去登原账号上传", "换号对话框只提供去登原账号和取消");
  closeDialog("ok");
  assert((await first).message.includes("请登录原账号") && loginHits === loginsBeforeSwitch && await unsentCount(a) === 1, "识别为换号时先提示，保留 A 数据且没有调用登录接口");
  const second = login(b, "synthetic").catch((e) => e);
  await pendingDialog();
  closeDialog(null);
  assert((await second).message.includes("取消") && loginHits === loginsBeforeSwitch && await unsentCount(a) === 1, "取消换号时保留 A 数据和会话");
  localStorage.removeItem("fo-last-account-login");
  const legacy = login(b, "synthetic").catch((e) => e);
  await pendingDialog();
  closeDialog("ok");
  assert((await legacy).status === 409 && !session.me && await unsentCount(a) === 1, "只有旧账号编号时，带原账号约束的登录拒绝 B");
  const original = login(a, "synthetic");
  await pendingDialog();
  closeDialog("ok");
  await original;
  assert(session.me?.user.code === a && await unsentCount(a, role) === 1, "旧设备仍可登录原账号并读取原待传");
  await pickRole(role2);
  await checkin();
  await pickRole(role);
  writeAccountValue(a, "plan:101:2025-12-01", "A");
  writeAccountValue(b, "plan:101:2025-12-01", "B");
  meGate = true;
  const exitsBeforeGate = logoutHits;
  const multiExit = logout();
  await pendingDialog();
  assert(dialog.ask.body.includes("切到「销售乙」上传"), "退出确认提示其他有待传的具体销售身份");
  closeDialog("alt");
  await multiExit;
  assert(logoutHits === exitsBeforeGate + 1 && meGateHits === 2 && !session.me, "退出时 /me 访问门返回 407 仍调用退出接口");
  assert(await unsentCount(a, role) === 0 && !(await scopeA.store.getBlob(fileKey)) &&
    await unsentCount(a, role2) === 1 && await localStore(a, role2).getBlob(fileKey), "放弃只清除当前身份待传，另一身份的条目和照片保留");
  assert(!readAccountValue(a, "plan:101:2025-12-01") && readAccountValue(b, "plan:101:2025-12-01") === "B", "退出只清除本账号的本地计划缓存");
  meGate = false;
  await retrySync();
  await login(a, "synthetic");
  await logout();
  assert(!session.me && !dialog.ask && toast.html.includes("切到「销售乙」上传") && await unsentCount(a, role2) === 1, "只有别的身份待传时可以直接退出并看到提示");
  await discardUnsent(a, role2);
  await login(b, "synthetic");
  assert(!await accountScope.value.store.getBlob(fileKey), "切换 B 后仍读不到 A 照片");
  await report(png);
  const offlineExit = logout();
  await pendingDialog();
  closeDialog("ok");
  await offlineExit;
  assert(session.me?.user.code === b && await unsentCount(b) === 1, "离线选先上传，保留 B 的登录和待发条目");
  online = true; meGate = true;
  await flush();
  const blockedHits = meGateHits;
  assert(gatePaused.value && sync.lastError === GATE_MESSAGE, "发件箱遇访问门拒绝显示现有提示并暂停");
  startSync();
  window.dispatchEvent(new Event("online"));
  window.dispatchEvent(new Event("focus"));
  await delay(3100);
  assert(meGateHits === blockedHits && await unsentCount(b) === 1, "恢复联网、前台和退避时间到都不自动重发");
  meGate = false; online = false;
  await pickRole(role2);
  await checkin();
  await pickRole(role);
  online = true; ticketMode = ""; tickets = puts = submissions = 0;
  const onlineExit = logout();
  await pendingDialog();
  closeDialog("ok");
  await onlineExit;
  assert(!session.me && await unsentCount(b, role) === 0 && await unsentCount(b, role2) === 1 && submissions === 1,
    "联网选先上传只发送当前身份，另一身份有待传也可以退出");
  assert(await mediaExpired("/api/media/photo/123", new AbortController().signal), "媒体签发 410 被识别为到期");
}

async function run() {
  try {
    await main();
    output.textContent = [`${checks.length} 项通过`, ...checks].join("\n");
    output.dataset.status = "passed";
  } catch (e) {
    output.textContent = [...checks, `失败 ${e.message}`].join("\n");
    output.dataset.status = "failed";
  } finally {
    setAccountScope();
    if (globalThis.indexedDB) {
      await Promise.allSettled([a, b].flatMap((owner) => [role, role2].map((id) => discardUnsent(owner, id))));
      for (const owner of [a, b]) {
        localStorage.removeItem(`fo-account:${encodeURIComponent(owner)}:city`);
        localStorage.removeItem(`fo-account:${encodeURIComponent(owner)}:plan:101:2025-11-30`);
      }
      localStorage.removeItem("fo-last-account");
      localStorage.removeItem("fo-last-account-login");
      localStorage.removeItem("fo-signed-out");
    }
  }
}
void run();
