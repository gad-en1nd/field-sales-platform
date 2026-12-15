<template>
  <div v-if="err" class="cc-empty">{{ err }}</div>
  <div v-else-if="!users || !sps" class="cc-empty">正在加载…</div>
  <template v-else>
    <div v-if="form" class="accounts-section">
      <div class="cc-sechd accounts-heading"><h2 class="cc-h2">{{ form.title }}</h2><span class="sp" /><button class="cc-ibtn" title="关闭" @click="form = null"><span v-html="ic('x', 16)" /></button></div>
      <div class="accounts-form">
        <template v-if="form.kind === 'sp' || form.kind === 'spEdit'">
          <label class="cc-field">姓名<input class="cc-input" v-model.trim="form.name" maxlength="20" placeholder="销售姓名"></label>
          <p v-if="form.kind === 'sp'" class="cc-sub">建档后就能挂片区、排计划；开了号才能登录打卡</p>
        </template>
        <template v-if="form.kind === 'spEdit'">
          <label class="cc-field">颜色<span class="accounts-color"><input type="color" v-model="form.color" aria-label="颜色"><span class="s2">{{ form.color }}</span></span></label>
          <label class="cc-field">头像字<input class="cc-input" v-model.trim="form.avatarChar" maxlength="2" placeholder="不填就用姓名第一个字"></label>
          <p class="cc-sub">地图、计划、日报里的颜色和头像都跟着改；历史记录显示新名字</p>
        </template>
        <template v-if="form.kind === 'user'">
          <label class="cc-field">姓名<input class="cc-input" v-model.trim="form.name" maxlength="20"><span v-if="errs.name" class="accounts-error">{{ errs.name }}</span></label>
          <label class="cc-field">手机号<input class="cc-input" v-model.trim="form.phone" inputmode="numeric" maxlength="11" placeholder="11 位手机号"><span v-if="errs.phone" class="accounts-error">{{ errs.phone }}</span></label>
        </template>
        <template v-if="form.kind === 'user' || form.kind === 'role'">
          <label class="cc-field">身份<select class="cc-select" v-model="form.role">
            <option value="sales">销售</option>
            <option value="city_ops">城市运营</option>
            <option v-if="isHq" value="hq_admin">总部管理员</option>
          </select></label>
          <label class="cc-field" v-if="form.role === 'sales'">销售档案<select class="cc-select" v-model="form.sp">
            <option value="">选一份还没开号的档案</option>
            <option v-if="form.kind === 'user'" value="__new">新建档案（用上面的姓名）</option>
            <option v-for="s in freeSps" :key="s.code" :value="s.code">{{ s.name }}（{{ s.code }}）</option>
          </select></label>
        </template>
        <template v-if="form.kind === 'user' || form.kind === 'pw'">
          <label class="cc-field">{{ form.kind === "pw" ? "新密码" : "初始密码" }}<input class="cc-input" v-model="form.password" type="password" autocomplete="off" placeholder="至少 8 位，字母和数字都要有"><span v-if="errs.password" class="accounts-error">{{ errs.password }}</span></label>
          <p class="cc-sub">{{ form.kind === "pw" ? "重置后这个账号已登录的设备全部退出、解除锁定；把新密码当面或私信告诉本人" : "把初始密码当面或私信告诉本人；本人登录后可在头像菜单里自己改" }}</p>
        </template>
        <div class="accounts-actions"><button class="cc-btn pri" :disabled="busy" @click="submit">{{ form.ok }}</button><button class="cc-btn txt" @click="form = null">取消</button></div>
      </div>
    </div>

    <div class="accounts-section">
      <div class="cc-sechd accounts-heading"><h2 class="cc-h2">账号<span class="n">{{ users.length }} 个</span></h2><span class="sp" />
        <label class="cc-search"><span v-html="ic('search', 16)" /><input v-model="q" aria-label="搜姓名或手机号" placeholder="搜姓名或手机号"></label>
        <button class="cc-btn pri" @click="openUser()">开号</button></div>
      <div class="accounts-table"><table class="cc-tb">
        <thead><tr><th>姓名</th><th>手机号</th><th>身份</th><th>状态</th><th class="accounts-operations">操作</th></tr></thead>
        <tbody>
          <template v-for="u in shown" :key="u.code">
          <tr :class="{ 'accounts-off': u.status === '停用' }">
            <td class="accounts-name">{{ u.name }} <span v-if="u.isTest" class="cc-tag">测试</span></td>
            <td class="nw">{{ u.phone }}</td>
            <td class="s2">{{ u.roles.map(roleLabel).join("、") }}</td>
            <td class="nw">
              <span v-if="u.status === '停用'" class="cc-st off"><i />已停用</span>
              <span v-else-if="u.locked" class="cc-st bad"><i />已锁定<small v-if="lockMins(u)">还剩 {{ lockMins(u) }} 分钟</small></span>
              <span v-else class="cc-st"><i />在用</span>
              <div v-if="u.status !== '停用' && u.mustChange" class="cc-hint">首次登录还没改密码</div>
            </td>
            <td class="accounts-operations nw"><div class="accounts-ops">
              <template v-if="u.status === '停用'">
                <button v-if="u.canManage" class="cc-btn sm danger" :aria-expanded="delOpen === u.code" @click="delOpen = delOpen === u.code ? '' : u.code">删除账号…</button>
                <span v-else class="cc-sub">已停用，删除找总部</span>
              </template>
              <template v-else>
                <button v-if="u.canManage" class="cc-btn sm" @click="openPw(u)">重置密码</button>
                <button v-if="u.canAddRole" class="cc-btn sm" @click="openRole(u)">加身份</button>
                <span v-if="!u.canManage" class="cc-sub">{{ u.canAddRole ? "停用、重置密码找总部" : "只能由总部管理" }}</span>
                <span class="sp" />
                <button v-if="u.canManage" class="cc-btn sm danger" @click="disable(u)">停用</button>
              </template>
            </div></td>
          </tr>
          <tr v-if="delOpen === u.code" :key="`${u.code}-del`" class="accounts-del"><td colspan="5"><div class="cc-confirm">
            <div><b>删除“{{ u.name }}”的账号？</b> 删除后不能恢复，名单里不再出现，这个手机号可以重新开号。以前的打卡、录音、日报照常保留，显示“{{ u.name }}”。</div>
            <div class="row"><HoldButton class="sm" :disabled="busy" @confirm="remove(u)">按住 1.5 秒删除</HoldButton><button class="cc-btn sm txt" @click="delOpen = ''">取消</button></div>
            <div class="cc-hint">松手就取消；只有已停用的账号才会出现这个按钮。</div>
          </div></td></tr>
          </template>
          <tr v-if="!shown.length"><td colspan="5"><div class="cc-empty2">
            <b>{{ q.trim() ? `没找到“${q.trim()}”` : "还没有账号" }}</b>
            <p>{{ q.trim() ? "可以按姓名或手机号搜；已删除的账号不会出现在这里。" : "开号后这里会列出能登录的人。" }}</p>
            <div class="row"><button v-if="q.trim()" class="cc-btn" @click="q = ''">清空搜索</button><button class="cc-btn pri" @click="openUser()">开号</button></div>
          </div></td></tr>
        </tbody>
      </table></div>
    </div>

    <div class="accounts-section">
      <div class="cc-sechd accounts-heading"><h2 class="cc-h2">销售档案<span class="n">{{ sps.length }} 份</span></h2><span class="sp" /><button class="cc-btn" @click="form = { kind: 'sp', title: '新建销售档案', ok: '建档', name: '', phone: '', role: 'sales', sp: '', password: '', user: '' }">新建档案</button></div>
      <div class="accounts-table"><table class="cc-tb">
        <thead><tr><th>姓名</th><th>状态</th><th>账号</th><th class="accounts-sp-ops">操作</th><th class="r">编号</th></tr></thead>
        <tbody>
          <template v-for="s in sps" :key="s.code">
          <tr :class="{ 'accounts-off': s.status === '离职' }">
            <td class="accounts-name nw"><span class="accounts-av" :style="{ background: s.color ?? 'var(--ink-3)' }">{{ s.avatarChar || s.name.slice(0, 1) }}</span>{{ s.name }}</td>
            <td class="nw">{{ s.status }}</td>
            <td class="nw">{{ s.hasAccount ? "已开号" : "未开号" }}</td>
            <td class="accounts-sp-ops nw">
              <template v-if="s.status === '在职'">
                <button v-if="!s.hasAccount" class="cc-btn sm" @click="openUser(s)">开号</button>
                <button class="cc-btn sm" @click="openSpEdit(s)">编辑</button>
                <button class="cc-btn sm txt" @click="leave(s)">离职</button>
                <button v-if="!s.hasAccount" class="cc-btn sm txt" @click="removeSp(s)">删除</button>
              </template>
              <template v-else>
                <button class="cc-btn sm" @click="rejoin(s)">恢复在职</button>
                <button class="cc-btn sm danger" :aria-expanded="delOpen === `sp:${s.code}`" @click="delOpen = delOpen === `sp:${s.code}` ? '' : `sp:${s.code}`">删除档案…</button>
              </template>
            </td>
            <td class="r nw"><CodeChip :text="s.code" /></td></tr>
          <tr v-if="delOpen === `sp:${s.code}`" class="accounts-del"><td colspan="5"><div class="cc-confirm">
            <div><b>删除“{{ s.name }}”的销售档案（{{ s.code }}）？</b> 删除后不能恢复，档案名单、片区页和选择框里不再出现。以前的打卡、录音、日报、交接照常保留，显示“{{ s.name }}”。</div>
            <div class="row"><HoldButton class="sm" :disabled="busy" @confirm="retireSp(s)">按住 1.5 秒删除</HoldButton><button class="cc-btn sm txt" @click="delOpen = ''">取消</button></div>
            <div class="cc-hint">松手就取消；只有离职的档案才会出现这个按钮。</div>
          </div></td></tr>
          </template>
        </tbody>
      </table></div>
    </div>
  </template>
