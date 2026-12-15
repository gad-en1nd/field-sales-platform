// 生成示例数据：一座虚构城市的区县界和门店。全部由固定种子随机生成，与任何真实门店、地址、电话无关。
// 用法：node scripts/make-demo-data.mjs   →  data/districts/demo.json、data/raw/demo-pan.json、data/raw/demo-kw.json
import { mkdirSync, writeFileSync } from "node:fs";

let seed = 20240101;
const rnd = () => { seed = (seed * 1103515245 + 12345) % 2147483648; return seed / 2147483648; };
const pick = (xs) => xs[Math.floor(rnd() * xs.length)];
const r6 = (n) => Math.round(n * 1e6) / 1e6;

// 4 列的格子拼成一座城，每格一个区县。区县名、代码（999 开头的连号）和每区 200 家的数量都是随手定的
const COLS = 4, PER_DISTRICT = 200;
const CELLS = ["示例东区", "示例南区", "示例西区", "示例北区", "示例新区", "示例东县", "示例西县"].map((name, i) => [name, String(999101 + i), PER_DISTRICT]);
const W = 0.12, H = 0.1, X0 = 116.64, Y0 = 39.55;
const districts = CELLS.map(([name, adcode, count], i) => {
  const x = X0 + (i % COLS) * W, y = Y0 + Math.floor(i / COLS) * H;
  const ring = [[x, y], [x + W / 2, y], [x + W, y], [x + W, y + H / 2], [x + W, y + H], [x + W / 2, y + H], [x, y + H], [x, y + H / 2], [x, y]]
    .map(([a, b]) => [r6(a), r6(b)]);
  return { name, adcode, count, x, y, center: [r6(y + H / 2), r6(x + W / 2)], rings: [ring] }; // center 是 [纬度, 经度]
});

const A = ["云朵", "松果", "木棉", "鲸落", "青柠", "石榴", "纸鸢", "星河", "晚风", "麦穗", "白鹿", "橘子", "竹影", "海盐", "月牙", "琥珀", "苔原", "灯塔", "候鸟", "雨巷", "陶罐", "风铃", "栗子", "雪松", "山雀", "芦苇", "砂糖", "黑胶", "方舟", "萤火"];
const B = ["小屋", "研究", "事务", "客厅", "实验", "码头", "花园", "邮局", "车站", "手作", "日记", "仓库", "剧场", "书房", "信号", "果园", "工坊", "唱片", "旅社", "温室", "天台", "巷口", "档案", "练习", "计划"];
const KIND = [["050500", "咖啡"], ["050700", "茶饮"], ["050800", "烘焙"]];
const names = A.flatMap((a) => B.map((b) => a + b)).sort(() => rnd() - 0.5);
let nameAt = 0, id = 0, group = null;

const pan = [], kw = [];
for (const d of districts) {
  let cx = 0, cy = 0;
  for (let i = 0; i < d.count; i++) {
    if (i % 20 === 0) { cx = d.x + W * (0.06 + rnd() * 0.88); cy = d.y + H * (0.06 + rnd() * 0.88); } // 每 20 家聚成一个商圈
    const k = rnd(), [typecode, tail] = KIND[k < 0.45 ? 0 : k < 0.75 ? 1 : 2];
    const no = String(++id).padStart(5, "0");
    let name;
    if (rnd() < 0.18) name = `示例连锁${tail}(第${no}店)`;
    else if (group && rnd() < 0.12) name = `${group}${tail}(第${no}店)`; // 本地多店
    else {
      const base = nameAt < names.length ? names[nameAt++] : `${pick("甲乙丙丁戊己庚辛壬癸".split(""))}${no}`;
      group = base.length === 4 ? base : group;
      name = base + tail;
    }
    const poi = {
      id: `DEMO${no}`, name, typecode, address: `示例路${1 + Math.floor(rnd() * 900)}号`,
      location: `${r6(cx + (rnd() - 0.5) * 0.008)},${r6(cy + (rnd() - 0.5) * 0.006)}`,
      adcode: d.adcode, adname: d.name, cityname: "示例市", photos: [],
      business: { tel: rnd() < 0.6 ? `000-${String(id).padStart(7, "0")}` : "", rating: (3.5 + rnd() * 1.5).toFixed(1), cost: String(15 + Math.floor(rnd() * 40)), opentime_week: "周一至周日 09:00-21:00" },
    };
    pan.push(poi);
    if (typecode === "050500") kw.push(poi);
  }
}

const root = new URL("../data/", import.meta.url);
for (const dir of ["districts", "raw"]) mkdirSync(new URL(dir, root), { recursive: true });
const save = (f, v) => writeFileSync(new URL(f, root), JSON.stringify(v));
save("districts/demo.json", { city: "示例市", adcode: "999100", districts: districts.map(({ name, adcode, center, rings }) => ({ name, adcode, center, rings })) });
save("raw/demo-pan.json", { pois: pan });
save("raw/demo-kw.json", { pois: kw });
console.log(`区县 ${districts.length}，门店 ${pan.length}（咖啡 ${kw.length}）`);
