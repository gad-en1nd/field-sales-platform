<template>
  <div class="cc-page settings-page"><div class="cc-in">
    <header class="cc-hd">
      <h1 class="cc-h1"><span class="ib" v-html="ic('settings', 24)" />设置</h1>
      <span class="sp" />
      <div class="cc-seg sm" role="tablist" aria-label="设置子导航">
        <button v-for="t in TABS" :key="t.k" role="tab" :aria-selected="tab === t.k" :class="{ on: tab === t.k }" @click="go(t.k)">{{ t.n }}</button>
      </div>
    </header>
    <AdminAccounts v-if="tab === 'acct'" />
    <AdminRules v-else-if="tab === 'rules'" />
    <AdminMilk v-else-if="tab === 'milk'" />
    <AdminAudit v-else-if="tab === 'audit'" />
    <AdminBrands v-else />
  </div></div>
</template>

<script setup lang="ts">
// 设置：账号、阈值与规则、品牌组、现用牛奶选项、操作日志
import { computed } from "vue";
import { ic } from "@/ui";
import { useRoute, useRouter } from "vue-router";
import AdminAccounts from "./admin/AdminAccounts.vue";
import AdminAudit from "./admin/AdminAudit.vue";
import AdminBrands from "./admin/AdminBrands.vue";
import AdminMilk from "./admin/AdminMilk.vue";
import AdminRules from "./admin/AdminRules.vue";

type Tab = "acct" | "rules" | "brand" | "milk" | "audit";
const TABS: { k: Tab; n: string }[] = [{ k: "acct", n: "账号" }, { k: "rules", n: "阈值与规则" }, { k: "brand", n: "品牌组" }, { k: "milk", n: "现用牛奶选项" }, { k: "audit", n: "操作日志" }];
const route = useRoute(), router = useRouter();
const tab = computed<Tab>(() => (TABS.some((t) => t.k === route.query.tab) ? route.query.tab as Tab : "acct"));
const go = (k: Tab) => router.replace({ query: { tab: k } });
</script>

<style scoped>
.settings-page { flex: 1; min-height: 0; overflow-y: auto; padding: 32px; }
.settings-page > .cc-in { max-width: none; gap: 20px; }
</style>