</template>

<script setup lang="ts">
// 账号管理：开号、重置密码、停用、加身份；销售档案先建档、后开号
import { computed, ref, watch } from "vue";
import { useRoute } from "vue-router";
import { api, type ApiError } from "@/api/client";
import { activeRole, city } from "@/session";
import CodeChip from "@/components/CodeChip.vue";
import HoldButton from "@/components/HoldButton.vue";
import { ask, esc, ic, showToast } from "@/ui";

type Role = { role: string; city: string | null; salesperson: string | null; spName: string | null };
type User = { code: string; name: string; phone: string; status: string; isTest: boolean; mustChange: boolean; locked: boolean; lockedUntil: string | null; roles: Role[]; canManage: boolean; canAddRole: boolean };
type Sp = { code: string; name: string; color: string | null; avatarChar: string | null; status: string; hasAccount: boolean };
type Form = { kind: "sp" | "spEdit" | "user" | "role" | "pw"; title: string; ok: string; name: string; phone: string; role: string; sp: string; password: string; user: string; color?: string; avatarChar?: string };
const errs = ref<Record<string, string>>({});
const route = useRoute();
const users = ref<User[] | null>(null), sps = ref<Sp[] | null>(null), err = ref(""), q = ref(""), form = ref<Form | null>(null), busy = ref(false), delOpen = ref("");
const lockMins = (u: User) => u.lockedUntil ? Math.max(1, Math.ceil((Date.parse(u.lockedUntil) - Date.now()) / 60000)) : 0;
const isHq = computed(() => activeRole.value?.role === "hq_admin");
const freeSps = computed(() => (sps.value ?? []).filter((s) => !s.hasAccount && s.status === "在职"));
const shown = computed(() => { const s = q.value.trim(); return (users.value ?? []).filter((u) => !s || u.name.includes(s) || u.phone.includes(s)); });
const roleLabel = (r: Role) => r.role === "hq_admin" ? "总部管理员" : r.role === "city_ops" ? "城市运营" : `销售 ${r.spName ?? r.salesperson}`;
const blank = { name: "", phone: "", role: "sales", sp: "", password: "", user: "" };
const openUser = (s?: Sp) => { form.value = { ...blank, kind: "user", title: s ? `给 ${s.name} 开号` : "开号", ok: "开号", name: s?.name ?? "", sp: s?.code ?? "" }; };
const openPw = (u: User) => { form.value = { ...blank, kind: "pw", title: `重置 ${u.name} 的密码`, ok: "重置密码", user: u.code }; };
const openRole = (u: User) => { form.value = { ...blank, kind: "role", title: `给 ${u.name} 加身份`, ok: "加身份", user: u.code }; };
const openSpEdit = (s: Sp) => { form.value = { ...blank, kind: "spEdit", title: `编辑档案 ${s.code}`, ok: "保存", name: s.name, sp: s.code, color: s.color ?? "#5b7fd6", avatarChar: s.avatarChar ?? "" }; };

