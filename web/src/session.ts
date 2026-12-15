import { computed, reactive } from "vue";
import { clearRecent } from "@/api/recent";
import { api, apiRequest, ApiError, setAuthErrorHandler } from "@/api/client";
import { accountScope, clearAccountValues, readAccountValue, setAccountScope, withSessionLock, writeAccountValue } from "@/adapters/web/account";
import { gatePaused, GATE_MESSAGE } from "@/adapters/web/gate";
import { discardUnsent, unsentCount, unsentRoles } from "@/adapters/web/store";
import { router } from "@/router";
import { pauseSync, retrySync } from "@/sales/outbox";
import { stopRecAndSave } from "@/sales/recording";
import { ask, closeDialog, showToast, toast } from "@/ui";

export type RoleView = { id: number; role: "sales" | "city_ops" | "hq_admin"; label: string; city: string | null; salesperson: string | null };
type Me = {
  user: { code: string; name: string; phone: string };
  mustChange: boolean;
  cities?: City[];
  roles: RoleView[];
  activeRoleId: number | null;
  actor: { role: RoleView["role"]; cityIds: number[]; ownDistrictIds: number[] } | null;
};
export type City = { code: string; name: string; adcode: string; status: string };

const LAST = "fo-last-account";
const LAST_LOGIN = "fo-last-account-login";
const SIGNED_OUT = "fo-signed-out";
function readMarker(key: string) {
  try { return localStorage.getItem(key); } catch { return null; }
}
function writeMarker(key: string, value: string | null) {
  try { if (value == null) localStorage.removeItem(key); else localStorage.setItem(key, value); } catch { /* 隐私模式 */ }
}
const changes = typeof BroadcastChannel === "undefined" ? null : new BroadcastChannel("fieldops-session");

async function loginMarker(account: string, phone: string) {
  const bytes = await globalThis.crypto?.subtle?.digest("SHA-256", new TextEncoder().encode(`${account}:${phone}`));
  return bytes ? `${account}:${Array.from(new Uint8Array(bytes), (b) => b.toString(16).padStart(2, "0")).join("")}` : null;
}

export const session = reactive({
  loaded: false, version: 0, me: null as Me | null, cities: [] as City[], cityCode: null as string | null,
});

export const opsBadges = reactive({ checks: 0, update: 0, reports: 0 });
export async function loadBadges() {
  if (!city.value) return;
  try { Object.assign(opsBadges, await api.get<typeof opsBadges>("/ops/badges", { city: city.value.code })); } catch { /* 角标拿不到不影响页面 */ }
}

export const activeRole = computed(() => session.me?.roles.find((r) => r.id === session.me?.activeRoleId) ?? null);
export const isOps = computed(() => activeRole.value?.role === "city_ops" || activeRole.value?.role === "hq_admin");
export const city = computed(() => session.cities.find((c) => c.code === session.cityCode) ?? session.cities[0] ?? null);
export function setCity(code: string) {
  if (!session.me || !session.cities.some((c) => c.code === code)) return;
  if (session.cityCode !== code) clearRecent();
  session.cityCode = code;
  writeAccountValue(session.me.user.code, "city", code);
}

function apply(me: Me | null, cities: City[] = []) {
  clearRecent();
  const account = me?.user.code;
  const roleId = me?.actor && !me.mustChange ? me.activeRoleId : null;
  if (accountScope.value?.account !== account || (accountScope.value?.roleId ?? null) !== roleId) {
    setAccountScope(account, roleId);
    session.version++;
    Object.assign(opsBadges, { checks: 0, update: 0, reports: 0 });
    closeDialog(null);
    clearTimeout(toast.timer);
    toast.html = ""; toast.undo = null;
  }
  session.me = me;
  session.cities = cities;
  session.cityCode = account ? readAccountValue(account, "city") : null;
  if (cities.length && !cities.some((c) => c.code === session.cityCode)) setCity(cities[0]!.code);
  session.loaded = true;
}

// 只给读取身份、城市与等待会话锁设时限。登录、写操作和离线队列不自动重发。
async function readSession(lock = false) {
  const controller = new AbortController();
  const { signal } = controller;
  const timer = window.setTimeout(() => controller.abort(), 15_000);
  const read = async () => {
    const me = await apiRequest<Me>("GET", "/me", undefined, { query: { cities: 1 }, signal });
    // 滚动发布期间仍兼容旧服务端。
    const cities = me.actor && !me.mustChange
      ? me.cities ?? await apiRequest<City[]>("GET", "/cities", undefined, { signal, quietAuth: true }) : [];
    const marker = await loginMarker(me.user.code, me.user.phone);
    if (signal.aborted) throw new Error("读取登录信息超时");
    install(me, cities, marker);
  };
  try { await (lock ? withSessionLock(read, signal) : read()); }
  catch (e) {
    if (signal.aborted) throw new Error("读取登录信息超时，请检查网络后重试");
    throw e;
  } finally { clearTimeout(timer); }
}

function install(me: Me, cities: City[], marker: string | null) {
  writeMarker(LAST_LOGIN, marker);
  writeMarker(LAST, me.user.code);
  apply(me, cities);
}

export async function loadSession() {
  if (!session.me && readMarker(SIGNED_OUT)) { apply(null); return; }
  try {
    await readSession(true);
  } catch (e) {
    if (!(e instanceof ApiError) || e.status !== 401) throw e;
    apply(null);
    if (e.message === "账号已停用") showToast("账号已停用");
  }
}

