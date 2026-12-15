import { api } from "@/api/client";
import { city } from "@/session";
import { ask, esc, showToast } from "@/ui";
import { DAYN, LANE } from "@shared/visit";

type Added = { full?: boolean; n?: number; cap?: number; victim?: { name: string; lane: string; day: number } | null; id?: number; day?: number; squeezed?: { name: string } | null };

/** 把一家店加进它负责销售的本周计划；名额满时先问要不要挤掉一张。返回是否加入成功 */
export async function addToPlan(store: string, sp: string, name: string, day?: number, force = false): Promise<boolean> {
  try {
    const r = await api.post<Added>("/ops/plan/items", { city: city.value!.code, sp, week: "cur", store, day, force });
    if (r.full) {
      if (!r.victim) { showToast(`本周名额已满（${r.n}/${r.cap}），也没有能挤掉的卡，请先加名额`); return false; }
      const { choice } = await ask({ title: "本周名额已满", body: `加入「${name}」会挤掉周${DAYN[r.victim.day]}的${LANE[r.victim.lane]?.s ?? ""}「${r.victim.name}」，它回候选池。`, ok: "仍要加入" });
      return choice === "ok" ? addToPlan(store, sp, name, day, true) : false;
    }
    showToast(`「${esc(name)}」已加入计划，排在周${DAYN[r.day!]}${r.squeezed ? `；「${esc(r.squeezed.name)}」回候选池` : ""}`);
    return true;
  } catch (e) { showToast(esc((e as Error).message)); return false; }
}