const roleSpec = (f: Form) => f.role === "sales" ? { role: "sales", salesperson: f.sp } : f.role === "city_ops" ? { role: "city_ops", city: city.value!.code } : { role: "hq_admin" };
async function submit() {
  const f = form.value!;
  errs.value = {};
  if ((f.kind === "user" || f.kind === "role") && f.role === "sales" && !f.sp) return showToast("请选一份销售档案");
  busy.value = true;
  try {
    if (f.kind === "sp") await api.post("/admin/salespersons", { city: city.value!.code, name: f.name });
    if (f.kind === "spEdit") await api.put(`/admin/salespersons/${f.sp}`, { name: f.name, color: f.color, avatarChar: f.avatarChar || null });
    if (f.kind === "user" && f.role === "sales" && f.sp === "__new") f.sp = (await api.post<{ code: string }>("/admin/salespersons", { city: city.value!.code, name: f.name })).code;
    if (f.kind === "user") await api.post("/admin/users", { name: f.name, phone: f.phone, password: f.password, roles: [roleSpec(f)] });
    if (f.kind === "role") await api.post(`/admin/users/${f.user}/roles`, roleSpec(f));
    if (f.kind === "pw") await api.post(`/admin/users/${f.user}/reset-password`, { password: f.password });
    showToast({ sp: "已建档", spEdit: "已保存", user: "已开号", role: "已加身份，下次登录可以选", pw: "已重置密码，已登录的设备都已退出" }[f.kind]);
    form.value = null;
    await load(city.value!.code);
  } catch (e) {
    const x = e as ApiError;
    errs.value = { ...x.fields, ...(x.code === "phone_taken" ? { phone: x.message } : {}), ...(/密码/.test(x.message) && !x.fields?.password ? { password: x.message } : {}) };
    if (!Object.keys(errs.value).length) showToast(esc(x.message));
    if (f.kind !== "spEdit" && f.sp && f.sp !== "__new") await load(city.value!.code);
  } finally { busy.value = false; }
}
async function disable(u: User) {
  if ((await ask({ title: `停用 ${u.name} 的账号？`, body: "停用后立即不能登录，历史记录照常显示。", ok: "停用", danger: true })).choice !== "ok") return;
  try { await api.post(`/admin/users/${u.code}/disable`); showToast("已停用"); await load(city.value!.code); }
  catch (e) { showToast(esc((e as Error).message)); }
}
// 删除已停用的账号：不能恢复，所以在行内说清删什么、留什么，再按住 1.5 秒确认；历史记录保留原姓名，手机号腾出来可以再开号
async function remove(u: User) {
  busy.value = true;
  try { await api.post(`/admin/users/${u.code}/delete`); delOpen.value = ""; showToast(`已删除 ${u.name} 的账号`); await load(city.value!.code); }
  catch (e) { showToast(esc((e as Error).message)); }
  finally { busy.value = false; }
}
async function spAction(opt: { title: string; body: string; ok: string; danger?: boolean }, run: () => Promise<string>) {
  if ((await ask({ title: opt.title, body: opt.body, ok: opt.ok, danger: opt.danger })).choice !== "ok") return;
  try { showToast(await run()); await load(city.value!.code); }
  catch (e) { showToast(esc((e as Error).message)); }
}
const leave = (s: Sp) => spAction({ title: `${s.name} 标记离职？`, ok: "标记离职", danger: true,
  body: "名下区县要先交接出去。挂在这份档案上的销售身份一起关掉；账号没有别的身份的，一起停用、立即退出登录。之后可以恢复在职。" },
  async () => { const r = await api.post<{ disabledAccounts: number }>(`/admin/salespersons/${s.code}/leave`); return r.disabledAccounts ? `已标离职，账号已停用` : "已标离职"; });
