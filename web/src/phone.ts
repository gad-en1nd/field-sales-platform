import { onScopeDispose, ref } from "vue";
import { clearRecent, reuseRead } from "@/api/recent";
import { api } from "@/api/client";

export function usePhone() {
  const mq = matchMedia("(max-width: 767px)");
  const phone = ref(mq.matches);
  const update = () => { phone.value = mq.matches; };
  mq.addEventListener("change", update);
  onScopeDispose(() => mq.removeEventListener("change", update));
  return phone;
}

export const clearPhoneCache = clearRecent;
export function phoneGet<T>(path: string, query?: Record<string, string>, revision = 0): Promise<T> {
  const read = () => api.get<T>(path, query);
  if (!matchMedia("(max-width: 767px)").matches) return read();
  return reuseRead(JSON.stringify([path, query, revision]), read);
}
