import {reportCostUnknown} from "./report-cost-status.ts";
import { reportNumber, type ReportResponse, type ReportType, type SummaryTone } from "./report-types.ts";

export type ReportFooterMetric = { key: string; label: string; value: number; tone: SummaryTone; format?: "number" | "percent"; note?: string; uncertain?: boolean };
type FooterContext = { type: ReportType; result: ReportResponse; productFiltered?: boolean; salesByProduct?: boolean; financialSourceFiltered?: boolean; financialNotes?: boolean; partyType?: "employee" | "customer" | "supplier" | "trader"; translate?: (label: string) => string };
const signed = (value: number): SummaryTone => value > 0 ? "positive" : value < 0 ? "negative" : "neutral";
const metric = (summary: ReportResponse["summary"], key: string, label: string, tone: SummaryTone, format?: "number" | "percent", note?: string): ReportFooterMetric => ({ key, label, value: reportNumber(summary[key]), tone, format, note, ...(reportCostUnknown(key,summary)?{uncertain:true}:{}) });

/** Explicit accounting conclusions for each ordinary report; overview owns its summary strip. */
export function buildReportFooterMetrics({ type, result, productFiltered = false, salesByProduct = false, financialSourceFiltered = false, financialNotes = false, partyType, translate = value => value }: FooterContext): ReportFooterMetric[] {
  const s = result.summary, t = translate;
  if (type === "sales" && salesByProduct) return [
    metric(s, "soldProducts", t("عدد المنتجات المباعة"), "neutral", "number"),
    ...(s.hasVolumeUnits
      ? [
        ...(s.hasPieceUnits ? [metric(s, "soldPieces", t("المباع بالعدد"), "neutral", "number")] : []),
        metric(s, "soldMl", t("المباع بالمل"), "neutral", "number"),
      ]
      : [metric(s, "soldQuantity", t("إجمالي الكمية المباعة"), "neutral", "number")]),
    metric(s, "netSales", t("صافي المبيعات"), "positive"),
  ];
  if (type === "sales") return [metric(s,"netSales",t("صافي المبيعات"),"positive"),metric(s,"cost",t("تكلفة البضاعة المباعة"),"negative"),metric(s,"profit",t("ربح المبيعات"),signed(reportNumber(s.profit))),metric(s,"margin",t("هامش ربح المبيعات %"),signed(reportNumber(s.margin)),"percent")];
  if (type === "purchases" && productFiltered) { const total=reportNumber(s.total),quantity=reportNumber(s.quantity); return [metric(s,"total",t("إجمالي شراء المنتج"),"neutral"),metric(s,"quantity",t("الكمية المشتراة"),"neutral"),{key:"averagePurchasePrice",label:t("متوسط سعر شراء الوحدة"),value:quantity?total/quantity:0,tone:"neutral"},metric(s,"count",t("عدد الفواتير التي تحتوي المنتج"),"neutral")]; }
  if (type === "purchases") return [metric(s,"total",t("إجمالي المشتريات"),"neutral"),metric(s,"paid",t("المدفوع عند تسجيل الفواتير"),"neutral"),metric(s,"due",t("الآجل عند تسجيل الفواتير"),"negative"),metric(s,"count",t("عدد فواتير الشراء"),"neutral")];
  if (type === "product-sales") return [metric(s,"sales",t("صافي مبيعات الفترة"),"positive"),metric(s,"profit",t("ربح المبيعات في الفترة"),signed(reportNumber(s.profit))),...(s.hasVolumeUnits?[metric(s,"remainingMl",t("السائل المتبقي بالمل"),"neutral","number"),...(s.hasPieceUnits?[metric(s,"remainingPieces",t("المتبقي بالعدد"),"neutral","number")]:[])]:[metric(s,"quantity",t("الكمية الحالية بالمخزون"),"neutral")]),metric(s,"products",t("عدد المنتجات المعروضة"),"neutral")];
  if (type === "stock" && s.hasVolumeUnits) return [metric(s,"incomingMl",t("السائل الداخل بالمل"),"neutral","number"),metric(s,"outgoingMl",t("السائل الخارج بالمل"),"neutral","number"),...(s.hasPieceUnits?[metric(s,"incomingPieces",t("الداخل بالعدد"),"neutral","number"),metric(s,"outgoingPieces",t("الخارج بالعدد"),"neutral","number")]:[]),metric(s,"movements",t("عدد الحركات"),"neutral","number")];
  if (type === "stock") return [metric(s,"incoming",t("إجمالي الوحدات الداخلة"),"neutral"),metric(s,"outgoing",t("إجمالي الوحدات الخارجة"),"neutral"),metric(s,"netChange",t("صافي تغير الكمية"),"neutral"),metric(s,"movements",t("عدد الحركات"),"neutral")];
  if (type === "debts") return [metric(s,"receivable",t("إجمالي المستحق لنا"),"positive"),metric(s,"payable",t("إجمالي المستحق علينا"),"negative"),metric(s,"net",t("صافي الذمم"),signed(reportNumber(s.net)),undefined,reportNumber(s.net)===0?t("متوازن"):undefined),metric(s,"count",t("عدد الحسابات المطابقة"),"neutral")];
  if (type === "party-ledger") {
    const role = partyType ?? (s.partyType === "employee" ? "employee" : s.partyType === "supplier" ? "supplier" : s.partyType === "trader" ? "trader" : "customer");
    const closing = [
      metric(s, "closingReceivable", t("لنا بنهاية الفترة"), "positive"),
      metric(s, "closingPayable", t("علينا بنهاية الفترة"), "negative"),
    ];
    if (role === "trader") return [
      metric(s, "salesTotal", t("صافي المبيعات"), "positive"),
      metric(s, "purchasesTotal", t("صافي المشتريات"), "neutral"),
      metric(s, "receivedTotal", t("تحصيلات الحساب"), "positive"),
      metric(s, "paidTotal", t("دفعات الحساب"), "negative"),
      ...closing,
    ];
    if (role === "employee") return [
      metric(s, "workersAccrued", t("الاستحقاقات"), "negative"),
      metric(s, "workersPaid", t("المسحوبات"), "neutral"),
      metric(s, "workersDeposited", t("الإيداعات"), "neutral"),
      ...closing,
    ];
    return [
      metric(s, "tradeTotal", t(role === "customer" ? "صافي المبيعات" : "صافي المشتريات"), role === "customer" ? "positive" : "neutral"),
      metric(s, role === "customer" ? "receivedTotal" : "paidTotal", t(role === "customer" ? "تحصيلات الحساب" : "دفعات الحساب"), role === "customer" ? "positive" : "negative"),
      ...closing,
    ];
  }
  if (type === "financial" && financialNotes) return [
    metric(s, "receivable", t("financialNotes.currentReceivable"), "positive"),
    metric(s, "payable", t("financialNotes.currentPayable"), "negative"),
    metric(s, "periodReceivable", t("financialNotes.periodReceivable"), "positive"),
    metric(s, "periodPayable", t("financialNotes.periodPayable"), "negative"),
  ];
  if (type === "financial" && financialSourceFiltered) return [
    metric(s, "incoming", t("financialSources.totalIncoming"), "positive"),
    metric(s, "outgoing", t("financialSources.totalOutgoing"), "negative"),
    metric(s, "balanceNet", t("صافي الحركة"), signed(reportNumber(s.balanceNet))),
  ];
  if (type === "financial") return [metric(s,"businessIncoming",t("المقبوضات التشغيلية"),"positive"),metric(s,"businessOutgoing",t("المدفوعات التشغيلية"),"negative"),metric(s,"businessNet",t("صافي التدفق التشغيلي"),signed(reportNumber(s.businessNet))),metric(s,"balanceNet",t("صافي تغير الأرصدة خلال الفترة"),signed(reportNumber(s.balanceNet)))];
  if (type === "expenses") return [metric(s,"recurringTotal",t("إجمالي المصاريف المتكررة"),"negative"),metric(s,"nonrecurringTotal",t("إجمالي المصاريف غير المتكررة"),"negative")];
  if (type === "profit") return [metric(s,"revenue",t("صافي المبيعات"),"positive"),metric(s,"cost",t("تكلفة البضاعة المباعة"),"negative"),metric(s,"inventoryLoss",t("خسائر مخزون التقسيمات"),"negative"),...(reportNumber(s.inventoryGain)?[metric(s,"inventoryGain",t("زيادة جرد التقسيمات"),"positive")]:[]),metric(s,"netProfitAfterInventoryLoss",t("ربح المبيعات بعد خسائر المخزون"),signed(reportNumber(s.netProfitAfterInventoryLoss))),metric(s,"margin",t("هامش ربح المبيعات %"),signed(reportNumber(s.margin)),"percent")];
  return [];
}