const rejoin = (s: Sp) => spAction({ title: `${s.name} 恢复在职？`, ok: "恢复在职",
  body: "离职时一起关掉的销售身份和停用的账号会原样找回，密码不变。片区要重新指派。" },
  async () => { const r = await api.post<{ restoredAccounts: number }>(`/admin/salespersons/${s.code}/rejoin`); return r.restoredAccounts ? "已恢复在职，原账号可以登录" : "已恢复在职，要登录请开号"; });
// 删除离职档案：没用过的直接删掉；用过的标成“已删除”，历史照常显示原姓名
async function retireSp(s: Sp) {
  busy.value = true;
  try { await api.del(`/admin/salespersons/${s.code}`); delOpen.value = ""; showToast(`已删除 ${s.name} 的档案`); await load(city.value!.code); }
  catch (e) { showToast(esc((e as Error).message)); }
  finally { busy.value = false; }
}
const removeSp = (s: Sp) => spAction({ title: `删除档案 ${s.name}（${s.code}）？`, ok: "删除", danger: true,
  body: "只能删建错、没用过的档案：没开过号、没挂过片区、没有任何记录。删了不能恢复。" },
  async () => { await api.del(`/admin/salespersons/${s.code}`); return "已删除"; });
async function load(c: string) {
  try {
    [users.value, sps.value] = await Promise.all([api.get<User[]>("/admin/users", { city: c }), api.get<Sp[]>("/admin/salespersons", { city: c })]);
    const s = sps.value.find((x) => x.code === route.query.open && !x.hasAccount);
    if (s && !form.value) openUser(s);
  }
  catch (e) { err.value = (e as Error).message; }
}
watch(() => city.value?.code, (c) => c && void load(c), { immediate: true });
</script>