async function closeCookie() {
  try {
    await apiRequest("POST", "/auth/logout", undefined, { quietAuth: true });
    writeMarker(SIGNED_OUT, null);
  } catch {
    writeMarker(SIGNED_OUT, "1");
  }
}

export async function login(phone: string, password: string) {
  await withSessionLock(async () => {
    const previous = readMarker(LAST) ?? session.me?.user.code;
    let pendingAccount: string | undefined;
    if (previous) {
      const n = await unsentCount(previous);
      if (n) {
        pendingAccount = previous;
        const known = readMarker(LAST_LOGIN);
        const candidate = await loginMarker(previous, phone);
        const canCompare = !!candidate && !!known?.startsWith(`${previous}:`);
        if (!canCompare || known !== candidate) {
          const { choice } = await ask({ title: `还有 ${n} 条没上传`,
            body: "请用原账号的手机号和密码登录，上传后再换账号。", ok: "去登原账号上传" });
          if (choice !== "ok") throw new Error("已取消登录");
          if (canCompare) throw new Error("请登录原账号，上传后再换账号");
        }
      }
    }
    await api.post("/auth/login", { phone, password, pendingAccount });
    changes?.postMessage(null);
    try {
      await readSession();
      writeMarker(SIGNED_OUT, null);
    } catch (e) {
      await closeCookie();
      throw e;
    }
  });
}

export async function pickRole(roleId: number) {
  await stopRecAndSave();
  await withSessionLock(async () => {
    const me = await api.get<Me>("/me");
    if (me.user.code !== session.me?.user.code) throw new Error("登录已变更，请重新登录");
    await api.post("/auth/role", { roleId });
    await readSession();
    changes?.postMessage(null);
  });
}

let leaving = false;
export async function logout() {
  const scope = accountScope.value;
  if (!scope || leaving) return;
  leaving = true;
  const resume = pauseSync();
  try {
    await stopRecAndSave();
    const roleId = scope.roleId;
    const count = () => roleId == null ? Promise.resolve(0) : unsentCount(scope.account, roleId);
    const n = await count();
    const otherRoles = (await unsentRoles(scope.account)).filter((id) => id !== roleId).map((id) => {
      const role = session.me?.roles.find((r) => r.id === id);
      return role ? [role.label, role.salesperson, role.city].filter(Boolean).join(" ") : `销售身份（编号 ${id}）`;
    });
    const uploadHint = otherRoles.length ? `请切到${otherRoles.map((name) => `「${name}」`).join("、")}上传剩余数据。` : "";
    if (scope.signal.aborted) return;
    const { choice } = n ? await ask({ title: `还有 ${n} 条没上传`,
      body: `先上传会保留当前登录，传完后即可退出。${uploadHint}`, ok: "先上传", alt: "放弃并退出" }) : { choice: null };
    if (scope.signal.aborted || (n && choice == null)) return;
    if (choice === "ok") {
      resume();
      await retrySync();
      if (scope.signal.aborted) return;
      const remaining = await count();
      if (remaining) {
        showToast(gatePaused.value ? GATE_MESSAGE : `当前身份还有 ${remaining} 条没上传，请检查待上传列表`);
        return;
      }
    }
    await withSessionLock(async () => {
      if (scope.signal.aborted) return;
      let me: Me | undefined;
      let gateDenied = false;
      try { me = await api.get<Me>("/me"); } catch (e) {
        if (e instanceof ApiError && e.status === 401 && e.message === "账号已停用") {
          signOutLocally(e);
          clearAccountValues(scope.account);
          return;
        }
        gateDenied = e instanceof ApiError && e.status === 407;
      }
      if (scope.signal.aborted || (me && me.user.code !== scope.account)) { signOutLocally(); return; }
      if (choice === "alt" && roleId != null) await discardUnsent(scope.account, roleId);
      else if (await count()) { showToast("还有数据没上传，请再试一次"); return; }
      const hasUnsent = await unsentCount(scope.account);
      if (me || gateDenied) await closeCookie();
      else writeMarker(SIGNED_OUT, "1");
      if (!hasUnsent) {
        writeMarker(LAST, null);
        writeMarker(LAST_LOGIN, null);
      }
      apply(null);
      clearAccountValues(scope.account);
      changes?.postMessage(null);
      await router.replace("/login");
      if (uploadHint) showToast(uploadHint);
    });
  } catch {
    if (!scope.signal.aborted) showToast("无法读取或处理本机待上传数据，请重试");
  } finally { resume(); leaving = false; }
}

export function homePath() {
  const me = session.me;
  if (!me) return "/login";
  if (me.mustChange) return "/password";
  if (!me.actor) return "/role";
  return isOps.value ? "/ops/areas" : "/sales";
}

function signOutLocally(e?: ApiError) {
  apply(null);
  void router.replace("/login");
  if (e?.status === 401 && e.message === "账号已停用") showToast("账号已停用");
}

changes?.addEventListener("message", () => { if (session.me) signOutLocally(); });
setAuthErrorHandler((e) => {
  if (e.status === 401) signOutLocally(e);
  else void loadSession().then(() => router.replace(homePath())).catch(() => signOutLocally());
});
