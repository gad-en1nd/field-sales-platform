// 各表状态值。改值要同时改数据库里的旧值。

export const CITY_STATUS = ["未上线", "试运行", "上线"] as const;
/** 页面和权限只放出这两种状态的城市 */
export const LIVE_CITY_STATUS = ["试运行", "上线"] as const;

export const ROLES = ["sales", "city_ops", "hq_admin"] as const;
export type Role = (typeof ROLES)[number];
export const ROLE_LABEL: Record<Role, string> = { sales: "销售", city_ops: "城市运营", hq_admin: "总部管理员" };

export const USER_STATUS = ["在职", "停用", "已删除"] as const; // 已删除：只留姓名供历史显示，手机号清空
export const SALES_STATUS = ["在职", "离职", "已删除"] as const; // 已删除：只能从离职删，名单和选择框里不再出现，历史照常显示原姓名

export const HANDOVER_MODE = ["下周一", "立即"] as const;
export const HANDOVER_STATUS = ["待生效", "已生效", "已撤销"] as const;

export const BIZ_TYPE = ["coffee", "tea", "bakery"] as const;
export const STORE_SOURCE = ["amap", "sales_report"] as const;
export const STORE_STATUS = ["在营", "疑似关店", "下线", "待审核", "驳回"] as const;
export const OFFLINE_REASON = ["连续搜不到", "销售报关店"] as const;
export const STORE_SCALE = ["单店", "本地多店", "中央厨房", "全国连锁"] as const;
export const REPORT_RESULT = ["通过", "驳回"] as const;

export const AUTO_MANUAL = ["auto", "manual"] as const;
/** 销售跑店来源的标签只有这三项 */
export const VISIT_TAG_KEYS = ["need", "intent", "channel"] as const;
export const TAG_MONTH_SOURCE = ["ledger", "amap"] as const;

export const CUSTOMER_KIND = ["终端", "终端·连锁账户", "二批", "内部往来"] as const;
export const MATCH_VERDICT = ["已匹配", "放点", "个人", "找不到"] as const;
export const MATCH_TIER = ["高", "中", "低", "无候选"] as const;
export const JUDGED_BY = ["人工", "高档自动", "抽查"] as const;

export const BATCH_STATUS = ["导入中", "完成", "已被替换", "失败"] as const;
/** 财务信息页的核实结果 */
export const FIN_NOTE = ["确认停业", "换了供应商", "生意变差", "季节性", "在扩张 / 新开店", "其他"] as const;
export const SIGNAL_KIND = ["断档", "用量下滑", "增强", "恢复订货", "签约", "流失线索"] as const;

export const PLAN_STATUS = ["草稿", "已发布"] as const;
export const ITEM_SOURCE = ["系统", "手动", "交接"] as const;
/** 销售自己动过的卡（销售可自己排计划，运营端标出来） */
export const SALES_EDIT = ["添加", "挪动"] as const;
export const ITEM_STATUS = ["待拜访", "已打卡", "已打卡·待复核", "跳过", "失效", "未完成"] as const;
export const SETTLE_RESULT = ["进下周", "回候选池"] as const;

export const REVIEW_FLAGS = ["距离异常", "定位不准", "无定位", "行程异常", "照片时间不符", "补传过晚", "设备时间超前", "拍摄时间异常"] as const;
export const REVIEW_STATUS = ["无需", "待复核", "通过", "驳回", "超时自动通过"] as const;
/** 驳回原因（必选） */
export const REJECT_REASON = ["不在店里", "门头照对不上", "重复打卡", "其他"] as const;
export const COOLDOWN_REASON = ["拜访结果", "拒绝", "连续没见到"] as const;
export const RECORDING_STATUS = ["录制中", "待上传", "已上传", "转写中", "已转写", "失败"] as const;
/** 门头照怎么拍的：live = 页面内取景；picker = 系统相机或相册（网页拦不住相册，复核时可见） */
export const PHOTO_SOURCE = ["live", "picker"] as const;

export const WEEK_REPORT_SCOPE = ["个人", "全员"] as const;
export const CHANGE_KIND = ["新店", "信息变化", "换招牌", "疑似关店", "下线", "重新出现", "疑似换ID", "暂停营业", "新客户", "账本信号"] as const;
export const CONFIRM_STATUS = ["无需", "待确认", "已确认", "已驳回"] as const;
export const AUDIT_ACTION = ["insert", "update", "delete", "purge", "read"] as const;

/** 清单里属于店主个人信息的两项；门店流失 / 下线满 contact_purge_years 年时打码 */
export const CONTACT_FIELDS = ["contact_name", "contact"] as const;
export const PURGED_MARK = "已清除";