<style scoped>
.accounts-section { min-width: 0; }
.accounts-heading { flex-wrap: wrap; }
.accounts-heading .cc-search { width: 200px; height: 32px; padding: 0 10px; }
.accounts-heading .cc-search input { font-size: 13px; }
.accounts-table { overflow-x: auto; }
.accounts-table .cc-tb { min-width: 800px; }
.accounts-table th, .accounts-table td { padding-left: 8px; }
.accounts-table tbody tr:last-child td { border-bottom: 0; }
.accounts-name { font-weight: 500; }
.accounts-off { color: var(--ink-2); }
.accounts-operations { width: 280px; white-space: nowrap; }
.accounts-ops { display: flex; align-items: center; gap: 4px; }
.accounts-ops .sp { flex: 1; min-width: 8px; }
.accounts-del td { padding-top: 0; }
.accounts-del .cc-btn.sm { height: 28px; padding: 0 10px; border-radius: 4px; }
.accounts-sp-ops { width: 260px; white-space: nowrap; }
.accounts-sp-ops .cc-btn + .cc-btn { margin-left: 4px; }
.accounts-av { display: inline-grid; place-items: center; width: 22px; height: 22px; margin-right: 8px; border-radius: 50%; color: #fff; font-size: 12px; font-weight: 600; vertical-align: middle; }
.accounts-color { display: flex; align-items: center; gap: 8px; }
.accounts-color input[type="color"] { width: 40px; height: 32px; padding: 0; border: 1px solid var(--ln); border-radius: 6px; background: none; }
.cc-tb .cc-tag + .cc-tag { margin-left: 6px; }
.accounts-form { display: flex; flex-direction: column; gap: 12px; padding: 16px; border: 1px solid var(--ln); border-radius: 8px; }
.accounts-form .cc-field { max-width: 400px; font-size: 13px; color: var(--ink-2); }
.accounts-form p { margin: 0; }
.accounts-actions { display: flex; flex-wrap: wrap; gap: 8px; }
.accounts-error { color: var(--ink); font-size: 13px; }
</style>
