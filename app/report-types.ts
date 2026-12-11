export type ReportType = "overview" | "sales" | "purchases" | "product-sales" | "stock" | "profit" | "debts" | "party-ledger" | "financial" | "expenses";
export type ReportGroup = "invoice" | "product";
export type ReportAccountRole = "employee" | "customer" | "supplier" | "trader";
export const FINANCIAL_MOVEMENT_SOURCES = [
  "sale", "purchase", "expense", "customer", "supplier", "trader", "manual-deposit", "manual-withdrawal",
  "transfer", "employee", "owner", "opening-balance", "other",
] as const;
export type FinancialMovementSource = typeof FINANCIAL_MOVEMENT_SOURCES[number];
export type FinancialMovementMode = "cash" | "notes";
export const NO_FINANCIAL_MOVEMENT_SOURCES = "none";
export interface ReportFilters { type: ReportType; from?: string; to?: string; allTime?: boolean; unpaged?: boolean; partyId?: string; partyType?: ReportAccountRole; productId?: string; categoryId?: string; warehouseId?: string; paymentAccountId?: string; movementType?: string; movementMode?: FinancialMovementMode; movementSources?: FinancialMovementSource[]; direction?: "in" | "out"; groupBy?: ReportGroup; sortBy?: "quantity" | "sales" | "name" | "profit"; sortKey?: string; sortDirection?: "asc" | "desc"; debtSide?: "receivable" | "payable" | "clear"; search?: string; expenseCategoryId?: string; expenseCategoryKind?: "recurring" | "nonrecurring"; page: number; pageSize: number }
export interface ReportMeta { page: number; pageSize: number; totalRows: number; totalPages: number; accountTotals?: Array<{ account: string; incoming: number; outgoing: number; net: number }> }
export interface OverviewInvoiceRow extends ReportRow { id: string; documentId: string; kind: "sale" | "decant-sale" | "purchase" | "decant-purchase" | "expense" | "employee-payment" | "employee-accrual"; type: string; number: string; sequence: number | null; occurredAt: string; invoiceValue: number; cost: number; profit: number | null }
export interface OverviewBankAccount { id: string; name: string; balance: number }
export interface OverviewWarehouseValue { id: string; name: string; value: number; archived?: boolean }
export interface OverviewBreakdownRow { id:string; documentId:string; number:string; occurredAt:string; businessDate?:string; invoiceDateVersion?:1; recordedAt?:string|null; kind:"sale"|"decant-sale"|"return"|"purchase"|"decant-purchase"|"expense"|"employee-payment"|"employee-accrual"; value:number }
export interface OverviewProfitBreakdownRow extends OverviewBreakdownRow { revenue:number; cost:number; profit:number; costKnown?:boolean; unknownRevenue?:number }
export interface OverviewDetails { sales:OverviewBreakdownRow[]; purchases:OverviewBreakdownRow[]; expenses:OverviewBreakdownRow[]; salesProfit:OverviewProfitBreakdownRow[]; workersAccrued?:OverviewBreakdownRow[] }
export interface InventoryEffectRow {documentId:string;number:string;occurredAt:string;operation:string;product:string;warehouse:string;reason:string;value:number}
export interface ReportResponse<Row = ReportRow> { report: ReportType; from: string | null; to: string | null; summary: Record<string, number | string | boolean>; rows: Row[]; meta: ReportMeta; invoices?: OverviewInvoiceRow[]; parties?: ReportRow[]; bankAccounts?: OverviewBankAccount[]; warehouseValues?: OverviewWarehouseValue[]; overviewDetails?: OverviewDetails; payroll?: {rows:Array<{employeeId:string;name:string;currentOwed:number;currentUnpaidWages?:number;closingBalance:number;accrualPeriod:number;paidPeriod:number;reserveChange?:number}>}; inventoryEffects?:{loss:InventoryEffectRow[];gain:InventoryEffectRow[]} }
export interface ReportRow { id?: string; documentId?: string; partyId?: string; businessDate?: string; invoiceDateVersion?: 1; recordedAt?: string | null; [key: string]: string | number | boolean | null | undefined }
export type SalesReportRow = ReportRow & { documentId: string; number: string; occurredAt: string; party: string; paymentMethod: string; total: number; cost: number; profit: number; margin: number; paid: number; due: number };
export type SalesByProductReportRow = ReportRow & { productId: string; product: string; sku: string; productMissing: boolean; quantity: number; quantityUnit: "piece" | "ml"; revenue: number };
export type PartyLedgerReportRow = ReportRow & { partyId: string; party: string; partyType: ReportAccountRole; documentId: string; occurredAt: string; balanceBefore: number; balanceChange: number; balanceAfter: number };
export type ProductSalesReportRow = ReportRow & { productId: string; sku: string; product: string; soldQuantity: number; netSales: number; averagePrice: number };
export type StockMovementReportRow = ReportRow & { occurredAt: string; sku: string; product: string; warehouse: string; movementType: string; before: number; change: number; after: number; documentNumber: string };

/** Reporting numbers never expose missing or non-finite values to the UI. */
export function reportNumber(value: unknown) {
  const numeric = Number(value);
  return value === null || value === undefined || value === "" || !Number.isFinite(numeric) ? 0 : numeric;
}

export type SummaryTone = "positive" | "negative" | "neutral";
export function reportSummaryTone(type: ReportType, key: string, value: unknown): SummaryTone {
  const amount = reportNumber(value), signed = (): SummaryTone => amount > 0 ? "positive" : amount < 0 ? "negative" : "neutral";
  if (key === "receivable" && ["debts", "party-ledger"].includes(type)) return amount > 0 ? "positive" : "neutral";
  if (key === "payable" && ["debts", "party-ledger"].includes(type)) return amount > 0 ? "negative" : "neutral";
  if (key === "net" && ["debts", "party-ledger"].includes(type)) return amount === 0 ? "neutral" : "negative";
  if (key === "profit" || (type === "financial" && key === "net")) return signed();
  if ((type === "sales" && key === "netSales") || (type === "product-sales" && ["sales", "netSales"].includes(key)) || (type === "profit" && key === "revenue") || (type === "stock" && key === "incoming") || (type === "financial" && key === "incoming") || (type === "overview" && key === "sales")) return "positive";
  if ((type === "stock" && key === "outgoing") || (type === "financial" && key === "outgoing") || (type === "expenses" && ["total", "recurringTotal", "nonrecurringTotal"].includes(key)) || (type === "overview" && key === "expenses")) return "negative";
  return "neutral";
}

export function reportDateQuery(allTime: boolean, from: string, to: string) {
  return allTime ? { allTime: "true" } : { from, to };
}

/** Columns remain presentation metadata before a query has returned rows. */
export function reportTableModel<Column extends [string, string, ...unknown[]]>(columns: Column[], result: ReportResponse | null) {
  return { columns, rows: result?.rows ?? [] };
}
