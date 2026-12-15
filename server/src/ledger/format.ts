/**
 * 对账单的文件格式。这里是为公开版另外设计的演示格式，不对应任何在用的账单；
 * 接真实数据时按实际导出模板替换这个文件（不要提交到公开仓库）。
 */

/** 表头在第几行（从 0 数），下一行起是数据 */
export const HEADER_ROW = 0;

export const HEADERS = {
  account: "账套", sheet: "分表", seq: "行号", area: "收货地区", payMethod: "结算方式", customer: "客户名称",
  date: "日期", category: "大类", subcategory: "小类", product: "商品", unit: "计量单位", quantity: "件数",
  unitPrice: "单价", amount: "销售金额", cost: "成本金额", grossProfit: "毛利",
} as const;

/** 账套列写着这个字的是汇总行，不导入 */
export const TOTAL_LABEL = "总计";

/** 结算方式是这个值的行按内部往来处理，不进经营统计 */
export const OFFSET_PAY = "内部抵账";
