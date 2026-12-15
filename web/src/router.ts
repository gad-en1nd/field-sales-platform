import { createRouter, createWebHistory, type RouteRecordRaw } from "vue-router";

/**
 * 一个应用，登录后按身份分流。运营端页面按路由懒加载，手机上的销售端不用下载它们。
 * meta.layout：map = 侧栏 + 地图（片区、本周计划、门店详情）；page = 整宽工作页。
 */
const page = (title: string) => ({ layout: "page", title });
const opsChildren: RouteRecordRaw[] = [
  { path: "today", component: () => import("@/views/ops/TodoView.vue"), meta: page("今日待办") },
  { path: "areas", component: () => import("@/views/ops/AreasView.vue"), meta: { layout: "map", title: "片区", side: "520px" } },
  { path: "plan", component: () => import("@/views/ops/PlanView.vue"), meta: { layout: "map", title: "本周计划" } },
  { path: "checks", component: () => import("@/views/ops/ChecksView.vue"), meta: page("打卡复核") },
  { path: "report", component: () => import("@/views/ops/ReportView.vue"), meta: page("日报周报") },
  { path: "update", component: () => import("@/views/ops/MonthView.vue"), meta: page("月度更新") },
  { path: "lib", component: () => import("@/views/ops/LibView.vue"), meta: page("全市门店") },
  { path: "local", component: () => import("@/views/ops/LocalView.vue"), meta: { layout: "map", title: "跑店情报", side: "560px" } },
  { path: "resale", component: () => import("@/views/ops/ResaleView.vue"), meta: page("二批与内部往来") },
  { path: "biz", component: () => import("@/views/ops/BizView.vue"), meta: page("经营画像") },
  { path: "biz/customer/:code", component: () => import("@/views/ops/BizCustomer.vue"), meta: page("客户详情") },
  { path: "fin", component: () => import("@/views/ops/FinView.vue"), meta: page("客户采购") },
  { path: "admin", component: () => import("@/views/ops/AdminView.vue"), meta: page("设置") },
  { path: "more", component: () => import("@/views/ops/OpsMore.vue"), meta: page("更多") },
  { path: "store/:code", component: () => import("@/views/StoreDetail.vue"), meta: { layout: "map", title: "门店详情", side: "520px" } },
];

// 销售端：手机整屏列表、地图按需整屏；电脑 / 平板侧栏 + 地图
const salesChildren: RouteRecordRaw[] = [
  { path: "", component: () => import("@/views/sales/SalesRoute.vue"), meta: { title: "路线" } },
  { path: "fin", component: () => import("@/views/ops/FinView.vue"), meta: page("客户采购") },
  { path: "records", component: () => import("@/views/sales/SalesRecords.vue"), meta: { title: "我的记录" } },
  { path: "store/:code", component: () => import("@/views/sales/SalesStore.vue"), meta: { title: "门店" } },
  { path: "search", component: () => import("@/views/sales/SalesSearch.vue"), meta: { title: "搜门店" } },
  { path: "plan", component: () => import("@/views/sales/SalesPlan.vue"), meta: { title: "排计划" } },
  { path: "me", component: () => import("@/views/sales/SalesMe.vue"), meta: { title: "我的" } },
];

export const router = createRouter({
  history: createWebHistory(),
  routes: [
    { path: "/", redirect: "/login" },
    { path: "/login", component: () => import("@/views/LoginView.vue") },
    { path: "/password", component: () => import("@/views/PasswordView.vue") },
    { path: "/role", component: () => import("@/views/RoleView.vue") },
    { path: "/ops", component: () => import("@/views/ops/OpsShell.vue"), children: [{ path: "", redirect: "/ops/today" }, ...opsChildren] },
    { path: "/sales", component: () => import("@/views/sales/SalesShell.vue"), children: salesChildren },
    { path: "/:rest(.*)*", redirect: "/" },
  ],
});
