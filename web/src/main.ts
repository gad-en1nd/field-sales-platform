import "leaflet/dist/leaflet.css";
import "@/styles/app.css";
import "@/styles/web.css";
import "@/styles/cc.css";
import { createApp } from "vue";
import App from "@/App.vue";
import { router } from "@/router";
import { homePath, isOps, loadSession, session } from "@/session";
import { claimGateCookie } from "@/adapters/web/gate";

claimGateCookie();
// iOS Safari 不给按钮触发 :active（按下反馈），页面上挂一个空的 touchstart 才会触发
document.addEventListener("touchstart", () => {}, { passive: true });

// 进每个页面前确认登录态和身份；不合适就送回该去的地方
router.beforeEach(async (to) => {
  if (!session.loaded) await loadSession();
  const home = homePath();
  if (to.path === "/login") return session.me ? home : true;
  if (!session.me) return "/login";
  if (to.path === "/password") return true;
  if (session.me.mustChange) return "/password";
  if (to.path === "/role") return true;
  if (!session.me.actor) return "/role";
  if (to.path.startsWith("/ops") && !isOps.value) return home;
  if (to.path.startsWith("/sales") && isOps.value) return home;
  return true;
});

createApp(App).use(router).mount("#app");
