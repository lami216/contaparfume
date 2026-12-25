"use client";
import { ActivationText, ManagerConnection } from "./login/device-access";
import {reportCostUnknown,reportHasUnknownCost,reportCostExportValue} from "./report-cost-status";
import { invoiceEffectiveDay, validInvoiceDay } from "../lib/invoice-dates";
import { ShopDayContext, useCurrentShopDay, useShopClock, useShopPeriod, useShopRange } from "./use-current-shop-day";
import { shopDayAt } from "../lib/shop-day";
import InvoiceDateAlerts from "./invoice-date-alerts";
import CloudBackupPanel from "./cloud-backup-panel";
import { cloudHeaders, invoiceDayChoice, invoiceDayFields, invoiceEditorDay, newInvoiceDayFields, editorIsCurrent, sendAccountingCommand, type EditorVersion, type ReviewInvoiceDay } from "./invoice-editor-date";
import { formatAccountingDateTime, invoiceTableDate, formatInvoiceDateTime, formatInvoiceReportDay, formatOperationDateTime, formatOperationDay, formatFinancialAccountingDay, formatKnownRecordingTime, invoiceDateSortValue, invoiceHistoryDisplayDay } from "./invoice-date-display";
import { formatInvoiceDayLabel } from "./i18n/formatting";
import type { Locale } from "./i18n/locale";
import { isPayrollDocumentKind, operationDateSortKey, payrollOperationDates } from "../lib/operation-dates";
import { movementStatement, statementNote } from "../lib/movement-statement";
import { appendDocumentNote } from "../lib/document-notes";
import EmployeesPage from "./employees-page";
import ActivityReport from "./activity-report";
import OwnersPage from "./owners-page";
import type { OwnerAccountSource } from "./owner-account-types";
import FinancialSourceFilter, { financialSourceText } from "./financial-source-filter";
import PerformanceReport from "./performance-report";
import ExpenseCategorySelect from "./expense-category-select";
import { expenseCategoryKindLabel, type ExpenseCategoryKind } from "./expense-category-kind";
import {purchaseLineFor,suggestedPurchasePrice} from "./purchase-draft";
import { PaymentPanel, PackProduct, PriceBasis, MixedQuantity } from "./pack-components.jsx";
import { split, normalizeLine, editAmount, restoreEntry, packing, lockPack, repricePack, incrementPack,pricePair } from "./pack-math.mjs";
import { invoiceDraftAmountPayload, invoiceDraftInvoiceTotal, invoiceDraftTotal, invoiceDraftTotalText, storedInvoiceAmountDraft, updateInvoiceLineAmount, validateInvoiceDraftAmounts } from "./invoice-line-amount";
import { defaultWarehouse as preferredWarehouse, soleWarehouseId, warehouseSelectionId } from "./warehouse-selection";
import { buildWarehouseInventory, inventoryProductQuantity, inventoryProductUnit, inventoryQuantityLabel } from "./warehouse-inventory-model";
import { selectLatestOpeningCorrection } from "./opening-correction-order";
import { Fragment, useCallback, useEffect, useEffectEvent, useId, useImperativeHandle, useLayoutEffect, useMemo, useRef, useState, useSyncExternalStore, type CSSProperties, type KeyboardEvent as ReactKeyboardEvent, type ReactNode, type Ref } from "react";
import { createPortal } from "react-dom";
import { SortableTableHeader, compareTableValues, sortTableRows, useSortableRows, type TableValueType } from "./table-sorting";
import {
  ArrowLeftRight,
  Boxes,
  ClipboardCheck,
  ChevronDown,
  Globe,
  Landmark,
  LogOut,
  Menu,
  MessageCircle,
  PackagePlus,
  PencilLine,
  Phone,
  Plus,
  Printer,
  Receipt,
  ReceiptText,
  RefreshCw,
  Search,
  Settings as SettingsIcon,
  ShoppingCart,
  Users,
  WalletCards,
  X,
} from "lucide-react";
import {
  activeWarehouses,
  activeProducts,
  commercialDocumentFamily,
  activePaymentAccounts,
  displayDocumentNumber,
  formatDate,
  isProductExpired,
  formatDateTime,
  kindLabels,
  documentKindLabel,
  visibleDocumentKindLabels,
  inventoryUnitCost,
  inventoryValueAcrossWarehouses,
  inventoryAverageUnitCostAcrossWarehouses,
  resolvePartyType,
  supportsPartyRole,
  money,
  accountingPercent,
  number,
  quantity,
  stockInWarehouse,
  totalProductStock,
  type BootstrapData,
  type DocumentRecord,
  type Party,
  type PartyType,
  type Product,
  type PaymentAccount,
  type InvoiceBrandingSettings,
} from "./domain";
import { invoiceFontFamilies } from "../lib/invoice-branding";
import { defaultCurrencySettings, normalizeCurrencyCode, setDisplayCurrencyCode } from "../lib/currency-core";
import { APP_LOGO_ALT, APP_LOGO_PATH, APP_NAME, APP_TAGLINE } from "../lib/app-brand";
import { calculatePartyFinancialSummaries, partyAggregateMetrics, partyTradeMetrics } from "./party-metrics";
import { canManagePartyPayment } from "./party-payment-actions";
import { PartyOpeningPanel, PartyOpeningCreateFields, emptyPartyOpeningDraft } from "./party-opening-panel";
import { FINANCIAL_MOVEMENT_SOURCES, NO_FINANCIAL_MOVEMENT_SOURCES, reportDateQuery, reportNumber, reportTableModel, type FinancialMovementSource, type OverviewBreakdownRow, type ReportGroup, type ReportResponse, type ReportType } from "./report-types";
import { buildReportFooterMetrics } from "./report-footer";
import { partyCapabilities } from "./party-access";
import { applyPriceMode, clearPersistedSaleDraft, initialSaleUiState, sellingPrice, validateSaleDraft, belowCostConfirmation, formatSaleValidationError, type PriceMode } from "./sale-draft";
import { readApiResponse, redirectExpiredSession } from "./api-response";
import { exportNativeBackup } from "./backup-export";
import { finishSuccessfulCommand } from "./command-lifecycle";
import { requestEditorReplacement, type EditorReplacementGuard } from "./editor-replacement";
import LowStockWarningDialog from "./low-stock-warning-dialog";
import ProductName from "./product-name";
import { useHoverEnterActivation } from "./hover-enter";
import { expenseAllTimeMode, expenseDateMode, expenseSearchMode, filterDocumentsByDate, localBusinessDay, rankExpenseDocuments, type ExpenseHistoryFilters } from "./history-filters";
import { bankScopeBreakdown, bankScopeMetrics, financialMovementKind, filterFinancialMovements, filterTransfers, paymentAccountsByReference, type CommittedPeriod } from "./bank-filters";
import { validateRequiredDateRange, type DateRangeIssue } from "./date-range-validation";
import { allPermissions, permissionRows, setPermission, setRowFullControl, type PermissionAction } from "./user-permissions";
import { formatLicenseDuration } from "./license-countdown";
import { ConfirmationProvider, useAppConfirm } from "./app-confirm";
import { useI18n } from "./i18n/provider";
import { tr, type MessageKey } from "./i18n/messages";
import { bottleStockReasonLabels, managementKind, managementLabel } from "./perfume-management";
import DecantInvoicesPage from "./decant-invoices-page";
import ProductCategoryDialog from "./product-category-dialog";
import { translateApiError } from "./i18n/api-errors";
import OpeningStockHistory from "./opening-stock-history";
import { isOpeningStockCorrectionDocument, isOpeningStockDocument, isProductArchiveStockClearanceDocument, optionalFiniteNumber, periodStockMovementQuantity, stockMovementInPeriod, stockMovementMatchesFilter, stockMovementPresentationType } from "./stock-movement";
import { clearStockOperationDraft } from "./stock-operation-draft";
import { adjustmentActualQuantity, canUseCapability } from "./transaction-ui";
import { createXlsx, type ExcelSheet } from "./xlsx-export";
import { DEFAULT_PRINT_SETTINGS, PRINT_PROFILES, desktopPrintingAvailable, listPrinters, loadPrintSettings, printPreparedDocument, printPreparedReport, printPreparedWorkspace, saveExcelFile, savePreparedDocumentPdf, savePreparedReportPdf, savePreparedWorkspacePdf, savePrintSettings, type PrintProfile, type PrintSettings, type PrinterInfo } from "./printing";

type View =
  | "pos"
  | "purchases"
  | "decantInvoices"
  | "expenses"
  | "employees"
  | "owners"
  | "customers"
  | "traders"
  | "suppliers"
  | "warehouses"
  | "warehouseAdmin"
  | "transfers"
  | "adjustments"
  | "products"
  | "records"
  | "reports"
  | "banks"
  | "settings";
type RunCommand = (
  body: Record<string, unknown>,
  message: string,
  afterSuccess?: () => void,
  reviewDate?: ReviewInvoiceDay,
) => Promise<string & { disposition?: "deleted" | "archived" }>;
type AdjustmentPrefill = { productId: string; warehouseId: string };
type ActiveEditorGuard = EditorReplacementGuard;
type RegisterEditorGuard = (guard: ActiveEditorGuard | null) => void;
type BankTab = "accounts" | "movements" | "transfers" | "adjustment";
type SummarySourceTarget =
  | { kind: "view"; view: View; bankTab?: BankTab }
  | { kind: "report"; reportType: ReportType; period: CommittedPeriod }
  | { kind: "party"; partyId: string }
  | { kind: "employee"; employeeId: string }
  | { kind: "document"; documentId: string };
type BankSourceRequest = { kind: "transfer" | "adjustment"; documentId: string };
type SettingsTab = "general" | "users" | "data" | "license" | "contact";
type LicenseInfo = {licenseId:string;storeId:string;customerName:string;storeName:string;deviceId:string;issuedAt?:string;type:"perpetual"|"temporary";durationSeconds:number|null;remainingSeconds:number|null};
type LicenseStatus = {valid:boolean;license?:LicenseInfo;reason?:string;code?:string};
type TenderDraft={method:string;amount:string|number|null};
function invoiceAccounts(data:BootstrapData,editing:DocumentRecord|null) {
  if(!editing)return data.paymentAccounts;
  const previous=new Set(editing.tenders?.map(t=>t.method)??[editing.paymentMethod]);
  return data.paymentAccounts.map(a=>previous.has(a.id)||previous.has(a.code)?{...a,isActive:true,isArchived:false}:a);
}
function restoredTenders(document:DocumentRecord,data:BootstrapData):TenderDraft[]{
  const parts=document.tenders?.length?document.tenders:[{method:document.paymentMethod??"note",amount:null}];
  return parts.map(p=>({method:data.paymentAccounts.find(a=>a.id===p.method||a.code===p.method)?.id??p.method,amount:p.amount}));
}
type DraftLine = {
  countUnit?:"piece"|"carton";
  forceUnit?:"piece"|"carton";
  priceTouched?:boolean;
  manualPack?:{size:number;boxes:number;loose:number};
  packSnapshot?:{size:number;unit?:number;box?:number};
  productId: string;
  quantity: string;
  piecePrice: string;
  unitPrice: string;
  actualQuantity: string;
  lineTotal?: string;
  lineTotalMode?: "exact";
  lineTotalAwaitingQuantity?: boolean;
};
export function invoicePartyName(document: DocumentRecord) {
  if (document.partyId == null && document.kind === "sale") return tr("بيع مباشر");
  if (document.partyId == null && document.kind === "decant-sale") return tr("بيع تقسيمات مباشر");
  if (document.partyId == null && document.kind === "purchase") return tr("شراء مباشر");
  if (document.partyId == null && document.kind === "decant-purchase") return tr("شراء زجاج مباشر");
  return document.employeeName?.trim() || document.partyName?.trim() || null;
}
function financialMovementPartyName(movement:BootstrapData["financialMovements"][number]) {
  if (movement.employeeId || movement.type==="employee-payment") return movement.employeeName?.trim() || movement.partyName?.trim() || tr("حركة حساب عامل");
  if (movement.partyId == null && movement.type==="decant-sale") return tr("بيع تقسيمات مباشر");
  if (movement.partyId == null && movement.type==="decant-purchase") return tr("شراء زجاج مباشر");
  const kind=financialMovementKind(movement.type);
  if (movement.partyId == null && kind==="sale") return tr("بيع مباشر");
  if (movement.partyId == null && kind==="purchase") return tr("شراء مباشر");
  return movement.partyName?.trim()||"—";
}
function isNativeLegacyPartyDocument(document: DocumentRecord) {
  return document.status === "posted"
    && !document.legacyKey
    && (document.kind === "settlement"
      || document.kind === "offset"
      || (document.kind === "payment" && !document.partyCashDirection));
}

const empty: BootstrapData = {
  principal: { principalType: "local", name: "دخول مباشر", permissions: [] },
  branding: { storeName:APP_NAME,storeLogoDataUrl:"",storePhone:"",storeAddress:"",registrationNumber:"",taxNumber:"",footerNote:"",nameFont:"tahoma",nameFontSize:24,nameFontWeight:800 },
  currency: defaultCurrencySettings(),
  nextProductCode: 1,
  nextDocumentSequences: { sale: 1, purchase: 1, expense: 1, decantSale: 1, decantPurchase: 1 },
  parties: [],
  warehouses: [],
  products: [],
  categories: [],
  documents: [],
  movements: [],
  financialMovements: [],
  partyFinancialSummaries: [],
  paymentAccounts: [],
  accountTransfers: [],
};
function useSessionDraft<T>(key: string, initial: T) {
  const [value, setValue] = useState<T>(() => {
    if (typeof window === "undefined") return initial;
    try { const saved = sessionStorage.getItem(`conta:${key}`); return saved ? JSON.parse(saved) as T : initial; } catch { return initial; }
  });
  useEffect(() => { sessionStorage.setItem(`conta:${key}`, JSON.stringify(value)); }, [key, value]);
  return [value, setValue] as const;
}
const nav: Array<{ id: View; label: string; icon: typeof ShoppingCart }> = [
  { id: "pos", label: "نقطة البيع", icon: ShoppingCart },
  { id: "products", label: "المنتجات", icon: PackagePlus },

  { id: "banks", label: "البنوك", icon: Landmark },
  { id: "reports", label: "التقارير", icon: Receipt },
  { id: "settings", label: "الإعدادات", icon: SettingsIcon },
];
const topNavClass: Record<(typeof MAIN_NAV_ORDER)[number], string> = {
  pos: "nav-sales", invoices: "nav-invoices", warehouses: "nav-warehouses",
  products: "nav-products", parties: "nav-parties", banks: "nav-accounts",
  reports: "nav-reports", settings: "nav-settings",
};
const partyNav: Array<{ id: View; label: string; icon: typeof Users }> = [
  { id: "customers", label: "العملاء", icon: Users },
  { id: "suppliers", label: "الموردون", icon: Users },
  { id: "traders", label: "التجار", icon: Users },
  { id: "employees", label: "العمال", icon: Users },
  { id: "owners", label: "owners.title", icon: Users },
];
const partyPresentation = {
  customer: { view: "customers", noun: "العميل", plural: "العملاء", management: "إدارة العملاء", newLabel: "إضافة عميل جديد", name: "اسم العميل", created: "تمت إضافة العميل", account: "حساب العميل", empty: "لا يوجد عملاء حتى الآن", saved: "party.savedCustomer", deleted: "party.deletedCustomer", pay: "دفع للعميل" },
  supplier: { view: "suppliers", noun: "المورد", plural: "الموردون", management: "إدارة الموردين", newLabel: "إضافة مورد جديد", name: "اسم المورد", created: "تمت إضافة المورد", account: "حساب المورد", empty: "لا يوجد موردون", saved: "party.savedSupplier", deleted: "party.deletedSupplier", pay: "دفع للمورد" },
  trader: { view: "traders", noun: "التاجر", plural: "التجار", management: "إدارة التجار", newLabel: "إضافة تاجر جديد", name: "اسم التاجر", created: "تمت إضافة التاجر", account: "حساب التاجر", empty: "لا يوجد تجار حتى الآن", saved: "تم حفظ التاجر", deleted: "تم حذف أو أرشفة التاجر", pay: "دفع للتاجر" },
} as const;
const partyView = (party: Party) => partyPresentation[resolvePartyType(party)].view;
const partyChoiceLabel = (party: Party) =>
  resolvePartyType(party) === "trader" ? `${party.name} (${tr("تاجر")})` : party.name;
const invoiceNav: Array<{ id: View; label: string; icon: typeof Receipt }> = [
  { id: "decantInvoices", label: "فواتير التقسيمات", icon: ShoppingCart },
  { id: "purchases", label: "فواتير الشراء", icon: PackagePlus },
  { id: "expenses", label: "فواتير المصاريف", icon: WalletCards },
  { id: "records", label: "سجل الفواتير", icon: ReceiptText },
];
const warehouseNav: Array<{ id: View; label: string; icon: typeof Boxes }> = [
  { id: "warehouseAdmin", label: "إدارة المخازن", icon: Boxes },
  { id: "warehouses", label: "جرد المخازن", icon: Boxes },
  { id: "transfers", label: "التحويلات بين المخازن", icon: ArrowLeftRight },
  { id: "adjustments", label: "تصحيح المخزون", icon: ClipboardCheck },
];
const bankNav: Array<{ id: BankTab; label: MessageKey }> = [
  { id: "accounts", label: "وسائل الدفع" }, { id: "movements", label: "حركة الحسابات" },
  { id: "transfers", label: "التحويلات" }, { id: "adjustment", label: "السحب والإيداع" },
];
const bankTabCapability:Record<BankTab,string>={accounts:"banks.view",movements:"banks.movements.view",transfers:"banks.view",adjustment:"banks.view"};
const reportOrder: (ReportType | "activity" | "performance")[] = ["sales", "purchases", "product-sales", "stock", "debts", "party-ledger", "financial", "expenses", "activity", "performance", "overview"];
const NO_ACCESS_TITLE = "لا تملك صلاحية الوصول";
export const TRANSIENT_NOTICE_MS = 2800;
export function showTransientNotice(message: string) { window.dispatchEvent(new CustomEvent("alkarna:notice", { detail: message })); }
export const MAIN_NAV_ORDER = ["pos", "invoices", "warehouses", "products", "parties", "banks", "reports", "settings"] as const;
const val = (v: string) => (v === "" ? 0 : Number(v)),
  lineFor = (p: Product): DraftLine => ({
    productId: p.id,
    quantity: "1",
    piecePrice: String(p.piecePrice ?? 0),
    unitPrice: String(p.pieceCost ?? 0),
    actualQuantity: "",
  });

export type MoneyTone = "positive" | "negative" | "neutral";
export function MoneyValue({value,tone="neutral",className=""}:{value:number;tone?:MoneyTone;className?:string}) {
  return <span className={`financial-amount money-${tone} ${className}`.trim()}>{money(value)}</span>;
}

function PermissionNavItem({allowed,active,onClick,className="",children}:{allowed:boolean;active:boolean;onClick:()=>void;className?:string;children:ReactNode}) {
  return <button disabled={!allowed} aria-disabled={!allowed?"true":undefined} title={!allowed?tr(NO_ACCESS_TITLE):undefined} className={`${className}${allowed&&active?`${className?" ":""}active`:""}`} onClick={onClick}>{children}</button>;
}

const subscribeClientReady=()=>()=>{};
const clientReady=()=>true;
const serverReady=()=>false;
export default function ContaApp({onlineShop}:{onlineShop?:string}={}){
  const ready=useSyncExternalStore(subscribeClientReady,clientReady,serverReady),{t,dir}=useI18n();
  // Legacy tr() reads the browser document locale. Mount that workspace only
  // after hydration; the shared server/client placeholder uses provider locale.
  return ready?<ConfirmationProvider><ContaAppContent onlineShop={onlineShop}/></ConfirmationProvider>:<div className="loading-line" role="status" dir={dir}>{t("جاري تحميل السجلات…")}</div>;
}
function ContaAppContent({onlineShop}:{onlineShop?:string}) {
  useHoverEnterActivation();
  const {locale,dir,setLocale,formatDate:localizedDate}=useI18n();
  const [connection,setConnection]=useState<"pending"|"connected"|"stale"|"offline">("pending");
  const [data, setData] = useState<BootstrapData>(empty),
    [view, setView] = useState<View>("pos"),
    [loading, setLoading] = useState(true),
    [error, setError] = useState(""),
    [notice, setNotice] = useState(""),
    [lowStockWarning, setLowStockWarning] = useState(""),
    [menu, setMenu] = useState(false),
    [invoiceMenu, setInvoiceMenu] = useState(false),
    [warehouseMenu, setWarehouseMenu] = useState(false),
    [reportMenu, setReportMenu] = useState(false),
    [partyMenu, setPartyMenu] = useState(false),
    [bankMenu, setBankMenu] = useState(false),
    [settingsMenu, setSettingsMenu] = useState(false),
    [bankTab, setBankTab] = useState<BankTab>("accounts"),
    [settingsTab, setSettingsTab] = useState<SettingsTab>("general"),
    [licenseStatus,setLicenseStatus]=useState<LicenseStatus|null>(null),
    [reportType, setReportType] = useState<ReportType | "activity" | "performance">("sales"),
    [doc, setDoc] = useState<DocumentRecord | null>(null),
    [saleEditRequest, setSaleEditRequest] = useState<string | null>(null),
    [purchaseEditRequest, setPurchaseEditRequest] = useState<string | null>(null),
    [decantEditRequest, setDecantEditRequest] = useState<string | null>(null),
    [expenseEditRequest, setExpenseEditRequest] = useState<string | null>(null),
    [partyPaymentEditRequest, setPartyPaymentEditRequest] = useState<string | null>(null),
    [transferEditRequest, setTransferEditRequest] = useState<string | null>(null),
    [adjustmentEditRequest, setAdjustmentEditRequest] = useState<string | null>(null),
    [productSourceRequest, setProductSourceRequest] = useState<string | null>(null),
    [inventoryProductSourceRequest, setInventoryProductSourceRequest] = useState<string | null>(null),
    [bankSourceRequest, setBankSourceRequest] = useState<BankSourceRequest | null>(null),
    [reportSourceRequest, setReportSourceRequest] = useState<{reportType:ReportType;period:CommittedPeriod}|null>(null),
    [autoPrintId, setAutoPrintId] = useState<string | null>(null),
    [partyDetail, setPartyDetail] = useState<Party | null>(null),
    [adjustmentPrefill, setAdjustmentPrefill] = useState<AdjustmentPrefill | null>(null);
  const today = useShopClock(data.dayCutoff);
  const activeEditorGuard = useRef<ActiveEditorGuard | null>(null);
  const replacementPending = useRef(false);
  const documentRead = useRef<AbortController | null>(null);
  const cancelDocumentRead = useCallback(() => { documentRead.current?.abort(); documentRead.current = null; }, []);
  useEffect(() => () => cancelDocumentRead(), [cancelDocumentRead]);
  const inFlightCommands = useRef(new Map<string, Promise<unknown>>());
  const [savingCommands, setSavingCommands] = useState(0);
  const confirmAction=useAppConfirm();
  useEffect(() => {
    if (!error && !notice) return;
    const timer = window.setTimeout(() => { setError(""); setNotice(""); }, TRANSIENT_NOTICE_MS);
    return () => window.clearTimeout(timer);
  }, [error, notice]);
  useEffect(() => { const receive = (event: Event) => setNotice((event as CustomEvent<string>).detail); window.addEventListener("alkarna:notice", receive); return () => window.removeEventListener("alkarna:notice", receive); }, []);
  useEffect(() => { const receive = (event: Event) => setLowStockWarning((event as CustomEvent<string>).detail); window.addEventListener("alkarna:low-stock-warning", receive); return () => window.removeEventListener("alkarna:low-stock-warning", receive); }, []);
  const registerEditorGuard: RegisterEditorGuard = useCallback(guard => { activeEditorGuard.current = guard; }, []);
  const warehouseMenuRef = useRef<HTMLDivElement>(null);
  const invoiceMenuRef = useRef<HTMLDivElement>(null);
  const reportMenuRef = useRef<HTMLDivElement>(null);
  const partyMenuRef = useRef<HTMLDivElement>(null);
  const bankMenuRef = useRef<HTMLDivElement>(null);
  const settingsMenuRef = useRef<HTMLDivElement>(null);
  const dialogRef = useRef<HTMLDivElement>(null), dialogOpenerRef = useRef<HTMLElement | null>(null);
  const can=(capability:string)=>data.principal.principalType==="owner"||data.principal.permissions.includes(capability);
  const settingsAllowed=(target:SettingsTab)=>data.cloud&&target==="license"?false:target==="license"||target==="contact"||can("settings.view")&&(target==="general"||(target==="users"?can("settings.users.manage"):can("settings.backup.manage")||can("settings.legacy.import")));
  const [employeeSourceId,setEmployeeSourceId]=useState<string|null>(null);
  const [ownerSource,setOwnerSource]=useState<OwnerAccountSource|null>(null);
  const viewCapability:Record<View,string>={owners:"owners.view",employees:"employees.view",pos:"pos.view",purchases:"purchases.view",decantInvoices:"perfume.divisions.view",expenses:"expenses.view",customers:"customers.view",suppliers:"suppliers.view",traders:"customers.view",warehouses:"warehouses.inventory.view",warehouseAdmin:"warehouses.view",transfers:"warehouses.transfer",adjustments:"warehouses.adjust",products:"products.view",records:"records.view",reports:"reports.view",banks:"banks.view",settings:"settings.view"};
  const canView=(id:View)=>id==="banks"?bankNav.some(item=>can(bankTabCapability[item.id])):id === "traders" ? partyCapabilities("trader", "view").every(can) : can(viewCapability[id]);
  const effectiveBankTab=can(bankTabCapability[bankTab])?bankTab:bankNav.find(item=>can(bankTabCapability[item.id]))?.id??bankTab;
  useEffect(() => {
    const close = (event: PointerEvent) => {
      if (!warehouseMenuRef.current?.contains(event.target as Node)) setWarehouseMenu(false);
      if (!invoiceMenuRef.current?.contains(event.target as Node)) setInvoiceMenu(false);
      if (!reportMenuRef.current?.contains(event.target as Node)) setReportMenu(false);
      if (!partyMenuRef.current?.contains(event.target as Node)) setPartyMenu(false);
      if (!bankMenuRef.current?.contains(event.target as Node)) setBankMenu(false);
      if (!settingsMenuRef.current?.contains(event.target as Node)) setSettingsMenu(false);
    };
    document.addEventListener("pointerdown", close);
    return () => document.removeEventListener("pointerdown", close);
  }, []);
  const prepareEditorReplacement = async () => {
    // Only one navigation/discard decision may be outstanding at a time.
    if (replacementPending.current) return false;
    replacementPending.current = true;
    try {
      return await requestEditorReplacement({
        hasPendingCommands: () => inFlightCommands.current.size > 0,
        getGuard: () => activeEditorGuard.current,
        confirmDiscard: () => confirmAction({message:tr("لديك تعديلات غير محفوظة. هل تريد تجاهلها والانتقال؟")}),
        onPending: () => setNotice(tr("command.waitForSave")),
      });
    } finally { replacementPending.current = false; }
  };
  const navigate = async (id: View, options: { replaceEditor?: boolean } = {}) => {
    if (!canView(id)) return false;
    const replacesEditor = id !== view || options.replaceEditor;
    if (replacesEditor && !await prepareEditorReplacement()) return false;
    if (replacesEditor) { setSaleEditRequest(null); setPurchaseEditRequest(null); setDecantEditRequest(null); }
    if (id !== "adjustments") setAdjustmentPrefill(null);
    setExpenseEditRequest(null); setPartyPaymentEditRequest(null); setTransferEditRequest(null); setAdjustmentEditRequest(null); setBankSourceRequest(null); setReportSourceRequest(null); setOwnerSource(null);
    cancelDocumentRead(); setView(id); setDoc(null); setPartyDetail(null); setMenu(false); setWarehouseMenu(false); setInvoiceMenu(false); setReportMenu(false); setPartyMenu(false); setBankMenu(false); setSettingsMenu(false);
    return true;
  };
  const closeNavigationMenus = () => { setWarehouseMenu(false); setInvoiceMenu(false); setReportMenu(false); setPartyMenu(false); setBankMenu(false); setSettingsMenu(false); };
  const navigationKeyDown = (event: ReactKeyboardEvent<HTMLElement>) => {
    if (event.key === "Escape") { closeNavigationMenus(); (event.target as HTMLElement).closest<HTMLElement>(".nav-menu")?.querySelector<HTMLButtonElement>(":scope > button")?.focus(); return; }
    if (event.key !== "ArrowDown" && event.key !== "ArrowUp") return;
    const buttons = [...event.currentTarget.querySelectorAll<HTMLButtonElement>("button:not(:disabled)")], current = buttons.indexOf(event.target as HTMLButtonElement);
    if (current < 0) return;
    event.preventDefault(); buttons[(current + (event.key === "ArrowDown" ? 1 : -1) + buttons.length) % buttons.length]?.focus();
  };
  const openStockAdjustment = (prefill: AdjustmentPrefill) => {
    setAdjustmentPrefill(prefill);
    navigate("adjustments");
  };
  async function reload(options: { blocking?: boolean } = {}) {
    const blocking = options.blocking ?? true;
    if (blocking) setLoading(true);
    try {
      const cloudInit:RequestInit=onlineShop?{cache:"no-store",headers:{"X-Cloud-Shop":onlineShop}}:{};
      const statusResponse=await fetch("/api/license/status",cloudInit),status=await statusResponse.json() as LicenseStatus;
      if(!statusResponse.ok){redirectExpiredSession(statusResponse);throw new Error((status as {error?:string}).error??tr("تعذر التحقق من الترخيص"));}
      setLicenseStatus(status);
      if(!status.valid){cancelDocumentRead();setDoc(null);setSettingsTab("license");setView("settings");setError("");return}
      const r = await fetch("/api/bootstrap",cloudInit);
      const j = await r.json();
      if (!r.ok) { redirectExpiredSession(r); throw new Error(j.error); }
      if((j.cloud?.shopId??undefined)!==onlineShop){window.location.replace("/");return}
      if(onlineShop)setConnection("connected");
      setDisplayCurrencyCode(j.currency?.code);
      setData(j);
      const nextCan = (capability: string) => j.principal.principalType === "owner" || j.principal.permissions.includes(capability);
      const permitted = (id: View) => id === "banks" ? bankNav.some(item => nextCan(bankTabCapability[item.id]))
        : id === "traders" ? partyCapabilities("trader", "view").every(nextCan) : nextCan(viewCapability[id]);
      if(!permitted(view)){const first=(["pos","decantInvoices","purchases","records","products","customers","suppliers","traders","employees","owners","warehouses","expenses","banks","reports","settings"] as View[]).find(permitted);if(first){cancelDocumentRead();setDoc(null);setView(first)}}
      setError("");
    } catch (e) {
      setError(e instanceof Error ? e.message : tr("تعذر تحميل البيانات"));
    } finally {
      if (blocking) setLoading(false);
    }
  }
  const refreshWorkersForNewDay=useEffectEvent(()=>reload({blocking:false}));
  useEffect(()=>{if(!data.employees?.length)return;let day=localBusinessDay();const refresh=()=>{const next=localBusinessDay();if(day!==next){day=next;void refreshWorkersForNewDay()}};const timer=window.setInterval(refresh,60000);window.addEventListener("focus",refresh);return()=>{window.clearInterval(timer);window.removeEventListener("focus",refresh)}},[data.employees?.length]);
  useEffect(() => {
    const timer = window.setTimeout(() => void reload({ blocking: true }), 0);
    return () => window.clearTimeout(timer);
    // Mount-only bootstrap: later refreshes use the explicit refresh/command paths.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);
  // Check the server revision first. A background refresh may not discard a cart or
  // silently accept a newer revision while the cashier is editing a saved invoice.
  const observeCloud=useEffectEvent(async(signal:AbortSignal)=>{
    if(!data.cloud||inFlightCommands.current.size)return;
    try{
      const response=await fetch("/api/cloud/changes",{signal,cache:"no-store",headers:cloudHeaders(data.cloud)});
      if(!response.ok){redirectExpiredSession(response);throw new Error()}
      const next=await response.json();
      if(signal.aborted||inFlightCommands.current.size)return;
      if(next.revision!==data.cloud.revision){
        const editor=activeEditorGuard.current;
        if(editor?.isEditing()||editor?.isDirty()){setConnection("stale");return}
        setConnection("stale");
        await reload({blocking:false});
      }else setConnection("connected");
    }catch{if(!signal.aborted)setConnection("offline")}
  });
  useEffect(()=>{
    if(!data.cloud)return;
    const controller=new AbortController();
    let pending=false;
    const check=()=>{if(pending||document.hidden)return;pending=true;void observeCloud(controller.signal).finally(()=>{pending=false})};
    const id=window.setInterval(check,3500);
    window.addEventListener("focus",check);
    return ()=>{controller.abort();window.clearInterval(id);window.removeEventListener("focus",check)};
  },[data.cloud]);
  const requestPageRefresh = async () => {
    if (!await prepareEditorReplacement()) return;
    cancelDocumentRead();
    void reload({blocking:true});
  };
  async function run(body: Record<string, unknown>, message: string, afterSuccess?: () => void, reviewDate?: ReviewInvoiceDay) {
    const fingerprint=JSON.stringify(body), existing=inFlightCommands.current.get(fingerprint);
    if(existing)return existing as ReturnType<RunCommand>;
    if(onlineShop&&(!data.cloud||connection!=="connected")){
      const message=locale==="ar"?"حدّث بيانات المتجر وتحقق من الاتصال قبل الحفظ.":"Actualisez le magasin et vérifiez votre connexion avant l’enregistrement.";
      setError(message);throw new Error(message);
    }
    const operation=(async()=>{setError("");const r=await sendAccountingCommand(fingerprint,reviewDate,data.cloud);if(!r)return "";const j=await r.json();if(!r.ok){redirectExpiredSession(r);const apiMessage=String(j.error??"تعذر تنفيذ العملية");if(j.code!=="OPENING_CORRECTION_BLOCKED"&&j.code!=="OPENING_STOCK_BLOCKED")setError(translateApiError(locale,apiMessage));throw Object.assign(new Error(apiMessage),{payload:j,status:r.status})}await finishSuccessfulCommand(afterSuccess,()=>reload({blocking:false}));setNotice(message);return j.disposition?j:j.id as string})();
    inFlightCommands.current.set(fingerprint,operation);
    setSavingCommands(inFlightCommands.current.size);
    try{return await operation as Awaited<ReturnType<RunCommand>>}finally{inFlightCommands.current.delete(fingerprint);setSavingCommands(inFlightCommands.current.size)}
  }
  const openDoc = async (id: string, onMissing?: () => void) => {
    cancelDocumentRead();
    const controller = new AbortController();
    documentRead.current = controller;
    const current = () => documentRead.current === controller && !controller.signal.aborted;
    dialogOpenerRef.current = document.activeElement as HTMLElement;
    // Do not leave an unrelated previously displayed invoice actionable while
    // a new selection is loading; a late response must never replace it.
    setDoc(null);
    try{
      const result=await readApiResponse(await fetch("/api/history?resource=documents&id="+encodeURIComponent(id)+"&pageSize=1",{cache:"no-store",signal:controller.signal})) as {rows:DocumentRecord[]};
      if (!current()) return;
      const found=result.rows.find(x=>x.id===id)??data.documents.find((x)=>x.id===id);
      if(found)setDoc(found);
      else onMissing?.();
    }catch(reason){
      if (!current()) return;
      const fallback=data.documents.find((x)=>x.id===id);
      if(fallback){setDoc(fallback);return}
      setError(translateApiError(locale,reason instanceof Error?reason.message:tr("تعذر تحميل السجلات")));
    } finally { if (documentRead.current === controller) documentRead.current = null; }
  };
  const closeDoc = () => { cancelDocumentRead(); setDoc(null); window.requestAnimationFrame(() => dialogOpenerRef.current?.focus()); };
  const legacyPartyDocumentDeleteCapability=(document:DocumentRecord)=>{
    const currentParty=document.partyId?data.parties.find(item=>item.id===document.partyId):null;
    if(currentParty)return partyCapabilities(resolvePartyType(currentParty), "cash-delete");
    const related=document.partyId?data.documents.find(item=>item.partyId===document.partyId&&(item.kind==="purchase"||item.kind==="sale")):null;
    return related?.kind === "purchase" ? partyCapabilities("supplier", "cash-delete")
      : related?.kind === "sale" ? partyCapabilities("customer", "cash-delete") : null;
  };
  const canVoidLegacyPartyDocument=(document:DocumentRecord)=>{
    if(!isNativeLegacyPartyDocument(document))return false;
    const capability=legacyPartyDocumentDeleteCapability(document);
    return capability ? capability.every(can) : can("customers.collect.delete") || can("suppliers.pay.delete");
  };
  const voidLegacyPartyDocument=async(document:DocumentRecord)=>{
    if(!canVoidLegacyPartyDocument(document))return;
    if(!await confirmAction({message:tr("legacyParty.voidConfirm",{number:displayDocumentNumber(document)}),confirmLabel:tr("حذف"),tone:"danger"}))return;
    await run({type:"legacy-party-document.void",documentId:document.id},tr("legacyParty.voidSuccess"),()=>{if(doc?.id===document.id)closeDoc()});
  };
  useEffect(() => { if (doc) window.requestAnimationFrame(() => dialogRef.current?.querySelector<HTMLElement>("button, input, select, textarea, [tabindex='0']")?.focus()); }, [doc]);
  const editInvoice = async (id: string) => {
    const document = data.documents.find(item => item.id === id);
    if (!document || document.status !== "posted" || document.legacyKey || !["sale", "purchase", "decant-sale", "decant-purchase"].includes(document.kind)) { await openDoc(id); return; }
    const target:View=document.kind==="sale"?"pos":document.kind==="purchase"?"purchases":"decantInvoices";
    if(!await navigate(target,{replaceEditor:true}))return;
    setPartyDetail(null);
    if (document.kind === "sale") setSaleEditRequest(id);
    else if (document.kind === "purchase") setPurchaseEditRequest(id);
    else setDecantEditRequest(id);
  };
  const voidDecantDocument = async (document: DocumentRecord) => {
    if (!can("perfume.divisions.manage") || document.status !== "posted" ||
      !["decant-sale", "decant-purchase"].includes(document.kind)) return;
    if (!await confirmAction({
      message: tr("إلغاء الفاتورة") + " " + displayDocumentNumber(document) + "؟",
      confirmLabel: tr("حذف الفاتورة"), tone: "danger",
    })) return;
    await run({
      type: document.kind === "decant-sale" ? "decant-sale.void" : "decant-purchase.void",
      documentId: document.id,
    }, document.kind === "decant-sale" ? tr("تم إلغاء فاتورة التقسيمات") : tr("تم إلغاء فاتورة شراء زجاج التقسيمات"), () => { if (doc?.id === document.id) closeDoc(); });
  };
  const openSummarySource = async (target: SummarySourceTarget) => {
    if (target.kind === "document") { await openDoc(target.documentId); return; }
    if (target.kind === "report") { if(!await navigate("reports"))return;setReportType(target.reportType);setReportSourceRequest({reportType:target.reportType,period:target.period});return; }
    if (target.kind === "employee") {
      if (can("employees.view") && await navigate("employees")) setEmployeeSourceId(target.employeeId);
      return;
    }
    if (target.kind === "party") {
      const party=data.parties.find(item=>item.id===target.partyId);
      if(!party)return;
      const targetView = partyView(party);
      if(await navigate(targetView))setPartyDetail(party);return;
    }
    if(target.bankTab&&!can(bankTabCapability[target.bankTab]))return;
    const replacingBankEditor=target.view==="banks"&&Boolean(target.bankTab)&&target.bankTab!==effectiveBankTab;
    if(!await navigate(target.view,{replaceEditor:replacingBankEditor}))return;
    if (target.bankTab) setBankTab(target.bankTab);
  };
  const openDocumentSource = async (document: DocumentRecord) => {
    if(document.status==="voided")return;
    if(document.kind==="sale"){const edit=can("pos.edit")&&document.status==="posted"&&!document.legacyKey;if(!await navigate("pos",{replaceEditor:edit}))return;if(edit)setSaleEditRequest(document.id);return}
    if(document.kind==="purchase"){const edit=can("purchases.edit")&&document.status==="posted"&&!document.legacyKey;if(!await navigate("purchases",{replaceEditor:edit}))return;if(edit)setPurchaseEditRequest(document.id);return}
    if(document.kind==="decant-sale"||document.kind==="decant-purchase"){const edit=can("perfume.divisions.manage")&&document.status==="posted";if(!await navigate("decantInvoices",{replaceEditor:edit}))return;if(edit)setDecantEditRequest(document.id);return}
    if(document.kind==="expense"&&document.ownerId){if(await navigate("owners",{replaceEditor:true}))setOwnerSource({ownerId:document.ownerId,month:(document.businessDate||document.occurredAt).slice(0,7)});return}
    if(document.kind==="expense"){const edit=can("expenses.edit")&&document.status==="posted"&&!document.legacyKey;if(!await navigate("expenses",{replaceEditor:edit}))return;if(edit)setExpenseEditRequest(document.id);return}
    if(document.employeeId){if(!data.employees?.some(employee=>employee.id===document.employeeId))return;if(await navigate("employees",{replaceEditor:true}))setEmployeeSourceId(document.id);return}
    if (document.kind === "payment" && document.partyId) {
      const party = data.parties.find(item => item.id === document.partyId);
      if (!party) return;
      const edit = document.status === "posted" && !party.isArchived &&
        partyCapabilities(resolvePartyType(party), "cash-edit").every(can);
      if (!await navigate(partyView(party), { replaceEditor: edit })) return;
      setPartyDetail(party);
      if (edit) setPartyPaymentEditRequest(document.id);
      return;
    }
    if(document.kind==="transfer"){const edit=can("warehouses.transfer.edit")&&document.status==="posted";if(!await navigate("transfers",{replaceEditor:edit}))return;if(edit)setTransferEditRequest(document.id);return}
    if(managementKind(document)){if(!await navigate("decantInvoices",{replaceEditor:true}))return;setDecantEditRequest(document.id);return}
    if(document.kind==="adjustment"){const edit=can("warehouses.adjust.edit")&&document.status==="posted"&&!isProductArchiveStockClearanceDocument(document);if(!await navigate("adjustments",{replaceEditor:edit}))return;if(edit)setAdjustmentEditRequest(document.id);return}
    if(document.kind==="account-transfer"){if(!can(bankTabCapability.transfers))return;const edit=can("banks.transfer.edit")&&document.status==="posted",replaceEditor=edit||effectiveBankTab!=="transfers";if(!await navigate("banks",{replaceEditor}))return;setBankTab("transfers");if(edit)setBankSourceRequest({kind:"transfer",documentId:document.id});return}
    if(document.kind==="account-adjustment"){if(!can(bankTabCapability.adjustment))return;const edit=can("banks.deposit_withdraw.edit")&&document.status==="posted",replaceEditor=edit||effectiveBankTab!=="adjustment";if(!await navigate("banks",{replaceEditor}))return;setBankTab("adjustment");if(edit)setBankSourceRequest({kind:"adjustment",documentId:document.id});return}
    if(document.partyId){const party=data.parties.find(item=>item.id===document.partyId);if(party){const target = partyView(party);if(await navigate(target))setPartyDetail(party);return}}
    await navigate("records");
  };
  const openDocumentSourceById = async (documentId: string) => {
    const document=data.documents.find(item=>item.id===documentId);
    if(document){await openDocumentSource(document);return}
    await openDoc(documentId);
  };
  const openOpeningStockSource = async (productId: string) => {
    if(!productId)return;
    if(await navigate("products"))setProductSourceRequest(productId);
  };
  const openProductMovementHistory = async (productId: string) => {
    if(!productId)return;
    if(await navigate("warehouses"))setInventoryProductSourceRequest(productId);
  };
  useEffect(() => {
    if (!autoPrintId || !data.documents.some(document => document.id === autoPrintId)) return;
    let cancelled=false;
    const timer=window.setTimeout(()=>{void (async()=>{
      try { await printPreparedDocument(await loadPrintSettings(), true); }
      catch { if(!cancelled)setNotice(locale==="ar"?"تم حفظ الفاتورة، لكن تعذرت طباعتها.":"La facture a été enregistrée, mais l’impression a échoué."); }
      finally { if(!cancelled)setAutoPrintId(null); }
    })()},80);
    return()=>{cancelled=true;window.clearTimeout(timer)};
  }, [autoPrintId, data.documents, locale]);
  const autoPrintDocument=autoPrintId?data.documents.find(document=>document.id===autoPrintId)??null:null;
  const listedPartyType = view === "customers" ? "customer" : view === "suppliers" ? "supplier" : view === "traders" ? "trader" : null;
  if(!loading&&licenseStatus&&!licenseStatus.valid)return <div className="unlicensed-shell" dir={dir}><div className="unlicensed-session"><button className="language-switch soft" type="button" onClick={()=>setLocale(locale==="ar"?"fr":"ar")}><Globe/>{locale==="ar"?"Français":"العربية"}</button><form action="/api/auth/logout" method="post"><button className="soft" type="submit"><LogOut/>  {tr("خروج")}</button></form></div><SupportLicensePage initialStatus={licenseStatus} onActivated={()=>reload({blocking:true})}/></div>;
  return (
    <ShopDayContext.Provider value={today}>
    <div className={`app-shell section-${view}`} dir={dir}>
      {lowStockWarning && <LowStockWarningDialog message={lowStockWarning} locale={locale} onClose={() => setLowStockWarning("")} />}
      <aside className={menu ? "sidebar open" : "sidebar"}>
        <div className="brand">
          <div className="brand-logo"><img src={APP_LOGO_PATH} alt={APP_LOGO_ALT}/></div>
          <div>
            <strong>{APP_NAME}</strong>
            <span title={data.cloud?.shopName}>{data.cloud?.shopName||tr(APP_TAGLINE)}</span>
          </div>
          <button className="icon mobile" onClick={() => setMenu(false)}>
            <X />
          </button>
        </div>
        <nav aria-label={tr("التنقل الرئيسي")} onKeyDown={navigationKeyDown}>
          {nav.slice(0,1).map(n=><PermissionNavItem key={n.id} allowed={can(viewCapability[n.id])} active={view===n.id} className={`nav ${topNavClass[n.id as "pos"]}`} onClick={()=>navigate(n.id)}><n.icon/><span>{tr(n.label)}</span></PermissionNavItem>)}
          <div className="nav-menu nav-invoices" ref={invoiceMenuRef}><button className={invoiceNav.some(n=>n.id===view)?"nav active":"nav"} aria-expanded={invoiceMenu} onClick={()=>setInvoiceMenu(x=>!x)}><ReceiptText/><span>{tr("الفواتير")}</span><ChevronDown className="chevron"/></button>{invoiceMenu&&<div className="nav-popover">{invoiceNav.map(n=><PermissionNavItem key={n.id} allowed={can(viewCapability[n.id])} active={view===n.id} onClick={()=>navigate(n.id)}><span>{tr(n.label)}</span></PermissionNavItem>)}</div>}</div>
          <div className="nav-menu nav-warehouses" ref={warehouseMenuRef}><button className={warehouseNav.some(n=>n.id===view)?"nav active":"nav"} aria-expanded={warehouseMenu} onClick={()=>setWarehouseMenu(x=>!x)}><Boxes/><span>{tr("المخازن")}</span><ChevronDown className="chevron"/></button>{warehouseMenu&&<div className="nav-popover">{warehouseNav.map(n=><PermissionNavItem key={n.id} allowed={can(viewCapability[n.id])} active={view===n.id} onClick={()=>navigate(n.id)}><span>{tr(n.label)}</span></PermissionNavItem>)}</div>}</div>
          <div className="nav-menu nav-parties party-nav-menu" ref={partyMenuRef}><button className={partyNav.some(item=>item.id===view)?"nav active":"nav"} aria-expanded={partyMenu} onClick={()=>setPartyMenu(value=>!value)}><Users/><span>{tr("العملاء والموردون")}</span><ChevronDown className="chevron"/></button>{partyMenu&&<div className="nav-popover party-nav-popover">{partyNav.map(item=><PermissionNavItem key={item.id} allowed={canView(item.id)} active={view===item.id} onClick={()=>navigate(item.id)}><span>{tr(item.label)}</span></PermissionNavItem>)}</div>}</div>
          {nav.slice(1).filter(n=>n.id!=="reports"&&n.id!=="settings"&&n.id!=="banks").map(n=><PermissionNavItem key={n.id} allowed={can(viewCapability[n.id])} active={view===n.id} className={`nav ${topNavClass[n.id as "products"]}`} onClick={()=>navigate(n.id)}><n.icon/><span>{tr(n.label)}</span></PermissionNavItem>)}
          <div className="nav-menu nav-accounts bank-nav-menu" ref={bankMenuRef}><button className={view==="banks"?"nav active":"nav"} aria-expanded={bankMenu} onClick={()=>setBankMenu(open=>!open)}><Landmark/><span>{tr("البنوك")}</span><ChevronDown className="chevron"/></button>{bankMenu&&<div className="nav-popover bank-nav-popover">{bankNav.map(item=><PermissionNavItem key={item.id} allowed={can(bankTabCapability[item.id])} active={view==="banks"&&effectiveBankTab===item.id} onClick={()=>void (async()=>{if((view==="banks"&&item.id===effectiveBankTab)||await navigate("banks",{replaceEditor:true}))setBankTab(item.id)})()}><span>{tr(item.label)}</span></PermissionNavItem>)}</div>}</div>
          <div className="nav-menu nav-reports report-nav-menu" ref={reportMenuRef}><button className={view==="reports"?"nav active":"nav"} aria-expanded={reportMenu} onClick={()=>setReportMenu(value=>!value)}><Receipt/><span>{tr("التقارير")}</span><ChevronDown className="chevron"/></button>{reportMenu&&<div className="nav-popover report-nav-popover">
            {reportOrder.map(id=>{
              if(id==="activity")return <PermissionNavItem key={id} allowed={can("reports.view")&&can("activity.view")} active={view==="reports"&&reportType==="activity"} onClick={()=>void (async()=>{if(await navigate("reports")){setReportSourceRequest(null);setReportType("activity");}})()}><span>{tr("activity.title")}</span></PermissionNavItem>;
              if(id==="performance")return <PermissionNavItem key={id} allowed={can("reports.view")} active={view==="reports"&&reportType==="performance"} onClick={()=>void (async()=>{if(await navigate("reports")){setReportSourceRequest(null);setReportType("performance");}})()}><span>{locale==="ar"?"ملخّص الأداء":"Bilan des ventes"}</span></PermissionNavItem>;
              return <PermissionNavItem key={id} allowed={can("reports.view")} active={view==="reports"&&reportType===id} onClick={()=>void (async()=>{if(await navigate("reports"))setReportType(id)})()}><span>{tr(reportNames[id])}</span></PermissionNavItem>;
            })}
          </div>}</div>
          <div className="nav-menu settings-nav-menu" ref={settingsMenuRef}><button className={view==="settings"?"nav nav-settings active":"nav nav-settings"} aria-expanded={settingsMenu} onClick={()=>setSettingsMenu(value=>!value)}><SettingsIcon/><span>{tr("الإعدادات")}</span><ChevronDown className="chevron"/></button>{settingsMenu&&<div className="nav-popover">{([{id:"general",label:"إعدادات عامة"},{id:"users",label:"المستخدمون والصلاحيات"},{id:"data",label:"البيانات والنسخ الاحتياطي"},{id:"license",label:"رخصة التفعيل"},{id:"contact",label:"تواصل مع الدعم"}] as Array<{id:SettingsTab;label:MessageKey}>).map(item=><PermissionNavItem key={item.id} allowed={settingsAllowed(item.id)} active={view==="settings"&&settingsTab===item.id} onClick={()=>void (async()=>{if(item.id==="license"||item.id==="contact"){if(!await prepareEditorReplacement())return;setSettingsTab(item.id);cancelDocumentRead();setView("settings");setSettingsMenu(false);setDoc(null);setPartyDetail(null);return}if(await navigate("settings"))setSettingsTab(item.id)})()}><span>{tr(item.label)}</span></PermissionNavItem>)}</div>}</div>
        </nav>
        <div className="account-session">
          {onlineShop&&<strong role="status" className={"shop-connection "+connection}>
            {locale==="ar"?({connected:"متصل بالمتجر",stale:"تغيّرت البيانات · حدّث",offline:"الاتصال منقطع",pending:"جارٍ الاتصال"})[connection]:
              ({connected:"En ligne",stale:"Actualiser",offline:"Hors connexion",pending:"Connexion…"})[connection]}
          </strong>}
          {data.principal.principalType==="local"&&<strong>{tr("دخول مباشر")}</strong>}
          <form action="/api/auth/logout" method="post"><button className="logout-button" type="submit" aria-label={tr("تسجيل الخروج")} title={tr("تسجيل الخروج")}><LogOut aria-hidden="true"/><span>{tr("خروج")}</span></button></form>
        </div>
      </aside>
      <main>
        {autoPrintDocument && <PrintableDocument document={autoPrintDocument} data={data} />}
        <header className="page-bar">
          <button className="icon mobile" onClick={() => setMenu(true)}>
            <Menu />
          </button>
          {partyDetail?<button className="page-title-back" onClick={()=>setPartyDetail(null)}><h1>{tr(partyPresentation[resolvePartyType(partyDetail)].plural)}</h1></button>:<h1>{tr([...nav, ...invoiceNav, ...warehouseNav, ...partyNav].find((n) => n.id === view)?.label ?? "")}</h1>}
          <button className="icon refresh" title={tr("تحديث البيانات")} aria-label={tr("تحديث البيانات")} onClick={requestPageRefresh}><RefreshCw /></button><div className="page-utilities">{(data.cloud?.full||data.principal.principalType==="owner" || (data.principal.principalType==="user" && can("settings.users.manage") && can("activity.view"))) && <InvoiceDateAlerts cloud={data.cloud}/>}<time dateTime={today} title={tr("invoice.accountingDate")+" · "+tr("settings.dayCutoff")+" "+(data.dayCutoff??"00:00")} suppressHydrationWarning><span className="today-long">{localizedDate(today,{weekday:"long",day:"numeric",month:"long",year:"numeric",timeZone:"UTC"})}</span><span className="today-short">{localizedDate(today,{weekday:"short",day:"numeric",month:"short",timeZone:"UTC"})}</span></time></div>
        </header>
        <div className="content">
          {savingCommands>0?<div className="toast command-saving" role="status" aria-live="polite" data-command-pending={savingCommands}>{tr("command.saving")}</div>:notice&&<div className="toast">{notice}</div>}
          {error && <div className="error">{error}</div>}
          {loading ? (
            <div className="loading">{tr("جاري تحميل السجلات…")}</div>
          ) : partyDetail ? (
            <PartyPage
              party={
                data.parties.find((p) => p.id === partyDetail.id) ?? partyDetail
              }
              data={data}
              openDoc={openDoc}
              run={run}
              editRequest={partyPaymentEditRequest}
              clearEditRequest={() => setPartyPaymentEditRequest(null)}
              registerEditorGuard={registerEditorGuard}
              prepareEditorReplacement={prepareEditorReplacement}
            />
          ) : (
            <>
              {view === "pos" && (
                <Pos data={data} run={run} openDoc={openDoc} editRequest={saleEditRequest} clearEditRequest={() => setSaleEditRequest(null)} requestPrint={setAutoPrintId} openStockAdjustment={openStockAdjustment} registerEditorGuard={registerEditorGuard} prepareEditorReplacement={prepareEditorReplacement} />
              )}{" "}
              {view === "decantInvoices" && <DecantInvoicesPage data={data} run={run} openDoc={openDoc} requestPrint={setAutoPrintId} onSource={d=>void openDocumentSource(d)} editRequest={decantEditRequest} clearEditRequest={() => setDecantEditRequest(null)} registerEditorGuard={registerEditorGuard} prepareEditorReplacement={prepareEditorReplacement} />}{" "}
              {view === "purchases" && (
                <Purchases data={data} run={run} openDoc={openDoc} editRequest={purchaseEditRequest} clearEditRequest={() => setPurchaseEditRequest(null)} requestPrint={setAutoPrintId} registerEditorGuard={registerEditorGuard} prepareEditorReplacement={prepareEditorReplacement} />
              )}{" "}
              {view === "expenses" && (
                <Expenses data={data} run={run} openDoc={openDoc} editRequest={expenseEditRequest} clearEditRequest={() => setExpenseEditRequest(null)} registerEditorGuard={registerEditorGuard} canEdit={can("expenses.edit")} canDelete={can("expenses.delete")} />
              )}{" "}
              {listedPartyType && (
                <Parties key={view} partyType={listedPartyType} data={data} run={run} openParty={setPartyDetail}
                  canEdit={partyCapabilities(listedPartyType, "edit").every(can)} canDelete={partyCapabilities(listedPartyType, "delete").every(can)}
                  registerEditorGuard={registerEditorGuard} prepareEditorReplacement={prepareEditorReplacement} />
              )}{" "}
              {view === "employees" && <EmployeesPage data={data} run={run} openDoc={openDoc} sourceId={employeeSourceId} clearSource={()=>setEmployeeSourceId(null)} registerEditorGuard={registerEditorGuard}/>}
              {view === "owners" && <OwnersPage data={data} run={run} openDoc={openDoc} source={ownerSource} clearSource={()=>setOwnerSource(null)} registerEditorGuard={registerEditorGuard}/>}
              {view === "products" && <Products data={data} run={run} sourceRequest={productSourceRequest} clearSourceRequest={()=>setProductSourceRequest(null)} openProductMovements={id=>void openProductMovementHistory(id)} />}{" "}
              {view === "warehouseAdmin" && <WarehouseAdmin data={data} run={run} canDelete={can("warehouses.delete")} />} {view === "warehouses" && (
                <Warehouses data={data} run={run} openDoc={openDoc} sourceRequest={inventoryProductSourceRequest} clearSourceRequest={()=>setInventoryProductSourceRequest(null)} />
              )}{" "}
              {view === "transfers" && (
                <Transfer data={data} run={run} openDoc={openDoc} editRequest={transferEditRequest} clearEditRequest={() => setTransferEditRequest(null)} registerEditorGuard={registerEditorGuard} prepareEditorReplacement={prepareEditorReplacement} />
              )}{" "}
              {view === "adjustments" && (
                <Adjustment data={data} run={run} openDoc={openDoc} openSource={id=>void openDocumentSourceById(id)} openOpeningSource={id=>void openOpeningStockSource(id)} openProductMovements={id=>void openProductMovementHistory(id)} prefill={adjustmentPrefill} clearPrefill={() => setAdjustmentPrefill(null)} editRequest={adjustmentEditRequest} clearEditRequest={() => setAdjustmentEditRequest(null)} registerEditorGuard={registerEditorGuard} prepareEditorReplacement={prepareEditorReplacement} />
              )}{" "}
              {view === "records" && <Records data={data} openDoc={openDoc} />}{" "}
              {view === "reports" && (reportType === "performance" ? (can("reports.view") && <PerformanceReport data={data} />) : reportType === "activity" && can("activity.view") ? (
                <ActivityReport canExport={can("activity.export")} openDocument={openDoc} outputDialog={props => <OutputChoiceDialog {...props} />} />
              ) : (
                <Reports key={reportType} data={data} openDoc={openDoc} openSource={openSummarySource} type={reportType === "activity" ? "sales" : reportType} sourceRequest={reportSourceRequest} clearSourceRequest={()=>setReportSourceRequest(null)} />
              ))}{" "}
              {view === "banks" && <Banks data={data} run={run} openDoc={openDoc} openSource={openSummarySource} tab={effectiveBankTab} sourceRequest={bankSourceRequest} clearSourceRequest={() => setBankSourceRequest(null)} registerEditorGuard={registerEditorGuard} prepareEditorReplacement={prepareEditorReplacement} />}{" "}
              {view === "settings" && <SettingsPage data={data} reload={reload} tab={settingsTab} />}{" "}
            </>
          )}
          {doc && createPortal(<div className="modal-overlay document-modal-overlay" ref={dialogRef} role="dialog" aria-modal="true" aria-label={tr("ui.transactionRecord",{number:doc.number})} onKeyDown={event => { if (event.key === "Escape") { event.preventDefault(); closeDoc(); } else if (event.key === "Tab") { const controls = [...event.currentTarget.querySelectorAll<HTMLElement>('button:not(:disabled), input:not(:disabled), select:not(:disabled), textarea:not(:disabled), summary, [tabindex="0"]')]; if (controls.length && ((event.shiftKey && document.activeElement === controls[0]) || (!event.shiftKey && document.activeElement === controls.at(-1)))) { event.preventDefault(); (event.shiftKey ? controls.at(-1) : controls[0])?.focus(); } } }}><div className="official-document-viewer"><DocumentDetail document={doc} data={data} close={closeDoc} onEdit={doc.status === "posted" && !doc.legacyKey && (doc.kind === "sale" ? can("pos.edit") : doc.kind === "purchase" ? can("purchases.edit") : ["decant-sale", "decant-purchase"].includes(doc.kind) ? can("perfume.divisions.manage") : false) ? () => void editInvoice(doc.id) : undefined} onVoid={canVoidLegacyPartyDocument(doc)?()=>void voidLegacyPartyDocument(doc):["decant-sale", "decant-purchase"].includes(doc.kind)&&doc.status==="posted"&&can("perfume.divisions.manage")?()=>void voidDecantDocument(doc):undefined} onSource={() => void openDocumentSource(doc)} openLinked={openDoc} /></div></div>,document.body)}
        </div>
      </main>
    </div>
    </ShopDayContext.Provider>
  );
}

type PreviewGroup = {key:string;label:string;count:number;created:number;matched:number;review:number;skipped:number;unsupported:number};
type FilePreview = { format:string;uploadId?:string;source?:{filename?:string;fingerprint?:string};schemaVersion?:number;createdAt?:string;counts?:Record<string,number>;groups?:PreviewGroup[];unknownGroups?:Array<{key:string;label:string;count:number;reason:string;manualMappingSupported:boolean}>;warnings?:string[];criticalConflicts?:number };
type ImportRun = {importRunId:string;sourceType?:string;filename?:string;state:string;phase:string;progress?:{processed:number;total:number;label:string};counts?:Record<string,{processed:number;created:number;existing:number;skipped:number}>;reviewCount?:number;backupIdBeforeImport?:string;startedAt?:string;completedAt?:string;publicError?:string};
const importGroupLabels:Record<string,MessageKey>={products:"المنتجات",warehouses:"المخازن",stockBalances:"أرصدة المخزون",parties:"العملاء والموردون",paymentAccounts:"الحسابات والبنوك",financialMovements:"الحركات المالية",sales:"فواتير البيع",purchases:"فواتير الشراء",expenses:"المصاريف"};
const importPhaseLabels:Record<string,MessageKey>={created:"فحص الملف",parse:"فحص الملف",warehouses:"المخازن",parties:"العملاء والموردون",accounts:"الحسابات",products:"المنتجات",stocks:"أرصدة المخزون",sales:"فواتير البيع",purchases:"فواتير الشراء",expenses:"المصاريف",finalize:"إنهاء الاستيراد"};
type ManagedUser={id:string;name:string;username:string;isActive:boolean;permissions:string[];owner?:boolean};
function UsersPermissions() {
  const {locale}=useI18n();
  const confirmAction=useAppConfirm();
  const [users,setUsers]=useState<ManagedUser[]>([]),[editing,setEditing]=useState<ManagedUser|null>(null);
  const [username,setUsername]=useState(""),[password,setPassword]=useState(""),[active,setActive]=useState(true),[permissions,setPermissions]=useState<string[]>([]);
  const [loading,setLoading]=useState(true),[saving,setSaving]=useState(false),[loadError,setLoadError]=useState(""),[error,setError]=useState(""),[success,setSuccess]=useState("");
  const select=useCallback((user:ManagedUser|null)=>{setEditing(user);setUsername(user?.username??"");setPassword("");setActive(user?.isActive??true);setPermissions(user?.permissions??[]);setError("");setSuccess("")},[]);
  const load=useCallback(async(selectedId?:string)=>{setLoading(true);setLoadError("");try{const value=await readApiResponse(await fetch("/api/settings/users")) as {users:ManagedUser[]};setUsers(value.users);if(selectedId){const selected=value.users.find(user=>user.id===selectedId);if(selected)select(selected)}return value.users}catch(reason){setLoadError(reason instanceof Error?translateApiError(locale,reason.message):tr("تعذر تحميل المستخدمين"));return null}finally{setLoading(false)}},[select,locale]);
  useEffect(()=>{const timeout=window.setTimeout(()=>void load(),0);return()=>window.clearTimeout(timeout)},[load]);
  const save=async()=>{if(!editing?.owner&&permissions.length===0){setError(tr("يجب اختيار صلاحية واحدة على الأقل"));return}setSaving(true);setError("");setSuccess("");try{const isEditing=!!editing;const response=await fetch(isEditing?`/api/settings/users/${editing.id}`:"/api/settings/users",{method:isEditing?"PUT":"POST",credentials:"same-origin",headers:{"content-type":"application/json"},body:JSON.stringify({username,password,...(isEditing?{isActive:active}:{}),permissions})});const result=await readApiResponse(response) as {logoutRequired?:boolean;sessionStarted?:boolean};if(result.sessionStarted){window.location.assign("/");return}if(result.logoutRequired){for(const key of Object.keys(sessionStorage))if(key.startsWith("conta:"))sessionStorage.removeItem(key);await fetch("/api/auth/logout",{method:"POST"});window.location.assign("/");return}const refreshed=await load();if(!refreshed)throw new Error(tr("تم الحفظ، لكن تعذر تحديث قائمة المستخدمين"));const savedMessage=isEditing?tr("تم حفظ تعديلات المستخدم"):tr("تم إنشاء المستخدم بنجاح");select(null);setSuccess(savedMessage)}catch(reason){setError(reason instanceof Error?translateApiError(locale,reason.message):tr("تعذر الحفظ"))}finally{setSaving(false)}};
  const remove=async(user:ManagedUser)=>{if(!await confirmAction({message:tr("هل تريد حذف هذا المستخدم؟"),confirmLabel:tr("حذف المستخدم"),tone:"danger"}))return;setError("");try{const result=await readApiResponse(await fetch(`/api/settings/users/${user.id}`,{method:"DELETE"})) as {logoutRequired?:boolean};if(result.logoutRequired){for(const key of Object.keys(sessionStorage))if(key.startsWith("conta:"))sessionStorage.removeItem(key);await fetch("/api/auth/logout",{method:"POST"});window.location.assign("/");return}if(editing?.id===user.id)select(null);await load();setSuccess(tr("تم حذف المستخدم"))}catch(reason){setError(reason instanceof Error?translateApiError(locale,reason.message):tr("تعذر حذف المستخدم"))}};
  const actionLabels:Record<PermissionAction,string>={view:tr("عرض"),create:tr("إضافة"),edit:tr("تعديل"),delete:tr("حذف")};
  const everythingSelected=allPermissions.every(permission=>permissions.includes(permission));
  return <FramedSection title={tr("المستخدمون والصلاحيات")} className="users-permissions">
    <div className="users-permissions-layout">
      <fieldset className="permissions-pane"><legend>{tr("صلاحيات المستخدم")}</legend><div className="permission-toolbar"><span>{tr("اختر الصلاحيات الفعلية المطلوبة")}</span><button className="soft" type="button" disabled={editing?.owner===true} onClick={()=>setPermissions(everythingSelected?[]:[...allPermissions])}>{everythingSelected?tr("إلغاء الكل"):tr("تحديد الكل")}</button></div><div className="permissions-grid"><table className="erp-table"><thead><tr><th>{tr("رقم")}</th><th>{tr("اسم الشاشة")}</th>{(["view","create","edit","delete"] as PermissionAction[]).map(action=><th key={action}>{actionLabels[action]}</th>)}<th>{tr("تحكم كامل")}</th></tr></thead><tbody>{permissionRows.map((row,i)=>{const keys=Object.values(row.actions),full=keys.every(key=>permissions.includes(key));return <tr key={tr(row.name)}><td>{number(i+1)}</td><td>{tr(row.name)}</td>{(["view","create","edit","delete"] as PermissionAction[]).map(action=>{const key=row.actions[action];return <td key={action}>{key&&<input aria-label={`${tr(row.name)} ${actionLabels[action]}`} type="checkbox" disabled={editing?.owner===true} checked={permissions.includes(key)} onChange={event=>setPermissions(setPermission(permissions,key,event.target.checked))}/>}</td>})}<td><input aria-label={`${tr(row.name)} تحكم كامل`} type="checkbox" disabled={editing?.owner===true} checked={full} onChange={event=>setPermissions(setRowFullControl(permissions,keys,event.target.checked))}/></td></tr>})}</tbody></table></div></fieldset>
      <aside className="user-admin-pane">
        <fieldset className="user-details-form"><legend>{tr("بيانات المستخدم")}</legend><div className="user-mode"><strong>{editing?tr("تعديل المستخدم"):tr("مستخدم جديد")}</strong>{editing&&<span>{editing.username}</span>}</div><div className="user-fields"><label>{tr("اسم المستخدم")}<input dir="ltr" value={username} required disabled={editing?.owner===true} autoComplete="off" onChange={event=>setUsername(event.target.value)}/></label><label>{editing?tr("كلمة المرور الجديدة (اختياري)"):tr("كلمة المرور")}<input type="password" value={password} minLength={4} autoComplete="new-password" placeholder={editing?tr("اتركها فارغة للاحتفاظ بكلمة المرور الحالية"):tr("4 أحرف على الأقل")} onChange={event=>setPassword(event.target.value)}/></label></div><div className="user-actions"><button className="soft" type="button" onClick={()=>select(null)}>{tr("مستخدم جديد")}</button><button className="primary" type="button" disabled={saving||!username.trim()||(!editing&&password.length<4)||(!!password&&password.length<4)||(!editing?.owner&&permissions.length===0)} onClick={()=>void save()}>{saving?tr("جاري الحفظ…"):tr("حفظ المستخدم")}</button>{editing&&<button className={active?"status-disable":"soft"} type="button" onClick={()=>setActive(value=>!value)}>{active?tr("تعطيل المستخدم"):tr("تفعيل المستخدم")}</button>}</div>{error&&<div className="error" role="alert">{error}</div>}{success&&<div className="success" role="status">{success}</div>}</fieldset>
        <fieldset className="users-list"><legend>{tr("قائمة المستخدمين")}</legend><div className="users-list-scroll"><table className="erp-table"><thead><tr><th>{tr("رقم")}</th><th>{tr("اسم المستخدم")}</th><th>{tr("الحالة")}</th><th>{tr("إجراءات")}</th></tr></thead><tbody>{loading?<tr><td colSpan={4}>{tr("جاري تحميل المستخدمين…")}</td></tr>:loadError?<tr className="users-load-error"><td colSpan={4}>{tr("تعذر تحميل المستخدمين:")} {loadError} <button className="soft" onClick={()=>void load()}>{tr("إعادة المحاولة")}</button></td></tr>:users.length===0?<tr><td colSpan={4}>{tr("لا يوجد مستخدمون بعد")}</td></tr>:users.map((user,i)=><tr className={editing?.id===user.id?"selected":""} key={user.id}><td>{number(i+1)}</td><td dir="ltr">{user.username}</td><td><span className={user.isActive?"user-status active":"user-status"}>{user.isActive?tr("مفعل"):tr("معطل")}</span></td><td><button className="soft" onClick={()=>select(user)}>{tr("تعديل")}</button> <button className="danger" onClick={()=>void remove(user)}>{tr("حذف")}</button></td></tr>)}</tbody></table></div></fieldset>
      </aside>
    </div>
  </FramedSection>
}
async function prepareInvoiceLogo(file:File){
  if(!["image/png","image/jpeg","image/webp"].includes(file.type))throw new Error("logo-format");
  if(file.size>5*1024*1024)throw new Error("logo-size");
  const bitmap=await createImageBitmap(file);
  try{
    if(!bitmap.width||!bitmap.height)throw new Error("logo-format");
    const maxSide=256,scale=Math.min(1,maxSide/bitmap.width,maxSide/bitmap.height),canvas=document.createElement("canvas");
    canvas.width=Math.max(1,Math.round(bitmap.width*scale));canvas.height=Math.max(1,Math.round(bitmap.height*scale));
    const context=canvas.getContext("2d");if(!context)throw new Error("logo-format");
    context.drawImage(bitmap,0,0,canvas.width,canvas.height);
    const dataUrl=canvas.toDataURL("image/webp",.9);if(dataUrl.length>500000)throw new Error("logo-size");
    return dataUrl;
  }finally{bitmap.close()}
}
function GeneralSettings({data,reload}:{data:BootstrapData;reload:(options?:{blocking?:boolean})=>Promise<void>}) {
  const {locale,t}=useI18n();
  const [branding,setBranding]=useState(data.branding),[currency,setCurrency]=useState(data.currency),[newCurrencyCode,setNewCurrencyCode]=useState(""),[currencySaving,setCurrencySaving]=useState(false),[saving,setSaving]=useState(false),[notice,setNotice]=useState("");
  const canBrand=data.principal.principalType==="owner"||data.principal.permissions.includes("settings.branding.manage");
  const canSetCutoff=!!data.cloud||data.principal.principalType==="owner"||data.principal.principalType==="local";
  const [cutoffDraft,setCutoffDraft]=useState<string|null>(null);
  const savedCutoff=data.dayCutoff??"00:00",dayCutoff=cutoffDraft??savedCutoff;
  const cutoffDirty=canSetCutoff&&dayCutoff!==savedCutoff;
  const brandingDirty=JSON.stringify(branding)!==JSON.stringify(data.branding),dirty=brandingDirty||cutoffDirty;
  const persistCurrency=async(next:BootstrapData["currency"])=>{setCurrency(next);setDisplayCurrencyCode(next.code);setCurrencySaving(true);setNotice("");try{const response=await readApiResponse(await fetch("/api/settings/currency",{method:"PUT",headers:{"content-type":"application/json",...cloudHeaders(data.cloud)},body:JSON.stringify(next)})) as {currency:BootstrapData["currency"]};setCurrency(response.currency);setDisplayCurrencyCode(response.currency.code);setNotice(t("تم حفظ العملة"));await reload({blocking:false});return true}catch(error){setCurrency(data.currency);setDisplayCurrencyCode(data.currency.code);setNotice(error instanceof Error?translateApiError(locale,error.message):t("تعذر حفظ العملة"));return false}finally{setCurrencySaving(false)}};
  const addCurrency=async()=>{const code=normalizeCurrencyCode(newCurrencyCode);if(!code){setNotice(t("رمز العملة يجب أن يتكون من 3 أحرف إنجليزية"));return}const next={code,availableCodes:currency.availableCodes.includes(code)?currency.availableCodes:[...currency.availableCodes,code]};if(await persistCurrency(next))setNewCurrencyCode("")};
  const chooseLogo=async(file:File|null)=>{if(!file)return;setNotice("");try{const storeLogoDataUrl=await prepareInvoiceLogo(file);setBranding(current=>({...current,storeLogoDataUrl}))}catch(error){const code=error instanceof Error?error.message:"logo-format";setNotice(locale==="ar"?(code==="logo-size"?"صورة الشعار كبيرة جدًا. اختر صورة أصغر.":"صيغة الشعار غير مدعومة. استخدم PNG أو JPG أو WebP."):(code==="logo-size"?"Le logo est trop volumineux. Choisissez une image plus petite.":"Format de logo non pris en charge. Utilisez PNG, JPG ou WebP."))}};
  const save=async()=>{
    setSaving(true);setNotice("");
    try{
      if(canBrand&&brandingDirty)await readApiResponse(await fetch("/api/settings/branding",{method:"PUT",headers:{"content-type":"application/json",...cloudHeaders(data.cloud)},body:JSON.stringify(branding)}));
      if(cutoffDirty){
        const response=await sendAccountingCommand(JSON.stringify({type:"day-cutoff.update",dayCutoff}),undefined,data.cloud);
        if(!response)throw new Error(t("تعذر الحفظ"));
        await readApiResponse(response);
      }
      await reload({blocking:false});
      setCutoffDraft(null);
      setNotice(t("تم حفظ الإعدادات"));
    }catch(error){setNotice(error instanceof Error?translateApiError(locale,error.message):t("تعذر الحفظ"))}
    finally{setSaving(false)}
  };
  return <div className="general-settings">
    <FramedSection title={t("بيانات النشاط")}><div className="business-settings-fields"><label>{t("اسم المحل")}<input required maxLength={80} disabled={!canBrand} value={branding.storeName} onChange={e=>setBranding({...branding,storeName:e.target.value})}/></label><label>{locale==="ar"?"أرقام الهواتف":"Numéros de téléphone"}<input maxLength={80} disabled={!canBrand} value={branding.storePhone} placeholder={locale==="ar"?"مثال: 49823328 / 46991122":"Ex. : 49823328 / 46991122"} onChange={e=>setBranding({...branding,storePhone:e.target.value})}/><small className="business-field-hint">{locale==="ar"?"تظهر بجانب اسم المحل على الفاتورة":"Ils apparaissent à côté du nom du magasin sur la facture"}</small></label><label className="business-address">{t("العنوان")}<input maxLength={160} disabled={!canBrand} value={branding.storeAddress} onChange={e=>setBranding({...branding,storeAddress:e.target.value})}/></label><label>{t("رقم السجل التجاري")}<input maxLength={60} disabled={!canBrand} value={branding.registrationNumber} onChange={e=>setBranding({...branding,registrationNumber:e.target.value})}/></label><label>{t("الرقم الضريبي")}<input maxLength={60} disabled={!canBrand} value={branding.taxNumber} onChange={e=>setBranding({...branding,taxNumber:e.target.value})}/></label></div></FramedSection>
    {canSetCutoff&&<FramedSection title={t("settings.dayCutoff")} className="day-cutoff-settings">
      <div className="day-cutoff-row">
        <input type="time" dir="ltr" step={60} required value={dayCutoff} disabled={saving}
          aria-label={t("settings.dayCutoff")} aria-describedby="day-cutoff-help"
          onChange={event=>{const value=event.currentTarget.value;setCutoffDraft(value===savedCutoff?null:value);setNotice("")}}/>
        <small id="day-cutoff-help" className="business-field-hint">{t(dayCutoff==="00:00"?"settings.dayCutoffDefault":"settings.dayCutoffHint")}</small>
      </div>
    </FramedSection>}
    <FramedSection title={t("العملة")} className="currency-settings"><div className="branding-fields"><label>{t("العملة الافتراضية")}<select disabled={!canBrand||currencySaving} value={currency.code} onChange={event=>void persistCurrency({...currency,code:event.target.value})}>{currency.availableCodes.map(code=><option key={code} value={code}>{code}</option>)}</select></label><div><label htmlFor="new-currency-code">{t("إضافة عملة جديدة")}</label><div className="admin-actions"><input id="new-currency-code" inputMode="text" autoCapitalize="characters" maxLength={3} disabled={!canBrand||currencySaving} value={newCurrencyCode} placeholder="USD" aria-label={t("رمز العملة")} onChange={event=>setNewCurrencyCode(event.target.value.toUpperCase().replace(/[^A-Z]/g,"").slice(0,3))} onKeyDown={event=>{if(event.key==="Enter"&&newCurrencyCode.length===3){event.preventDefault();void addCurrency()}}}/><button type="button" className="soft" disabled={!canBrand||currencySaving||newCurrencyCode.length!==3} onClick={()=>void addCurrency()}>{t("إضافة واختيار")}</button></div></div></div><small className="business-field-hint">{t("currency.displayOnlyHint")}</small></FramedSection>
    <FramedSection title={t("هوية المستندات")} className="branding-settings"><div className="branding-logo-setting"><div className="branding-logo-swatch">{branding.storeLogoDataUrl?<img src={branding.storeLogoDataUrl} alt=""/>:<span>{locale==="ar"?"لا يوجد شعار":"Aucun logo"}</span>}</div><div className="branding-logo-actions"><strong>{locale==="ar"?"شعار الفاتورة":"Logo de la facture"}</strong><small>{locale==="ar"?"يظهر داخل مربع صغير بجانب اسم المحل":"Affiché dans un petit carré à côté du nom du magasin"}</small><div><label className="file-button branding-logo-upload">{locale==="ar"?"رفع صورة":"Choisir une image"}<input type="file" accept="image/png,image/jpeg,image/webp" disabled={!canBrand} onChange={event=>{const file=event.currentTarget.files?.[0]??null;event.currentTarget.value="";void chooseLogo(file)}}/></label>{branding.storeLogoDataUrl&&<button className="soft" type="button" disabled={!canBrand} onClick={()=>setBranding(current=>({...current,storeLogoDataUrl:""}))}>{locale==="ar"?"إزالة الصورة":"Supprimer l’image"}</button>}</div></div></div><div className="branding-fields"><label>{t("نوع الخط")}<select value={branding.nameFont} disabled={!canBrand} onChange={e=>setBranding({...branding,nameFont:e.target.value as typeof branding.nameFont})}><option value="tahoma">{t("Tahoma — تاهوما")}</option><option value="arial">{t("Arial — أريال")}</option><option value="segoe-ui">Segoe UI</option><option value="times-new-roman">Times New Roman</option></select></label><label>{t("حجم اسم المحل")}<input type="number" min="16" max="32" value={branding.nameFontSize} disabled={!canBrand} onChange={e=>setBranding({...branding,nameFontSize:Number(e.target.value)})}/></label><label>{t("سماكة الخط")}<select value={branding.nameFontWeight} disabled={!canBrand} onChange={e=>setBranding({...branding,nameFontWeight:Number(e.target.value) as 400|600|800})}><option value="400">{t("عادي")}</option><option value="600">{t("متوسط")}</option><option value="800">{t("عريض")}</option></select></label></div><div className="branding-preview"><strong style={{fontFamily:invoiceFontFamilies[branding.nameFont],fontSize:`${branding.nameFontSize}pt`,fontWeight:branding.nameFontWeight}}>{branding.storeName||t("اسم المحل")}</strong><b>{t("فاتورة بيع")}</b><span>{t("رقم 000")}</span></div></FramedSection>
    <FramedSection title={t("معلومات المستند")} className="document-info-settings"><label>{t("ملاحظة التذييل")}<textarea maxLength={160} disabled={!canBrand} value={branding.footerNote} onChange={e=>setBranding({...branding,footerNote:e.target.value})}/></label></FramedSection>
    <PrintSettingsPanel branding={branding}/>
    {(canBrand||canSetCutoff)&&<button className="primary settings-save" disabled={saving||!dirty||(brandingDirty&&!branding.storeName.trim())||(cutoffDirty&&!dayCutoff)} onClick={()=>void save()}>{saving?t("جاري الحفظ…"):t("حفظ الإعدادات")}</button>}{notice&&<div className={(notice===t("تم حفظ الإعدادات")||notice===t("تم حفظ العملة"))?"success":"error"}>{notice}</div>}
  </div>;
}

function PrintSettingsPanel({branding}:{branding:InvoiceBrandingSettings}) {
  const {locale}=useI18n();
  const copy=locale==="ar"?{
    title:"إعدادات الطباعة",printer:"الطابعة الافتراضية",windows:"طابعة Windows الافتراضية",format:"تنسيق الفاتورة",
    a4:"A4",thermal80:"حرارية 80 مم",thermal58:"حرارية 58 مم",save:"حفظ إعدادات الطباعة",saving:"جاري الحفظ…",
    test:"طباعة تجريبية",testing:"جاري فتح الطباعة…",saved:"تم حفظ إعدادات الطباعة",loadError:"تعذر تحميل إعدادات الطباعة",
    printError:"تعذرت الطباعة التجريبية",missing:"الطابعة المحفوظة غير متاحة حاليًا",desktopOnly:"اختيار الطابعة وحفظها متاحان في تطبيق سطح المكتب.",
    testInvoice:"فاتورة تجريبية",product:"المنتج",qty:"الكمية",price:"السعر",total:"الإجمالي",payment:"طريقة الدفع",cash:"نقدي",direct:"بيع مباشر"
  }:{
    title:"Paramètres d’impression",printer:"Imprimante par défaut",windows:"Imprimante Windows par défaut",format:"Format de facture",
    a4:"A4",thermal80:"Thermique 80 mm",thermal58:"Thermique 58 mm",save:"Enregistrer l’impression",saving:"Enregistrement…",
    test:"Impression test",testing:"Ouverture de l’impression…",saved:"Paramètres d’impression enregistrés",loadError:"Impossible de charger les paramètres d’impression",
    printError:"Échec de l’impression test",missing:"L’imprimante enregistrée n’est pas disponible actuellement",desktopOnly:"Le choix et l’enregistrement de l’imprimante sont disponibles dans l’application de bureau.",
    testInvoice:"Facture test",product:"Produit",qty:"Qté",price:"Prix",total:"Total",payment:"Paiement",cash:"Espèces",direct:"Vente directe"
  };
  const [printers,setPrinters]=useState<PrinterInfo[]>([]),[settings,setSettings]=useState<PrintSettings>(DEFAULT_PRINT_SETTINGS),[busy,setBusy]=useState(""),[message,setMessage]=useState(""),[testMounted,setTestMounted]=useState(false);
  useEffect(()=>{let active=true;void Promise.all([loadPrintSettings(),listPrinters()]).then(([saved,found])=>{if(!active)return;setSettings(saved);setPrinters(found.slice().sort((a,b)=>Number(Boolean(b.isDefault))-Number(Boolean(a.isDefault))||a.displayName.localeCompare(b.displayName)))}).catch(()=>{if(active)setMessage(copy.loadError)});return()=>{active=false}},[copy.loadError]);
  const defaultPrinter=printers.find(printer=>printer.isDefault),missing=!!settings.deviceName&&!printers.some(printer=>printer.name===settings.deviceName),desktop=desktopPrintingAvailable();
  const names:Record<PrintProfile,string>={a4:copy.a4,thermal80:copy.thermal80,thermal58:copy.thermal58};
  const sample:OfficialPresentation={title:copy.testInvoice,meta:[["#","000"],["05/09/2026","12:00"],[locale==="ar"?"العميل":"Client",copy.direct],[copy.payment,copy.cash]],columns:["#",copy.product,copy.qty,copy.price,copy.total],rows:[["1",locale==="ar"?"منتج تجريبي":"Produit test","2",money(500),money(1000)],["2",locale==="ar"?"منتج آخر":"Autre produit","1",money(750),money(750)]],totals:[[copy.total,money(1750)]],tone:"neutral"};
  const save=async()=>{if(!desktop)return;setBusy("save");setMessage("");try{const saved=await savePrintSettings(settings);setSettings(saved);setMessage(copy.saved)}catch{setMessage(copy.loadError)}finally{setBusy("")}};
  const test=async()=>{setBusy("test");setMessage("");setTestMounted(true);await new Promise<void>(resolve=>window.requestAnimationFrame(()=>window.requestAnimationFrame(()=>resolve())));try{await printPreparedDocument(settings,false)}catch{setMessage(copy.printError)}finally{setTestMounted(false);setBusy("")}};
  return <FramedSection title={copy.title} className="print-settings-panel">
    <div className="print-settings-row"><label>{copy.printer}<select disabled={!desktop||busy!==""} value={settings.deviceName??""} onChange={event=>setSettings(current=>({...current,deviceName:event.target.value||null}))}><option value="">{copy.windows}{defaultPrinter?` — ${defaultPrinter.displayName}`:""}</option>{missing&&<option value={settings.deviceName??""}>{settings.deviceName}</option>}{printers.map(printer=><option key={printer.name} value={printer.name}>{printer.displayName}{printer.isDefault?" ✓":""}</option>)}</select></label><span className={`print-device-state${missing?" warning":""}`}>{!desktop?copy.desktopOnly:missing?copy.missing:""}</span></div>
    <strong>{copy.format}</strong>
    <div className="print-profile-grid">{PRINT_PROFILES.map(profile=><button type="button" key={profile} className="print-profile-card" aria-pressed={settings.profile===profile} onClick={()=>setSettings(current=>({...current,profile}))}><div className={`print-profile-preview profile-${profile}`}><OfficialRecordSheet presentation={sample} branding={branding}/></div><strong>{names[profile]}</strong></button>)}</div>
    <div className="print-settings-actions"><button type="button" className="primary" disabled={!desktop||busy!==""} onClick={()=>void save()}>{busy==="save"?copy.saving:copy.save}</button><button type="button" className="soft" disabled={busy!==""} onClick={()=>void test()}><Printer/>{busy==="test"?copy.testing:copy.test}</button>{message&&<span className={`print-settings-message ${message===copy.saved?"success":"error"}`}>{message}</span>}</div>
    {testMounted&&createPortal(<div className="document-print-portal"><OfficialRecordSheet presentation={sample} branding={branding}/></div>,document.body)}
  </FramedSection>;
}

function DataSettings({data,reload}:{data:BootstrapData;reload:()=>Promise<void>}) {
  const {locale}=useI18n();
  const confirmAction=useAppConfirm();
  const canBackup=data.principal.principalType==="owner"||data.principal.permissions.includes("settings.backup.manage"),canImport=data.principal.principalType==="owner"||data.principal.permissions.includes("settings.legacy.import");
  const [selectedFile,setSelectedFile]=useState<File|null>(null),[nativePreview,setNativePreview]=useState<FilePreview|null>(null),[externalPreview,setExternalPreview]=useState<FilePreview|null>(null),[importRun,setImportRun]=useState<ImportRun|null>(null),[stockPolicy,setStockPolicy]=useState("keep-current"),[accountPolicy,setAccountPolicy]=useState("keep-current"),[busy,setBusy]=useState(""),[message,setMessage]=useState(""),[failure,setFailure]=useState("");
  const request=async(url:string,file:File)=>readApiResponse(await fetch(url,{method:"POST",headers:{"content-type":file.type||"application/octet-stream"},body:file}));
  const uploadExternal=async(file:File)=>{const started=await readApiResponse(await fetch("/api/settings/legacy/upload/start",{method:"POST",headers:{"content-type":"application/json"},body:JSON.stringify({size:file.size})})),uploadId=String(started.uploadId),chunkSize=Number(started.chunkSize);for(let index=0,offset=0;offset<file.size;index++,offset+=chunkSize)await readApiResponse(await fetch(`/api/settings/legacy/upload/chunk?uploadId=${encodeURIComponent(uploadId)}&index=${index}`,{method:"POST",headers:{"content-type":"application/octet-stream"},body:file.slice(offset,offset+chunkSize)}));return readApiResponse(await fetch("/api/settings/legacy/upload/complete",{method:"POST",headers:{"content-type":"application/json"},body:JSON.stringify({uploadId,action:"preview",filename:file.name})}));};
  const download=()=>exportNativeBackup(locale);
  const chooseFile=async(file:File|null)=>{setSelectedFile(file);setNativePreview(null);setExternalPreview(null);setImportRun(null);setFailure("");if(!file)return;setBusy("inspect");try{if(file.name.endsWith(".json")){setNativePreview(await request("/api/settings/restore/preview",file) as FilePreview)}else{setExternalPreview(await uploadExternal(file) as FilePreview)}}catch(e){setFailure(e instanceof Error?translateApiError(locale,e.message):tr("تعذر فحص المصدر"))}finally{setBusy("")}};
  const restore=async()=>{if(!selectedFile||!nativePreview||!await confirmAction({message:tr("هذه استعادة كاملة وستستبدل بيانات الكرنة الحالية. هل تريد المتابعة؟"),tone:"danger"}))return;setBusy("restore");setFailure("");try{const safety=await download();if(safety.canceled)return;await request("/api/settings/restore",selectedFile);for(const key of Object.keys(sessionStorage))if(key.startsWith("conta:"))sessionStorage.removeItem(key);window.location.assign("/")}catch(e){setFailure(e instanceof Error?translateApiError(locale,e.message):tr("تعذرت الاستعادة"))}finally{setBusy("")}};
  const advance=async(run:ImportRun)=>{let current=run;while(current.state!=="completed"){await new Promise(resolve=>setTimeout(resolve,350));current=await readApiResponse(await fetch(`/api/settings/legacy/import-runs/${encodeURIComponent(current.importRunId)}/advance`,{method:"POST",headers:{"content-type":"application/json"},body:"{}"})) as ImportRun;setImportRun(current);if(current.state==="failed")throw new Error(current.publicError||tr("import.failedWithId",{id:current.importRunId}))}return current};
  const importExternal=async()=>{if(!externalPreview?.uploadId)return;setBusy("import");setFailure("");try{let run=await readApiResponse(await fetch("/api/settings/legacy/upload/complete",{method:"POST",headers:{"content-type":"application/json"},body:JSON.stringify({uploadId:externalPreview.uploadId,action:"import",stockPolicy,accountBalancePolicy:accountPolicy,filename:selectedFile?.name})})) as ImportRun;setImportRun(run);run=await advance(run);setMessage(tr("import.mergeSuccess",{backupId:run.backupIdBeforeImport??"—"}));await reload()}catch(e){setFailure(e instanceof Error?translateApiError(locale,e.message):tr("تعذر الاستيراد"))}finally{setBusy("")}};

  return <div className={`settings-utility-row${selectedFile?" has-import-details":""}`}>
    <FramedSection title={tr("النسخ الاحتياطي")} className="settings-backup"><div><button className="primary" disabled={!!busy||!canBackup} title={!canBackup?tr(NO_ACCESS_TITLE):undefined} onClick={()=>{setBusy("backup");setMessage("");setFailure("");download().then(result=>{if(!result.canceled)setMessage(result.saved?tr("تم إنشاء النسخة وتنزيلها"):(locale==="fr"?"Téléchargement démarré ; vérifiez sa fin.":"بدأ التنزيل؛ تأكد من اكتمال حفظ الملف."))}).catch(e=>setFailure(e.message)).finally(()=>setBusy(""))}}>{busy==="backup"?tr("جاري الإنشاء…"):tr("إنشاء وتنزيل")}</button></div></FramedSection>
    <FramedSection title={tr("الاستعادة والاستيراد")} className="settings-import"><div className="import-head"><label className="file-button">{tr("اختيار ملف")}<input type="file" disabled={!canBackup&&!canImport} title={!canBackup&&!canImport?tr(NO_ACCESS_TITLE):undefined} accept=".json,.conta.json,.db,.sqlite,application/json,application/vnd.sqlite3" onChange={e=>void chooseFile(e.target.files?.[0]??null)}/></label></div>
      {selectedFile&&<div className="import-details"><ol className="import-steps"><li className={selectedFile?"done":"active"}>{tr("1 فحص الملف")}</li><li className={externalPreview?"done":""}>{tr("2 المطابقة")}</li><li className={externalPreview?.criticalConflicts?"active":""}>{tr("3 مراجعة التعارضات")}</li><li className={externalPreview?"done":""}>{tr("4 المعاينة النهائية")}</li><li className={importRun?"active":""}>{tr("5 الاستيراد")}</li></ol>
      {busy==="inspect"&&<div className="loading-line">{tr("جاري فحص الملف دون تعديل البيانات…")}</div>}
      {nativePreview&&<div className="source-preview"><div><b>{tr("نوع الملف: نسخة الكرنة v")}{nativePreview.schemaVersion}</b><small>{nativePreview.createdAt&&formatDateTime(nativePreview.createdAt)}</small></div><div className="preview-count-grid">{Object.entries(nativePreview.counts??{}).map(([k,v])=><span key={k}>{k}<b>{number(v)}</b></span>)}</div><button className="danger" disabled={!!busy||!canBackup} title={!canBackup?tr(NO_ACCESS_TITLE):undefined} onClick={()=>void restore()}>{busy==="restore"?tr("جاري الاستعادة…"):tr("استعادة كاملة")}</button></div>}
      {externalPreview&&<div className="source-preview"><div className="preview-heading"><div><b>{tr("نوع الملف: DataAcc SQLite")}</b><small>{selectedFile?.name}</small></div><span className="merge-badge">{tr("دمج آمن")}</span></div><div className="match-table"><div className="match-row match-head"><b>{tr("المجموعة")}</b><b>{tr("الإجمالي")}</b><b>{tr("جديد")}</b><b>{tr("مطابق")}</b><b>{tr("مراجعة")}</b></div>{externalPreview.groups?.filter(g=>g.count>0).map(g=><div className="match-row" key={g.key}><strong>{importGroupLabels[g.key]?tr(importGroupLabels[g.key]):g.label}</strong><span>{number(g.count)}</span><span className="status-ready">{number(g.created)}</span><span>{number(g.matched)}</span><span className={g.review?"status-review":""}>{number(g.review)}</span></div>)}</div>
        {!!externalPreview.unknownGroups?.length&&<div className="review-groups"><strong>{tr("بيانات محفوظة للمراجعة ولا تعطل الاستيراد")}</strong>{externalPreview.unknownGroups.map(g=><div key={g.key}><span>{g.label} — <b>{number(g.count)}</b></span><small>{g.reason} {g.manualMappingSupported&&tr("يمكن تعيين أعمدتها يدويًا في إصدار لاحق.")}</small></div>)}</div>}
        <div className="policy-row"><label>{tr("تعارض المخزون")}<select value={stockPolicy} onChange={e=>setStockPolicy(e.target.value)}><option value="keep-current">{tr("الاحتفاظ برصيد الكرنة")}</option><option value="use-imported">{tr("استخدام الرصيد المستورد")}</option><option value="manual-resolution">{tr("حل يدوي")}</option></select></label><label>{tr("تعارض رصيد الحساب")}<select value={accountPolicy} onChange={e=>setAccountPolicy(e.target.value)}><option value="keep-current">{tr("الاحتفاظ برصيد الكرنة")}</option><option value="use-imported">{tr("استخدام الرصيد المستورد")}</option><option value="adjustment">{tr("تسجيل Adjustment بالفرق")}</option></select></label></div>
        <div className="final-actions"><small>{tr("سيتم إنشاء نسخة أمان تلقائية قبل أول مرحلة دمج. لن تُجمع الأرصدة أو كميات المخزون.")}</small><button className="primary" disabled={!!busy||!canImport||stockPolicy==="manual-resolution"||!!externalPreview.criticalConflicts} title={!canImport?tr(NO_ACCESS_TITLE):undefined} onClick={()=>void importExternal()}>{busy==="import"?tr("جاري الاستيراد…"):tr("تنفيذ الاستيراد")}</button></div></div>}
      {importRun&&<div className="run-progress"><strong>{importRun.state==="completed"?tr("اكتملت العملية"):importRun.state==="failed"?tr("توقفت العملية ويمكن إعادة المحاولة"):tr("import.progress",{phase:tr(importPhaseLabels[importRun.phase]??"البيانات")})}</strong><span>{number(importRun.progress?.processed??0)} / {number(importRun.progress?.total??0)}</span><small>{tr("رقم العملية:")} {importRun.importRunId}</small></div>}</div>}
    </FramedSection>
    {(message||failure)&&<div className="settings-feedback">{message&&<div className="success">{message}</div>}{failure&&<div className="error">{failure}</div>}</div>}
  </div>;
}

function SettingsPage({data,reload,tab}:{data:BootstrapData;reload:(options?:{blocking?:boolean})=>Promise<void>;tab:SettingsTab}) {
  const allowed=(target:SettingsTab)=>target==="license"||target==="contact"||target==="general"?true:target==="users"?(data.principal.principalType==="owner"||data.principal.permissions.includes("settings.users.manage")):(data.principal.principalType==="owner"||data.principal.permissions.some(permission=>["settings.backup.manage","settings.legacy.import"].includes(permission)));
  return <section className="settings-page">{tab==="general"&&<GeneralSettings data={data} reload={reload}/>} {tab==="general"&&data.cloud?.full&&data.cloud.backupAvailable===true&&<CloudBackupPanel key={data.cloud.shopId} cloud={data.cloud} onRestored={()=>reload({blocking:false})}/>} {tab==="users"&&allowed("users")&&<UsersPermissions/>} {tab==="data"&&allowed("data")&&<DataSettings data={data} reload={reload}/>} {tab==="license"&&<SupportLicensePage onActivated={reload}/>} {tab==="contact"&&<SupportContactPage/>}</section>;
}

function SupportContactPage(){
  return <section className="support-contact" aria-labelledby="support-contact-heading"><div className="support-contact-copy"><span>{tr("الدعم الفني")}</span><h2 id="support-contact-heading">{tr("تواصل مع الدعم")}</h2><p>{tr("نحن هنا لمساعدتك. اختر وسيلة التواصل المناسبة.")}</p><div className="support-contact-methods"><a href="https://wa.me/22249823328" target="_blank" rel="noreferrer"><MessageCircle aria-hidden="true"/><span><small>{tr("واتساب")}</small><b dir="ltr">49823328</b></span></a><a href="tel:49823328"><Phone aria-hidden="true"/><span><small>{tr("اتصال هاتفي")}</small><b dir="ltr">49823328</b></span></a><a href="https://payzone.store" target="_blank" rel="noreferrer"><Globe aria-hidden="true"/><span><small>{tr("الموقع الإلكتروني")}</small><b dir="ltr">payzone.store</b></span></a></div></div><div className="support-contact-image"><img src="/images/support-contact.png" alt={tr("فريق الدعم الفني")}/></div></section>;
}

function SupportLicensePage({initialStatus,onActivated}:{initialStatus?:LicenseStatus;onActivated:()=>void|Promise<void>}){
  const {locale}=useI18n();
  const [status,setStatus]=useState<LicenseStatus|undefined>(initialStatus),[deviceId,setDeviceId]=useState(""),[busy,setBusy]=useState(""),[message,setMessage]=useState(""),[failure,setFailure]=useState("");
  const refreshLicense=useCallback(()=>fetch("/api/license/status").then(readApiResponse).then(value=>setStatus(value as LicenseStatus)).catch(error=>setFailure(error instanceof Error?translateApiError(locale,error.message):tr("تعذر التحقق من الترخيص"))),[locale]);
  useEffect(()=>{if(initialStatus)return;const timer=window.setTimeout(()=>void refreshLicense(),0);return()=>window.clearTimeout(timer)},[initialStatus,refreshLicense]);
  const temporaryActive=status?.license?.type==="temporary"&&status.license.remainingSeconds!==null;
  useEffect(()=>{if(!temporaryActive)return;const tick=window.setInterval(()=>setStatus(current=>current?.valid&&current.license?.type==="temporary"?{...current,license:{...current.license,remainingSeconds:Math.max(0,(current.license.remainingSeconds??0)-1)}}:current),1000),sync=window.setInterval(()=>void refreshLicense(),15000),focus=()=>void refreshLicense();window.addEventListener("focus",focus);return()=>{window.clearInterval(tick);window.clearInterval(sync);window.removeEventListener("focus",focus)}},[temporaryActive,refreshLicense]);
  const device=async()=>{setBusy("device");setFailure("");try{const value=await readApiResponse(await fetch("/api/license/device")) as {deviceId:string};setDeviceId(value.deviceId)}catch(error){setFailure(error instanceof Error?translateApiError(locale,error.message):tr("تعذر استخراج رقم الجهاز. تواصل مع الدعم."))}finally{setBusy("")}};
  const copy=async()=>{if(!deviceId)return;try{await navigator.clipboard.writeText(deviceId)}catch{const input=document.createElement("textarea");input.value=deviceId;document.body.appendChild(input);input.select();document.execCommand("copy");input.remove()}setMessage(tr("تم نسخ رقم الجهاز"))};
  const install=async(file:File|null)=>{if(!file)return;setBusy("install");setFailure("");setMessage("");try{const result=await readApiResponse(await fetch("/api/license/install",{method:"POST",headers:{"content-type":"application/json"},body:file})) as {message:string;license:LicenseInfo};setStatus({valid:true,license:result.license});setMessage(result.message);await onActivated()}catch(error){setFailure(error instanceof Error?translateApiError(locale,error.message):tr("تعذر تثبيت ملف الترخيص"))}finally{setBusy("")}};
  return <section className="license-card" aria-labelledby="license-heading"><header className="license-header"><img src={APP_LOGO_PATH} alt={APP_LOGO_ALT}/><div><h2 id="license-heading">{tr("رخصة التفعيل")}</h2><p>{APP_NAME}  {tr("— إدارة ترخيص هذا الجهاز")}</p></div><span className={`license-state ${status?.valid?"active":""}`}>{status?.valid?tr("مفعل"):tr("غير مفعل")}</span></header><div className="license-device license-section"><h3>{tr("معرّف هذا الجهاز")}</h3><label>{tr("رقم الجهاز")}<input readOnly dir="ltr" value={deviceId||tr("اضغط لاستخراج رقم الجهاز")}/></label><div><button className="primary" disabled={!!busy} onClick={()=>void device()}>{busy==="device"?tr("جاري الاستخراج…"):tr("استخراج رقم الجهاز")}</button><button className="soft" disabled={!deviceId} onClick={()=>void copy()}>{tr("نسخ الرقم")}</button></div></div>{status?.valid&&status.license&&<div className="license-section license-information"><h3>{tr("معلومات التفعيل")}</h3><dl className="license-details"><div><dt>{tr("اسم العميل")}</dt><dd>{status.license.customerName}</dd></div><div><dt>{tr("اسم المحل")}</dt><dd>{status.license.storeName}</dd></div><div><dt>{tr("رقم الترخيص")}</dt><dd dir="ltr">{status.license.licenseId}</dd></div><div><dt>{tr("معرّف المتجر")}</dt><dd dir="ltr">{status.license.storeId}</dd></div>{status.license.issuedAt&&<div><dt>{tr("تاريخ الإصدار")}</dt><dd>{formatDateTime(status.license.issuedAt)}</dd></div>}<div><dt>{tr("نوع الترخيص")}</dt><dd>{status.license.type==="temporary"?tr("مؤقت"):tr("دائم")}</dd></div></dl>{status.license.type==="temporary"&&status.license.remainingSeconds!==null&&<div className="license-countdown"><span>{tr("الوقت المتبقي")}</span><strong>{formatLicenseDuration(status.license.remainingSeconds, locale)}</strong></div>}</div>}<div className="license-section license-install"><div><h3>{tr("ملف التفعيل")}</h3><p>{tr("اختر ملف الترخيص الخاص بهذا الجهاز.")}</p></div><label className="file-button license-upload">{busy==="install"?tr("جاري التفعيل…"):tr("رفع ملف الترخيص")}<input type="file" accept=".alkarna-license" disabled={!!busy} onChange={event=>void install(event.target.files?.[0]??null)}/></label></div><ActivationText disabled={!!busy} install={install}/><ManagerConnection/>{message&&<div className="success">{message}</div>}{failure&&<div className="error" role="alert">{failure}</div>}</section>
}

function FramedSection({ title, className = "", allowOverflow = false, children }: { title: string; className?: string; allowOverflow?: boolean; children: ReactNode }) {
  return <fieldset className={`erp-fieldset ${allowOverflow ? "popover-host " : ""}${className}`.trim()}><legend>{title}</legend>{children}</fieldset>;
}

function Num(props: {
  value: string;
  onChange: (v: string) => void;
  placeholder?: string;
  min?: number;
  disabled?: boolean;
  ariaLabel?: string;
  className?: string;
}) {
  return (
    <input
      className={`num${props.className?` ${props.className}`:""}`}
      aria-label={props.ariaLabel}
      dir="ltr"
      inputMode="decimal"
      value={props.value}
      min={props.min ?? 0}
      disabled={props.disabled}
      placeholder={props.placeholder}
      onChange={(e) => { const normalized=e.target.value.replace(/[٠-٩]/g,c=>String(c.charCodeAt(0)-1632)).replace(/[۰-۹]/g,c=>String(c.charCodeAt(0)-1776)).replace(/[٫,]/g,".").replace(/[^0-9.]/g,""); const first=normalized.indexOf("."); props.onChange(first<0?normalized:normalized.slice(0,first+1)+normalized.slice(first+1).replace(/\./g,"")); }}
    />
  );
}
export type MissingRequirement={id:string;label:string};
function BlockedAction({reasons,children}:{reasons:MissingRequirement[];children:ReactNode}){const tooltipId=useId(),blocked=reasons.length>0;return <span className={`blocked-action${blocked?" is-blocked":""}`} tabIndex={blocked?0:undefined} aria-describedby={blocked?tooltipId:undefined}>{children}{blocked&&<span id={tooltipId} role="tooltip" className="blocked-action-tooltip"><b>{tr("ناقص:")}</b>{reasons.map(reason=><span key={reason.id} data-missing-requirement={reason.id}>• {reason.label}</span>)}</span>}</span>}
type SelectOption = { value: string; label: string; search?: string };
export const normalizeSearch = (value: string) => value.trim().toLocaleLowerCase().normalize("NFD").replace(/[\u0640\u064b-\u065f\u0670]/g, "").replace(/\s+/g, " ");
function SearchableSelect({ value, onChange, options, placeholder, searchPlaceholder, disabled = false, allowEmpty = false, floating = false, variant = "normal", ariaLabel, triggerRef, onOpenChange, preferUp = false, resultsMaxHeight }: {
  value: string; onChange: (value: string) => void; options: SelectOption[];
  placeholder: string; searchPlaceholder: string; disabled?: boolean; allowEmpty?: boolean; floating?: boolean; variant?: "normal" | "compact" | "pos-customer"; ariaLabel?: string; triggerRef?: Ref<HTMLButtonElement>; onOpenChange?: (open: boolean) => void; preferUp?: boolean; resultsMaxHeight?: number;
}) {
  const [open, setOpen] = useState(false), [query, setQuery] = useState(""), [highlightedIndex, setHighlightedIndex] = useState<number|null>(null);
  const [floatingStyle, setFloatingStyle] = useState<CSSProperties>({});
  const root = useRef<HTMLDivElement>(null), popover = useRef<HTMLDivElement>(null), ownTriggerRef = useRef<HTMLButtonElement>(null), searchInputRef = useRef<HTMLInputElement>(null), listId = useId(), searchId = useId();
  useImperativeHandle(triggerRef, () => ownTriggerRef.current as HTMLButtonElement);
  const normalized = normalizeSearch(query);
  const matches = options.map((option, index) => ({ option, index, text: normalizeSearch(`${option.label} ${option.search ?? ""}`) }))
    .filter(x => !normalized || x.text.includes(normalized))
    .sort((a, b) => {
      const score = (x: typeof a) => x.text === normalized ? 0 : x.text.startsWith(normalized) ? 1 : normalizeSearch(x.option.label).startsWith(normalized) ? 2 : 3;
      return score(a) - score(b) || a.index - b.index;
    }).map(x => x.option);
  const position = useCallback(() => {
    if (!floating || !root.current) return;
    const rect = root.current.getBoundingClientRect(), margin = 8, posCustomer = variant === "pos-customer", desiredHeight = Math.min(resultsMaxHeight ? resultsMaxHeight + 62 : variant === "normal" ? 330 : 235, window.innerHeight - margin * 2);
    const below = window.innerHeight - rect.bottom - margin, above = rect.top - margin, opensUp = preferUp ? above >= Math.min(desiredHeight, 120) : below < 220 && above > below;
    const width = posCustomer
      ? Math.min(rect.width, window.innerWidth - margin * 2)
      : Math.min(Math.max(rect.width, variant === "compact" ? 220 : 280), variant === "compact" ? 300 : window.innerWidth - margin * 2, window.innerWidth - margin * 2);
    const left = Math.min(Math.max(margin, rect.right - width), window.innerWidth - width - margin);
    setFloatingStyle({ position: "fixed", zIndex: 1000, width, maxWidth: width, left, right: "auto", top: opensUp ? Math.max(margin, rect.top - Math.min(desiredHeight, above) - 5) : rect.bottom + 5, maxHeight: opensUp ? above : below });
  }, [floating, variant, preferUp, resultsMaxHeight]);
  const closeSelect = useCallback((restoreFocus = false) => { setOpen(false); setQuery(""); setHighlightedIndex(null); setFloatingStyle({}); onOpenChange?.(false); if (restoreFocus) window.requestAnimationFrame(() => ownTriggerRef.current?.focus()); }, [onOpenChange]);
  const openSelect = () => { position(); setHighlightedIndex(null); setOpen(true); onOpenChange?.(true); };
  useEffect(() => {
    const close = (event: PointerEvent) => { const node = event.target as Node; if (!root.current?.contains(node) && !popover.current?.contains(node)) closeSelect(); };
    document.addEventListener("pointerdown", close); return () => document.removeEventListener("pointerdown", close);
  }, [closeSelect]);
  useLayoutEffect(() => {
    if (!open || !floating) return;
    position();
    const update = () => position();
    window.addEventListener("resize", update);
    window.addEventListener("scroll", update, true);
    return () => { window.removeEventListener("resize", update); window.removeEventListener("scroll", update, true); };
  }, [open, floating, position]);
  useEffect(() => { if (open) window.requestAnimationFrame(() => searchInputRef.current?.focus()); }, [open]);
  const choose = (next: string) => { closeSelect(); onChange(next); };
  const list = <div ref={popover} className={`combobox-popover${floating ? " combobox-popover-floating" : ""}${variant === "compact" ? " combobox-popover-compact" : ""}${variant === "pos-customer" ? " combobox-popover-pos-customer" : ""}`} style={floating ? floatingStyle : undefined}>
    <label className="search"><Search /><input ref={searchInputRef} id={searchId} role="combobox" aria-label={searchPlaceholder} aria-autocomplete="list" aria-expanded={open} aria-controls={listId} aria-activedescendant={highlightedIndex !== null && matches[highlightedIndex] ? `${listId}-option-${highlightedIndex}` : undefined} value={query} placeholder={searchPlaceholder} onChange={e => { setQuery(e.target.value); setHighlightedIndex(null); }} onKeyDown={e => {
      if (e.key === "Escape") { e.preventDefault(); closeSelect(true); }
      if (e.key === "ArrowDown") { e.preventDefault(); setHighlightedIndex(x => x === null ? 0 : Math.min(x + 1, matches.length - 1)); }
      if (e.key === "ArrowUp") { e.preventDefault(); setHighlightedIndex(x => x === null ? matches.length - 1 : Math.max(x - 1, 0)); }
      if (e.key === "Enter" && highlightedIndex !== null && matches[highlightedIndex]) { e.preventDefault(); choose(matches[highlightedIndex].value); }
    }} /></label>
    <div id={listId} className="combobox-results" role="listbox" aria-labelledby={searchId} style={resultsMaxHeight ? { maxHeight: resultsMaxHeight, overflowY: "auto", overscrollBehavior: "contain" } : undefined}>
      {allowEmpty && <button type="button" onPointerDown={event => { event.preventDefault(); choose(""); }}>{placeholder}</button>}
      {matches.map((option, index) => <button id={`${listId}-option-${index}`} type="button" data-hover-enter="select" role="option" aria-selected={highlightedIndex === index} className={[option.value === value && "selected", highlightedIndex === index && "highlighted"].filter(Boolean).join(" ")} key={option.value} onMouseEnter={() => setHighlightedIndex(index)} onMouseLeave={() => setHighlightedIndex(null)} onPointerDown={event => { event.preventDefault(); choose(option.value); }} title={option.label}>{option.label}</button>)}
      {!matches.length && <div className="combobox-empty">{tr("لا توجد نتائج")}</div>}
    </div>
  </div>;
  return <div className={`combobox${variant === "compact" ? " combobox-compact" : ""}${variant === "pos-customer" ? " combobox-pos-customer" : ""}`} ref={root}>
    <button ref={ownTriggerRef} type="button" className="combobox-trigger" disabled={disabled} aria-label={ariaLabel} aria-haspopup="listbox" aria-controls={open ? listId : undefined} aria-expanded={open} onKeyDown={event => { if (event.key === "ArrowDown" || event.key === "ArrowUp") { event.preventDefault(); openSelect(); } else if (event.key === "Escape" && open) { event.preventDefault(); closeSelect(); } }} onClick={() => open ? closeSelect() : openSelect()}>
      <span title={options.find(x => x.value === value)?.label ?? undefined}>{options.find(x => x.value === value)?.label ?? placeholder}</span><ChevronDown />
    </button>
    {open && (floating ? createPortal(list, document.body) : list)}
  </div>;
}
function ProductSearchPicker({ data, query, setQuery, onPick, mode = "sale", warehouseId, priceMode = "retail", collapseResultsWhenIdle = false, stockScope = "all-warehouses", inputRef }: {
  data: BootstrapData; query: string; setQuery: (value: string) => void; onPick: (product: Product) => void;
  mode?: "sale" | "purchase" | "transfer" | "adjustment" | "inventory"; warehouseId?: string; priceMode?: PriceMode; collapseResultsWhenIdle?: boolean; stockScope?: "selected-warehouse" | "all-warehouses"; inputRef?: Ref<HTMLInputElement>;
}) {
  const [selected, setSelected] = useState<string | null>(null), [categoryId, setCategoryId] = useState(""), [categoryOpen, setCategoryOpen] = useState(false), listId = useId();
  const term = query.trim().toLocaleLowerCase();
  const categoryFiltering = mode === "sale" || mode === "purchase";
  const categoryOptions = useMemo(() => data.categories.map(category => ({ value: category.id, label: category.name, search: category.name })), [data.categories]);
  const results = useMemo(() => term ? data.products.filter(product => !product.isArchived && (mode === "sale" ? !["decant","bottle"].includes(String(product.perfumeForm ?? "")) : mode === "purchase" ? !["decant","partial","bottle"].includes(String(product.perfumeForm ?? "")) : true) && (!categoryFiltering || !categoryId || product.categoryId === categoryId) && (mode !== "adjustment" || (warehouseId ? Object.prototype.hasOwnProperty.call(product.stocks ?? {}, warehouseId) || data.movements.some(movement => movement.productId === product.id && movement.warehouseId === warehouseId) : false))).map((product, index) => {
    const name = product.name.toLocaleLowerCase(), sku = (product.sku ?? "").toLocaleLowerCase(), barcode = (product.barcode ?? "").toLocaleLowerCase();
    const score = barcode === term || sku === term ? 0 : barcode.startsWith(term) || sku.startsWith(term) ? 1 : name.startsWith(term) ? 2 : name.includes(term) ? 3 : 4;
    return { product, index, score, matches: `${name} ${sku} ${barcode}`.includes(term) };
  }).filter(item => item.matches).sort((a, b) => a.score - b.score || a.index - b.index).slice(0, 30).map(item => item.product) : [], [data.products, data.movements, term, categoryFiltering, categoryId, mode, warehouseId]);
  const add = (product: Product) => {
    const stock = stockScope === "selected-warehouse" ? stockInWarehouse(product, warehouseId) : totalProductStock(product);
    if (mode === "sale" && (stock <= 0 || isProductExpired(product))) return;
    onPick(product); setSelected(null);
  };
  const onSearchKeyDown = (event: ReactKeyboardEvent<HTMLInputElement>) => {
    if (event.key === "ArrowDown") { event.preventDefault(); setSelected(current => results.length ? results[Math.min(current === null ? 0 : results.findIndex(product => product.id === current) + 1, results.length - 1)].id : null); }
    else if (event.key === "ArrowUp") { event.preventDefault(); setSelected(current => results.length ? results[Math.max(current === null ? results.length - 1 : results.findIndex(product => product.id === current) - 1, 0)].id : null); }
    else if (event.key === "Enter" && selected) { const product = results.find(item => item.id === selected); if (product) { event.preventDefault(); add(product); } }
    else if (event.key === "Escape") setSelected(null);
  };
  return <div className="product-picker product-search-grid">
    <div style={{display:"grid",gridTemplateColumns:categoryFiltering?"minmax(0,1fr) minmax(170px,0.42fr)":"minmax(0,1fr)",gap:8,alignItems:"start"}}>
      <label className="search compact-search"><Search /><input ref={inputRef} data-barcode-scanner-input="true" role="combobox" aria-label={tr("بحث المنتج")} aria-autocomplete="list" aria-expanded={!categoryOpen && results.length > 0} aria-controls={listId} aria-activedescendant={selected ? `product-result-${selected}` : undefined} disabled={stockScope === "selected-warehouse" && !warehouseId} value={query} onChange={event => { setQuery(event.target.value); setSelected(null); }} onKeyDown={onSearchKeyDown} placeholder={stockScope === "selected-warehouse" && !warehouseId ? tr("اختر المخزن أولًا") : tr("ابحث بالاسم أو الكود أو الباركود")} /></label>
      {categoryFiltering&&<SearchableSelect value={categoryId} onChange={value=>{setCategoryId(value);setCategoryOpen(false);setSelected(null)}} options={categoryOptions} placeholder={tr("الفئات")} searchPlaceholder={tr("ابحث عن فئة")} allowEmpty floating variant="compact" ariaLabel={tr("الفئة")} onOpenChange={open=>{setCategoryOpen(open);if(open)setCategoryId("")}}/>}
    </div>
    {!categoryOpen && (!collapseResultsWhenIdle || term) && (results.length ? <div id={listId} className="erp-table-wrap picker-results" role="listbox"><table className="erp-table" aria-label={tr("نتائج بحث المنتجات")}><colgroup><col style={{width:"16%"}}/><col style={{width:"36%"}}/><col style={{width:"18%"}}/><col style={{width:"16%"}}/><col style={{width:"14%"}}/></colgroup><thead><tr><th>{tr("رقم")}</th><th>{tr("المنتج")}</th><th>{mode === "purchase" ? tr("آخر شراء") : tr("السعر")}</th><th>{tr("المتوفر")}</th><th>{tr("إضافة")}</th></tr></thead><tbody>
      {results.map((product, index) => { const stock = stockScope === "selected-warehouse" ? stockInWarehouse(product, warehouseId) : totalProductStock(product), expired = isProductExpired(product), disabled = mode === "sale" && (stock <= 0 || expired); return <tr id={`product-result-${product.id}`} data-hover-enter="select" role="option" aria-selected={selected === product.id} key={product.id} className={selected === product.id ? "selected" : ""} onClick={() => add(product)}><td className="num-cell">{number(index + 1)}</td><td className="name-cell"><ProductName name={product.name}/>{expired && <small className="expired-badge">{tr("منتهي الصلاحية")}</small>}</td><td className="num-cell"><MoneyValue value={mode === "purchase" ? suggestedPurchasePrice(product) : sellingPrice(product, priceMode)}/></td><td className="num-cell">{number(stock)}</td><td className="action-cell"><button type="button" className="soft" disabled={disabled} onClick={event => { event.stopPropagation(); add(product); }}>{tr("إضافة")}</button></td></tr>; })}
    </tbody></table></div> : <div className="picker-no-results">{tr("لا توجد نتائج")}</div>)}
  </div>;
}
const SearchProducts = ProductSearchPicker;

function CompactSearch({ value, onChange, placeholder }: { value: string; onChange: (value: string) => void; placeholder: string }) {
  return <label className="search compact-search"><Search /><input value={value} onChange={event => onChange(event.target.value)} placeholder={placeholder} /></label>;
}
function dateRangeIssueMessage(issue: DateRangeIssue) {
  if (issue === "missing") return `${tr("الفترة مطلوبة")} — ${tr("اختر الفترة ثم اضغط عرض، أو اختر عرض الكل")}`;
  if (issue === "invalid") return tr("التاريخ غير صالح");
  if (issue === "reversed") return tr("تاريخ البداية يجب ألا يتجاوز تاريخ النهاية");
  return tr("الفترة طويلة جدًا");
}
function CompactDateRange({ from, to, onFromChange, onToChange, allTime, onApply, onAllTime }: { from: string; to: string; onFromChange: (value: string) => void; onToChange: (value: string) => void; allTime: boolean; onApply?: () => void; onAllTime: () => void }) {
  const apply=()=>{if(!onApply)return;const issue=validateRequiredDateRange(from,to);if(issue){showTransientNotice(dateRangeIssueMessage(issue));return}onApply()};
  return <div className="compact-date-range"><label><span>{tr("من")}</span><input aria-label={tr("من")} type="date" dir="ltr" value={from} onChange={event => onFromChange(event.target.value)} /></label><label><span>{tr("إلى")}</span><input aria-label={tr("إلى")} type="date" dir="ltr" value={to} onChange={event => onToChange(event.target.value)} /></label>{onApply&&<button type="button" className="primary date-apply" onClick={apply}>{tr("عرض")}</button>}<button type="button" className={allTime ? "soft active" : "soft"} aria-pressed={allTime} onClick={onAllTime}>{tr("عرض الكل")}</button></div>;
}

function BarcodeScanner({ products, onScan, enabled, onEnabledChange, onError }: { products: Product[]; onScan: (product: Product) => void; enabled?: boolean; onEnabledChange?: (enabled: boolean) => void; onError?: (message: string) => void }) {
  const [localEnabled, setLocalEnabled] = useState(false);
  const active = enabled ?? localEnabled;
  const buffer = useRef("");
  const lastKeyAt = useRef(0);
  useEffect(() => {
    if (!active) { buffer.current = ""; return; }
    const keydown = (event: KeyboardEvent) => {
      if (document.querySelector(".confirmation-overlay, dialog[open], [data-command-pending]")) {
        buffer.current = "";
        lastKeyAt.current = 0;
        return;
      }
      if (event.ctrlKey || event.altKey || event.metaKey || event.isComposing) return;
      const target=event.target as HTMLElement|null;
      const editable=target?.closest("input, textarea, select, [contenteditable='true']");
      if (editable && !(target instanceof HTMLInputElement && target.dataset.barcodeScannerInput==="true")) return;
      const now = performance.now();
      if (now - lastKeyAt.current > 120) buffer.current = "";
      lastKeyAt.current = now;
      if (event.key === "Enter" || event.key === "Tab") {
        const barcode = buffer.current.trim(); buffer.current = "";
        if (!barcode) return;
        event.preventDefault();
        const product = products.find(item => !item.isArchived && item.barcode === barcode);
        if (product) onScan(product); else onError?.(tr("لا يوجد منتج بهذا الباركود"));
      } else if (event.key.length === 1) buffer.current += event.key;
    };
    window.addEventListener("keydown", keydown, true);
    return () => window.removeEventListener("keydown", keydown, true);
  }, [active, onError, onScan, products]);
  const toggle = () => { const value = !active; onEnabledChange?.(value); if (enabled === undefined) setLocalEnabled(value); };
  return <button type="button" className="scanner-switch" aria-pressed={active} onClick={toggle}><span className="scanner-indicator" aria-hidden="true">{active && <span className="scanner-indicator-dot" />}</span><span>{tr("قارئ الباركود")}</span></button>;
}

function saleEditorValues(document: DocumentRecord, data: BootstrapData) {
  const lines: DraftLine[] = document.lines.map(line => restoreEntry(line,"piecePrice") || ({countUnit:"piece",forceUnit:"piece",packSnapshot:{size:0}, productId: String(line.productId), quantity: String(line.quantity), piecePrice: String(line.unitPrice), unitPrice: "", actualQuantity: "", ...storedInvoiceAmountDraft(line) }));
  return { lines, tenders: restoredTenders(document, data), partyId: document.partyId ?? "", priceMode: document.pricingMode ?? "retail" };
}

function purchaseEditorValues(document: DocumentRecord, data: BootstrapData) {
  const lines: DraftLine[] = document.lines.map(line => restoreEntry(line,"unitPrice") || ({countUnit:"piece",forceUnit:"piece",packSnapshot:{size:0}, productId: String(line.productId), quantity: String(line.quantity), unitPrice: String(line.unitPrice), piecePrice: "", actualQuantity: "", ...storedInvoiceAmountDraft(line) }));
  return { lines, tenders: restoredTenders(document, data), partyId: document.partyId ?? "", warehouseId: document.warehouseId ?? "" };
}

function Pos({
  data,
  run,
  openDoc,
  editRequest,
  clearEditRequest,
  requestPrint,
  registerEditorGuard,
  prepareEditorReplacement,
}: {
  data: BootstrapData;
  run: RunCommand;
  openDoc: (id: string) => void;
  editRequest: string | null;
  clearEditRequest: () => void;
  requestPrint: (id: string) => void;
  openStockAdjustment: (prefill: AdjustmentPrefill) => void;
  registerEditorGuard: RegisterEditorGuard;
  prepareEditorReplacement: () => Promise<boolean>;
}) {
  const { locale } = useI18n();
  const confirmAction=useAppConfirm();
  const cloudInvoiceOnly=Boolean(data.cloud&&!data.cloud.full);
  const canCreateSale=canUseCapability(data.principal,"pos.create"),canEditSale=canUseCapability(data.principal,"pos.edit"),canDeleteSale=canUseCapability(data.principal,"pos.delete"),canCreateCustomer=cloudInvoiceOnly?(canCreateSale||canEditSale):canUseCapability(data.principal,"customers.create");
  const historyDocuments=useMemo(()=>data.documents.filter(document => document.kind === "sale" && document.status === "posted"),[data.documents]);
  const [query, setQuery] = useState(""),
    [lines, setLines] = useSessionDraft<DraftLine[]>("sale-lines", []),
    [tenders,setTenders] = useSessionDraft<TenderDraft[]>("sale-parts", [{method:"",amount:null}]),
    [partyId, setPartyId] = useSessionDraft("sale-party", ""),
    [invoiceDay, setInvoiceDay] = useState(""),
    [quick, setQuick] = useState(false),
    [selectedLine, setSelectedLine] = useState<string | null>(null),
    [stockNotice, setStockNotice] = useState(""),
    [priceMode, setPriceMode] = useSessionDraft<PriceMode>("sale-draft-price-mode", initialSaleUiState.priceMode),
    [scannerEnabled, setScannerEnabled] = useState(initialSaleUiState.scannerEnabled),
    [editorVersion,setEditorVersion] = useSessionDraft<EditorVersion | null>("sale-editing-version",null),
    [editingDocumentId, setEditingDocumentId] = useSessionDraft<string | null>("sale-editing-document", null),
    [printAfterSave, setPrintAfterSave] = useState(false),
    quickButton = useRef<HTMLButtonElement>(null);
  const productSearchRef = useRef<HTMLInputElement>(null), paymentRef = useRef<HTMLSelectElement>(null), customerRef = useRef<HTMLButtonElement>(null), submittingRef = useRef(false), editingDocument = editingDocumentId ? data.documents.find(document => document.id === editingDocumentId) ?? null : null;
  const wh = editingDocument ? data.warehouses.find(warehouse => warehouse.id === editingDocument.warehouseId) : preferredWarehouse(data.warehouses),
    details = lines.flatMap((l) => {
      const p = data.products.find((x) => x.id === l.productId);
      return p
        ? [
            {
              l,
              p,
              total: invoiceDraftTotal(l, "piecePrice"),
            },
          ]
        : [];
    }),
    accounted = lines.map(l=>normalizeLine(data.products.find(p=>p.id===l.productId),l,"piecePrice")), total=invoiceDraftInvoiceTotal(accounted,"piecePrice"), state=split(total,tenders,invoiceAccounts(data,editingDocument)), payment=state.needsParty?"note":tenders[0].method, resetTenders=()=>setTenders([{method:"",amount:null}]), incomplete=!!state.reason||(state.needsParty&&!partyId),
    currentCustomer=partyId?data.parties.find(p=>p.id===partyId&&supportsPartyRole(p,"customer")):null,
    customerOptions=[...invoicePartyDraft(cloudInvoiceOnly,partyId),...(editingDocument&&currentCustomer?.isArchived?[{value:currentCustomer.id,label:`${partyChoiceLabel(currentCustomer)} (${tr("مؤرشف")})`,search:currentCustomer.phone}]:[]),...data.parties.filter(p=>p.isArchived!==true&&supportsPartyRole(p,"customer")).map(p=>({value:p.id,label:partyChoiceLabel(p),search:p.phone}))];
  const contentChanged = () => !editingDocument ||
    JSON.stringify({ lines, tenders, partyId, priceMode }) !== JSON.stringify(saleEditorValues(editingDocument, data));
  const dates = invoiceDayFields(invoiceDay, editingDocument);
  const dateOnly = Boolean(editingDocument && dates.businessDate && !contentChanged());
  const dirty = () => editingDocumentId ? Boolean(dates.businessDate) || contentChanged() : lines.length > 0 || partyId !== "" || (tenders.length>1 || tenders[0].method!=="") || invoiceDay !== "" || priceMode !== initialSaleUiState.priceMode;
  const resetEditor = () => { clearPersistedSaleDraft(sessionStorage); sessionStorage.removeItem("conta:sale-editing-document"); setEditingDocumentId(null); setEditorVersion(null); setLines([]); setPartyId(""); resetTenders(); setInvoiceDay(""); setPriceMode(initialSaleUiState.priceMode); setSelectedLine(null); setQuery(""); };
  useEffect(() => { registerEditorGuard({ isEditing: () => Boolean(editingDocumentId) || dirty(), isDirty: dirty, discard: resetEditor }); return () => registerEditorGuard(null); });
  const loadDocument = async (document: DocumentRecord) => {
    if (!canEditSale || document.legacyKey || document.status !== "posted") { openDoc(document.id); return; }
    if (!await prepareEditorReplacement()) return;
    const loaded = saleEditorValues(document, data);
    setInvoiceDay(""); setLines(loaded.lines); setTenders(loaded.tenders); setPartyId(loaded.partyId);
    setPriceMode(loaded.priceMode); setEditingDocumentId(document.id); setEditorVersion({id:document.id,revision:Number(document.revision??0)}); setSelectedLine(null); setQuery("");
    clearEditRequest();
  };
  // A new parent request is the event; loading explicitly replaces every editor field.
  // eslint-disable-next-line react-hooks/exhaustive-deps, react-hooks/set-state-in-effect
  useEffect(() => { const document = editRequest ? data.documents.find(item => item.id === editRequest) : null; if (document) loadDocument(document); }, [editRequest]);
  function add(p: Product) {
    if (["decant","bottle"].includes(String(p.perfumeForm ?? ""))) { setStockNotice(tr("عطر التقسيمات وزجاجه يُباعان من فاتورة التقسيمات فقط")); return; }
    if (isProductExpired(p)) { setStockNotice(tr("انتهت صلاحية هذا المنتج ولا يمكن بيعه.")); return; }
    const available = Number(p.stocks?.[wh?.id ?? ""] ?? 0) + Number(editingDocument?.lines.find(line => line.productId === p.id)?.quantity ?? 0);
    if (!wh || available <= 0) { setStockNotice(tr("المنتج غير متوفر في مخزن البيع")); return; }
    setLines(current => { const existing = current.find(line => line.productId === p.id); if (!existing) return [{ ...lineFor(p), forceUnit:"piece", piecePrice: String(sellingPrice(p, priceMode)) }, ...current]; if (packing(p,incrementPack(p,existing,"piecePrice"),"piecePrice").pieces > available) { setStockNotice(tr("sale.availableOnly",{quantity:number(available)})); return current; } return current.map(line => line.productId === p.id ? incrementPack(p,line,"piecePrice") : line); });
    setQuery("");
    window.requestAnimationFrame(() => productSearchRef.current?.focus());
  }
  function updateSaleLine(product: Product, patch: Partial<DraftLine>) {
    setLines(current => current.map(line=>line.productId!==product.id?line:patch.lineTotal!==undefined?(editAmount(product,line,"piecePrice",patch.lineTotal)??updateInvoiceLineAmount(line,"piecePrice","total",patch.lineTotal)):patch.quantity!==undefined?updateInvoiceLineAmount({...line,manualPack:undefined},"piecePrice","quantity",patch.quantity):patch.piecePrice!==undefined?updateInvoiceLineAmount({...line,priceTouched:true,forceUnit:undefined},"piecePrice","price",patch.piecePrice):line));
  }

  function changePriceMode(mode: PriceMode) {
    setPriceMode(mode);
    setLines(current=>applyPriceMode(current,data.products,mode).map((l,i)=>repricePack(data.products.find(p=>p.id===l.productId),current[i],l.piecePrice)));
  }

  async function submit() {
    if (submittingRef.current || (editingDocumentId ? !canEditSale : !canCreateSale)) return;
    if (!editorIsCurrent(editingDocumentId,editorVersion,editingDocument)) {
      showTransientNotice(translateApiError(locale,"تغيّرت الفاتورة منذ فتحها. أعد فتحها قبل التعديل."));
      return;
    }
    const reviewDate = invoiceReview(dates,editingDocument,confirmAction,locale,data.dayCutoff);
    if (dateOnly && editingDocument && dates.businessDate) {
      submittingRef.current = true;
      try {
        const id = await run({ type: "sale.update", documentId: editingDocument.id, dateOnly: true, ...dates }, tr("تم حفظ تعديلات فاتورة البيع"), undefined, reviewDate);
        if (!id) return;
        resetEditor();
        if (printAfterSave) requestPrint(id);
      } finally { submittingRef.current = false; }
      return;
    }
    if(incomplete)return; try{validateInvoiceDraftAmounts(accounted,"piecePrice")}catch(error){setStockNotice(translateApiError(locale,error instanceof Error?error.message:tr("مجموع السطر غير صالح")));return}
    const validationProducts = editingDocument ? data.products.map(product => { const old = editingDocument.lines.find(line => line.productId === product.id); return { ...product, lastPurchaseCost: old ? old.costAtSale ?? null : product.lastPurchaseCost, stocks: { ...product.stocks, [wh?.id ?? ""]: Number(product.stocks[wh?.id ?? ""] ?? 0) + Number(old?.quantity ?? 0) } }; }) : data.products;
    const validation = validateSaleDraft(accounted, validationProducts, wh?.id, editingDocument?.invoiceDateVersion === 1 ? editingDocument.occurredAt.slice(0, 10) : editingDocument?.businessDate);
    if (validation.errors.length) {
      setSelectedLine(validation.invalidProductIds.values().next().value ?? null);
      setStockNotice(`${tr("تعذر إتمام البيع")}:\n• ${validation.errors.map(error => formatSaleValidationError(locale, error)).join("\n• ")}`);
      window.requestAnimationFrame(() => productSearchRef.current?.focus());
      return;
    }
    if (validation.warnings.length && !await confirmAction({title:tr("تنبيه البيع بأقل من التكلفة"),message:belowCostConfirmation(locale, validation.warnings),tone:"warning"})) return;
    if (payment === "note" ? !partyId : !payment) { (payment === "note" ? customerRef.current : paymentRef.current)?.focus(); return; }
    if (submittingRef.current) return;
    const approvedDates = editingDocumentId ? {...dates, expectedRevision:editorVersion?.revision} : dates;
    submittingRef.current = true;
    const resetSuccessfulDraft = () => {
      clearPersistedSaleDraft(sessionStorage);
      setLines([]); setSelectedLine(null); resetTenders(); setPartyId(""); setInvoiceDay("");
      setQuery(""); setStockNotice(""); setPriceMode(initialSaleUiState.priceMode); setScannerEnabled(initialSaleUiState.scannerEnabled);
    };
    try { const wasEditing = Boolean(editingDocumentId), id = await run(
      {
        type: wasEditing ? "sale.update" : "sale.post",
        ...approvedDates,
        documentId: editingDocumentId,
        warehouseId: wh?.id,
        paymentMethod: payment,
        paidAmount:state.paid,
        partyId: partyId || null,
        pricingMode: priceMode,
        tenders:state.allocations,lines: accounted.map((l,i) => ({entry:lockPack(data.products.find(p=>p.id===lines[i].productId),lines[i],"piecePrice"),
          productId: l.productId,
          quantity: val(l.quantity),
          piecePrice: val(l.piecePrice),
          ...invoiceDraftAmountPayload(l,"piecePrice"),
        })),
      },
      wasEditing ? tr("تم حفظ تعديلات فاتورة البيع") : tr("تم اعتماد فاتورة البيع"),
      wasEditing ? undefined : resetSuccessfulDraft, reviewDate,
    );
    if (!id) return;
    resetEditor();
    if (printAfterSave) requestPrint(id); } finally { submittingRef.current = false; }
  }
  const voidSale = editingDocument ? async () => { if(!canDeleteSale)return; if (!await confirmAction({message:tr("invoice.deleteSaleConfirm",{number:displayDocumentNumber(editingDocument)}),confirmLabel:tr("حذف الفاتورة"),tone:"danger"})) return; await run({ type: "sale.void", documentId: editingDocument.id }, tr("تم حذف فاتورة البيع")); resetEditor(); } : async () => { if (lines.length && await confirmAction({message:tr("هل تريد حذف مسودة الفاتورة؟"),confirmLabel:tr("حذف المسودة"),tone:"danger"})) resetEditor(); };
  const newInvoice = async () => { if (!dirty() || await confirmAction({message:tr("لديك تغييرات غير محفوظة. هل تريد بدء فاتورة جديدة؟")})) { resetEditor(); requestAnimationFrame(()=>productSearchRef.current?.focus()); } };
  const invoice = <FramedSection title={tr("الفاتورة")} className="invoice-card workspace-invoice">
    <InvoiceEditorToolbar number={editingDocument ? displayDocumentNumber(editingDocument) : String(data.nextDocumentSequences.sale)} newInvoice={newInvoice} modes={<><button type="button" className="selection-option" aria-pressed={priceMode === "retail"} onClick={() => changePriceMode("retail")}>{tr("بيع الفرد")}</button><button type="button" className="selection-option" aria-pressed={priceMode === "wholesale"} onClick={() => changePriceMode("wholesale")}>{tr("بيع الجملة")}</button></>} scanner={<BarcodeScanner products={activeProducts(data.products)} onScan={add} enabled={scannerEnabled} onEnabledChange={setScannerEnabled} onError={setStockNotice} />} />
    <div className={lines.length ? "invoice-preview has-items" : "invoice-preview"}><div className="erp-table-wrap invoice-preview-list"><table className="erp-table invoice-table" aria-label={tr("منتجات الفاتورة")}><colgroup><col style={{width:"38%"}}/><col style={{width:"14%"}}/><col style={{width:"17%"}}/><col style={{width:"19%"}}/><col style={{width:"12%"}}/></colgroup><thead><tr><th>{tr("الاسم")}</th><th>{tr("الكمية")}</th><th>{tr("السعر")}</th><th>{tr("المجموع")}</th><th>{tr("حذف")}</th></tr></thead><tbody>{details.map(({ l, p }) => <tr className={selectedLine === p.id ? "selected" : ""} onClick={() => setSelectedLine(p.id)} key={p.id}><td className="name-cell"><ProductName name={p.name}/></td><td className="num-cell"><MixedQuantity product={p} line={l} field="piecePrice" change={(next:DraftLine)=>setLines(prev=>prev.map(x=>x.productId===next.productId?next:x))}><Num ariaLabel={tr("الكمية")} value={l.quantity} onChange={value => updateSaleLine(p, { quantity: value })} /></MixedQuantity></td><td className="num-cell"><span className="price-entry" onBlur={()=>setLines(prev=>prev.map(x=>x.productId===l.productId&&x.priceTouched&&+x.piecePrice>0?lockPack(p,x,"piecePrice"):x))}><Num ariaLabel={tr("السعر")} value={l.piecePrice} onChange={value => updateSaleLine(p, { piecePrice: value })} /></span><PriceBasis product={p} line={l} field="piecePrice"/></td><td className="num-cell"><Num className="invoice-line-total-input" ariaLabel={tr("مجموع السطر")} value={l.lineTotal ?? invoiceDraftTotalText(normalizeLine(p,l,"piecePrice"),"piecePrice")} onChange={value=>updateSaleLine(p,{lineTotal:value})}/></td><td className="action-cell"><button type="button" className="row-delete" aria-label={tr("ui.deleteItem",{name:p.name})} onClick={event => { event.stopPropagation(); setLines(current => current.filter(item => item.productId !== p.id)); }}><X /></button></td></tr>)}{!details.length && <tr className="invoice-empty-row"><td colSpan={5}>{tr("الفاتورة فارغة")}</td></tr>}</tbody></table></div></div>
  </FramedSection>;
  const customerSelect = <SearchableSelect triggerRef={customerRef} value={partyId} onChange={setPartyId} placeholder={tr("اختر العميل")} searchPlaceholder={tr("ابحث باسم أو هاتف")} floating allowEmpty={payment !== "note"} variant="pos-customer" ariaLabel={tr("العميل")} options={customerOptions} />;
  const checkout = <FramedSection title={tr("الدفع")} className="workspace-checkout"><div className="checkout-layout"><div className="checkout-body"><CompactPaymentSelector draft={tenders} setDraft={setTenders} hasLines={!!lines.length} selectRef={paymentRef} result={state} accounts={data.paymentAccounts} partyId={partyId} partyLabel={tr("العميل")} partyField={<><div className="pos-customer-compact" data-requirement-missing={lines.length>0&&payment==="note"&&!partyId?"true":undefined}>{customerSelect}</div>{canCreateCustomer&&<button ref={quickButton} type="button" className="pos-quick-customer-button" aria-label={tr("إضافة العميل")} title={tr("إضافة العميل")} onClick={() => setQuick(value => !value)}><Plus /></button>}</>}/><InvoiceAccountingDate day={invoiceDay} onChange={setInvoiceDay} document={editingDocument} />{quick&&canCreateCustomer && <QuickCustomer nameOnly={cloudInvoiceOnly} anchor={quickButton} run={run} cancel={() => setQuick(false)} onDone={id => { setPartyId(id); setQuick(false); }} />}<CheckoutInvoiceActions printAfterSave={printAfterSave} setPrintAfterSave={setPrintAfterSave} onDelete={voidSale} canDelete={!editingDocument||canDeleteSale} disabled={!editingDocument && !lines.length} /></div><div className="checkout-footer"><div className="total invoice-total"><span>{tr("الإجمالي")}</span><strong>{money(total)}</strong></div>{(editingDocumentId?canEditSale:canCreateSale)&&<BlockedAction reasons={!dateOnly && lines.length?[...(!wh?[{id:"warehouse",label:tr("المخزن")}]:[]),...(payment==="note"&&!partyId?[{id:"customer",label:tr("العميل")}]:[]),...(state.reason?[{id:"payment",label:tr("وسيلة الدفع")}]:[])]:[]}><button className="primary wide" disabled={!dateOnly && (!lines.length || !wh || incomplete)} onClick={() => void submit()}>{editingDocumentId ? tr("حفظ التعديلات") : tr("إتمام البيع")}</button></BlockedAction>}</div></div></FramedSection>;
  return <section className="transaction-page"> {stockNotice && <div className="toast stock-toast">{stockNotice}</div>}<div className="transaction-workspace pos-workspace"><div className="workspace-discovery"><FramedSection title={tr("بحث المنتجات")} className="search-panel"><SearchProducts inputRef={productSearchRef} data={data} query={query} setQuery={setQuery} onPick={add} mode="sale" warehouseId={wh?.id} priceMode={priceMode} stockScope="selected-warehouse" collapseResultsWhenIdle /></FramedSection><InvoiceQuickBrowser title={tr("سجل الفواتير")} docs={historyDocuments} openDoc={id => { const document = data.documents.find(item => item.id === id); if (document) loadDocument(document); }} /></div>{invoice}{checkout}</div></section>;

}

function CompactPaymentSelector(props:{draft:TenderDraft[];setDraft:(rows:TenderDraft[])=>void;hasLines:boolean;selectRef:Ref<HTMLSelectElement>;result:ReturnType<typeof split>;accounts:PaymentAccount[];partyId:string;partyLabel:string;partyField:React.ReactElement}) {
  return <PaymentPanel {...props}/>;
}

type PaymentAccountSelectProps={accounts:PaymentAccount[];value:string;onChange:(value:string)=>void;placeholder?:string;required?:boolean;disabled?:boolean;className?:string;activeOnly?:boolean;preserveSelected?:boolean;"aria-label"?:string;selectRef?:Ref<HTMLSelectElement>};
function PaymentAccountSelect({accounts,value,onChange,placeholder=tr("اختر وسيلة الدفع"),required,disabled,className="",activeOnly=false,preserveSelected=false,selectRef,...props}:PaymentAccountSelectProps){
  const baseOptions=activeOnly?activePaymentAccounts(accounts):accounts;
  const selected=activeOnly&&preserveSelected&&value?accounts.find(account=>account.id===value||account.code===value):undefined;
  const options=selected&&!baseOptions.some(account=>account.id===selected.id)?[selected,...baseOptions]:baseOptions;
  return <select ref={selectRef} {...props} className={`payment-account-select ${className}`.trim()} value={value??""} required={required} disabled={disabled} onChange={event=>onChange(event.target.value)}><option value="">{placeholder}</option>{options.map(account=><option key={account.id} value={account.id}>{account.name}{account.isArchived?` (${tr("مؤرشف")})`:""}</option>)}</select>
}

function invoiceReview(dates: ReturnType<typeof invoiceDayFields>, editing: DocumentRecord | null, confirmAction: ReturnType<typeof useAppConfirm>, locale: Locale, dayCutoff = "00:00"): ReviewInvoiceDay | undefined {
  if (!dates.businessDate) return undefined;
  const label = (value: string) => validInvoiceDay(value) ? formatInvoiceDayLabel(locale, value) : value;
  return async ({day, previous, today}) => {
    if (day !== dates.businessDate || previous !== (editing ? invoiceEffectiveDay(editing) : null)) {
      showTransientNotice(translateApiError(locale,"تغيّرت الفاتورة منذ فتحها. أعد فتحها قبل التعديل."));
      return false;
    }
    if (!editing) {
      // One review is for one server day. Never re-prompt against a stale ticket.
      const confirmed = await newInvoiceDayFields(day, (selected,current) => confirmAction({
        tone:"warning", focusCancel:true, title:tr("invoice.accountingDate"),
        message:tr("changes.confirmDate",{day:label(selected),today:label(current)})
      }), () => today);
      if (!confirmed) return false;
    } else {
      const message = tr("changes.correctDate",{previous:label(invoiceEffectiveDay(editing)),day:label(day)});
      if (!await confirmAction({tone:"warning",focusCancel:true,title:tr("invoice.accountingDate"),message,confirmLabel:tr("حفظ التعديلات")})) return false;
    }
    if (shopDayAt(new Date(), dayCutoff) === today) return true;
    showTransientNotice(translateApiError(locale,"تغيّر اليوم قبل الحفظ. راجع تاريخ الفاتورة وأعد المحاولة."));
    return false;
  };
}

function InvoiceAccountingDate({ day, onChange, document, editingOperation = false }: { day: string; onChange: (day: string) => void; document: DocumentRecord | null; editingOperation?: boolean }) {
  const today = useCurrentShopDay();
  return <label className="invoice-accounting-date">
    <span>{tr("invoice.accountingDate")}</span>
    <input type="date" dir="ltr" required value={editingOperation ? day : invoiceEditorDay(day, document, today)}
      onChange={event => onChange(editingOperation ? event.target.value : invoiceDayChoice(event.target.value, document, today))} />
  </label>;
}
function InvoiceEditorToolbar({ number: invoiceNumber, newInvoice, modes, scanner }: { number: string; newInvoice: () => void; modes?: ReactNode; scanner?: ReactNode }) {
  return <div className="invoice-editor-toolbar">
    <div className="invoice-toolbar-main">
      <button type="button" className="invoice-new-button" onClick={newInvoice}>{tr("فاتورة جديدة")}</button>
      <span className="invoice-number-status">{tr("رقم")} <b>{invoiceNumber}</b></span>
    </div>
    {modes && <div className="invoice-toolbar-modes">{modes}</div>}
    {scanner && <div className="invoice-toolbar-scanner">{scanner}</div>}
  </div>;
}
function CheckoutInvoiceActions({ printAfterSave, setPrintAfterSave, onDelete, disabled, canDelete=true }: { printAfterSave: boolean; setPrintAfterSave: (value: boolean) => void; onDelete: () => void; disabled?: boolean; canDelete?:boolean }) {
  return <div className="checkout-invoice-actions"><button type="button" className="print-toggle" aria-pressed={printAfterSave} onClick={() => setPrintAfterSave(!printAfterSave)}><span>{printAfterSave && <i />}</span>{tr("طباعة")}</button>{canDelete&&<button type="button" className="invoice-void" disabled={disabled} onClick={onDelete}>{tr("حذف الفاتورة")}</button>}</div>;
}
// Older cloud accounts store a name on the invoice, not a separate contact.
// Keep the name in the existing draft until the server accepts that invoice.
function invoicePartyDraft(active:boolean,value:string) {
  return active && value.startsWith("cloud-name:") ? [{value,label:value.slice("cloud-name:".length)}] : [];
}
function InvoicePartyName({label,anchor,onDone,cancel,style}:{label:string;anchor:React.RefObject<HTMLButtonElement|null>;onDone:(id:string)=>void;cancel:()=>void;style:CSSProperties}) {
  const {locale}=useI18n();
  const [name,setName]=useState("");
  return createPortal(<form className="pos-quick-customer-popover" style={style}
    onKeyDown={event=>{if(event.key==="Escape"){event.preventDefault();cancel();window.requestAnimationFrame(()=>anchor.current?.focus())}}}
    onSubmit={event=>{event.preventDefault();if(name.trim())onDone("cloud-name:"+name.trim())}}>
    <label>{label}<input autoFocus required maxLength={160} value={name} onChange={event=>setName(event.target.value)}/></label>
    <small>{locale==="ar"?"يُحفظ الاسم مع الفاتورة عند اعتمادها.":"Le nom sera enregistré avec la facture à la validation."}</small>
    <div><button className="primary" disabled={!name.trim()}>{locale==="ar"?"اختيار":"Choisir"}</button>
      <button type="button" className="soft" onClick={cancel}>{tr("إلغاء")}</button></div>
  </form>,document.body);
}
function QuickCustomer({ anchor, run, onDone, cancel, nameOnly }: { nameOnly?: boolean; anchor: React.RefObject<HTMLButtonElement | null>; run: RunCommand; onDone: (id: string) => void; cancel: () => void }) {
  const [name, setName] = useState(""), [phone, setPhone] = useState("");
  const rect = anchor.current?.getBoundingClientRect();
  const style: CSSProperties = rect ? { position: "fixed", zIndex: 1100, width: 250, top: rect.bottom + 5, left: Math.max(8, rect.right - 250) } : {};
  if(nameOnly)return <InvoicePartyName label={tr("اسم العميل")} anchor={anchor} onDone={onDone} cancel={cancel} style={style}/>;
  return createPortal(<form className="pos-quick-customer-popover" style={style} onKeyDown={event => { if (event.key === "Escape") { event.preventDefault(); cancel(); window.requestAnimationFrame(() => anchor.current?.focus()); } }} onSubmit={async event => { event.preventDefault(); const id = await run({ type: "party.create", partyType: "customer", name, phone }, tr("تمت إضافة العميل")); onDone(id); }}><label>{tr("اسم العميل")}<input autoFocus required value={name} onChange={e => setName(e.target.value)} /></label><label>{tr("رقم الهاتف")} <small>{tr("اختياري")}</small><input dir="ltr" value={phone} onChange={e => setPhone(e.target.value)} /></label><div><button className="primary">{tr("حفظ")}</button><button type="button" className="soft" onClick={cancel}>{tr("إلغاء")}</button></div></form>, document.body);
}
function QuickSupplier({ anchor, run, onDone, cancel, nameOnly }: { nameOnly?: boolean; anchor: React.RefObject<HTMLButtonElement | null>; run: RunCommand; onDone: (id: string) => void; cancel: () => void }) {
  const [name, setName] = useState(""), [phone, setPhone] = useState("");
  const rect = anchor.current?.getBoundingClientRect();
  const style: CSSProperties = rect ? { position: "fixed", zIndex: 1100, width: 250, top: rect.bottom + 5, left: Math.max(8, rect.right - 250) } : {};
  if(nameOnly)return <InvoicePartyName label={tr("اسم المورد *")} anchor={anchor} onDone={onDone} cancel={cancel} style={style}/>;
  return createPortal(<form className="pos-quick-customer-popover" style={style} onKeyDown={event => { if (event.key === "Escape") { event.preventDefault(); cancel(); window.requestAnimationFrame(() => anchor.current?.focus()); } }} onSubmit={async event => { event.preventDefault(); const id = await run({ type: "party.create", partyType: "supplier", name, phone }, tr("تمت إضافة المورد")); onDone(id); }}><label>{tr("اسم المورد *")}<input autoFocus required value={name} onChange={e => setName(e.target.value)} /></label><label>{tr("رقم الهاتف")} <small>{tr("اختياري")}</small><input dir="ltr" value={phone} onChange={e => setPhone(e.target.value)} /></label><div><button className="primary">{tr("حفظ")}</button><button type="button" className="soft" onClick={cancel}>{tr("إلغاء")}</button></div></form>, document.body);
}
function Purchases({ data, run, openDoc, editRequest, clearEditRequest, requestPrint, registerEditorGuard, prepareEditorReplacement }: { data: BootstrapData; run: RunCommand; openDoc: (id: string) => void; editRequest: string | null; clearEditRequest: () => void; requestPrint: (id: string) => void; registerEditorGuard: RegisterEditorGuard; prepareEditorReplacement: () => Promise<boolean> }) {
  const {locale}=useI18n(),confirmAction=useAppConfirm();
  const cloudInvoiceOnly=Boolean(data.cloud&&!data.cloud.full);
  const canCreatePurchase=canUseCapability(data.principal,"purchases.create"),canEditPurchase=canUseCapability(data.principal,"purchases.edit"),canDeletePurchase=canUseCapability(data.principal,"purchases.delete"),canCreateSupplier=cloudInvoiceOnly?(canCreatePurchase||canEditPurchase):canUseCapability(data.principal,"suppliers.create"),canCreateWarehouse=canUseCapability(data.principal,"warehouses.create");
  const historyDocuments=useMemo(()=>data.documents.filter(document => document.kind === "purchase" && document.status === "posted"),[data.documents]);
  const [partyId, setPartyId] = useSessionDraft("purchase-party", "");
  const [warehouseDraft, setWarehouseId] = useSessionDraft("purchase-warehouse", "");
  const [lines, setLines] = useSessionDraft<DraftLine[]>("purchase-lines", []);
  const [tenders,setTenders] = useSessionDraft<TenderDraft[]>("purchase-parts", [{method:"",amount:null}]);
  const [invoiceDay, setInvoiceDay] = useState("");
  const [query, setQuery] = useState("");
  const [addingWh, setAddingWh] = useState(false);
  const [quickSupplier, setQuickSupplier] = useState(false);
  const [purchaseScannerEnabled, setPurchaseScannerEnabled] = useState(false);
  const [selectedLine, setSelectedLine] = useState<string | null>(null);
  const [editorVersion,setEditorVersion] = useSessionDraft<EditorVersion | null>("purchase-editing-version",null);
  const [editingDocumentId, setEditingDocumentId] = useSessionDraft<string | null>("purchase-editing-document", null), [printAfterSave, setPrintAfterSave] = useState(false);
  const quickSupplierButton = useRef<HTMLButtonElement>(null), productSearchRef = useRef<HTMLInputElement>(null), paymentRef = useRef<HTMLSelectElement>(null), supplierRef = useRef<HTMLButtonElement>(null), warehouseRef = useRef<HTMLButtonElement>(null), submittingRef = useRef(false), editingDocument = editingDocumentId ? data.documents.find(document => document.id === editingDocumentId) ?? null : null;
  const defaultPurchaseWarehouseId=soleWarehouseId(data.warehouses), warehouseId=warehouseSelectionId(data.warehouses,warehouseDraft,Boolean(editingDocumentId));
  const details = lines.flatMap(line => { const product = data.products.find(p => p.id === line.productId); return product ? [{ line, product }] : []; });
  const accounted = lines.map(l=>normalizeLine(data.products.find(p=>p.id===l.productId),l,"unitPrice")), total=invoiceDraftInvoiceTotal(accounted,"unitPrice"), state=split(total,tenders,invoiceAccounts(data,editingDocument)), payment=state.needsParty?"note":tenders[0].method, resetTenders=()=>setTenders([{method:"",amount:null}]), incomplete=!!state.reason||(state.needsParty&&!partyId);
  const currentSupplier=partyId?data.parties.find(p=>p.id===partyId&&supportsPartyRole(p,"supplier")):null,supplierOptions=[...invoicePartyDraft(cloudInvoiceOnly,partyId),...(editingDocument&&currentSupplier?.isArchived?[{value:currentSupplier.id,label:`${partyChoiceLabel(currentSupplier)} (${tr("مؤرشف")})`,search:currentSupplier.phone}]:[]),...data.parties.filter(p=>p.isArchived!==true&&supportsPartyRole(p,"supplier")).map(p=>({value:p.id,label:partyChoiceLabel(p),search:p.phone}))];
  const contentChanged = () => !editingDocument ||
    JSON.stringify({ lines, tenders, partyId, warehouseId }) !== JSON.stringify(purchaseEditorValues(editingDocument, data));
  const dates = invoiceDayFields(invoiceDay, editingDocument);
  const dateOnly = Boolean(editingDocument && dates.businessDate && !contentChanged());
  const dirty = () => editingDocumentId ? Boolean(dates.businessDate) || contentChanged() : lines.length > 0 || partyId !== "" || warehouseId !== defaultPurchaseWarehouseId || (tenders.length>1 || tenders[0].method!=="") || invoiceDay !== "";
  const resetEditor = () => { for(const key of ["purchase-lines","purchase-party","purchase-warehouse","purchase-payment","purchase-parts","purchase-business-date","purchase-editing-document"])sessionStorage.removeItem(`conta:${key}`); setEditingDocumentId(null); setEditorVersion(null); setLines([]); setPartyId(""); setWarehouseId(""); resetTenders(); setInvoiceDay(""); setSelectedLine(null); setQuery(""); };
  useEffect(() => { registerEditorGuard({ isEditing: () => Boolean(editingDocumentId) || dirty(), isDirty: dirty, discard: resetEditor }); return () => registerEditorGuard(null); });
  const loadDocument = async (document: DocumentRecord) => {
    if (!canEditPurchase || document.legacyKey || document.status !== "posted") { openDoc(document.id); return; }
    if (!await prepareEditorReplacement()) return;
    const loaded = purchaseEditorValues(document, data);
    setInvoiceDay(""); setLines(loaded.lines); setTenders(loaded.tenders); setPartyId(loaded.partyId);
    setWarehouseId(loaded.warehouseId); setEditingDocumentId(document.id); setEditorVersion({id:document.id,revision:Number(document.revision??0)}); setSelectedLine(null); setQuery("");
    clearEditRequest();
  };
  // eslint-disable-next-line react-hooks/exhaustive-deps, react-hooks/set-state-in-effect
  useEffect(() => { const document = editRequest ? data.documents.find(item => item.id === editRequest) : null; if (document) loadDocument(document); }, [editRequest]);
  function updatePurchaseLine(product: Product, patch: Partial<DraftLine>) {
    setLines(current => current.map(line=>line.productId!==product.id?line:patch.lineTotal!==undefined?(editAmount(product,line,"unitPrice",patch.lineTotal)??updateInvoiceLineAmount(line,"unitPrice","total",patch.lineTotal)):patch.quantity!==undefined?updateInvoiceLineAmount({...line,manualPack:undefined},"unitPrice","quantity",patch.quantity):patch.unitPrice!==undefined?updateInvoiceLineAmount({...line,priceTouched:true,forceUnit:undefined},"unitPrice","price",patch.unitPrice):line));
  }
  function pick(product: Product) {
    setLines(current => current.some(line => line.productId === product.id) ? current.map(line => line.productId === product.id ? incrementPack(product,line,"unitPrice") : line) : [{...purchaseLineFor(product),forceUnit:"piece"}, ...current]);
    setQuery("");
    window.requestAnimationFrame(() => productSearchRef.current?.focus());
  }
  const deletePurchase = editingDocument ? async () => { if(!canDeletePurchase)return; if (!await confirmAction({message:tr("invoice.deletePurchaseConfirm",{number:displayDocumentNumber(editingDocument)}),confirmLabel:tr("حذف الفاتورة"),tone:"danger"})) return; await run({ type: "purchase.void", documentId: editingDocument.id }, tr("تم حذف فاتورة الشراء")); resetEditor(); } : async () => { if (lines.length && await confirmAction({message:tr("هل تريد حذف مسودة فاتورة الشراء؟"),confirmLabel:tr("حذف المسودة"),tone:"danger"})) resetEditor(); };
  const newInvoice = async () => { if (!dirty() || await confirmAction({message:tr("لديك تغييرات غير محفوظة. هل تريد بدء فاتورة جديدة؟")})) { resetEditor(); requestAnimationFrame(()=>productSearchRef.current?.focus()); } };
  async function submit() {
    if (submittingRef.current || (editingDocumentId ? !canEditPurchase : !canCreatePurchase)) return;
    if (!editorIsCurrent(editingDocumentId,editorVersion,editingDocument)) {
      showTransientNotice(translateApiError(locale,"تغيّرت الفاتورة منذ فتحها. أعد فتحها قبل التعديل."));
      return;
    }
    const reviewDate = invoiceReview(dates,editingDocument,confirmAction,locale,data.dayCutoff);
    if (dateOnly && editingDocument && dates.businessDate) {
      submittingRef.current = true;
      try {
        const id = await run({ type: "purchase.update", documentId: editingDocument.id, dateOnly: true, ...dates }, tr("تم حفظ تعديلات فاتورة الشراء"), undefined, reviewDate);
        if (!id) return;
        resetEditor();
        if (printAfterSave) requestPrint(id);
      } finally { submittingRef.current = false; }
      return;
    }
    if(incomplete)return; try{validateInvoiceDraftAmounts(accounted,"unitPrice")}catch(error){showTransientNotice(translateApiError(locale,error instanceof Error?error.message:tr("مجموع السطر غير صالح")));return}
    if (payment === "note" && !partyId) { supplierRef.current?.focus(); return; }
    if (!warehouseId) { warehouseRef.current?.focus(); return; }
    if (!lines.length) { productSearchRef.current?.focus(); return; }
    if (payment !== "note" && !payment) { paymentRef.current?.focus(); return; }
    if (submittingRef.current) return;
    const approvedDates = editingDocumentId ? {...dates, expectedRevision:editorVersion?.revision} : dates;
    submittingRef.current = true;
    try {
    const wasEditing = Boolean(editingDocumentId);
    const id = await run({ type: wasEditing ? "purchase.update" : "purchase.post", ...approvedDates, documentId: editingDocumentId, partyId, warehouseId, paymentMethod: payment, tenders:state.allocations,lines: accounted.map((line,i) => ({entry:lockPack(data.products.find(p=>p.id===lines[i].productId),lines[i],"unitPrice"),productId: line.productId, quantity: val(line.quantity), unitPrice: val(line.unitPrice), ...invoiceDraftAmountPayload(line,"unitPrice") })) }, wasEditing ? tr("تم حفظ تعديلات فاتورة الشراء") : tr("تم اعتماد فاتورة الشراء"), undefined, reviewDate);
    if (!id) return;
    resetEditor();
    if (printAfterSave) requestPrint(id);
    } finally { submittingRef.current = false; }
  }
  return <section className="transaction-page"><div className="transaction-workspace purchase-workspace">
    <div className="workspace-discovery"><FramedSection title={tr("بحث المنتجات")} className="search-panel"><SearchProducts inputRef={productSearchRef} data={data} query={query} setQuery={setQuery} onPick={pick} mode="purchase" warehouseId={warehouseId} collapseResultsWhenIdle /></FramedSection><InvoiceQuickBrowser title={tr("سجل فواتير الشراء")} docs={historyDocuments} openDoc={id => { const document = data.documents.find(item => item.id === id); if (document) loadDocument(document); }} /></div>
    <FramedSection title={tr("فاتورة الشراء")} className="invoice-card workspace-invoice"><InvoiceEditorToolbar number={editingDocument ? displayDocumentNumber(editingDocument) : String(data.nextDocumentSequences.purchase)} newInvoice={newInvoice} scanner={<BarcodeScanner products={activeProducts(data.products)} onScan={pick} enabled={purchaseScannerEnabled} onEnabledChange={setPurchaseScannerEnabled} />} /><div className={lines.length ? "invoice-preview has-items" : "invoice-preview"}><div className="erp-table-wrap invoice-preview-list"><table className="erp-table invoice-table" aria-label={tr("منتجات فاتورة الشراء")}><colgroup><col style={{width:"38%"}}/><col style={{width:"14%"}}/><col style={{width:"17%"}}/><col style={{width:"19%"}}/><col style={{width:"12%"}}/></colgroup><thead><tr><th>{tr("الاسم")}</th><th>{tr("الكمية")}</th><th>{tr("سعر الشراء")}</th><th>{tr("المجموع")}</th><th>{tr("حذف")}</th></tr></thead><tbody>{details.map(({line, product}) => <tr key={product.id} onClick={() => setSelectedLine(product.id)} className={selectedLine === product.id ? "selected" : ""}><td className="name-cell"><ProductName name={product.name}/></td><td className="num-cell"><MixedQuantity product={product} line={line} field="unitPrice" change={(next:DraftLine)=>setLines(prev=>prev.map(x=>x.productId===next.productId?next:x))}><Num ariaLabel={tr("الكمية")} value={line.quantity} onChange={value => updatePurchaseLine(product, { quantity: value })} /></MixedQuantity></td><td className="num-cell"><span className="price-entry" onBlur={()=>setLines(prev=>prev.map(x=>x.productId===line.productId&&x.priceTouched&&+x.unitPrice>0?lockPack(product,x,"unitPrice"):x))}><Num ariaLabel={tr("السعر")} value={line.unitPrice} onChange={value => updatePurchaseLine(product, { unitPrice: value })} /></span><PriceBasis product={product} line={line} field="unitPrice"/></td><td className="num-cell"><Num className="invoice-line-total-input" ariaLabel={tr("مجموع السطر")} value={line.lineTotal ?? invoiceDraftTotalText(normalizeLine(product,line,"unitPrice"),"unitPrice")} onChange={value=>updatePurchaseLine(product,{lineTotal:value})}/></td><td className="action-cell"><button type="button" className="row-delete" aria-label={tr("ui.deleteItem",{name:product.name})} onClick={event => { event.stopPropagation(); setLines(current => current.filter(item => item.productId !== product.id)); }}><X /></button></td></tr>)}{!details.length && <tr className="invoice-empty-row"><td colSpan={5}>{tr("الفاتورة فارغة")}</td></tr>}</tbody></table></div></div></FramedSection>
    <FramedSection title={tr("الدفع")} className="workspace-checkout purchase-checkout"><div className="checkout-layout"><div className="checkout-body purchase-details"><CompactPaymentSelector draft={tenders} setDraft={setTenders} hasLines={!!lines.length} selectRef={paymentRef} result={state} accounts={data.paymentAccounts} partyId={partyId} partyLabel={tr("المورد")} partyField={<><div className="purchase-supplier" data-requirement-missing={lines.length>0&&payment==="note"&&!partyId?"true":undefined}><SearchableSelect triggerRef={supplierRef} value={partyId} onChange={setPartyId} placeholder={tr("اختر المورد")} searchPlaceholder={tr("ابحث باسم المورد أو رقم الهاتف")} floating allowEmpty={payment !== "note"} options={supplierOptions} /></div>{canCreateSupplier&&<button ref={quickSupplierButton} type="button" className="pos-quick-customer-button" aria-label={tr("إضافة المورد")} title={tr("إضافة المورد")} onClick={() => setQuickSupplier(value => !value)}><Plus /></button>}</>}/><InvoiceAccountingDate day={invoiceDay} onChange={setInvoiceDay} document={editingDocument} />{quickSupplier&&canCreateSupplier && <QuickSupplier nameOnly={cloudInvoiceOnly} anchor={quickSupplierButton} run={run} cancel={() => setQuickSupplier(false)} onDone={id => { setPartyId(id); setQuickSupplier(false); }} />}<CheckoutInvoiceActions printAfterSave={printAfterSave} setPrintAfterSave={setPrintAfterSave} onDelete={deletePurchase} canDelete={!editingDocument||canDeletePurchase} disabled={!editingDocument && !lines.length} /><label data-requirement-missing={lines.length>0&&!warehouseId?"true":undefined}>{tr("مخزن الاستلام")}<SearchableSelect triggerRef={warehouseRef} value={warehouseId} onChange={setWarehouseId} placeholder={tr("اختر المخزن")} searchPlaceholder={tr("ابحث عن مخزن")} floating options={activeWarehouses(data.warehouses).map(w => ({ value: w.id, label: w.name }))} /></label>{canCreateWarehouse&&<button className="link purchase-add-warehouse" onClick={() => setAddingWh(!addingWh)}><Plus />  {tr("إضافة مخزن")}</button>}{addingWh&&canCreateWarehouse && <InlineCreate label={tr("اسم المخزن")} onSave={async name => { await run({ type: "warehouse.create", name }, tr("تمت إضافة المخزن")); setAddingWh(false); }} />}</div><div className="checkout-footer"><div className="total invoice-total"><span>{tr("الإجمالي")}</span><strong>{money(total)}</strong></div>{(editingDocumentId?canEditPurchase:canCreatePurchase)&&<BlockedAction reasons={!dateOnly && lines.length?[...(!warehouseId?[{id:"warehouse",label:tr("مخزن الاستلام")}]:[]),...(payment==="note"&&!partyId?[{id:"supplier",label:tr("المورد")}]:[]),...(state.reason?[{id:"payment",label:tr("وسيلة الدفع")}]:[])]:[]}><button className="primary wide" disabled={!dateOnly && (!warehouseId || !lines.length || incomplete)} onClick={() => void submit()}>{editingDocumentId ? tr("حفظ التعديلات") : tr("إتمام الشراء")}</button></BlockedAction>}</div></div></FramedSection>
  </div></section>;

}
function Expenses({ data, run, openDoc, editRequest, clearEditRequest, registerEditorGuard, canEdit, canDelete }: { data: BootstrapData; run: RunCommand; openDoc: (id: string) => void; editRequest:string|null; clearEditRequest:()=>void; registerEditorGuard: RegisterEditorGuard; canEdit: boolean; canDelete:boolean }) {
  const confirmAction=useAppConfirm(),canCreate=canUseCapability(data.principal,"expenses.create");
  const [title,setTitle]=useSessionDraft("expense-title",""),[amount,setAmount]=useSessionDraft("expense-amount",""),[expenseDateChoice,setDate]=useSessionDraft("expense-date-choice",""),[paymentMethod,setPaymentMethod]=useSessionDraft("expense-payment","");
  const [expenseCategoryId,setExpenseCategoryId]=useSessionDraft("expense-category","");
  const expenseCategories = useMemo(() => new Map((data.expenseCategories ?? []).map(category => [category.id, category])), [data.expenseCategories]);
  const [editingExpenseId,setEditingExpenseId]=useSessionDraft<string|null>("expense-editing-document",null),baseline=useRef("");
  const today=useCurrentShopDay();
  const date=expenseDateChoice || (editingExpenseId ? data.documents.find(row=>row.id===editingExpenseId)?.occurredAt.slice(0,10) ?? "" : today);
  const [historyQuery,setHistoryQuery]=useState(""),[historyFrom,setHistoryFrom,historyTo,setHistoryTo]=useShopRange(today),[historyAllTime,setHistoryAllTime]=useState(false);
  const accounts=data.paymentAccounts,accountName=(id:string|null)=>data.paymentAccounts.find(a=>a.id===id||a.code===id)?.name??"—";
  const snapshot=()=>JSON.stringify({title,amount,date,paymentMethod,expenseCategoryId}),dirty=()=>editingExpenseId?snapshot()!==baseline.current:Boolean(title.trim()||amount||paymentMethod||expenseCategoryId);
  const resetEditor=()=>{for(const key of ["expense-title","expense-amount","expense-date","expense-date-choice","expense-payment","expense-category"])sessionStorage.removeItem(`conta:${key}`);setExpenseCategoryId("");setTitle("");setAmount("");setDate("");setPaymentMethod("");setEditingExpenseId(null);baseline.current=""};
  useEffect(()=>{registerEditorGuard({isEditing:()=>Boolean(editingExpenseId)||dirty(),isDirty:dirty,discard:resetEditor});return()=>registerEditorGuard(null)});
  const loadExpense=(document:DocumentRecord)=>{if(!canEdit||document.ownerId||document.legacyKey||document.status!=="posted"){openDoc(document.id);return}const values={title:document.title??"",amount:String(document.total),date:document.occurredAt.slice(0,10),paymentMethod:document.paymentMethod??"",expenseCategoryId:document.expenseCategoryId??""};setExpenseCategoryId(values.expenseCategoryId);setTitle(values.title);setAmount(values.amount);setDate(values.date);setPaymentMethod(values.paymentMethod);setEditingExpenseId(document.id);baseline.current=JSON.stringify(values)};
  // Parent source navigation deliberately replaces the editor with the selected expense.
  // eslint-disable-next-line react-hooks/exhaustive-deps
  useEffect(()=>{const document=editRequest?data.documents.find(item=>item.id===editRequest&&item.kind==="expense"):null;if(document){loadExpense(document);clearEditRequest()}},[editRequest]);
  const cancelEdit=async()=>{if(!dirty()||await confirmAction({message:tr("لديك تعديلات غير محفوظة. هل تريد إلغاء التعديل؟")}))resetEditor()};
  const filters=():ExpenseHistoryFilters=>({query:historyQuery,from:historyFrom,to:historyTo,allTime:historyAllTime}),applyExpenseFilters=(next:ExpenseHistoryFilters)=>{setHistoryQuery(next.query);setHistoryFrom(next.from);setHistoryTo(next.to);setHistoryAllTime(next.allTime)};
  const expenses=data.documents.filter(d=>d.kind==="expense"&&d.status==="posted"),expenseDocs=historyQuery.trim()?rankExpenseDocuments(expenses,historyQuery):filterDocumentsByDate(expenses,historyFrom,historyTo,historyAllTime);
  const expenseColumns=useMemo(()=>[{key:"number",type:"number" as const,get:(d:DocumentRecord)=>displayDocumentNumber(d)},{key:"date",type:"date" as const,get:(d:DocumentRecord)=>d.occurredAt},{key:"title",type:"text" as const,get:(d:DocumentRecord)=>d.title},{key:"category",type:"text" as const,get:(d:DocumentRecord)=>expenseCategories.get(d.expenseCategoryId??"")?.name??d.expenseCategoryName??tr("بدون فئة")},{key:"total",type:"money" as const,get:(d:DocumentRecord)=>d.total},{key:"payment",type:"text" as const,get:(d:DocumentRecord)=>data.paymentAccounts.find(account=>account.id===d.paymentMethod||account.code===d.paymentMethod)?.name??"—"}],[data.paymentAccounts,expenseCategories]),{sort:expenseSort,sortedRows:sortedExpenses,toggle:toggleExpenseSort}=useSortableRows(expenseDocs,expenseColumns);
  const submit=async(event:React.FormEvent)=>{event.preventDefault();if(editingExpenseId?!canEdit:!canCreate)return;await run({type:editingExpenseId?"expense.update":"expense.post",...(editingExpenseId?{documentId:editingExpenseId}:{}),title,amount:val(amount),...(editingExpenseId||expenseDateChoice?{occurredAt:date}:{useSaveDay:true}),paymentMethod,expenseCategoryId},editingExpenseId?tr("تم حفظ تعديل المصروف"):tr("تم تسجيل المصروف"),resetEditor)};
  const removeExpense=async()=>{if(!editingExpenseId)return;const document=data.documents.find(item=>item.id===editingExpenseId);if(!document)return;if(!await confirmAction({message:tr("expense.deleteConfirm",{number:displayDocumentNumber(document)}),confirmLabel:tr("حذف الفاتورة"),tone:"danger"}))return;await run({type:"expense.void",documentId:editingExpenseId},tr("تم حذف فاتورة المصروف"),resetEditor)};
  return <section className="expense-workspace workspace-page"><div className="expense-grid">
    <FramedSection title={editingExpenseId?tr("تعديل المصروف"):tr("مصروف جديد")} className="expense-form"><form className="expense-form-body" onSubmit={submit}><div className="expense-fields"><label>{tr("عنوان المصروف")}<input required value={title} onChange={e=>setTitle(e.target.value)}/></label><label data-requirement-missing={Boolean(title.trim())&&val(amount)<=0?"true":undefined}>{tr("المبلغ")}<Num value={amount} onChange={setAmount}/></label><label data-requirement-missing={Boolean(title.trim())&&!date?"true":undefined}>{tr("تاريخ المصروف")}<input required dir="ltr" type="date" value={date} onChange={e=>setDate(!editingExpenseId && e.target.value===today ? "" : e.target.value)}/></label><div className="expense-payment-row"><label data-requirement-missing={Boolean(title.trim())&&!paymentMethod?"true":undefined}>{tr("وسيلة الدفع")}<PaymentAccountSelect required accounts={accounts} activeOnly preserveSelected={Boolean(editingExpenseId)} value={paymentMethod} onChange={setPaymentMethod}/></label><ExpenseCategorySelect categories={data.expenseCategories??[]} value={expenseCategoryId} onChange={setExpenseCategoryId} run={run} canCreate={canCreate} canEdit={canEdit} canDelete={canDelete} retainedCategoryId={editingExpenseId?data.documents.find(document=>document.id===editingExpenseId)?.expenseCategoryId??undefined:undefined}/><div className="expense-edit-actions"><BlockedAction reasons={title.trim()?[...(val(amount)<=0?[{id:"amount",label:tr("مبلغ صحيح")}]:[]),...(!date?[{id:"date",label:tr("التاريخ")}]:[]),...(!paymentMethod?[{id:"payment",label:tr("وسيلة الدفع")}]:[])]:[]}>{(editingExpenseId?canEdit:canCreate)&&<button className="primary expense-save" disabled={!title||!amount||!date||!paymentMethod}>{editingExpenseId?tr("حفظ التعديل"):tr("حفظ الفاتورة")}</button>}</BlockedAction>{editingExpenseId&&<button type="button" className="soft expense-cancel" onClick={cancelEdit}>{tr("إلغاء التعديل")}</button>}{editingExpenseId&&canDelete&&<button type="button" className="danger expense-delete" onClick={()=>void removeExpense()}>{tr("حذف الفاتورة")}</button>}</div></div></div></form></FramedSection>
    <FramedSection title={tr("سجل المصاريف")} className="expense-history"><div className="expense-history-filters"><CompactSearch value={historyQuery} onChange={q=>applyExpenseFilters(expenseSearchMode(filters(),q))} placeholder={tr("بحث بالعنوان أو رقم المستند")}/><CompactDateRange from={historyFrom} to={historyTo} allTime={historyAllTime&&!historyQuery.trim()} onAllTime={()=>applyExpenseFilters(expenseAllTimeMode())} onFromChange={v=>applyExpenseFilters(expenseDateMode(filters(),"from",v))} onToChange={v=>applyExpenseFilters(expenseDateMode(filters(),"to",v))}/></div><div className="erp-table-wrap expense-scroll"><table className="erp-table" aria-label={tr("سجل المصاريف")}><thead><tr><SortableTableHeader column="number" label={tr("رقم المستند")} sort={expenseSort} toggle={toggleExpenseSort}/><SortableTableHeader column="date" label={tr("التاريخ")} sort={expenseSort} toggle={toggleExpenseSort}/><SortableTableHeader column="title" label={tr("العنوان")} sort={expenseSort} toggle={toggleExpenseSort}/><SortableTableHeader column="category" label={tr("فئة المصروف")} sort={expenseSort} toggle={toggleExpenseSort}/><SortableTableHeader column="total" label={tr("المبلغ")} sort={expenseSort} toggle={toggleExpenseSort}/><SortableTableHeader column="payment" label={tr("وسيلة الدفع")} sort={expenseSort} toggle={toggleExpenseSort}/></tr></thead><tbody>{sortedExpenses.map(document=><tr key={document.id} onClick={()=>openDoc(document.id)}><td dir="ltr">{displayDocumentNumber(document)}</td><td>{formatOperationDay(document)}</td><td className="name-cell">{document.title??tr("مصروف")}</td><td>{expenseCategories.get(document.expenseCategoryId??"")?.name??document.expenseCategoryName??tr("بدون فئة")}</td><td className="num-cell">{money(document.total)}</td><td>{accountName(document.paymentMethod)}</td></tr>)}{!expenseDocs.length&&<tr><td colSpan={6}>{tr("لا توجد فواتير مطابقة")}</td></tr>}</tbody></table></div></FramedSection>
  </div></section>;
}

type SummaryBreakdownRow={id:string;label:string;meta?:string;value:number;tone?:MoneyTone;source?:SummarySourceTarget;openDetail?:()=>void;uncertain?:boolean};
type SummaryBreakdownGroup={id:string;label:string;rows:SummaryBreakdownRow[];action?:()=>void;actionLabel?:string};
type SummaryBreakdown={title:string;total:number;rows:SummaryBreakdownRow[];groups?:SummaryBreakdownGroup[];tone?:MoneyTone;compact?:boolean;uncertain?:boolean};
const reportAccountRoles = ["employee", "customer", "supplier", "trader"] as const;
const reportAccountLabel = (role: unknown) => tr(role === "employee" ? "عامل" : role === "customer" ? "عميل" : role === "trader" ? "تاجر" : "مورد");
const reportAccountGroupLabel = (role: unknown) => tr(role === "employee" ? "العمال" : role === "customer" ? "العملاء" : role === "trader" ? "التجار" : "الموردون");
function orderedReportAccounts(rows: ReportResponse["parties"]) {
  const rank = (role: unknown) => reportAccountRoles.indexOf(role as typeof reportAccountRoles[number]);
  return [...(rows ?? [])].sort((a, b) => rank(a.partyType) - rank(b.partyType) || String(a.name ?? "").localeCompare(String(b.name ?? "")));
}
function ReportGroupHeader({ label, count, expanded, bodyId, toggle, columns, action, actionLabel }: {
  label: string; count: number; expanded: boolean; bodyId: string; toggle: () => void; columns: number;
  action?: () => void; actionLabel?: string;
}) {
  return <tr className="invoice-group-row"><th colSpan={columns} scope="rowgroup"><div className="report-group-heading">
    <button type="button" className="report-group-toggle" aria-expanded={expanded} aria-controls={bodyId} onClick={toggle}>
      <ChevronDown aria-hidden="true"/><span>{label}</span><small>({number(count)})</small>
    </button>
    {action && <button type="button" className="report-group-action" onClick={action}>{actionLabel}</button>}
  </div></th></tr>;
}
function OverviewAccounts({ rows, openSource, canOpenEmployees }: {
  rows: ReportResponse["parties"];
  openSource: (target: SummarySourceTarget) => void;
  canOpenEmployees: boolean;
}) {
  const [expanded, setExpanded] = useState<Record<string, boolean>>({});
  const tableId = useId();
  const ordered = orderedReportAccounts(rows);
  return <div className="erp-table-wrap overview-account-groups"><table className="erp-table overview-account-table report-group-table">
    <thead><tr><th>{tr("اسم الحساب")}</th><th>{tr("مستحق له")}</th><th>{tr("مستحق عليه")}</th></tr></thead>
    {reportAccountRoles.map(role => {
    const accounts = ordered.filter(account => account.partyType === role);
    const bodyId = `${tableId}-${role}`;
    return <Fragment key={role}><tbody><ReportGroupHeader label={reportAccountGroupLabel(role)} count={accounts.length}
      expanded={Boolean(expanded[role])} bodyId={bodyId} columns={3} toggle={() => setExpanded(current => ({ ...current, [role]: !current[role] }))}/></tbody>
      <tbody id={bodyId} hidden={!expanded[role]}>{accounts.map(account => {
          const employee = role === "employee";
          const source: SummarySourceTarget = employee
            ? { kind: "employee", employeeId: String(account.employeeId ?? account.partyId ?? account.id) }
            : { kind: "party", partyId: String(account.partyId ?? account.id) };
          return <tr key={String(account.id)}>
            <td>{!employee || canOpenEmployees ? <button type="button" className="summary-source-link" onClick={()=>openSource(source)}>{account.name}</button> : account.name}</td>
            <td className="num-cell">{reportNumber(account.payable) > 0 ? <MoneyValue value={reportNumber(account.payable)} tone="negative"/> : "—"}</td>
            <td className="num-cell">{reportNumber(account.receivable) > 0 ? <MoneyValue value={reportNumber(account.receivable)} tone="positive"/> : "—"}</td>
          </tr>;
        })}{!accounts.length && <tr><td colSpan={3}>{tr("لا توجد حركات")}</td></tr>}</tbody></Fragment>;
  })}<tfoot><tr><th>{tr("المجموع")}</th><th className="num-cell"><MoneyValue value={ordered.reduce((sum,account)=>sum+reportNumber(account.payable),0)} tone="negative"/></th><th className="num-cell"><MoneyValue value={ordered.reduce((sum,account)=>sum+reportNumber(account.receivable),0)} tone="positive"/></th></tr></tfoot></table></div>;
}
function handleModalKeyboard(event:ReactKeyboardEvent<HTMLDivElement>,close:()=>void){
  if(event.key==="Escape"){event.preventDefault();close();return}
  if(event.key!=="Tab")return;
  const controls=[...event.currentTarget.querySelectorAll<HTMLElement>('button:not(:disabled), input:not(:disabled), select:not(:disabled), textarea:not(:disabled), summary, [tabindex="0"]')].filter(control=>control.getClientRects().length>0);
  if(!controls.length)return;
  const first=controls[0],last=controls.at(-1);
  if((event.shiftKey&&document.activeElement===first)||(!event.shiftKey&&document.activeElement===last)){event.preventDefault();(event.shiftKey?last:first)?.focus()}
}
type OutputChoice="printer"|"pdf"|"excel";
function exportFileBase(title:string){return `${title.replace(/[<>:"/\\|?*]/g," ").replace(/\s+/g," ").trim()||"export"}-${localBusinessDay()}`}
function presentationExcelSheets(presentation:OfficialPresentation,branding:InvoiceBrandingSettings):ExcelSheet[]{const rows:Array<Array<string|number>>=[[branding.storeName],[presentation.title],[],[tr("البيان"),tr("القيمة")],...presentation.meta.map(([label,value])=>[label,value])];if(presentation.columns?.length){rows.push([],presentation.columns,...(presentation.rows??[]))}if(presentation.totals?.length)rows.push([],[tr("المجموع"),""],...presentation.totals.map(([label,value])=>[label,value]));return[{name:presentation.title,rows}]}
function OutputChoiceDialog({title,busy,close,onChoose}:{title:string;busy:boolean;close:()=>void;onChoose:(choice:OutputChoice)=>void|Promise<void>}){
  return createPortal(<div className="modal-overlay output-choice-overlay" role="dialog" aria-modal="true" aria-label={tr("خيارات الإخراج")} onKeyDown={event=>handleModalKeyboard(event,close)}><div className="modal-card output-choice-dialog"><div className="output-choice-head"><div><small>{tr("خيارات الإخراج")}</small><h2>{title}</h2></div><button type="button" className="icon" disabled={busy} aria-label={tr("إغلاق")} onClick={close}><X/></button></div><div className="output-choice-grid"><button type="button" className="output-choice-card primary-choice" disabled={busy} autoFocus onClick={()=>void onChoose("printer")}><Printer/><span><strong>{tr("الطباعة بالطابعة")}</strong><small>{tr("استخدام الطابعة وإعدادات الطباعة الحالية")}</small></span></button><button type="button" className="output-choice-card" disabled={busy} onClick={()=>void onChoose("pdf")}><span className="output-choice-file-icon">PDF</span><span><strong>{tr("حفظ PDF")}</strong><small>{tr("إنشاء ملف PDF مباشرة دون طابعة")}</small></span></button><button type="button" className="output-choice-card" disabled={busy} onClick={()=>void onChoose("excel")}><span className="output-choice-file-icon">XLSX</span><span><strong>{tr("تصدير Excel")}</strong><small>{tr("إنشاء ملف Excel قابل للفرز والتحليل")}</small></span></button></div>{busy&&<div className="output-choice-busy">{tr("جاري تجهيز الملف…")}</div>}</div></div>,document.body)
}
function SummaryBreakdownDialog({detail,close,openSource}:{detail:SummaryBreakdown;close:()=>void;openSource?:(target:SummarySourceTarget)=>void}){
  const [expanded, setExpanded] = useState<Record<string, boolean>>({});
  const tableId = useId();
  const tone=(value:number,override?:MoneyTone):MoneyTone=>override??detail.tone??(value>0?"positive":value<0?"negative":"neutral");
  const openRow = (row: SummaryBreakdownRow) => {
    close();
    if (row.openDetail) row.openDetail();
    else if (row.source) openSource?.(row.source);
  };
  const amount = (row: SummaryBreakdownRow) => row.uncertain
    ? <span className="report-cost-unknown">{tr("ac.unknown")}</span>
    : <MoneyValue value={row.value} tone={tone(row.value,row.tone)}/>;
  return createPortal(<div className="modal-overlay" role="dialog" aria-modal="true" aria-label={detail.title} onKeyDown={event=>handleModalKeyboard(event,close)}>
    <div className={"modal-card summary-breakdown-modal"+(detail.compact?" summary-breakdown-compact":"")}>
      <div className="summary-breakdown-head"><div><small>{tr("البيان")}</small><h2>{detail.title}</h2></div><button type="button" className="icon" autoFocus aria-label={tr("إغلاق")} onClick={close}><X/></button></div>
      <div className="erp-table-wrap summary-breakdown-table"><table className="erp-table report-group-table"><thead><tr><th>{tr("البيان")}</th><th>{tr("المبلغ")}</th></tr></thead>
        {detail.groups ? detail.groups.map(group => {
          const bodyId = `${tableId}-${group.id}`;
          return <Fragment key={group.id}><tbody><ReportGroupHeader label={group.label} count={group.rows.length}
            expanded={Boolean(expanded[group.id])} bodyId={bodyId} columns={2} toggle={() => setExpanded(current => ({ ...current, [group.id]: !current[group.id] }))}
            action={group.action} actionLabel={group.actionLabel}/></tbody>
            <tbody id={bodyId} hidden={!expanded[group.id]}>{group.rows.map(row => <tr key={row.id}><td>
              {row.openDetail || row.source && openSource ? <button type="button" className="summary-source-link" onClick={() => openRow(row)}>{row.label}</button> : row.label}
            </td><td className="num-cell">{amount(row)}</td></tr>)}{!group.rows.length && <tr><td colSpan={2}>{tr("لا توجد حركات")}</td></tr>}</tbody></Fragment>;
        }) : <tbody>{detail.rows.map(row=><tr key={row.id}><td><div className="summary-breakdown-label"><strong>{row.label}</strong>{row.meta&&<small className="summary-breakdown-note">{row.meta}</small>}{(row.openDetail||row.source&&openSource)&&<button type="button" className="summary-source-link" onClick={()=>openRow(row)}>{tr("الانتقال إلى المصدر")}</button>}</div></td><td className="num-cell">{amount(row)}</td></tr>)}</tbody>}
        <tfoot><tr><th>{tr("المجموع")}</th><th className="num-cell">{detail.uncertain?<span className="report-cost-unknown">{tr("ac.unknown")}</span>:<MoneyValue value={detail.total} tone={tone(detail.total)} className="financial-amount-summary"/>}</th></tr></tfoot>
      </table></div>
    </div>
  </div>,document.body);
}
type FinancialDetail = {kind?:string;type:string;direction?:"in"|"out";occurredAt:string;businessDate?:string;operationDateVersion?:1;recordedAt?:string|null;amount:number;reference:string;note?:string|null;from?:string;to?:string;account?:string;balanceBefore?:number;balanceAfter?:number};
function useBankScope(){const today=useCurrentShopDay(),[draftFrom,setDraftFrom,draftTo,setDraftTo]=useShopRange(today),[period,setPeriod]=useShopPeriod(today);const resetAllFilters=()=>{setDraftFrom("");setDraftTo("");setPeriod(null)};const commit=()=>{const issue=validateRequiredDateRange(draftFrom,draftTo);if(issue){showTransientNotice(dateRangeIssueMessage(issue));return}setDraftFrom(draftFrom);setDraftTo(draftTo);setPeriod({from:draftFrom,to:draftTo})};return {draftFrom,draftTo,setDraftFrom,setDraftTo,period,commit,all:resetAllFilters}}
function isFinancialBalanceCorrection(kind?:string){return kind==="opening-balance"||kind==="opening-balance-correction"||kind==="balance-correction"}
function buildFinancialPresentation(detail:FinancialDetail):OfficialPresentation{const transfer=(!!detail.from&&!!detail.to)||detail.kind==="transfer-in"||detail.kind==="transfer-out",correction=isFinancialBalanceCorrection(detail.kind),deposit=detail.kind==="manual-deposit",withdrawal=detail.kind==="manual-withdrawal",title=transfer?tr("سند تحويل بين الحسابات"):correction?tr("سند تصحيح رصيد"):deposit?tr("سند إيداع"):withdrawal?tr("سند سحب"):tr("سند عملية مالية");return{title,meta:[[tr("المرجع"),detail.reference],[tr("invoice.accountingDate"),formatFinancialAccountingDay(detail)],[tr("invoice.actualRecordedAt"),formatKnownRecordingTime(detail.recordedAt===undefined&&detail.operationDateVersion===1?detail.occurredAt:detail.recordedAt)??"—"],...(detail.account?[[tr("الحساب"),detail.account]] as Array<[string,string]>:[]),...(detail.from?[[tr("من الحساب"),detail.from]] as Array<[string,string]>:[]),...(detail.to?[[tr("إلى الحساب"),detail.to]] as Array<[string,string]>:[]),...(detail.balanceBefore!=null?[[tr("الرصيد قبل"),money(detail.balanceBefore)]] as Array<[string,string]>:[]),...(detail.balanceAfter!=null?[[tr("الرصيد بعد"),money(detail.balanceAfter)]] as Array<[string,string]>:[]),...(detail.note?[[correction?tr("السبب"):tr("البيان"),detail.note]] as Array<[string,string]>:[])],totals:[[correction?tr("مقدار التغيير"):tr("المبلغ"),money(detail.amount)]],tone:transfer||correction?"neutral":deposit?"positive":withdrawal?"negative":"neutral"}}
function FinancialOperationDetail({detail,close,branding}:{detail:FinancialDetail;close:()=>void;branding:InvoiceBrandingSettings}){
  const presentation=buildFinancialPresentation(detail),tone:MoneyTone=detail.kind==="manual-deposit"?"positive":detail.kind==="manual-withdrawal"?"negative":"neutral",{locale}=useI18n(),[outputOpen,setOutputOpen]=useState(false),[outputBusy,setOutputBusy]=useState(false);
  const runOutput=async(choice:OutputChoice)=>{if(outputBusy)return;setOutputOpen(false);setOutputBusy(true);try{const base=exportFileBase(presentation.title);if(choice==="printer")await printPreparedDocument(await loadPrintSettings(),false);else if(choice==="pdf"){const saved=await savePreparedDocumentPdf(await loadPrintSettings(),base);if(!saved.ok&&!saved.canceled)throw new Error(saved.error||"pdf-export-failed")}else{const saved=await saveExcelFile(base,createXlsx(presentationExcelSheets(presentation,branding)));if(!saved.ok&&!saved.canceled)throw new Error(saved.error||"xlsx-export-failed")}}catch{showTransientNotice(locale==="ar"?"تعذر تجهيز الإخراج.":"Échec de la préparation de l’export.")}finally{setOutputBusy(false)}};
  return createPortal(<div className="modal-overlay" role="dialog" aria-modal="true"><div className="official-document-viewer">{outputOpen&&<OutputChoiceDialog title={presentation.title} busy={outputBusy} close={()=>setOutputOpen(false)} onChoose={runOutput}/>}<section className="official-document-layout"><div className="official-document-toolbar"><button className="back" onClick={close}>{tr("← العودة")}</button><button className="soft" disabled={outputBusy} onClick={()=>setOutputOpen(true)}><Printer/>  {tr("طباعة")}</button></div><div className="official-document-scroll financial-operation-detail no-print"><dl><dt>{tr("المرجع")}</dt><dd>{detail.reference}</dd><dt>{tr("التاريخ")}</dt><dd>{formatOperationDateTime(detail)}</dd>{detail.account&&<><dt>{tr("الحساب")}</dt><dd>{detail.account}</dd></>}{detail.from&&<><dt>{tr("من الحساب")}</dt><dd>{detail.from}</dd></>}{detail.to&&<><dt>{tr("إلى الحساب")}</dt><dd>{detail.to}</dd></>}<dt>{tr("المبلغ")}</dt><dd><MoneyValue value={detail.amount} tone={tone}/></dd>{detail.balanceBefore!=null&&<><dt>{tr("الرصيد قبل")}</dt><dd><MoneyValue value={detail.balanceBefore}/></dd></>}{detail.balanceAfter!=null&&<><dt>{tr("الرصيد بعد")}</dt><dd><MoneyValue value={detail.balanceAfter}/></dd></>}{detail.balanceBefore!=null&&detail.balanceAfter!=null&&<><dt>{tr("مقدار التصحيح")}</dt><dd><MoneyValue value={detail.balanceAfter-detail.balanceBefore} tone={(detail.balanceAfter-detail.balanceBefore)>0?"positive":(detail.balanceAfter-detail.balanceBefore)<0?"negative":"neutral"}/></dd></>}{detail.note&&<><dt>{tr(isFinancialBalanceCorrection(detail.kind)?"السبب":"البيان")}</dt><dd className="movement-statement-note">{detail.note}</dd></>}</dl></div>{createPortal(<div className="document-print-portal"><OfficialRecordSheet presentation={presentation} branding={branding}/></div>,document.body)}</section></div></div>,document.body)
}
function Banks({ data, run, openDoc, openSource, tab, sourceRequest, clearSourceRequest, registerEditorGuard, prepareEditorReplacement }: { data: BootstrapData; run: RunCommand; openDoc:(id:string)=>void; openSource:(target:SummarySourceTarget)=>void; tab:BankTab; sourceRequest:BankSourceRequest|null; clearSourceRequest:()=>void; registerEditorGuard:RegisterEditorGuard; prepareEditorReplacement:()=>Promise<boolean> }) {
  const {locale}=useI18n(),confirmAction=useAppConfirm();
  const [editing,setEditing]=useState<PaymentAccount|null>(null),[detail,setDetail]=useState<FinancialDetail|null>(null),[summaryDetail,setSummaryDetail]=useState<SummaryBreakdown|null>(null),[showArchived,setShowArchived]=useState(false),[editingTransferId,setEditingTransferId]=useState<string|null>(null),[editingAdjustmentId,setEditingAdjustmentId]=useState<string|null>(null);
  const [transferFrom,setTransferFrom]=useState(""),[transferTo,setTransferTo]=useState(""),[amount,setAmount]=useState(""),[note,setNote]=useState("");
  const [transferDay, setTransferDay] = useState("");
  const [adjustmentDay, setAdjustmentDay] = useState("");
  const [accountFilter,setAccountFilter]=useState(""),[typeFilter,setTypeFilter]=useState(""),movementScope=useBankScope();
  const [transferFromFilter,setTransferFromFilter]=useState(""),[transferToFilter,setTransferToFilter]=useState(""),transferScope=useBankScope();
  const [adjustmentAccount,setAdjustmentAccount]=useState(""),[adjustmentDirection,setAdjustmentDirection]=useState<"deposit"|"withdrawal">("deposit"),[adjustmentAmount,setAdjustmentAmount]=useState(""),[adjustmentNote,setAdjustmentNote]=useState(""),[adjustmentFilter,setAdjustmentFilter]=useState(""),[adjustmentType,setAdjustmentType]=useState(""),adjustmentScope=useBankScope();
  const accountsByReference = useMemo(() => paymentAccountsByReference(data.paymentAccounts), [data.paymentAccounts]);
  const active=useMemo(()=>activePaymentAccounts(data.paymentAccounts),[data.paymentAccounts]),visibleAccounts=useMemo(()=>data.paymentAccounts.filter(account=>account.isArchived!==true),[data.paymentAccounts]),archived=useMemo(()=>data.paymentAccounts.filter(account=>account.isArchived===true),[data.paymentAccounts]),name=useCallback((id:string)=>accountsByReference.get(id)?.name??id,[accountsByReference]);
  const movementLabels=useMemo<Record<string,string>>(()=>({sale:tr("بيع"),purchase:tr("شراء"),expense:tr("مصروف"),"employee-payment":tr("حركة حساب عامل"),"party-receipt":tr("استلام من طرف"),"party-payment":tr("دفع لطرف"),"transfer-in":tr("تحويل داخل"),"transfer-out":tr("تحويل خارج"),"manual-deposit":tr("إيداع"),"manual-withdrawal":tr("سحب"),"opening-balance":tr("رصيد بداية"),"opening-balance-correction":tr("تصحيح رصيد البداية"),"balance-correction":tr("تصحيح رصيد سابق")}),[locale]);
  const summaryMovementLabels=useMemo<Record<string,string>>(()=>({...movementLabels,"party-receipt:customer":tr("دفع لنا العميل"),"party-receipt:supplier":tr("دفع لنا المورد"),"party-payment:customer":tr("دفعنا للعميل"),"party-payment:supplier":tr("دفعنا للمورد"),"party-receipt:trader":tr("استلام من التاجر"),"party-payment:trader":tr("دفع للتاجر"),"party-receipt:unknown":tr("استلام من طرف"),"party-payment:unknown":tr("دفع لطرف")}),[movementLabels,locale]);
  const resetMovementFilters=()=>{movementScope.all();setAccountFilter("");setTypeFilter("")},resetTransferFilters=()=>{transferScope.all();setTransferFromFilter("");setTransferToFilter("")},resetAdjustmentFilters=()=>{adjustmentScope.all();setAdjustmentFilter("");setAdjustmentType("")};
  const operationalMovements=useMemo(()=>tab==="movements"||tab==="adjustment"?data.financialMovements.filter(m=>!["opening-balance","opening-balance-correction"].includes(m.type)):[],[data.financialMovements,tab]);
  const movements=useMemo(()=>tab==="movements"?filterFinancialMovements(operationalMovements,movementScope.period,accountFilter,typeFilter,accountsByReference):[],[tab,operationalMovements,movementScope.period,accountFilter,typeFilter,accountsByReference]);
  const accountSummary=useMemo(()=>bankScopeMetrics(data.paymentAccounts,data.financialMovements,data.parties),[data.paymentAccounts,data.financialMovements,data.parties]);
  const buildAccountBreakdown=()=>bankScopeBreakdown(data.paymentAccounts,data.financialMovements,data.parties);
  const movementSummarySource=(kind:string):SummarySourceTarget|undefined=>{
    if(kind==="sale")return{kind:"report",reportType:"sales",period:null};
    if(kind==="purchase")return{kind:"report",reportType:"purchases",period:null};
    if(kind==="expense")return{kind:"report",reportType:"expenses",period:null};
    if(kind==="party-receipt:customer"||kind==="party-payment:customer")return{kind:"view",view:"customers"};
    if(kind==="party-receipt:supplier"||kind==="party-payment:supplier")return{kind:"view",view:"suppliers"};
    if (kind === "party-receipt:trader" || kind === "party-payment:trader") return { kind: "view", view: "traders" };
    if(kind==="manual-deposit"||kind==="manual-withdrawal")return{kind:"view",view:"banks",bankTab:"adjustment"};
    return undefined;
  };
  const movementSummaryDetail=(direction:"in"|"out"):SummaryBreakdown=>{const breakdown=buildAccountBreakdown(),source=direction==="in"?breakdown.income:breakdown.expenses,tone:MoneyTone=direction==="in"?"positive":"negative";return{title:direction==="in"?tr("إجمالي المداخيل"):tr("إجمالي المصاريف"),total:direction==="in"?accountSummary.income:accountSummary.expenses,tone,rows:source.map(row=>({id:`${direction}-${row.kind}`,label:summaryMovementLabels[row.kind]??row.kind,value:row.value,tone,source:movementSummarySource(row.kind)}))}};
  const accountBalanceDetail=():SummaryBreakdown=>{const breakdown=buildAccountBreakdown();return{title:tr("إجمالي الأرصدة الحالية"),total:accountSummary.currentBalance,rows:breakdown.accounts.map(account=>({id:`account-${account.id}`,label:account.name,meta:account.isActive?tr("نشط"):tr("متوقف"),value:account.value,source:{kind:"view",view:"banks",bankTab:"accounts"}}))}};
  const debtDetail=(side:"owedToUs"|"weOwe"):SummaryBreakdown=>{const breakdown=buildAccountBreakdown(),tone:MoneyTone=side==="owedToUs"?"positive":"negative";return{title:side==="owedToUs"?tr("إجمالي المستحق لنا"):tr("إجمالي المستحق علينا"),total:accountSummary[side],tone,compact:true,rows:breakdown.parties.map(party=>({id:`${side}-${party.id}`,label:party.name,meta:`${reportAccountLabel(party.partyType)}${party.isArchived?` · ${tr("مؤرشف")}`:""}`,value:party[side],tone,source:{kind:"party",partyId:party.id}}))}};
  const transfers=useMemo(()=>tab==="transfers"?filterTransfers(data.accountTransfers,transferScope.period,transferFromFilter,transferToFilter):[],[tab,data.accountTransfers,transferScope.period,transferFromFilter,transferToFilter]);
  const adjustments=useMemo(()=>tab==="adjustment"?filterFinancialMovements(operationalMovements,adjustmentScope.period,adjustmentFilter,"",accountsByReference).filter(row=>["manual-deposit","manual-withdrawal"].includes(row.type)&&(!adjustmentType||row.type===adjustmentType)):[],[tab,operationalMovements,adjustmentScope.period,adjustmentFilter,adjustmentType,accountsByReference]);
  const movementColumns=useMemo(()=>[{key:"date",type:"text" as const,get:operationDateSortKey},{key:"type",type:"text" as const,get:(m:BootstrapData["financialMovements"][number])=>movementLabels[financialMovementKind(m.type)]??m.type},{key:"statement",type:"text" as const,get:(m:BootstrapData["financialMovements"][number])=>movementStatement(m)},{key:"account",type:"text" as const,get:(m:BootstrapData["financialMovements"][number])=>name(m.paymentMethod)},{key:"amount",type:"money" as const,get:(m:BootstrapData["financialMovements"][number])=>m.direction==="in"?m.amount:-m.amount},{key:"document",type:"text" as const,get:(m:BootstrapData["financialMovements"][number])=>m.documentNumber}],[movementLabels,name]),{sort:movementSort,sortedRows:sortedMovements,toggle:toggleMovementSort}=useSortableRows(movements,movementColumns);
  const transferColumns=useMemo(()=>[{key:"date",type:"text" as const,get:operationDateSortKey},{key:"from",type:"text" as const,get:(t:BootstrapData["accountTransfers"][number])=>name(t.fromAccountId)},{key:"to",type:"text" as const,get:(t:BootstrapData["accountTransfers"][number])=>name(t.toAccountId)},{key:"amount",type:"money" as const,get:(t:BootstrapData["accountTransfers"][number])=>t.amount},{key:"reference",type:"text" as const,get:(t:BootstrapData["accountTransfers"][number])=>t.number}],[name]),{sort:transferSort,sortedRows:sortedTransfers,toggle:toggleTransferSort}=useSortableRows(transfers,transferColumns);
  const {sort:adjustmentSort,sortedRows:sortedAdjustments,toggle:toggleAdjustmentSort}=useSortableRows(adjustments,movementColumns);
  const inspectMovement=(movement:BootstrapData["financialMovements"][number])=>{const kind=financialMovementKind(movement.type),documentBacked=["sale","purchase","expense","employee-payment","party-receipt","party-payment","manual-deposit","manual-withdrawal","transfer-in","transfer-out"].includes(kind),documentVisible=Boolean(movement.documentId&&data.documents.some(document=>document.id===movement.documentId));if(documentBacked&&documentVisible){void openDoc(movement.documentId);return}setDetail({kind,type:movementLabels[kind]?tr(movementLabels[kind] as MessageKey):movement.type,direction:movement.direction,occurredAt:movement.occurredAt,businessDate:movement.businessDate,operationDateVersion:movement.operationDateVersion,recordedAt:movement.recordedAt,amount:movement.amount,reference:movement.documentNumber,note:movement.note??movement.reason,account:name(movement.paymentMethod),balanceBefore:movement.balanceBefore,balanceAfter:movement.balanceAfter})};
  const noteClauses=[accountFilter&&name(accountFilter),typeFilter&&(movementLabels[typeFilter]??typeFilter),movementScope.period&&`${tr("من")} ${movementScope.period.from||tr("البداية")} ${tr("إلى")} ${movementScope.period.to||tr("النهاية")}`].filter(Boolean).join(" · ");
  const selectedAccountIncome = tab === "movements" && accountFilter
    ? bankScopeMetrics([], movements, []).income
    : null;
  const splitPanel=tab==="transfers"||tab==="adjustment";
  const canAccountCreate=canUseCapability(data.principal,"banks.create"),canAccountEdit=canUseCapability(data.principal,"banks.edit"),canAccountDelete=canUseCapability(data.principal,"banks.delete"),canTransferCreate=canUseCapability(data.principal,"banks.transfer"),canTransferEdit=canUseCapability(data.principal,"banks.transfer.edit"),canTransferDelete=canUseCapability(data.principal,"banks.transfer.delete"),canAdjustmentCreate=canUseCapability(data.principal,"banks.deposit_withdraw"),canAdjustmentEdit=canUseCapability(data.principal,"banks.deposit_withdraw.edit"),canAdjustmentDelete=canUseCapability(data.principal,"banks.deposit_withdraw.delete"),canBalanceCorrect=canUseCapability(data.principal,"banks.balance_correct"),canBalanceEdit=canUseCapability(data.principal,"banks.balance_correct.edit"),canBalanceDelete=canUseCapability(data.principal,"banks.balance_correct.delete");
  const latestOpeningCorrection=(account:PaymentAccount)=>selectLatestOpeningCorrection(data.financialMovements.filter(m=>m.paymentMethod===account.id||m.paymentMethod===account.code),account.openingBalance);
  const accountId=(value:string)=>data.paymentAccounts.find(account=>account.id===value||account.code===value)?.id??"";
  const historicalAccounts=(ids:string[])=>{const map=new Map(active.map(account=>[account.id,account]));for(const value of ids){const account=data.paymentAccounts.find(item=>item.id===value||item.code===value);if(account)map.set(account.id,account)}return [...map.values()]};
  const transferBaseline=useRef(""),transferSnapshot=()=>JSON.stringify({transferFrom,transferTo,amount,note,transferDay}),transferDirty=()=>editingTransferId?transferSnapshot()!==transferBaseline.current:Boolean(transferFrom||transferTo||amount||note||transferDay);
  const resetTransferEditor=()=>{setEditingTransferId(null);setTransferFrom("");setTransferTo("");setAmount("");setNote("");setTransferDay("");transferBaseline.current=""};
  const loadTransfer=(transfer:BootstrapData["accountTransfers"][number])=>{const values={transferFrom:accountId(transfer.fromAccountId),transferTo:accountId(transfer.toAccountId),amount:String(transfer.amount),note:transfer.note??"",transferDay:transfer.businessDate??localBusinessDay(transfer.occurredAt)};setEditingTransferId(transfer.documentId??transfer.id);setTransferFrom(values.transferFrom);setTransferTo(values.transferTo);setAmount(values.amount);setNote(values.note);setTransferDay(values.transferDay);transferBaseline.current=JSON.stringify(values)};
  const startTransferEdit=async(transfer:BootstrapData["accountTransfers"][number])=>{if(await prepareEditorReplacement())loadTransfer(transfer)};
  const saveTransfer=async()=>{if(editingTransferId?!canTransferEdit:!canTransferCreate)return;await run({type:editingTransferId?"account-transfer.update":"account-transfer.post",...(editingTransferId?{documentId:editingTransferId}:{}),fromAccountId:transferFrom,toAccountId:transferTo,amount:val(amount),note,...(transferDay?{businessDate:transferDay}:{})},tr("تم التحويل بين الحسابات"),resetTransferEditor)};
  const removeTransfer=async(transfer:BootstrapData["accountTransfers"][number])=>{const id=transfer.documentId??transfer.id;if(!await confirmAction({message:tr("bank.transferDeleteConfirm",{number:transfer.number}),confirmLabel:tr("حذف"),tone:"danger"}))return;await run({type:"account-transfer.void",documentId:id},tr("تم إلغاء التحويل البنكي"),()=>{if(editingTransferId===id)resetTransferEditor()})};
  const adjustmentBaseline=useRef(""),adjustmentSnapshot=()=>JSON.stringify({adjustmentAccount,adjustmentDirection,adjustmentAmount,adjustmentNote,adjustmentDay}),adjustmentDirty=()=>editingAdjustmentId?adjustmentSnapshot()!==adjustmentBaseline.current:Boolean(adjustmentAccount||adjustmentAmount||adjustmentNote||adjustmentDay||adjustmentDirection!=="deposit");
  const resetAdjustmentEditor=()=>{setEditingAdjustmentId(null);setAdjustmentAccount("");setAdjustmentDirection("deposit");setAdjustmentAmount("");setAdjustmentNote("");setAdjustmentDay("");adjustmentBaseline.current=""};
  const loadAdjustment=(movement:BootstrapData["financialMovements"][number])=>{const values={adjustmentAccount:accountId(movement.paymentMethod),adjustmentDirection:movement.type==="manual-withdrawal"?"withdrawal" as const:"deposit" as const,adjustmentAmount:String(movement.amount),adjustmentNote:movement.note??"",adjustmentDay:movement.businessDate??localBusinessDay(movement.occurredAt)};setEditingAdjustmentId(movement.documentId);setAdjustmentAccount(values.adjustmentAccount);setAdjustmentDirection(values.adjustmentDirection);setAdjustmentAmount(values.adjustmentAmount);setAdjustmentNote(values.adjustmentNote);setAdjustmentDay(values.adjustmentDay);adjustmentBaseline.current=JSON.stringify(values)};
  const startAdjustmentEdit=async(movement:BootstrapData["financialMovements"][number])=>{if(await prepareEditorReplacement())loadAdjustment(movement)};
  const saveAdjustment=async()=>{if(editingAdjustmentId?!canAdjustmentEdit:!canAdjustmentCreate)return;await run({type:editingAdjustmentId?"account-adjustment.update":"account-adjustment.post",...(editingAdjustmentId?{documentId:editingAdjustmentId}:{}),accountId:adjustmentAccount,direction:adjustmentDirection,amount:val(adjustmentAmount),note:adjustmentNote,...(adjustmentDay?{businessDate:adjustmentDay}:{})},adjustmentDirection==="deposit"?tr("تم الإيداع"):tr("تم السحب"),resetAdjustmentEditor)};
  const removeAdjustment=async(movement:BootstrapData["financialMovements"][number])=>{if(!await confirmAction({message:tr("bank.adjustmentDeleteConfirm",{type:movementLabels[movement.type]?tr(movementLabels[movement.type] as MessageKey):movement.type,number:movement.documentNumber}),confirmLabel:tr("حذف"),tone:"danger"}))return;await run({type:"account-adjustment.void",documentId:movement.documentId},tr("تم إلغاء العملية المالية"),()=>{if(editingAdjustmentId===movement.documentId)resetAdjustmentEditor()})};
  useEffect(()=>{if(tab==="transfers")registerEditorGuard({isEditing:()=>Boolean(editingTransferId)||transferDirty(),isDirty:transferDirty,discard:resetTransferEditor});else if(tab==="adjustment")registerEditorGuard({isEditing:()=>Boolean(editingAdjustmentId)||adjustmentDirty(),isDirty:adjustmentDirty,discard:resetAdjustmentEditor});else registerEditorGuard(null);return()=>registerEditorGuard(null)});
  // Source navigation selects the exact native bank editor after this section mounts.
  // eslint-disable-next-line react-hooks/exhaustive-deps, react-hooks/set-state-in-effect
  useEffect(()=>{if(!sourceRequest)return;if(sourceRequest.kind==="transfer"){const transfer=data.accountTransfers.find(item=>(item.documentId??item.id)===sourceRequest.documentId);if(transfer&&canTransferEdit)loadTransfer(transfer)}else{const movement=data.financialMovements.find(item=>item.documentId===sourceRequest.documentId&&["manual-deposit","manual-withdrawal"].includes(financialMovementKind(item.type)));if(movement&&canAdjustmentEdit)loadAdjustment(movement)}clearSourceRequest()},[sourceRequest]);
  return <section className="banks-workspace workspace-page"><FramedSection title={tr(bankNav.find(item=>item.id===tab)?.label??"البنوك والحسابات")} className={`bank-panel${splitPanel?" bank-panel-centered-legend":""}`}><div className="bank-tab-stage">
  {tab==="accounts"&&<div className="bank-tab-content bank-tab-accounts"><div className="bank-accounts-main"><div className="section-toolbar">{canAccountCreate&&<button className="primary" onClick={()=>setEditing({id:"",code:"",name:"",color:"#1677c8",icon:"wallet",isActive:true,allowNegativeBalance:false,balance:0,openingBalance:0,income:0,expenses:0,purchaseTotal:0})}><Plus/>  {tr("إضافة بنك أو وسيلة دفع")}</button>}{archived.length>0&&<button className="soft" onClick={()=>setShowArchived(true)}>{tr("المؤرشفة (")}{number(archived.length)})</button>}</div><div className="erp-table-wrap account-list"><table className="erp-table" aria-label={tr("وسائل الدفع")}><colgroup><col style={{width:"34%"}}/><col style={{width:"19%"}}/><col style={{width:"27%"}}/><col style={{width:"20%"}}/></colgroup><thead><tr><th>{tr("الحساب")}</th><th>{tr("الحالة")}</th><th>{tr("الرصيد")}</th><th>{tr("إجراء")}</th></tr></thead><tbody>{visibleAccounts.map(account=><tr key={account.id}><td>{account.name}</td><td>{account.isActive?tr("نشط"):tr("متوقف")}</td><td className={`num-cell ${account.balance>0?"metric-positive":account.balance<0?"metric-negative":"metric-neutral"}`}><MoneyValue value={account.balance} tone={account.balance>0?"positive":account.balance<0?"negative":"neutral"}/></td><td className="action-cell">{(canAccountEdit||canAccountDelete||canBalanceCorrect||canBalanceEdit||canBalanceDelete)?<button className="soft" onClick={()=>setEditing(account)}>{tr("تعديل")}</button>:"—"}</td></tr>)}</tbody></table></div></div><FramedSection title={tr("ملخص الحسابات")} className="bank-summary"><button type="button" className={`summary-drilldown-button ${accountSummary.currentBalance>0?"metric-positive":accountSummary.currentBalance<0?"metric-negative":"metric-neutral"}`} onClick={()=>setSummaryDetail(accountBalanceDetail())}><small>{tr("إجمالي الأرصدة الحالية")}</small><MoneyValue value={accountSummary.currentBalance} tone={accountSummary.currentBalance>0?"positive":accountSummary.currentBalance<0?"negative":"neutral"} className="financial-amount-summary"/></button><button type="button" className="summary-drilldown-button metric-positive" onClick={()=>setSummaryDetail(movementSummaryDetail("in"))}><small>{tr("إجمالي المداخيل")}</small><MoneyValue value={accountSummary.income} tone="positive" className="financial-amount-summary"/></button><button type="button" className="summary-drilldown-button metric-negative" onClick={()=>setSummaryDetail(movementSummaryDetail("out"))}><small>{tr("إجمالي المصاريف")}</small><MoneyValue value={accountSummary.expenses} tone="negative" className="financial-amount-summary"/></button><div className="bank-debt-card"><small>{tr("الديون")}</small><div className="bank-debt-values"><button type="button" className="summary-drilldown-sub metric-positive" onClick={()=>setSummaryDetail(debtDetail("owedToUs"))}><small>{tr("لنا")}</small><MoneyValue value={accountSummary.owedToUs} tone="positive"/></button><button type="button" className="summary-drilldown-sub metric-negative" onClick={()=>setSummaryDetail(debtDetail("weOwe"))}><small>{tr("علينا")}</small><MoneyValue value={accountSummary.weOwe} tone="negative"/></button></div></div></FramedSection></div>}
  {tab==="movements"&&<div className="bank-tab-content bank-tab-movements"><div className="bank-filter-stack"><div className="bank-filters"><div className="bank-scope-controls"><CompactDateRange from={movementScope.draftFrom} to={movementScope.draftTo} allTime={movementScope.period===null&&!accountFilter&&!typeFilter} onApply={movementScope.commit} onAllTime={resetMovementFilters} onFromChange={movementScope.setDraftFrom} onToChange={movementScope.setDraftTo}/></div><PaymentAccountSelect accounts={data.paymentAccounts} value={accountFilter} onChange={setAccountFilter} placeholder={tr("كل الحسابات")}/><select value={typeFilter} onChange={e=>setTypeFilter(e.target.value)}><option value="">{tr("كل الأنواع")}</option>{Object.entries(movementLabels).filter(([value])=>!["opening-balance","opening-balance-correction"].includes(value)).map(([value,label])=><option key={value} value={value}>{label}</option>)}</select></div>{noteClauses&&<small className="bank-scope-note">{tr("تنبيه: العرض الحالي حسب")} {noteClauses}{selectedAccountIncome!==null&&<span className="bank-filter-income"> · {tr("إجمالي المداخيل")} <MoneyValue value={selectedAccountIncome} tone="positive"/></span>}</small>}</div><div className="erp-table-wrap ledger-list"><table className="erp-table"><thead><tr><SortableTableHeader column="date" label={tr("التاريخ")} sort={movementSort} toggle={toggleMovementSort}/><SortableTableHeader column="type" label={tr("النوع")} sort={movementSort} toggle={toggleMovementSort}/><SortableTableHeader column="statement" label={tr("البيان")} sort={movementSort} toggle={toggleMovementSort}/><SortableTableHeader column="account" label={tr("الحساب")} sort={movementSort} toggle={toggleMovementSort}/><SortableTableHeader column="amount" label={tr("الحركة")} sort={movementSort} toggle={toggleMovementSort}/><SortableTableHeader column="document" label={tr("المستند")} sort={movementSort} toggle={toggleMovementSort}/></tr></thead><tbody>{sortedMovements.map(m=><tr key={m.id} onClick={()=>inspectMovement(m)}><td>{formatOperationDateTime(m)}</td><td>{movementLabels[financialMovementKind(m.type)]??financialMovementKind(m.type)}</td><td className="movement-statement-cell" dir="auto">{movementStatement(m)||"—"}</td><td>{name(m.paymentMethod)}</td><td className={`num-cell ${m.direction==="in"?"bank-amount-positive":"bank-amount-negative"}`}><MoneyValue value={m.amount} tone={m.direction==="in"?"positive":"negative"}/></td><td dir="ltr">{m.documentNumber}</td></tr>)}</tbody></table></div></div>}
  {tab==="transfers"&&<div className="bank-tab-content bank-tab-transfers">{(canTransferCreate||(Boolean(editingTransferId)&&canTransferEdit))&&<FramedSection title={editingTransferId?`${tr("تعديل")} · ${tr("تحويل جديد")}`:tr("تحويل جديد")} className="bank-operation"><form className="transfer-form bank-operation-form" onSubmit={async e=>{e.preventDefault();await saveTransfer()}}><div className="bank-operation-row transfer-account-row"><label>{tr("من الحساب")}<PaymentAccountSelect required accounts={editingTransferId?historicalAccounts([transferFrom,transferTo]):active} value={transferFrom} onChange={setTransferFrom} placeholder={tr("اختر المصدر")}/></label><label>{tr("إلى الحساب")}<PaymentAccountSelect required accounts={editingTransferId?historicalAccounts([transferFrom,transferTo]):active} value={transferTo} onChange={setTransferTo} placeholder={tr("اختر الوجهة")}/></label></div><div className="bank-operation-row transfer-detail-row bank-dated-detail-row"><label>{tr("المبلغ")}<Num value={amount} onChange={setAmount}/></label><InvoiceAccountingDate editingOperation={Boolean(editingTransferId)} day={transferDay} onChange={setTransferDay} document={null}/><label>{tr("ملاحظة")}<input value={note} onChange={e=>setNote(e.target.value)}/></label><div className="party-row-actions"><button className="primary" disabled={!transferFrom||!transferTo||transferFrom===transferTo||!Number.isFinite(val(amount))||val(amount)<=0}>{editingTransferId?tr("حفظ التعديل"):tr("اعتماد التحويل")}</button>{editingTransferId&&<button type="button" className="soft" onClick={resetTransferEditor}>{tr("إلغاء التعديل")}</button>}</div></div></form></FramedSection>}<FramedSection title={tr("سجل التحويلات")} className="bank-history"><div className="bank-history-filter-stack"><div className="bank-history-date-row"><div className="bank-scope-controls"><CompactDateRange from={transferScope.draftFrom} to={transferScope.draftTo} allTime={transferScope.period===null&&!transferFromFilter&&!transferToFilter} onApply={transferScope.commit} onAllTime={resetTransferFilters} onFromChange={transferScope.setDraftFrom} onToChange={transferScope.setDraftTo}/></div></div><div className="bank-history-select-row"><PaymentAccountSelect accounts={data.paymentAccounts} value={transferFromFilter} onChange={setTransferFromFilter} placeholder={tr("كل المرسلين")}/><PaymentAccountSelect accounts={data.paymentAccounts} value={transferToFilter} onChange={setTransferToFilter} placeholder={tr("كل المستلمين")}/></div></div><div className="erp-table-wrap transfer-list"><table className="erp-table bank-transfer-table"><colgroup><col style={{width:"18%"}}/><col style={{width:"16%"}}/><col style={{width:"16%"}}/><col style={{width:"14%"}}/><col style={{width:"18%"}}/><col style={{width:"18%"}}/></colgroup><thead><tr><SortableTableHeader column="date" label={tr("التاريخ")} sort={transferSort} toggle={toggleTransferSort}/><SortableTableHeader column="from" label={tr("من")} sort={transferSort} toggle={toggleTransferSort}/><SortableTableHeader column="to" label={tr("إلى")} sort={transferSort} toggle={toggleTransferSort}/><SortableTableHeader column="amount" label={tr("المبلغ")} sort={transferSort} toggle={toggleTransferSort}/><SortableTableHeader column="reference" label={tr("المرجع")} sort={transferSort} toggle={toggleTransferSort}/><th>{tr("إجراءات")}</th></tr></thead><tbody>{sortedTransfers.map(t=><tr key={t.id} onClick={()=>{const documentId=t.documentId??t.id;if(data.documents.some(document=>document.id===documentId))openDoc(documentId);else setDetail({type:tr("تحويل"),occurredAt:t.occurredAt,businessDate:t.businessDate,operationDateVersion:t.operationDateVersion,recordedAt:t.recordedAt,amount:t.amount,reference:t.number,note:t.note,from:name(t.fromAccountId),to:name(t.toAccountId)})}}><td>{formatOperationDateTime(t)}</td><td>{name(t.fromAccountId)}</td><td>{name(t.toAccountId)}</td><td className="num-cell bank-amount-neutral"><MoneyValue value={t.amount}/></td><td dir="ltr">{t.number}{statementNote(t)&&<small className="movement-statement-note" dir="auto">{statementNote(t)}</small>}</td><td className="action-cell"><LifecycleActions onEdit={canTransferEdit?()=>void startTransferEdit(t):undefined} onVoid={canTransferDelete?()=>void removeTransfer(t):undefined}/></td></tr>)}</tbody></table></div></FramedSection></div>}

  {tab==="adjustment"&&<div className="bank-tab-content bank-tab-adjustment">{(canAdjustmentCreate||(Boolean(editingAdjustmentId)&&canAdjustmentEdit))&&<FramedSection title={editingAdjustmentId?`${tr("تعديل")} · ${tr("عملية سحب أو إيداع")}`:tr("عملية سحب أو إيداع")} className="bank-operation"><form className="bank-adjustment-form bank-operation-form" onSubmit={async e=>{e.preventDefault();await saveAdjustment()}}><div className="bank-operation-row adjustment-account-row"><div className="bank-adjustment-direction"><button type="button" className="selection-option deposit-option" aria-pressed={adjustmentDirection==="deposit"} onClick={()=>setAdjustmentDirection("deposit")}>{tr("إيداع")}</button><button type="button" className="selection-option withdrawal-option" aria-pressed={adjustmentDirection==="withdrawal"} onClick={()=>setAdjustmentDirection("withdrawal")}>{tr("سحب")}</button></div><label>{tr("الحساب")}<PaymentAccountSelect required accounts={editingAdjustmentId?historicalAccounts([adjustmentAccount]):active} value={adjustmentAccount} onChange={setAdjustmentAccount} placeholder={tr("اختر الحساب")}/></label></div><div className="bank-operation-row adjustment-detail-row bank-dated-detail-row"><label>{tr("المبلغ")}<Num value={adjustmentAmount} onChange={setAdjustmentAmount}/></label><InvoiceAccountingDate editingOperation={Boolean(editingAdjustmentId)} day={adjustmentDay} onChange={setAdjustmentDay} document={null}/><label>{tr("ملاحظة")}<input value={adjustmentNote} onChange={e=>setAdjustmentNote(e.target.value)}/></label><div className="party-row-actions"><button className="primary" disabled={!adjustmentAccount||!Number.isFinite(val(adjustmentAmount))||val(adjustmentAmount)<=0}>{editingAdjustmentId?tr("حفظ التعديل"):tr("اعتماد العملية")}</button>{editingAdjustmentId&&<button type="button" className="soft" onClick={resetAdjustmentEditor}>{tr("إلغاء التعديل")}</button>}</div></div></form></FramedSection>}<FramedSection title={tr("سجل السحب والإيداع")} className="bank-history"><div className="bank-history-filter-stack"><div className="bank-history-date-row"><div className="bank-scope-controls"><CompactDateRange from={adjustmentScope.draftFrom} to={adjustmentScope.draftTo} allTime={adjustmentScope.period===null&&!adjustmentFilter&&!adjustmentType} onApply={adjustmentScope.commit} onAllTime={resetAdjustmentFilters} onFromChange={adjustmentScope.setDraftFrom} onToChange={adjustmentScope.setDraftTo}/></div></div><div className="bank-history-select-row"><PaymentAccountSelect accounts={data.paymentAccounts} value={adjustmentFilter} onChange={setAdjustmentFilter} placeholder={tr("كل الحسابات")}/><select value={adjustmentType} onChange={e=>setAdjustmentType(e.target.value)}><option value="">{tr("إيداع وسحب")}</option><option value="manual-deposit">{tr("إيداع")}</option><option value="manual-withdrawal">{tr("سحب")}</option></select></div></div><div className="erp-table-wrap adjustment-list"><table className="erp-table"><thead><tr><SortableTableHeader column="document" label={tr("المرجع")} sort={adjustmentSort} toggle={toggleAdjustmentSort}/><SortableTableHeader column="date" label={tr("التاريخ")} sort={adjustmentSort} toggle={toggleAdjustmentSort}/><SortableTableHeader column="account" label={tr("الحساب")} sort={adjustmentSort} toggle={toggleAdjustmentSort}/><SortableTableHeader column="type" label={tr("النوع")} sort={adjustmentSort} toggle={toggleAdjustmentSort}/><SortableTableHeader column="amount" label={tr("المبلغ")} sort={adjustmentSort} toggle={toggleAdjustmentSort}/><th>{tr("الملاحظة")}</th><th>{tr("إجراءات")}</th></tr></thead><tbody>{sortedAdjustments.map(m=><tr key={m.id} onClick={()=>inspectMovement(m)}><td dir="ltr">{m.documentNumber}</td><td>{formatDateTime(m.occurredAt)}</td><td>{name(m.paymentMethod)}</td><td>{movementLabels[m.type]}</td><td className={`num-cell ${m.direction==="in"?"bank-amount-positive":"bank-amount-negative"}`}><MoneyValue value={m.amount} tone={m.direction==="in"?"positive":"negative"}/></td><td>{m.note||"—"}</td><td className="action-cell"><LifecycleActions onEdit={canAdjustmentEdit?()=>void startAdjustmentEdit(m):undefined} onVoid={canAdjustmentDelete?()=>void removeAdjustment(m):undefined}/></td></tr>)}</tbody></table></div></FramedSection></div>}

  </div></FramedSection>{showArchived&&<div className="modal-overlay" role="dialog" aria-modal="true" aria-label={tr("وسائل الدفع المؤرشفة")} onKeyDown={event=>handleModalKeyboard(event,()=>setShowArchived(false))}><div className="modal-card account-dialog"><div className="modal-heading"><h3>{tr("وسائل الدفع المؤرشفة")}</h3><button type="button" className="icon" autoFocus aria-label={tr("إغلاق")} onClick={()=>setShowArchived(false)}><X/></button></div>{archived.map(account=><div className="admin-actions" key={account.id}><span>{account.name} · {account.archivedAt?formatDate(account.archivedAt):"—"} · <MoneyValue value={account.balance} tone={account.balance>0?"positive":account.balance<0?"negative":"neutral"}/></span>{canAccountEdit&&<button className="soft" onClick={async()=>{await run({type:"payment-account.restore",accountId:account.id},tr("تمت استعادة وسيلة الدفع"));setShowArchived(false)}}>{tr("استعادة")}</button>}</div>)}</div></div>}{editing&&<PaymentAccountDialog account={editing} close={()=>setEditing(null)} run={run} canCreate={canAccountCreate} canEdit={canAccountEdit} canDelete={canAccountDelete} canCorrect={canBalanceCorrect} canCorrectEdit={canBalanceEdit} canCorrectDelete={canBalanceDelete} latestCorrection={editing.id?latestOpeningCorrection(editing):null}/>} {detail&&<FinancialOperationDetail detail={detail} close={()=>setDetail(null)} branding={data.branding}/>} {summaryDetail&&<SummaryBreakdownDialog key={summaryDetail.title} detail={summaryDetail} close={()=>setSummaryDetail(null)} openSource={openSource}/>}</section>;
}

function PaymentAccountDialog({account,close,run,canCreate,canEdit,canDelete,canCorrect,canCorrectEdit,canCorrectDelete,latestCorrection}:{account:PaymentAccount;close:()=>void;run:RunCommand;canCreate:boolean;canEdit:boolean;canDelete:boolean;canCorrect:boolean;canCorrectEdit:boolean;canCorrectDelete:boolean;latestCorrection:BootstrapData["financialMovements"][number]|null}) {
  const {locale}=useI18n(),confirmAction=useAppConfirm();
  const [name,setName]=useState(account.name),[isActive,setActive]=useState(account.isActive),[openingBalance,setOpeningBalance]=useState("0"),[correcting,setCorrecting]=useState(false),[editingCorrectionId,setEditingCorrectionId]=useState<string|null>(null),[newOpening,setNewOpening]=useState(String(account.openingBalance??0)),[reason,setReason]=useState("");
  const [openingDay, setOpeningDay] = useState(""), [correctionDay, setCorrectionDay] = useState("");
  const difference=Number(newOpening)-Number(account.openingBalance??0),previewBalance=Number(account.balance??0)+difference;
  const remove=async()=>{if(!canDelete)return;if(account.code==="cash"){showTransientNotice(tr("لا يمكن حذف وسيلة الدفع النقدية الأساسية"));return}if(!await confirmAction({message:tr("سيتم حذف وسيلة الدفع إذا لم يكن لها أي سجل سابق.\nإذا كانت مرتبطة بسجلات قديمة فسيتم أرشفتها مع الاحتفاظ بكامل التاريخ.\nلا يمكن تنفيذ العملية إذا كان الرصيد غير صفري."),confirmLabel:tr("حذف وسيلة الدفع"),tone:"danger"}))return;const result=await run({type:"payment-account.delete",accountId:account.id},"");showTransientNotice(result?.disposition==="archived"?tr("تمت أرشفة وسيلة الدفع مع الاحتفاظ بسجلها"):tr("تم حذف وسيلة الدفع"));close()};
  const startCorrection=(movement?:BootstrapData["financialMovements"][number]|null)=>{setEditingCorrectionId(movement?.id??null);setNewOpening(String(movement?.openingBalanceAfter??account.openingBalance??0));setReason(String(movement?.reason??movement?.note??""));setCorrectionDay(movement ? movement.businessDate ?? localBusinessDay(movement.occurredAt) : "");setCorrecting(true)};
  const voidCorrection=async()=>{if(!latestCorrection||!canCorrectDelete)return;const message=locale==="ar"?"هل تريد إلغاء آخر تصحيح لرصيد البداية؟ سيتم عكس أثره مع الاحتفاظ بسجل التدقيق.":"Annuler la dernière correction du solde initial ? Son effet sera inversé tout en conservant la piste d’audit.";if(!await confirmAction({message,confirmLabel:tr("حذف"),tone:"danger"}))return;await run({type:"account-opening-balance-correction.void",movementId:latestCorrection.id},tr("تم اعتماد تصحيح رصيد البداية"));close()};
  if(correcting)return <div className="modal-overlay" role="dialog" aria-modal="true"><form className="modal-card account-dialog" onSubmit={async e=>{e.preventDefault();await run({type:editingCorrectionId?"account-opening-balance-correction.update":"account-opening-balance-correction.post",...(editingCorrectionId?{movementId:editingCorrectionId}:{}),accountId:account.id,newOpeningBalance:Number(newOpening),reason,...(correctionDay?{businessDate:correctionDay}:{})},tr("تم اعتماد تصحيح رصيد البداية"));close()}}><div className="modal-heading"><h3>{editingCorrectionId?`${tr("تعديل")} · ${tr("تصحيح رصيد البداية")}`:tr("تصحيح رصيد البداية")}</h3><button type="button" className="icon" onClick={close}><X/></button></div><label>{tr("الرصيد الحالي")}<input readOnly value={account.balance}/></label><label>{tr("رصيد البداية الحالي")}<input readOnly value={account.openingBalance??0}/></label><label>{tr("رصيد البداية الصحيح")}<input type="number" step="any" dir="ltr" required value={newOpening} onChange={e=>setNewOpening(e.target.value)}/></label><label>{tr("الفرق")}<input readOnly value={`${difference>0?"+":""}${difference}`}/></label><label>{tr("الرصيد الحالي بعد التصحيح")}<input readOnly value={Number.isFinite(previewBalance)?previewBalance:""}/><small>{tr("يتغير الرصيد الحالي بمقدار فرق رصيد البداية فقط")}</small></label><InvoiceAccountingDate editingOperation={Boolean(editingCorrectionId)} day={correctionDay} onChange={setCorrectionDay} document={null}/><label>{tr("سبب التصحيح")}<textarea required value={reason} onChange={e=>setReason(e.target.value)}/></label><div className="dialog-actions"><button className="primary" disabled={!reason.trim()||!Number.isFinite(Number(newOpening))||Number(newOpening)===Number((editingCorrectionId?latestCorrection?.openingBalanceBefore:account.openingBalance)??0)}>{editingCorrectionId?tr("حفظ التعديل"):tr("اعتماد التصحيح")}</button><button type="button" onClick={()=>setCorrecting(false)}>{tr("إلغاء")}</button></div></form></div>;
  const maySave=account.id?canEdit:canCreate;
  return <div className="modal-overlay" role="dialog" aria-modal="true"><form className="modal-card account-dialog" onSubmit={async e=>{e.preventDefault();if(!maySave)return;await run({type:account.id?"payment-account.update":"payment-account.create",id:account.id,name,isActive,openingBalance:val(openingBalance),...(!account.id&&val(openingBalance)!==0&&openingDay?{businessDate:openingDay}:{})},tr("تم حفظ وسيلة الدفع"));close()}}><div className="modal-heading"><h3>{account.id?tr("تعديل وسيلة الدفع"):tr("وسيلة دفع جديدة")}</h3><button type="button" className="icon" onClick={close}><X/></button></div><label>{account.id?tr("الاسم"):tr("اسم البنك أو وسيلة الدفع")}<input required disabled={!maySave} value={name} onChange={e=>setName(e.target.value)}/></label>{!account.id&&<label>{tr("رصيد البداية")}<input disabled={!maySave} type="number" step="any" dir="ltr" value={openingBalance} onChange={e=>setOpeningBalance(e.target.value)}/></label>}{!account.id&&Number.isFinite(val(openingBalance))&&val(openingBalance)!==0&&<InvoiceAccountingDate day={openingDay} onChange={setOpeningDay} document={null}/>} {account.id&&<label className="active-toggle"><input disabled={!canEdit} type="checkbox" checked={isActive} onChange={e=>setActive(e.target.checked)}/>  {tr("متاحة للعمليات الجديدة")}</label>}{maySave&&<button className="primary">{tr("حفظ")}</button>}{account.id&&<div className="admin-actions">{canCorrect&&<button type="button" className="soft" onClick={()=>startCorrection(null)}>{tr("تصحيح رصيد البداية")}</button>}{latestCorrection&&canCorrectEdit&&<button type="button" className="soft" onClick={()=>startCorrection(latestCorrection)}>{tr("تعديل")} · {tr("تصحيح رصيد البداية")}</button>}{latestCorrection&&canCorrectDelete&&<button type="button" className="danger" onClick={()=>void voidCorrection()}>{tr("حذف")} · {tr("تصحيح رصيد البداية")}</button>}{canDelete&&<button type="button" className="danger" onClick={()=>void remove()}>{tr("حذف الوسيلة")}</button>}</div>}</form></div>;
}
export function partyBusinessMetrics(documents:DocumentRecord[],partyId:string,partyType:"customer"|"supplier"){
  const summary=calculatePartyFinancialSummaries(documents,[]).find(item=>item.partyId===partyId);
  return partyTradeMetrics(summary,partyType);
}
type PartyMetricStripItem = { labelKey: MessageKey; value: number; tone?: "neutral" | "positive" | "negative"; count?: boolean };
function PartyMetricStrip({items,aggregate=false}:{items:PartyMetricStripItem[];aggregate?:boolean}) {
  return <div className={`party-trade-metrics${aggregate?" party-aggregate-metrics":""}`}>{items.map(item=><span key={item.labelKey} className={`metric-${item.tone??"neutral"}`}><small>{tr(item.labelKey)}</small>{item.count?<b>{number(item.value)}</b>:<MoneyValue value={item.value} tone={item.tone??"neutral"} className="financial-amount-summary"/>}</span>)}</div>;
}
function PartyAggregateMetrics({ partyType, metrics, traderPurchases, owedToUs, weOwe }: {
  partyType: PartyType; metrics: ReturnType<typeof partyAggregateMetrics>; traderPurchases: number; owedToUs: number; weOwe: number;
}) {
  const dues:PartyMetricStripItem[]=[
    {labelKey:"إجمالي المستحقات لنا",value:owedToUs,tone:"positive"},
    {labelKey:"إجمالي المستحقات علينا",value:weOwe,tone:"negative"},
  ];
  const customer = partyType === "customer";
  const items: PartyMetricStripItem[] = partyType === "trader" ? [
    { labelKey: "مبيعاتنا للتجار", value: metrics.tradeTotal },
    { labelKey: "مشترياتنا من التجار", value: traderPurchases },
    ...dues,
  ] : customer
    ? [{labelKey:"إجمالي ما اشتراه العملاء منا",value:metrics.tradeTotal},{labelKey:"إجمالي ما دفعه العملاء لنا",value:metrics.cashIn,tone:"positive"},{labelKey:"إجمالي ما دفعناه للعملاء",value:metrics.cashOut,tone:"negative"},...dues]
    : [{labelKey:"إجمالي مشترياتنا من الموردين",value:metrics.tradeTotal},{labelKey:"إجمالي ما دفعناه للموردين",value:metrics.cashOut,tone:"negative"},{labelKey:"إجمالي ما دفعه الموردون لنا",value:metrics.cashIn,tone:"positive"},...dues];
  return <PartyMetricStrip items={items} aggregate/>;
}
function Parties({ partyType, data, run, openParty, canEdit, canDelete, registerEditorGuard, prepareEditorReplacement }: { partyType: PartyType; data: BootstrapData; run: RunCommand; openParty: (p: Party) => void; canEdit:boolean; canDelete:boolean; registerEditorGuard:RegisterEditorGuard; prepareEditorReplacement:()=>Promise<boolean> }) {
  const [q,setQ]=useState(""),[name,setName]=useState(""),[phone,setPhone]=useState(""),[editing,setEditing]=useState<Party|null>(null),[showArchived,setShowArchived]=useState(false);
  const [opening,setOpening]=useState(emptyPartyOpeningDraft),canOpening=canUseCapability(data.principal,"party.opening.manage");
  const [creating,setCreating]=useState(false),[saving,setSaving]=useState(false),createId=useId();
  const customer = partyType === "customer", trader = partyType === "trader";
  const presentation = partyPresentation[partyType];
  const noun = tr(presentation.noun), plural = tr(presentation.plural);
  const canCreate = partyCapabilities(partyType, "create").every(capability => canUseCapability(data.principal, capability));
  const createDirty = () => Boolean(name || phone || opening.enabled || opening.amount || opening.note || opening.direction !== "receivable");
  const resetCreate = () => {
    setCreating(false);
    setName("");
    setPhone("");
    setOpening(emptyPartyOpeningDraft());
  };
  useEffect(() => {
    registerEditorGuard({ isEditing: () => creating, isDirty: createDirty, discard: resetCreate });
    return () => registerEditorGuard(null);
  });
  const toggleCreate = async () => {
    if (!canCreate || saving || !await prepareEditorReplacement()) return;
    if (!creating) setCreating(true);
  };
  const showParty = async (party: Party) => {
    if (await prepareEditorReplacement()) openParty(party);
  };
  const editParty = async (party: Party) => {
    if (await prepareEditorReplacement()) setEditing(party);
  };
  const createParty = async (event: React.FormEvent) => {
    event.preventDefault();
    if (!canCreate || saving || !name.trim()) return;
    setSaving(true);
    try {
      const identity = trader ? { type: "trader.create" } : { type: "party.create", partyType };
      await run({ ...identity, name, phone, ...(canOpening && opening.enabled
        ? { opening: { direction: opening.direction, amount: Number(opening.amount), note: opening.note, ...(opening.businessDate ? { businessDate: opening.businessDate } : {}) } } : {}) },
        tr(presentation.created), resetCreate);
    } catch {
      // The command handler shows the failure. Keep the form available for correction.
    } finally {
      setSaving(false);
    }
  };
  const query=normalizeSearch(q), list=data.parties.filter(p=>p.isArchived!==true&&resolvePartyType(p)===partyType&&(!query||normalizeSearch(`${p.name} ${p.phone}`).includes(query))).sort((a,b)=>compareTableValues(a.name,b.name,"text","asc"));
  const archived=data.parties.filter(p=>p.isArchived===true&&resolvePartyType(p)===partyType).sort((a,b)=>compareTableValues(a.name,b.name,"text","asc"));
  const tradeRole = trader ? "customer" : partyType;
  const allParties=data.parties.filter(p=>p.isArchived!==true&&resolvePartyType(p)===partyType),summaries=new Map(data.partyFinancialSummaries.map(summary=>[summary.partyId,summary])),metricMap=new Map(allParties.map(party=>[party.id,partyTradeMetrics(summaries.get(party.id),tradeRole)] as const)),aggregate=partyAggregateMetrics(data.partyFinancialSummaries,allParties.map(party=>party.id),tradeRole),aggregateDues=allParties.reduce((totals,party)=>{const net=Number(party.receivable??0)-Number(party.payable??0);if(net>0)totals.owedToUs+=net;else if(net<0)totals.weOwe+=Math.abs(net);return totals},{owedToUs:0,weOwe:0});
  const traderPurchases = trader ? partyAggregateMetrics(data.partyFinancialSummaries, allParties.map(party => party.id), "supplier").tradeTotal : 0;
  return <section className={`${partyType}-workspace parties-workspace`}>
    <FramedSection title={tr(presentation.management)} className="parties-controls">
      <div className="parties-search-row"><CompactSearch value={q} onChange={setQ} placeholder={tr("بحث بالاسم أو الهاتف")}/>{archived.length>0&&<button type="button" className="soft party-archived-button" onClick={()=>setShowArchived(true)}>{tr("المؤرشفون")} ({number(archived.length)})</button>}</div>
      {canCreate&&<button type="button" className="primary party-create-toggle" aria-expanded={creating} aria-controls={createId} disabled={saving} onClick={()=>void toggleCreate()}>
        {creating?<X/>:<Plus/>}{creating?tr("إلغاء"):tr(presentation.newLabel)}
      </button>}
      {canCreate&&creating&&<form id={createId} className="parties-create" onSubmit={event=>void createParty(event)}>
        <input autoFocus required aria-label={tr(presentation.name)} value={name} onChange={event=>setName(event.target.value)} placeholder={tr(presentation.name)} disabled={saving}/>
        <input dir="ltr" aria-label={tr("رقم الهاتف")} value={phone} onChange={event=>setPhone(event.target.value)} placeholder={tr("رقم الهاتف")} disabled={saving}/>
        {canOpening&&<PartyOpeningCreateFields value={opening} onChange={setOpening}/>}
        <button className="primary" disabled={saving||!name.trim()||(canOpening&&opening.enabled&&(!Number.isFinite(Number(opening.amount))||Number(opening.amount)<=0))}>{tr("إضافة")} {noun}</button>
      </form>}
    </FramedSection>
    <FramedSection title={plural} className="parties-list"><div className="erp-table-wrap party-grid"><table className="erp-table" aria-label={plural}><thead><tr><th>{tr("رقم")}</th><th>{tr("اسم")} {noun}</th><th>{tr("الهاتف")}</th><th>{trader ? tr("مبيعاتنا للتاجر") : customer ? tr("إجمالي مشترياته") : tr("إجمالي مشترياتنا منه")}</th>
      {trader && <th>{tr("مشترياتنا من التاجر")}</th>}<th>{tr("الرصيد الحالي")}</th><th>{tr("إجراء")}</th></tr></thead><tbody>{list.map((party,index)=>{const balance=party.receivable-party.payable,metric=metricMap.get(party.id)!;return <tr key={party.id} onClick={()=>void showParty(party)}><td className="num-cell">{number(index+1)}</td><td className="name-cell">{party.name}</td><td dir="ltr">{party.phone||"—"}</td><td className="num-cell"><MoneyValue value={metric.total}/></td>
      {trader && <td className="num-cell"><MoneyValue value={summaries.get(party.id)?.supplierTradeTotal ?? 0}/></td>}<td className={`num-cell ${balance>0?"positive":balance<0?"negative":""}`}><MoneyValue value={Math.abs(balance)} tone={balance>0?"positive":balance<0?"negative":"neutral"}/></td><td className="action-cell"><div className="party-row-actions"><button className="soft" onClick={event=>{event.stopPropagation();void showParty(party)}}>{tr("كشف الحساب")}</button>{(canEdit||canDelete)&&<button className="soft party-edit-button" aria-label={`${tr("تعديل")} ${party.name}`} title={tr("تعديل")} onClick={event=>{event.stopPropagation();void editParty(party)}}><PencilLine/>{tr("تعديل")}</button>}</div></td></tr>})}{!list.length&&<tr><td colSpan={trader ? 7 : 6}>{tr(presentation.empty)}</td></tr>}</tbody></table></div></FramedSection>
    <PartyAggregateMetrics partyType={partyType} metrics={aggregate} traderPurchases={traderPurchases} owedToUs={aggregateDues.owedToUs} weOwe={aggregateDues.weOwe}/>
    {editing&&<PartyEditDialog party={editing} run={run} canEdit={canEdit} canDelete={canDelete} close={()=>setEditing(null)}/>}
    {showArchived&&createPortal(<div className="modal-overlay section-parties" role="dialog" aria-modal="true" aria-label={tr("المؤرشفون")} onKeyDown={event=>handleModalKeyboard(event,()=>setShowArchived(false))}><div className="modal-card archived-parties-dialog"><div className="modal-heading"><h3>{tr("المؤرشفون")} · {plural}</h3><button type="button" className="icon" autoFocus aria-label={tr("إغلاق")} onClick={()=>setShowArchived(false)}><X/></button></div><div className="erp-table-wrap"><table className="erp-table"><thead><tr><th>{tr("الاسم")}</th><th>{tr("الهاتف")}</th><th>{tr("إجراء")}</th></tr></thead><tbody>{archived.map(party=><tr key={party.id}><td>{party.name}</td><td dir="ltr">{party.phone||"—"}</td><td className="action-cell"><button type="button" className="soft" onClick={()=>{setShowArchived(false);void showParty(party)}}>{tr("كشف الحساب")}</button>{canEdit&&<button type="button" className="primary" onClick={async()=>{await run({type:"party.restore",id:party.id},tr("تمت استعادة الحساب"));setShowArchived(false)}}>{tr("استعادة")}</button>}</td></tr>)}</tbody></table></div></div></div>,document.body)}
  </section>;
}
function PartyEditDialog({party,run,canEdit,canDelete,close}:{party:Party;run:RunCommand;canEdit:boolean;canDelete:boolean;close:()=>void}){
  const [name,setName]=useState(party.name),[phone,setPhone]=useState(party.phone??"");
  const confirmAction=useAppConfirm(),partyType=resolvePartyType(party),noun=tr(partyPresentation[partyType].noun),receivable=Math.max(0,Number(party.receivable??0)),payable=Math.max(0,Number(party.payable??0)),hasBalance=receivable>0||payable>0;
  const remove=async()=>{if(hasBalance){showTransientNotice(tr("لا يمكن حذف أو أرشفة الحساب ما دام لديه رصيد قائم"));return}if(!await confirmAction({message:tr("party.deleteBalancedConfirm",{party:noun,name:party.name}),confirmLabel:tr("حذف"),tone:"danger"}))return;await run({type:"party.delete",id:party.id},tr(partyPresentation[partyType].deleted));close()};
  return createPortal(<div className="modal-overlay section-parties" role="dialog" aria-modal="true" aria-label={`${tr("تعديل")} ${noun}`} onKeyDown={event=>{if(event.key==="Escape"){event.preventDefault();close()}}}><form className="modal-card party-edit-dialog" onSubmit={async event=>{event.preventDefault();if(!canEdit)return;await run({type:"party.update",id:party.id,name,phone},tr(partyPresentation[partyType].saved));close()}}><div className="modal-heading"><h3>{tr("تعديل")} {noun}</h3><button type="button" className="icon" aria-label={tr("إغلاق")} onClick={close}><X/></button></div><label>{tr("الاسم")}<input autoFocus required disabled={!canEdit} value={name} onChange={event=>setName(event.target.value)}/></label><label>{tr("رقم الهاتف")}<input dir="ltr" disabled={!canEdit} value={phone} onChange={event=>setPhone(event.target.value)}/></label>{hasBalance&&<div className="party-delete-warning"><strong>{tr("تنبيه")}</strong><span>{tr("لا يمكن حذف أو أرشفة الحساب ما دام لديه رصيد قائم")} · {tr("إجمالي المستحق لنا")}: {money(receivable)} · {tr("إجمالي المستحق علينا")}: {money(payable)}</span></div>}<div className="dialog-actions party-edit-actions">{canEdit&&<button className="primary" disabled={!name.trim()}>{tr("حفظ التعديل")}</button>}{canDelete&&<button type="button" className="danger" disabled={hasBalance} onClick={()=>void remove()}>{tr("حذف")} {noun}</button>}</div></form></div>,document.body)
}
function PartyPage({party,data,openDoc,run,editRequest,clearEditRequest,registerEditorGuard,prepareEditorReplacement}:{party:Party;data:BootstrapData;openDoc:(id:string)=>void;run:RunCommand;editRequest:string|null;clearEditRequest:()=>void;registerEditorGuard:RegisterEditorGuard;prepareEditorReplacement:()=>Promise<boolean>}) {
  const confirmAction=useAppConfirm();
  const [openingEditRequest,setOpeningEditRequest]=useState<string|null>(null),openingGuard=useRef<ActiveEditorGuard|null>(null);
  const registerOpeningGuard=useCallback((guard:ActiveEditorGuard|null)=>{openingGuard.current=guard},[]);
  const partyType = resolvePartyType(party), trader = partyType === "trader", presentation = partyPresentation[partyType];
  const canManage = (action: Parameters<typeof partyCapabilities>[1]) =>
    partyCapabilities(partyType, action).every(capability => canUseCapability(data.principal, capability));
  const canOpening = canManage("opening");
  const today=useCurrentShopDay(),[from,setFrom,to,setTo]=useShopRange(today),[amount,setAmount]=useState(""),[paymentMethod,setPaymentMethod]=useState(""),[direction,setDirection]=useState<"receive"|"pay">("receive"),[note,setNote]=useState(""),[editingPaymentId,setEditingPaymentId]=useState<string|null>(null);
  const [paymentChoice,setPaymentBusinessDate]=useState("");
  const paymentBusinessDate=paymentChoice||today;
  const customer=partyType === "customer", archived=party.isArchived===true, balance=party.receivable-party.payable,summary=data.partyFinancialSummaries.find(item=>item.partyId===party.id),metrics=partyTradeMetrics(summary,customer?"customer":"supplier");
  const tradeTotals: PartyMetricStripItem[] = [
    { labelKey: customer ? "إجمالي ما اشتراه منا" : "إجمالي مشترياتنا منه", value: metrics.total },
    { labelKey: customer ? "إجمالي ما دفع لنا" : "إجمالي ما دفعناه له", value: (customer ? summary?.cashIn : summary?.cashOut) ?? 0 },
    { labelKey: customer ? "إجمالي ما دفعناه له" : "إجمالي ما دفع لنا", value: (customer ? summary?.cashOut : summary?.cashIn) ?? 0 },
  ];
  if (partyType === "supplier") tradeTotals.push({ labelKey: "عدد فواتير الشراء", value: summary?.supplierInvoiceCount ?? 0, count: true });
  // Archived parties intentionally switch their history view to all-time when opened.
  // eslint-disable-next-line react-hooks/set-state-in-effect
  useEffect(()=>{if(archived){setFrom("");setTo("")}},[party.id,archived]);
  const canCreatePayment = !archived && canManage("cash-post");
  const canEditPayment = !archived && canManage("cash-edit");
  const canDeleteLegacy = canManage("cash-delete");
  const canDeletePayment = !archived && canDeleteLegacy;
  // Native legacy payment/settlement/offset records remain visible so old installations can safely unwind them.
  const kinds=["return","payment","settlement","offset","party-opening"];
  const docs=data.documents
    .filter(d=>d.partyId===party.id&&(kinds.includes(d.kind) || (commercialDocumentFamily(d.kind) === "sale" && (customer || trader)) || (commercialDocumentFamily(d.kind) === "purchase" && (!customer || trader))))
    .filter(d=>{ const day=invoiceHistoryDisplayDay(d); return (!from||day>=from)&&(!to||day<=to); });
  const paymentBaseline=useRef(""),paymentSnapshot=()=>JSON.stringify({amount,paymentMethod,direction,note,businessDate:paymentBusinessDate}),paymentDirty=()=>editingPaymentId?paymentSnapshot()!==paymentBaseline.current:Boolean(amount||paymentMethod||note||paymentChoice);
  const resetPaymentEditor=()=>{setEditingPaymentId(null);setAmount("");setNote("");setPaymentMethod("");setDirection("receive");setPaymentBusinessDate("");paymentBaseline.current=""};
  const loadPayment=(document:DocumentRecord)=>{if(!canManagePartyPayment(document,canEditPayment)){openDoc(document.id);return false}const historicalAccount=data.paymentAccounts.find(account=>account.id===document.paymentMethod||account.code===document.paymentMethod),values={amount:String(document.cashAmount??document.total),paymentMethod:historicalAccount?.id??"",direction:document.partyCashDirection,note:String((document as DocumentRecord&{note?:string|null}).note??""),businessDate:invoiceHistoryDisplayDay(document)};setEditingPaymentId(document.id);setAmount(values.amount);setPaymentMethod(values.paymentMethod);setDirection(values.direction);setNote(values.note);setPaymentBusinessDate(values.businessDate);paymentBaseline.current=JSON.stringify(values);return true};
  const editPayment=async(document:DocumentRecord)=>{if(!canManagePartyPayment(document,canEditPayment)){openDoc(document.id);return}if(!await prepareEditorReplacement())return;loadPayment(document)};
  useEffect(()=>{registerEditorGuard({isEditing:()=>Boolean(editingPaymentId)||paymentDirty()||Boolean(openingGuard.current?.isEditing()),isDirty:()=>paymentDirty()||Boolean(openingGuard.current?.isDirty()),discard:()=>{resetPaymentEditor();openingGuard.current?.discard()}});return()=>registerEditorGuard(null)});
  // eslint-disable-next-line react-hooks/exhaustive-deps, react-hooks/set-state-in-effect
  useEffect(()=>{const document=editRequest?data.documents.find(item=>item.id===editRequest&&item.partyId===party.id&&["payment","party-opening"].includes(item.kind)):null;if(document){setFrom("");setTo("");if(document.kind==="party-opening")setOpeningEditRequest(document.id);else loadPayment(document);clearEditRequest()}},[editRequest]);
  const submit=async()=>{
    const edited=data.documents.find(document=>document.id===editingPaymentId&&document.partyId===party.id);
    if(!validInvoiceDay(paymentBusinessDate)||(editingPaymentId?!canManagePartyPayment(edited,canEditPayment):!canCreatePayment))return;
    const dates=!paymentChoice || (edited && invoiceHistoryDisplayDay(edited)===paymentBusinessDate) ? {} : {businessDate:paymentBusinessDate};
    await run({type:editingPaymentId?"party-cash.update":"party-cash.post",...(editingPaymentId?{documentId:editingPaymentId}:{partyId:party.id,partyType:resolvePartyType(party)}),...dates,direction,amount:val(amount),paymentMethod,note},tr("تم تسجيل الحركة"),resetPaymentEditor);
  };
  const removePayment=async(document:DocumentRecord)=>{if(!canManagePartyPayment(document,canDeletePayment))return;if(!await confirmAction({message:tr("party.movementDeleteConfirm",{number:displayDocumentNumber(document)}),confirmLabel:tr("حذف"),tone:"danger"}))return;await run({type:"party-cash.void",documentId:document.id},tr("تم إلغاء الحركة"),()=>{if(editingPaymentId===document.id)resetPaymentEditor()})};
  const canVoidOpening=(document:DocumentRecord)=>canOpening&&!archived&&document.kind==="party-opening"&&document.status==="posted"&&!document.legacyKey&&Number.isFinite(document.partyOpeningContribution)&&Number.isSafeInteger(document.revision??0);
  const removeOpening=async(document:DocumentRecord)=>{
    if(!canVoidOpening(document)||!await prepareEditorReplacement())return;
    const describe=(value:number)=>value===0?tr("الحساب متوازن"):`${money(Math.abs(value))} · ${tr(value>0?"مستحق لنا":"مستحق علينا")}`;
    if(!await confirmAction({title:tr("partyOpening.void"),message:tr("partyOpening.voidPreview",{before:describe(balance),after:describe(balance-Number(document.partyOpeningContribution))}),confirmLabel:tr("حذف"),tone:"danger"}))return;
    await run({type:"party-opening.void",documentId:document.id,expectedRevision:Number(document.revision??0)},tr("تم إلغاء رصيد البداية"),()=>setOpeningEditRequest(null));
  };
  const removeLegacy=async(document:DocumentRecord)=>{if(!canDeleteLegacy||!isNativeLegacyPartyDocument(document))return;if(!await confirmAction({message:tr("legacyParty.voidConfirm",{number:displayDocumentNumber(document)}),confirmLabel:tr("حذف"),tone:"danger"}))return;await run({type:"legacy-party-document.void",documentId:document.id},tr("legacyParty.voidSuccess"))};
  return <section className={`party-detail ${partyType + "-detail"}`}><div className="party-detail-top"><FramedSection title={tr(presentation.account)} className="party-account-summary"><div className="party-identity"><div className="party-identity-field"><small>{tr("الاسم")}</small><strong>{party.name}</strong><small>{tr("الهاتف")}</small><strong><bdi dir="ltr">{party.phone||"—"}</bdi></strong></div></div><div className={`party-balance ${balance>0?"receivable":balance<0?"payable":"neutral"}`}><span>{balance>0?tr("مستحق لنا"):balance<0?tr("مستحق علينا"):tr("الحساب متوازن")}</span><MoneyValue value={Math.abs(balance)} tone={balance>0?"positive":balance<0?"negative":"neutral"} className="financial-amount-summary"/></div></FramedSection>{(editingPaymentId?canEditPayment:canCreatePayment)&&<FramedSection title={editingPaymentId?`${tr("تعديل")} · ${tr("حركة مالية")}`:tr("حركة مالية")} className="party-payment-panel"><div className="party-payment-row"><div className="party-cash-direction"><button type="button" className="selection-option" aria-pressed={direction==="receive"} onClick={()=>setDirection("receive")}>{trader ? tr("استلام من التاجر") : `${tr("استلام من")} ${tr(presentation.noun)}`}</button><button type="button" className="selection-option" aria-pressed={direction==="pay"} onClick={()=>setDirection("pay")}>{tr(presentation.pay)}</button></div><label>{tr("الحساب")}<PaymentAccountSelect accounts={data.paymentAccounts} activeOnly preserveSelected={Boolean(editingPaymentId)} value={paymentMethod} onChange={setPaymentMethod}/></label><label>{tr("المبلغ")}<Num value={amount} onChange={setAmount}/></label><label>{tr("invoice.accountingDate")}<input type="date" dir="ltr" required value={paymentBusinessDate} onChange={e=>setPaymentBusinessDate(!editingPaymentId && e.target.value===today ? "" : e.target.value)}/></label><label>{tr("ملاحظة")}<input value={note} onChange={e=>setNote(e.target.value)}/></label><div className="party-row-actions"><button className="primary" disabled={!Number.isFinite(val(amount))||val(amount)<=0||!paymentMethod||!validInvoiceDay(paymentBusinessDate)} onClick={()=>void submit()}>{editingPaymentId?tr("حفظ التعديل"):tr("تسجيل الحركة")}</button>{editingPaymentId&&<button type="button" className="soft" onClick={resetPaymentEditor}>{tr("إلغاء التعديل")}</button>}</div></div></FramedSection>}</div><PartyOpeningPanel key={party.id} party={party} documents={data.documents} canManage={canOpening} run={run} registerGuard={registerOpeningGuard} prepareEditorReplacement={prepareEditorReplacement} editRequest={openingEditRequest} clearEditRequest={()=>setOpeningEditRequest(null)}/><FramedSection title={tr("سجل الحساب")} className="party-history"><div className="party-history-toolbar"><CompactDateRange from={from} to={to} allTime={!from&&!to} onAllTime={()=>{setFrom("");setTo("")}} onFromChange={setFrom} onToChange={setTo}/></div><Recent title={tr("الحركات")} docs={docs} openDoc={openDoc} parties={data.parties} bare privateAmounts actions={document=>document.kind==="party-opening"?<LifecycleActions onEdit={canOpening&&!archived&&document.status==="posted"?()=>void (async()=>{if(await prepareEditorReplacement())setOpeningEditRequest(document.id)})():undefined} onVoid={canVoidOpening(document)?()=>void removeOpening(document):undefined}/>:document.kind==="payment"&&document.partyCashDirection?<LifecycleActions onEdit={canManagePartyPayment(document,canEditPayment)?()=>void editPayment(document):undefined} onVoid={canManagePartyPayment(document,canDeletePayment)?()=>void removePayment(document):undefined}/>:isNativeLegacyPartyDocument(document)?<LifecycleActions onVoid={canDeleteLegacy?()=>void removeLegacy(document):undefined}/>:null}/><PartyMetricStrip items={trader ? [
    { labelKey: "مبيعاتنا للتاجر", value: summary?.customerTradeTotal ?? 0 },
    { labelKey: "مشترياتنا من التاجر", value: summary?.supplierTradeTotal ?? 0 },
    { labelKey: "إجمالي ما دفع لنا", value: summary?.cashIn ?? 0, tone: "positive" },
    { labelKey: "إجمالي ما دفعناه له", value: summary?.cashOut ?? 0, tone: "negative" },
  ] : tradeTotals}/></FramedSection></section>;
}

export const ALL_WAREHOUSES="__all_warehouses__";
export function periodQuantity(documents:DocumentRecord[],productId:string,warehouseIds:string|string[],kind:"purchase"|"sale",from:string,to:string){const ids=new Set(Array.isArray(warehouseIds)?warehouseIds:[warehouseIds]);return documents.filter(document=>document.kind===kind&&document.status==="posted"&&!!document.warehouseId&&ids.has(document.warehouseId)&&(!from||invoiceEffectiveDay(document)>=from)&&(!to||invoiceEffectiveDay(document)<=to)).reduce((sum,document)=>sum+document.lines.filter(line=>line.productId===productId).reduce((lineSum,line)=>lineSum+Number(line.quantity),0),0)}


function WarehouseAdmin({data,run,canDelete}:{data:BootstrapData;run:RunCommand;canDelete:boolean}){
  const confirmAction=useAppConfirm(),canCreate=canUseCapability(data.principal,"warehouses.create"),canEdit=canUseCapability(data.principal,"warehouses.edit");
  const [newName,setNewName]=useState(""),[names,setNames]=useState<Record<string,string>>({});
  const active=activeWarehouses(data.warehouses);
  return <section className="workspace-page warehouse-admin">{canCreate&&<FramedSection title={tr("إضافة مخزن")}><div className="warehouse-admin-create"><input value={newName} onChange={e=>setNewName(e.target.value)} placeholder={tr("اسم المخزن الجديد")}/><button className="primary" disabled={!newName.trim()} onClick={async()=>{await run({type:"warehouse.create",name:newName},tr("تمت إضافة المخزن"));setNewName("")}}><Plus/>  {tr("إضافة مخزن")}</button></div></FramedSection>}<FramedSection title={tr("إدارة المخازن")} className="scroll-panel"><div className="erp-table-wrap"><table className="erp-table"><thead><tr><th>{tr("المخزن")}</th><th>{tr("الحالة")}</th><th>{tr("الاسم الجديد")}</th><th>{tr("إجراءات")}</th></tr></thead><tbody>{active.map(warehouse=><tr key={warehouse.id}><td className="name-cell">{warehouse.name}</td><td>{warehouse.isSalesDefault?tr("مخزن البيع"):tr("نشط")}</td><td><input disabled={!canEdit} value={names[warehouse.id]??""} onChange={e=>setNames(current=>({...current,[warehouse.id]:e.target.value}))} placeholder={warehouse.name}/></td><td className="action-cell">{canEdit&&<button className="soft" disabled={!names[warehouse.id]?.trim()} onClick={()=>void run({type:"warehouse.update",id:warehouse.id,name:names[warehouse.id]},tr("تم تعديل اسم المخزن"))}>{tr("حفظ الاسم")}</button>}{canEdit&&<button className="soft" disabled={warehouse.isSalesDefault} onClick={()=>void run({type:"warehouse.default",warehouseId:warehouse.id},tr("تم تعيين مخزن البيع"))}>{warehouse.isSalesDefault?tr("مخزن البيع"):tr("تعيين للبيع")}</button>}{canDelete&&<button className="danger compact-delete" onClick={async()=>{if(await confirmAction({message:tr("سيتم حذف المخزن الفارغ أو أرشفته عند وجود تاريخ مرتبط. هل تريد المتابعة؟"),confirmLabel:tr("حذف المخزن"),tone:"danger"}))void run({type:"warehouse.delete",id:warehouse.id},tr("تم حذف أو أرشفة المخزن"))}}>{tr("حذف")}</button>}</td></tr>)}</tbody></table></div></FramedSection></section>;
}

function Warehouses({ data, openDoc, sourceRequest, clearSourceRequest }: { data: BootstrapData; run: RunCommand; openDoc: (id: string) => void; sourceRequest?: string | null; clearSourceRequest?: () => void }) {
  const {locale}=useI18n();
  const availableWarehouses=activeWarehouses(data.warehouses), activeWarehouseIds=availableWarehouses.map(warehouse=>warehouse.id), [wh, setWh] = useState(soleWarehouseId(data.warehouses)||ALL_WAREHOUSES), [q, setQ] = useState(""), [detailProduct, setDetailProduct] = useState<Product | null>(null), [movementFilter, setMovementFilter] = useState("all");
  const [categoryId, setCategoryId] = useState("");
  const selectedCategoryId = data.categories.some(category => category.id === categoryId) ? categoryId : "";
  const categoryLabel = data.categories.find(category => category.id === selectedCategoryId)?.name ?? tr("كل الفئات");
  const today=useCurrentShopDay(),[draftFrom,setDraftFrom,draftTo,setDraftTo]=useShopRange(today),[committedPeriod,setCommittedPeriod]=useState<CommittedPeriod>(null),[hasInventoryView,setHasInventoryView]=useState(false),[periodError,setPeriodError]=useState(""),[printingInventory,setPrintingInventory]=useState(false),[inventoryOutputOpen,setInventoryOutputOpen]=useState(false);
  useEffect(()=>{
    if(!sourceRequest)return;
    const timeout=window.setTimeout(()=>{
      const product=data.products.find(item=>item.id===sourceRequest);
      setWh(soleWarehouseId(data.warehouses)||ALL_WAREHOUSES);setCategoryId("");setDraftFrom("");setDraftTo("");setCommittedPeriod(null);setHasInventoryView(true);setQ("");setMovementFilter("all");
      if(product)setDetailProduct(product);
      clearSourceRequest?.();
    },0);
    return()=>window.clearTimeout(timeout);
  },[sourceRequest,data.products,data.warehouses,clearSourceRequest]);
  const allSelected=wh===ALL_WAREHOUSES, scopedWarehouseIds=allSelected?activeWarehouseIds:[wh];
  const qty = (product: Product) => inventoryProductQuantity(product, scopedWarehouseIds);
  const inventory = buildWarehouseInventory({ products: data.products, warehouseIds: scopedWarehouseIds, categoryId: selectedCategoryId, query: q });
  const filteredProducts = inventory.products;
  const inventoryValueFor = (product: Product) => inventoryValueAcrossWarehouses(product, scopedWarehouseIds);
  const inventoryCostFor = (product: Product) => inventoryAverageUnitCostAcrossWarehouses(product, scopedWarehouseIds);
  const {sort:inventorySort,sortedRows:products,toggle:toggleInventorySort}=useSortableRows(filteredProducts,[{key:"name",type:"text",get:p=>p.name},{key:"barcode",type:"text",get:p=>p.barcode},{key:"cost",type:"money",get:inventoryCostFor},{key:"quantity",type:"number",get:qty},{key:"purchased",type:"number",get:p=>periodStockMovementQuantity(data.movements,p.id,scopedWarehouseIds,"purchase",committedPeriod?.from??"",committedPeriod?.to??"")},{key:"sold",type:"number",get:p=>periodStockMovementQuantity(data.movements,p.id,scopedWarehouseIds,"sale",committedPeriod?.from??"",committedPeriod?.to??"")},{key:"value",type:"money",get:inventoryValueFor}]);
  const inventoryValue = inventory.summary.value;
  const totalQuantityLabel = inventoryQuantityLabel(inventory.summary, { pieces: tr("وحدة"), millilitres: tr("مل"), format: number });
  const productUnitLabel = (product: Product) => tr(inventoryProductUnit(product) === "ml" ? "مل" : "وحدة");
  const chooseWarehouse = (value: string) => { setWh(value); setQ(""); setDetailProduct(null); setHasInventoryView(false); setPeriodError(""); };
  const chooseCategory = (value: string) => { setCategoryId(value); setDetailProduct(null); };
  const commitPeriod=()=>{const issue=validateRequiredDateRange(draftFrom,draftTo);if(issue){setPeriodError(dateRangeIssueMessage(issue));return}setPeriodError("");setDraftFrom(draftFrom);setDraftTo(draftTo);setCommittedPeriod({from:draftFrom,to:draftTo});setHasInventoryView(true)};
  const showAllInventory=()=>{setDraftFrom("");setDraftTo("");setCommittedPeriod(null);setQ("");setHasInventoryView(true);setPeriodError("")};
  const periodFrom=committedPeriod?.from??"",periodTo=committedPeriod?.to??"",scopeLabel=allSelected?tr("كل المخازن"):availableWarehouses.find(warehouse=>warehouse.id===wh)?.name??tr("المخزن");
  const inventoryPeriodLabel=committedPeriod===null?tr("كل الفترة"):`${tr("من")} ${formatDate(periodFrom)} ${tr("إلى")} ${formatDate(periodTo)}`;
  const printInventory=async(choice:OutputChoice)=>{
    if(!hasInventoryView||printingInventory)return;
    setInventoryOutputOpen(false);setPrintingInventory(true);
    try{
      const base=exportFileBase(`${tr("جرد المخازن")}-${scopeLabel}-${categoryLabel}`);
      if(choice==="printer")await printPreparedWorkspace();
      else if(choice==="pdf"){
        const saved=await savePreparedWorkspacePdf(base);
        if(!saved.ok&&!saved.canceled)throw new Error(saved.error||"pdf-export-failed");
      }else{
        const rows:Array<Array<string|number>>=[
          [tr("رقم"),tr("اسم المنتج"),tr("الباركود"),tr("سعر الشراء"),tr("الكمية الحالية"),tr("وحدة الرصيد"),tr("الكمية المشتراة"),tr("الكمية المباعة"),tr("قيمة المخزون")],
          ...products.map((product,index)=>[index+1,product.name,product.barcode||"",inventoryCostFor(product),qty(product),productUnitLabel(product),
            periodStockMovementQuantity(data.movements,product.id,scopedWarehouseIds,"purchase",periodFrom,periodTo),
            periodStockMovementQuantity(data.movements,product.id,scopedWarehouseIds,"sale",periodFrom,periodTo),inventoryValueFor(product)]),
        ];
        const summary:Array<Array<string|number>>=[
          [tr("البيان"),tr("القيمة")],[tr("المخزن"),scopeLabel],[tr("الفئة"),categoryLabel],[tr("الفترة"),inventoryPeriodLabel],
          ...(q.trim()?[[tr("بحث"),q.trim()]]:[]),[tr("عدد المنتجات"),inventory.summary.count],
          ...((inventory.summary.hasPieces||!inventory.summary.hasMillilitres)?[[`${tr("إجمالي الكمية")} (${tr("وحدة")})`,inventory.summary.pieces]]:[]),
          ...(inventory.summary.hasMillilitres?[[`${tr("إجمالي الكمية")} (${tr("مل")})`,inventory.summary.millilitres]]:[]),
          [tr("قيمة المخزون"),inventoryValue],
        ];
        const cellFormats=rows.map((row,index)=>row.map((_,column)=>index>0&&(column===3||column===8)?"number" as const:null));
        const saved=await saveExcelFile(base,createXlsx([
          {name:tr("جرد المخازن"),rows,cellFormats,rtl:locale==="ar"},
          {name:tr("الملخص"),rows:summary,rtl:locale==="ar"},
        ]));
        if(!saved.ok&&!saved.canceled)throw new Error(saved.error||"xlsx-export-failed");
      }
    }catch{showTransientNotice(locale==="ar"?"تعذر تجهيز الإخراج.":"Échec de la préparation de l’export.")}
    finally{setPrintingInventory(false)}
  };
  return <>{inventoryOutputOpen&&<OutputChoiceDialog title={tr("جرد المخازن")} busy={printingInventory} close={()=>setInventoryOutputOpen(false)} onChoose={printInventory}/>} {printingInventory&&createPortal(<div className="workspace-print-portal inventory-print-portal" dir={locale==="ar"?"rtl":"ltr"}>
    <header className="workspace-print-header"><div><strong>{data.branding.storeName||APP_NAME}</strong><h1>{tr("جرد المخازن")}</h1></div><div className="workspace-print-meta"><span><small>{tr("المخزن")}</small><b>{scopeLabel}</b></span><span><small>{tr("الفئة")}</small><b>{categoryLabel}</b></span><span><small>{tr("الفترة")}</small><b>{inventoryPeriodLabel}</b></span>{q.trim()&&<span><small>{tr("بحث")}</small><b>{q.trim()}</b></span>}</div></header>
    <div className="workspace-print-kpis inventory-print-kpis"><span><small>{tr("عدد المنتجات")}</small><b>{number(inventory.summary.count)}</b></span><span><small>{tr("إجمالي الكمية")}</small><b>{totalQuantityLabel}</b></span><span><small>{tr("قيمة المخزون")}</small><b>{money(inventoryValue)}</b></span></div>
    <table className="workspace-print-table inventory-print-table">
      <colgroup>{["4%","22%","12%","10%","10%","7%","11%","11%","13%"].map((width,index)=><col key={index} style={{width}}/>)}</colgroup>
      <thead><tr><th>{tr("رقم")}</th><th>{tr("اسم المنتج")}</th><th>{tr("الباركود")}</th><th>{tr("سعر الشراء")}</th><th>{tr("الكمية الحالية")}</th><th>{tr("وحدة الرصيد")}</th><th>{tr("الكمية المشتراة")}</th><th>{tr("الكمية المباعة")}</th><th>{tr("قيمة المخزون")}</th></tr></thead>
      <tbody>{products.map((product,index)=><tr key={product.id}><td>{number(index+1)}</td><td className="workspace-print-name"><ProductName name={product.name}/></td><td dir="ltr">{product.barcode||"—"}</td><td>{money(inventoryCostFor(product))}</td><td>{number(qty(product))}</td><td>{productUnitLabel(product)}</td><td>{number(periodStockMovementQuantity(data.movements,product.id,scopedWarehouseIds,"purchase",periodFrom,periodTo))}</td><td>{number(periodStockMovementQuantity(data.movements,product.id,scopedWarehouseIds,"sale",periodFrom,periodTo))}</td><td>{money(inventoryValueFor(product))}</td></tr>)}</tbody>
    </table>
    <footer className="workspace-print-footer"><span>{data.branding.footerNote||tr("جرد مخزون")}</span><small>{tr("تم إنشاء هذا المستند بواسطة")} {APP_NAME}</small></footer>
  </div>,document.body)}<section className="warehouse-workspace"><FramedSection title={tr("جرد المخازن")} className="inventory-panel">
    <div className="inventory-overview inventory-toolbar">
      <div className="inventory-filter-controls">
        <SearchableSelect value={wh} onChange={chooseWarehouse} placeholder={tr("اختر المخزن")} searchPlaceholder={tr("ابحث عن مخزن")} ariaLabel={tr("المخزن")} floating options={[{value:ALL_WAREHOUSES,label:tr("كل المخازن")},...availableWarehouses.map(w => ({ value: w.id, label: w.name }))]}/>
        <SearchableSelect value={selectedCategoryId} onChange={chooseCategory} placeholder={tr("كل الفئات")} searchPlaceholder={tr("ابحث عن فئة")} ariaLabel={tr("فلتر فئة المنتجات")} floating options={[{value:"",label:tr("كل الفئات")},...data.categories.map(category=>({value:category.id,label:category.name}))]}/>
        <CompactDateRange from={draftFrom} to={draftTo} allTime={hasInventoryView&&committedPeriod===null} onApply={commitPeriod} onAllTime={showAllInventory} onFromChange={setDraftFrom} onToChange={setDraftTo}/>
        <button className="soft inventory-print" disabled={!hasInventoryView||printingInventory} onClick={() => setInventoryOutputOpen(true)}><Printer /> {tr("طباعة الجرد")}</button>
      </div>
      <div className="inventory-overview-metrics">
        <span className="inventory-value-card"><small>{tr("قيمة المخزون")}</small><b>{hasInventoryView?money(inventoryValue):"—"}</b></span>
        <span><small>{tr("عدد المنتجات")}</small><b>{hasInventoryView?number(inventory.summary.count):"—"}</b></span>
        <span><small>{tr("إجمالي الكمية")}</small><b>{hasInventoryView?totalQuantityLabel:"—"}</b></span>
      </div>
    </div>
    {periodError&&<small className="period-error">{periodError}</small>}
    {hasInventoryView?<div className="inventory-browser"><div className="inventory-list-panel">
      <label className="search compact-search"><Search /><input value={q} onChange={e=>setQ(e.target.value)} placeholder={tr("ابحث بالاسم أو الكود أو الباركود")}/></label>
      <div className="erp-table-wrap warehouse-scroll inventory-body"><table className="erp-table inventory-grid" aria-label={tr("جرد المخزن")}>
        <thead><tr><th>{tr("رقم")}</th><SortableTableHeader column="name" label={tr("اسم المنتج")} sort={inventorySort} toggle={toggleInventorySort}/><SortableTableHeader column="barcode" label={tr("الباركود")} sort={inventorySort} toggle={toggleInventorySort}/><SortableTableHeader column="cost" label={tr("سعر الشراء")} sort={inventorySort} toggle={toggleInventorySort}/><SortableTableHeader column="quantity" label={tr("الكمية الحالية")} sort={inventorySort} toggle={toggleInventorySort}/><th>{tr("وحدة الرصيد")}</th><SortableTableHeader column="purchased" label={tr("الكمية المشتراة")} sort={inventorySort} toggle={toggleInventorySort}/><SortableTableHeader column="sold" label={tr("الكمية المباعة")} sort={inventorySort} toggle={toggleInventorySort}/><SortableTableHeader column="value" label={tr("قيمة المخزون")} sort={inventorySort} toggle={toggleInventorySort}/></tr></thead>
        <tbody>{products.map((product,index)=><tr className={detailProduct?.id===product.id?"selected":""} key={product.id} onClick={()=>{setDetailProduct(product);setMovementFilter("all")}}>
          <td className="num-cell">{number(index+1)}</td><td className="name-cell"><ProductName name={product.name}/>{isProductExpired(product)&&<small className="expired-badge">{tr("منتهي — غير قابل للبيع")}</small>}</td><td dir="ltr">{product.barcode||"—"}</td><td className="num-cell">{money(inventoryCostFor(product))}</td><td className="num-cell">{number(qty(product))}</td><td>{productUnitLabel(product)}</td><td className="num-cell">{number(periodStockMovementQuantity(data.movements,product.id,scopedWarehouseIds,"purchase",periodFrom,periodTo))}</td><td className="num-cell">{number(periodStockMovementQuantity(data.movements,product.id,scopedWarehouseIds,"sale",periodFrom,periodTo))}</td><td className="num-cell">{money(inventoryValueFor(product))}</td>
        </tr>)}{!products.length&&<tr><td colSpan={9}>{tr("لا توجد منتجات مطابقة للبحث")}</td></tr>}</tbody>
      </table></div>
    </div></div>:<div className="inventory-empty">{tr("اختر الفترة ثم اضغط عرض، أو اختر عرض الكل")}</div>}
    {detailProduct&&createPortal(<div className="modal-overlay section-warehouses" role="dialog" aria-modal="true"><div className="modal-card product-movement-modal"><ProductMovementPanel product={detailProduct} selectedWarehouseId={wh} data={data} filter={movementFilter} setFilter={setMovementFilter} close={()=>setDetailProduct(null)} openDoc={openDoc} from={periodFrom} to={periodTo}/></div></div>,document.body)}
  </FramedSection></section></>;
}

function ProductMovementPanel({ product, selectedWarehouseId, data, filter, setFilter, close, openDoc, from, to }: { product: Product; selectedWarehouseId: string; data: BootstrapData; filter: string; setFilter: (value: string) => void; close: () => void; openDoc: (id: string) => void; from:string;to:string }) {
  const {locale}=useI18n(),[printingMovement,setPrintingMovement]=useState(false),[movementOutputOpen,setMovementOutputOpen]=useState(false);
  const warehouseIds=new Set(data.warehouses.map(warehouse=>warehouse.id)),allSelected=selectedWarehouseId===ALL_WAREHOUSES;
  const selectedQty = allSelected?[...warehouseIds].reduce((sum,id)=>sum+stockInWarehouse(product,id),0):stockInWarehouse(product, selectedWarehouseId), current = selectedQty;
  const selectedWarehouse = data.warehouses.find(warehouse => warehouse.id === selectedWarehouseId),scopeLabel=allSelected?tr("كل المخازن"):selectedWarehouse?.name??tr("المخزن");
  const movementLabel=useCallback((type:string,delta:number)=>{const presentation=stockMovementPresentationType(type,delta);return movementLabels[presentation]?tr(movementLabels[presentation]):presentation},[locale]);
  const movements=data.movements.filter(movement=>movement.productId===product.id&&(allSelected?warehouseIds.has(movement.warehouseId):movement.warehouseId===selectedWarehouseId)&&stockMovementInPeriod(movement,from,to)&&(filter==="all"||stockMovementMatchesFilter(movement.type,filter)));
  const documentsById=useMemo(()=>new Map(data.documents.map(document=>[document.id,document])),[data.documents]);
  const movementDocument=(movement:BootstrapData["movements"][number])=>documentsById.get(movement.documentId);
  const party=(document:DocumentRecord)=>(document.partyId?data.parties.find(p=>p.id===document.partyId)?.name:null)||invoicePartyName(document)||(document.kind==="sale"?tr("بيع مباشر"):tr("شراء مباشر"));
  const movementDetails=(movement:BootstrapData["movements"][number])=>{const document=movementDocument(movement);if(document?.kind==="purchase"||document?.kind==="sale")return party(document);if(document?.kind==="transfer")return `${document.warehouseName??"—"} ← ${document.destinationWarehouseName??"—"}`;if(document?.kind==="adjustment")return `${movement.warehouseName} · ${number(movement.balanceBefore)} ← ${number(movement.balanceAfter)} · ${document.title??tr("بدون سبب")}`;return `${movement.warehouseName} · ${number(movement.balanceBefore)} ← ${number(movement.balanceAfter)}`};
  const movementPrice=(movement:BootstrapData["movements"][number])=>{const document=movementDocument(movement);if(document?.kind!=="purchase"&&document?.kind!=="sale")return null;return document.lines.find(line=>line.productId===product.id)?.unitPrice??null};
  const movementNumber=(movement:BootstrapData["movements"][number])=>{const document=movementDocument(movement);return document?displayDocumentNumber(document):movement.documentNumber};
  const movementColumns=useMemo(()=>[{key:"date",type:"date" as const,get:(m:BootstrapData["movements"][number])=>m.occurredAt},{key:"kind",type:"text" as const,get:(m:BootstrapData["movements"][number])=>movementLabel(m.type,m.quantityDelta)},{key:"party",type:"text" as const,get:(m:BootstrapData["movements"][number])=>movementDetails(m)},{key:"quantity",type:"number" as const,get:(m:BootstrapData["movements"][number])=>m.quantityDelta},{key:"price",type:"money" as const,get:(m:BootstrapData["movements"][number])=>movementPrice(m)??0},{key:"number",type:"text" as const,get:(m:BootstrapData["movements"][number])=>movementNumber(m)}],[movementLabel,documentsById,product.id,selectedWarehouseId,allSelected,locale]),{sort:movementSort,sortedRows:movementRows,toggle:toggleMovementSort}=useSortableRows(movements,movementColumns);
  const movementPeriodLabel=!from&&!to?tr("كل الفترة"):`${from?formatDate(from):"—"} — ${to?formatDate(to):"—"}`,filterLabel=([["all",tr("الكل")],["purchase",tr("شراء")],["sale",tr("بيع")],["transfer",tr("تحويل")],["adjustment",tr("تصحيح")]].find(([id])=>id===filter)?.[1]??tr("الكل"));
  const printMovement=async(choice:OutputChoice)=>{if(printingMovement)return;setMovementOutputOpen(false);setPrintingMovement(true);try{const base=exportFileBase(`${tr("حركة المنتج")}-${product.name}`);if(choice==="printer")await printPreparedWorkspace();else if(choice==="pdf"){const saved=await savePreparedWorkspacePdf(base);if(!saved.ok&&!saved.canceled)throw new Error(saved.error||"pdf-export-failed")}else{const rows:Array<Array<string|number>>=[[tr("التاريخ"),tr("العملية"),tr("الطرف / المخزن"),tr("الكمية"),tr("السعر"),tr("المستند")],...movementRows.map(movement=>{const price=movementPrice(movement);return[formatOperationDateTime(movement),movementLabel(movement.type,movement.quantityDelta),movementDetails(movement),movement.quantityDelta,price??"",movementNumber(movement)]})];const summary:Array<Array<string|number>>=[[tr("البيان"),tr("القيمة")],[tr("المنتج"),product.name],[tr("المخزن"),scopeLabel],[tr("الفترة"),movementPeriodLabel],[tr("الفلتر"),filterLabel],[tr("الكمية الحالية"),selectedQty],[tr("تكلفة الوحدة"),inventoryUnitCost(product)],[tr("عدد الحركات"),movementRows.length]];const saved=await saveExcelFile(base,createXlsx([{name:tr("حركة المنتج"),rows},{name:tr("الملخص"),rows:summary}]));if(!saved.ok&&!saved.canceled)throw new Error(saved.error||"xlsx-export-failed")}}catch{showTransientNotice(locale==="ar"?"تعذر تجهيز الإخراج.":"Échec de la préparation de l’export.")}finally{setPrintingMovement(false)}};
  return <>{movementOutputOpen&&<OutputChoiceDialog title={tr("تفاصيل المنتج وحركته")} busy={printingMovement} close={()=>setMovementOutputOpen(false)} onChoose={printMovement}/>} {printingMovement&&createPortal(<div className="workspace-print-portal movement-print-portal" dir={locale==="ar"?"rtl":"ltr"}>
    <header className="workspace-print-header"><div><strong>{data.branding.storeName||APP_NAME}</strong><h1>{tr("تفاصيل المنتج وحركته")}</h1></div><div className="workspace-print-meta"><span><small>{tr("المنتج")}</small><b>{product.name}</b></span><span><small>{tr("المخزن")}</small><b>{scopeLabel}</b></span><span><small>{tr("الفترة")}</small><b>{movementPeriodLabel}</b></span><span><small>{tr("الفلتر")}</small><b>{filterLabel}</b></span></div></header>
    <div className="workspace-print-kpis movement-print-kpis"><span><small>{tr("الكمية في")} {scopeLabel}</small><b>{number(selectedQty)}</b></span><span><small>{tr("تكلفة الوحدة")}</small><b>{money(inventoryUnitCost(product))}</b></span><span><small>{tr("القيمة في")} {scopeLabel}</small><b>{money(selectedQty*inventoryUnitCost(product))}</b></span><span><small>{tr("عدد الحركات")}</small><b>{number(movementRows.length)}</b></span></div>
    <table className="workspace-print-table movement-print-table"><colgroup><col style={{width:"17%"}}/><col style={{width:"14%"}}/><col style={{width:"29%"}}/><col style={{width:"11%"}}/><col style={{width:"13%"}}/><col style={{width:"16%"}}/></colgroup><thead><tr><th>{tr("التاريخ")}</th><th>{tr("العملية")}</th><th>{tr("الطرف / المخزن")}</th><th>{tr("الكمية")}</th><th>{tr("السعر")}</th><th>{tr("المستند")}</th></tr></thead><tbody>{movementRows.map(movement=>{const details=movementDetails(movement),price=movementPrice(movement);return <tr key={movement.id}><td>{formatOperationDateTime(movement)}</td><td>{movementLabel(movement.type,movement.quantityDelta)}</td><td>{details}</td><td>{number(movement.quantityDelta)}</td><td>{price===null?"—":money(price)}</td><td dir="ltr">{movementNumber(movement)}</td></tr>})}</tbody></table>
    <footer className="workspace-print-footer"><span>{data.branding.footerNote||product.name}</span><small>{tr("تم إنشاء هذا المستند بواسطة")} {APP_NAME}</small></footer>
  </div>,document.body)}<FramedSection title={tr("تفاصيل المنتج وحركته")} className="product-movement-panel"><div className="movement-product-head"><strong><ProductName name={product.name}/></strong><button className="soft" disabled={printingMovement} onClick={()=>setMovementOutputOpen(true)}><Printer/>  {tr("طباعة")}</button><button className="icon" aria-label={tr("إغلاق التفاصيل")} onClick={close}><X /></button></div><div className="movement-summary"><span><small>{tr("الكمية في")} {scopeLabel}</small><b>{number(selectedQty)}</b></span><span><small>{tr("إجمالي الكمية")}</small><b>{number(current)}</b></span><span><small>{tr("تكلفة الوحدة")}</small><b>{money(inventoryUnitCost(product))}</b></span><span><small>{tr("القيمة في")} {scopeLabel}</small><b>{money(selectedQty * inventoryUnitCost(product))}</b></span></div><div className="movement-filters">{[["all",tr("الكل")],["purchase",tr("شراء")],["sale",tr("بيع")],["transfer",tr("تحويل")],["adjustment",tr("تصحيح")]].map(([id,label]) => <button key={id} className="choice selection-option" aria-pressed={filter === id} onClick={() => setFilter(id)}>{label}</button>)}</div><div className="erp-table-wrap movement-timeline"><table className="erp-table" aria-label={tr("سجل حركة المنتج")}><colgroup><col style={{width:"17%"}}/><col style={{width:"13%"}}/><col style={{width:"27%"}}/><col style={{width:"13%"}}/><col style={{width:"14%"}}/><col style={{width:"16%"}}/></colgroup><thead><tr><SortableTableHeader column="date" label={tr("التاريخ")} sort={movementSort} toggle={toggleMovementSort}/><SortableTableHeader column="kind" label={tr("العملية")} sort={movementSort} toggle={toggleMovementSort}/><SortableTableHeader column="party" label={tr("الطرف / المخزن")} sort={movementSort} toggle={toggleMovementSort}/><SortableTableHeader column="quantity" label={tr("الكمية")} sort={movementSort} toggle={toggleMovementSort}/><SortableTableHeader column="price" label={tr("السعر")} sort={movementSort} toggle={toggleMovementSort}/><SortableTableHeader column="number" label={tr("المستند")} sort={movementSort} toggle={toggleMovementSort}/></tr></thead><tbody>{movementRows.map(movement=>{const details=movementDetails(movement),price=movementPrice(movement);return <tr key={movement.id} onClick={()=>movement.documentId&&openDoc(movement.documentId)}><td>{formatOperationDateTime(movement)}</td><td>{movementLabel(movement.type,movement.quantityDelta)}</td><td title={details}>{details}</td><td className="num-cell">{number(movement.quantityDelta)}</td><td className="num-cell">{price===null?"—":money(price)}</td><td dir="ltr">{movementNumber(movement)}</td></tr>})}{!movementRows.length&&<tr><td colSpan={6}>{tr("لا توجد حركات فعلية ضمن هذا الفلتر")}</td></tr>}</tbody></table></div></FramedSection></>;
}

function productArchiveStockQuantity(product: Product) {
  const visible=Object.values(product.stocks ?? {}).reduce((sum,value)=>{
    const quantity=Number(value);
    return sum+(Number.isFinite(quantity)?Math.abs(quantity):0);
  },0);
  const lots=(product.perfumeLots ?? []).reduce((sum,lot)=>sum+Object.values(lot.stocks ?? {}).reduce((lotSum,value)=>{
    const quantity=Number(value);
    return lotSum+(Number.isFinite(quantity)?Math.abs(quantity):0);
  },0),0);
  return Math.max(visible,lots);
}

function Products({ data, run, sourceRequest, clearSourceRequest, openProductMovements }: { data: BootstrapData; run: RunCommand; sourceRequest?: string | null; clearSourceRequest?: () => void; openProductMovements: (productId: string) => void }) {
  const confirmAction=useAppConfirm();
  const canCreate=canUseCapability(data.principal,"products.create"),canEdit=canUseCapability(data.principal,"products.edit"),canDelete=canUseCapability(data.principal,"products.delete");
  const [query, setQuery] = useState("");
  const [editing, setEditing] = useState<Product | null>(null);
  const [formOpen, setFormOpen] = useState(false);
  const [viewing, setViewing] = useState<Product | null>(null);
  const [showArchived, setShowArchived] = useState(false);
  const [categoryDialogOpen, setCategoryDialogOpen] = useState(false);
  const defaultCategoryId=data.categories.find(category=>category.systemKind==="perfume-fragrances")?.id??"";
  const [categoryFilter,setCategoryFilter]=useState(defaultCategoryId);
  const selectedCategoryFilter=categoryFilter&&!data.categories.some(category=>category.id===categoryFilter)?defaultCategoryId:categoryFilter;
  const [sort, setSort] = useState<{ key: "price" | "cost" | "stock"; direction: "asc" | "desc" } | null>(null);
  const normalized = query.trim().toLocaleLowerCase();
  const filteredProducts = useMemo(() => data.products.filter(product => showArchived ? product.isArchived === true : product.isArchived !== true).filter(product => !selectedCategoryFilter||product.categoryId===selectedCategoryFilter).filter(product => !normalized || `${product.name} ${product.sku} ${product.barcode}`.toLocaleLowerCase().includes(normalized)), [data.products, normalized, showArchived,selectedCategoryFilter]);
  const productSortColumns=useMemo(()=>[
    {key:"price",type:"money" as const,get:(product:Product)=>product.piecePrice},
    {key:"cost",type:"money" as const,get:(product:Product)=>product.lastPurchaseCost},
    {key:"stock",type:"number" as const,get:(product:Product)=>Object.values(product.stocks).reduce((sum,value)=>sum+Number(value),0)},
  ],[]);
  const products=useMemo(()=>sortTableRows(filteredProducts,sort,productSortColumns),[filteredProducts,sort,productSortColumns]);
  const toggleSort = (key: "price" | "cost" | "stock") => setSort(current => ({ key, direction: current?.key === key && current.direction === "asc" ? "desc" : "asc" }));
  const sortHeader = (id: "price" | "cost" | "stock", label: string) => <button className={sort?.key === id ? "sort-header active" : "sort-header"} onClick={() => toggleSort(id)}>{label}{sort?.key === id && <span>{sort.direction === "asc" ? "↑" : "↓"}</span>}</button>;
  const openForm = (product: Product | null) => { setViewing(null); setEditing(product); setFormOpen(true); };
  useEffect(()=>{
    if(!sourceRequest)return;
    const timeout=window.setTimeout(()=>{
      const product=data.products.find(item=>item.id===sourceRequest);
      if(product){setViewing(canEdit?null:product);if(canEdit){setEditing(product);setFormOpen(true)}}
      clearSourceRequest?.();
    },0);
    return()=>window.clearTimeout(timeout);
  },[sourceRequest,data.products,canEdit,clearSourceRequest]);
  const remove = async (product: Product) => {
    const stocked=productArchiveStockQuantity(product)>0;
    const message=stocked?tr("هذا المنتج يحتوي على مخزون. عند المتابعة سيتم تصفير المخزون بتصحيح مخزون موثّق ثم أرشفة المنتج. هل تريد المتابعة؟"):tr("سيتم أرشفة المنتج مع الاحتفاظ بتاريخه. هل تريد المتابعة؟");
    if(await confirmAction({message,confirmLabel:tr("حذف المنتج"),tone:"danger"}))await run({type:"product.delete",id:product.id,...(stocked?{zeroStock:true}:{})},tr("تم حذف المنتج بأمان"));
  };
  const zeroArchivedStock=async(product:Product)=>{
    if(!await confirmAction({message:tr("سيتم تصفير مخزون المنتج المؤرشف وتسجيل تصحيح مخزون موثّق، وسيبقى المنتج مؤرشفًا. هل تريد المتابعة؟"),confirmLabel:tr("تصفير المخزون"),tone:"danger"}))return;
    await run({type:"product.stock-zero",id:product.id},tr("تم تصفير مخزون المنتج المؤرشف"));
  };
  return <section className="workspace-page products-page">
    <div className="toolbar workspace-toolbar">
      <label className="search compact-search"><Search /><input value={query} onChange={event => setQuery(event.target.value)} placeholder={tr("بحث سريع بالاسم أو الرمز أو الباركود")} /></label>
      <label className="product-category-filter"><span className="sr-only">{tr("الفئة")}</span><select aria-label={tr("فلتر فئة المنتجات")} value={selectedCategoryFilter} onChange={event=>setCategoryFilter(event.target.value)}><option value="">{tr("كل الفئات")}</option>{data.categories.map(category=><option key={category.id} value={category.id}>{category.name}</option>)}</select></label>
      <button className="soft selection-option" aria-pressed={showArchived} onClick={() => setShowArchived(value => !value)}>{showArchived ? tr("إخفاء المنتجات المحذوفة") : tr("المنتجات المحذوفة")}</button>
      {(canCreate||canEdit||canDelete)&&<button className="soft" type="button" onClick={() => setCategoryDialogOpen(true)}><Plus /> {tr("إدارة الفئات")}</button>}
      {canCreate&&<button className="primary" onClick={() => openForm(null)}><Plus />  {tr("إضافة منتج")}</button>}
    </div>
    <FramedSection title={tr("قائمة المنتجات")} className="scroll-panel product-management">
      <div className="erp-table-wrap product-table-viewport">
      <table className="erp-table" aria-label={tr("كل المنتجات")}><colgroup><col style={{width:"10%"}}/><col style={{width:"22%"}}/><col style={{width:"11%"}}/><col style={{width:"11%"}}/><col style={{width:"11%"}}/><col style={{width:"12%"}}/><col style={{width:"23%"}}/></colgroup><thead><tr>
        <th>{tr("رقم")}</th><th>{tr("الاسم")}</th><th>{sortHeader("price", tr("سعر البيع"))}</th><th>{tr("سعر الجملة")}</th><th>{sortHeader("cost", tr("سعر آخر شراء"))}</th><th>{sortHeader("stock", tr("المخزون"))}</th><th>{tr("إجراءات")}</th>
      </tr></thead><tbody>
        {products.map((product, index) => {
          const stock = Object.values(product.stocks).reduce((sum, value) => sum + Number(value), 0);
          return <tr key={product.id}><td className="num-cell">{number(index + 1)}</td><td className="name-cell"><ProductName name={product.name}/>{product.isArchived&&<small>{tr("مؤرشف")}</small>}{isProductExpired(product)&&<small className="expired-badge">{tr("منتهي — غير قابل للبيع")}</small>}</td><td className="num-cell">{product.piecePrice == null ? "—" : money(product.piecePrice)}</td><td className="num-cell">{product.wholesalePrice == null ? "—" : money(product.wholesalePrice)}</td><td className="num-cell">{product.lastPurchaseCost == null ? "—" : money(product.lastPurchaseCost)}</td><td className="num-cell">{number(stock)}{product.perfumeStockUnit==="ml"?" "+tr("مل"):""}</td><td className="action-cell">{canEdit&&<button className="soft" onClick={() => openForm(product)}>{tr("تعديل")}</button>}<button className="soft" onClick={() => setViewing(product)}>{tr("عرض التفاصيل")}</button>{product.isArchived?<>{canEdit&&<button className="soft" onClick={()=>void run({type:"product.restore",id:product.id},tr("تمت استعادة المنتج"))}>{tr("استعادة")}</button>}{canDelete&&productArchiveStockQuantity(product)>0&&<button className="danger compact-delete" disabled={["decant","bottle"].includes(product.perfumeForm??"")} title={tr("تسوية رصيد التقسيمات مطلوبة قبل الأرشفة")} onClick={()=>void zeroArchivedStock(product)}>{tr("تصفير المخزون")}</button>}</>:(canDelete&&<button className="danger compact-delete" disabled={["decant","bottle"].includes(product.perfumeForm??"")&&productArchiveStockQuantity(product)>0} title={["decant","bottle"].includes(product.perfumeForm??"")&&productArchiveStockQuantity(product)>0?tr("تسوية رصيد التقسيمات مطلوبة قبل الأرشفة"):undefined} onClick={() => void remove(product)}>{tr("حذف")}</button>)}</td></tr>;
        })}
        {!products.length && <tr><td colSpan={7}><Empty text={tr("لا توجد منتجات مطابقة للبحث")} /></td></tr>}
      </tbody></table></div>
    </FramedSection>
    {categoryDialogOpen && <div className="modal-overlay" role="dialog" aria-modal="true" aria-label={tr("إضافة فئة")}><ProductCategoryDialog categories={data.categories} run={run} close={() => setCategoryDialogOpen(false)} canCreate={canCreate} canEdit={canEdit} canDelete={canDelete} /></div>}
    {viewing && <div className="modal-overlay" role="dialog" aria-modal="true" aria-label={viewing.name}><style>{`.product-modal{scrollbar-width:none;-ms-overflow-style:none}.product-modal::-webkit-scrollbar{display:none}`}</style><div className="modal-card product-modal"><ProductDetails product={viewing} warehouses={data.warehouses} categories={data.categories} canEdit={canEdit} close={() => setViewing(null)} edit={() => openForm(viewing)} /></div></div>}
    {formOpen && <div className="modal-overlay" role="dialog" aria-modal="true" aria-label={editing ? `تعديل ${editing.name}` : tr("إضافة منتج")}><style>{`.product-modal{scrollbar-width:none;-ms-overflow-style:none}.product-modal::-webkit-scrollbar{display:none}`}</style><div className="modal-card product-modal"><ProductForm key={editing?.id??"new"} run={run} product={editing} warehouses={activeWarehouses(data.warehouses)} categories={data.categories} canAdjustOpening={canUseCapability(data.principal,"warehouses.adjust")} openProductMovements={openProductMovements} close={() => setFormOpen(false)} /></div></div>}
  </section>;
}

function ProductDetails({product,warehouses,categories,canEdit,close,edit}:{product:Product;warehouses:BootstrapData["warehouses"];categories:BootstrapData["categories"];canEdit:boolean;close:()=>void;edit:()=>void}){
  const category=product.categoryId?categories.find(item=>item.id===product.categoryId):null;
  const openingWarehouse=product.openingWarehouseId?warehouses.find(item=>item.id===product.openingWarehouseId):null;
  const stock=Object.values(product.stocks).reduce((sum,value)=>sum+Number(value),0);
  const status=product.isArchived?tr("مؤرشف"):isProductExpired(product)?tr("منتهي — غير قابل للبيع"):tr("صالح للبيع");
  const field=(label:string,value:ReactNode,className="")=><div className={`product-detail-field ${className}`.trim()}><small>{label}</small><strong>{value}</strong></div>;
  return <section className="panel product-form product-details">
    <div className="product-form-head"><div><small>{tr("بيانات المنتج")}</small><h2><ProductName name={product.name}/></h2></div><button type="button" className="icon" aria-label={tr("إغلاق")} onClick={close}><X /></button></div>
    <div className="product-form-halves">
      <FramedSection title={tr("المعلومات الأساسية")} className="product-form-group product-detail-group">
        {field(tr("اسم المنتج"),<ProductName name={product.name}/>)}
        {product.sku?.trim()&&field(tr("رمز المنتج"),<bdi dir="ltr">{product.sku}</bdi>)}
        {category&&field(tr("الفئة"),category.name)}
        {product.barcode?.trim()&&field(tr("الباركود"),<bdi dir="ltr">{product.barcode}</bdi>)}
        {product.expiryDate&&field(tr("تاريخ انتهاء الصلاحية — اختياري"),formatDate(product.expiryDate))}
        {product.note?.trim()&&field(tr("ملاحظة عن المنتج — اختياري"),product.note,"product-detail-note")}
        {field(tr("الحالة"),status)}
      </FramedSection>
      <FramedSection title={tr("الأسعار والمخزون")} className="product-form-group product-detail-group">
        {product.pieceCost!=null&&field(tr("سعر الشراء للفرد"),money(product.pieceCost))}
        {product.lastPurchaseCost!=null&&field(tr("سعر آخر شراء"),money(product.lastPurchaseCost))}
        {product.piecePrice!=null&&field(tr("سعر البيع للفرد"),money(product.piecePrice))}
        {product.wholesalePrice!=null&&field(tr("سعر البيع بالجملة"),money(product.wholesalePrice))}
        {product.openingStock!=null&&field(tr("رصيد البداية"),number(product.openingStock))}
        {product.openingCost!=null&&field(tr("opening.cost"),money(product.openingCost))}
        {openingWarehouse&&field(tr("مخزن رصيد البداية"),openingWarehouse.name)}
        {field(tr("المخزون"),number(stock))}
      </FramedSection>
    </div>
    <div className="product-form-actions"><button type="button" className="soft" onClick={close}>{tr("إغلاق")}</button>{canEdit&&<button type="button" className="primary" onClick={edit}>{tr("تعديل المنتج")}</button>}</div>
  </section>;
}

type ProductOpeningView = { total:number; remaining:number; consumed:number; allocations:Record<string,number>; warehouseId:string|null; warehouseName?:string|null; cost:number|null; hasNativeOpening:boolean; hasStockHistory:boolean; legacySnapshot:boolean };
function ProductForm({ run, close, product, warehouses, categories, canAdjustOpening, openProductMovements }: { run: RunCommand; close: () => void; product: Product | null; warehouses: BootstrapData["warehouses"]; categories: BootstrapData["categories"]; canAdjustOpening:boolean; openProductMovements: (productId: string) => void }) {
  const confirmAction=useAppConfirm();
  const defaultWarehouseId=preferredWarehouse(warehouses)?.id??"";
  const {locale}=useI18n();
  const defaultCategory=categories.find(category=>category.systemKind==="perfume-fragrances"),defaultCategoryId=defaultCategory?.id??"";
  const ordinaryCategories=categories.filter(category=>!category.systemKind||category.systemKind==="perfume-fragrances");
  const [packSize,setPackSize]=useState(String(product?.packSize||""));
  const [cartonCost,setCartonCost]=useState<string|null>(product?.boxCost!=null?String(product.boxCost):null);
  const [cartonPrice,setCartonPrice]=useState<string|null>(product?.boxPrice!=null?String(product.boxPrice):null);
  const [name,setName]=useState(product?.name??""),[cost,setCost]=useState(String(product?.pieceCost??"")),[price,setPrice]=useState(String(product?.piecePrice??"")),[wholesalePrice,setWholesalePrice]=useState(String(product?.wholesalePrice??"")),
    [openingStock,setOpeningStock]=useState(product?String(product.openingStock??""):""),[openingCost,setOpeningCost]=useState(String(product?.openingCost??"")),[openingWarehouseId,setOpeningWarehouseId]=useState(product?.openingWarehouseId??defaultWarehouseId),
    [openingBusinessDate,setOpeningBusinessDate]=useState(""), openingToday=useCurrentShopDay(),
    [openingState,setOpeningState]=useState<ProductOpeningView|null>(null),[openingLoading,setOpeningLoading]=useState(Boolean(product)),[openingError,setOpeningError]=useState(""),
    [barcode,setBarcode]=useState(product?.barcode??""),[categoryId, setCategoryId] = useState(product?.categoryId || defaultCategoryId),[expiryDate,setExpiryDate]=useState(product?.expiryDate??""),[note,setNote]=useState(product?.note??"");
  const barcodeInput=useRef<HTMLInputElement>(null);
  const openingProductId=product?.id;
  useEffect(()=>{
    if(!openingProductId)return;
    const controller=new AbortController();
    void fetch("/api/product-opening?productId="+encodeURIComponent(openingProductId),{signal:controller.signal}).then(readApiResponse).then(value=>{if(controller.signal.aborted)return;const state=value as ProductOpeningView;setOpeningState(state);setOpeningStock(String(state.total));setOpeningCost(state.cost==null?"":String(state.cost));setOpeningWarehouseId(state.warehouseId??"")}).catch(error=>{if((error as Error).name!=="AbortError")setOpeningError(error instanceof Error?error.message:"تعذر تحميل رصيد البداية")}).finally(()=>{if(!controller.signal.aborted)setOpeningLoading(false)});
    return()=>controller.abort();
  },[openingProductId]);
  const historyLocked=Boolean(product&&openingState&&!openingState.hasNativeOpening&&openingState.hasStockHistory),openingEditable=canAdjustOpening&&(!product||Boolean(openingState&&!openingLoading&&!openingError&&!historyLocked));
  const desiredOpening=val(openingStock),costInput=product&&openingState?.hasNativeOpening?openingCost:cost,desiredOpeningCost=costInput===""?null:val(costInput),openingWarehouseChanged=Boolean(product&&openingState&&desiredOpening>0&&openingWarehouseId!==(openingState.warehouseId??""));
  const openingDirty=Boolean(product&&openingState&&openingEditable&&(desiredOpening!==openingState.total||(desiredOpening>0&&Number(desiredOpeningCost??0)!==Number(openingState.cost??0))||openingWarehouseChanged));
  const hasOpeningTransaction = openingDirty || (!product && desiredOpening > 0);
  const openingInvalid=openingEditable&&desiredOpening>0&&(!openingWarehouseId||!desiredOpeningCost||desiredOpeningCost<=0)||(openingState?desiredOpening<openingState.consumed:false);
  const openingWarehouseOptions=[...(openingState?.warehouseId&&!warehouses.some(warehouse=>warehouse.id===openingState.warehouseId)?[{value:openingState.warehouseId,label:openingState.warehouseName||tr("opening.oldWarehouse")}]:[]),...warehouses.map(warehouse=>({value:warehouse.id,label:warehouse.name}))];
  if(!product)return <PackProduct product={null} Picker={SearchableSelect} Num={Num} Frame={FramedSection} run={run} categories={ordinaryCategories} warehouses={warehouses} canAdjustOpening={canAdjustOpening} close={close}/>;
  const invalidSize=!!packSize&&(!Number.isSafeInteger(+packSize)||+packSize<2);
  const boxCost=cartonCost??pricePair(cost,+packSize,false)[1];
  const boxPrice=cartonPrice??pricePair(price,+packSize,false)[1];
  return <form className="panel product-form" onSubmit={async event=>{event.preventDefault();const sensitive=Boolean(product&&(name.trim()!==product.name||(cost===""?null:val(cost))!==product.pieceCost||openingDirty));const confirmed=sensitive?await confirmAction({message:tr("product.sensitiveChangeConfirm",{name:product?.name??name})}):true;if(!confirmed)return;
    await run({type:product?"product.update":"product.create",id:product?.id,name,barcode,expiryDate,note,pieceCost:cost,piecePrice:price,packSize:+packSize,boxCost,boxPrice,wholesalePrice, categoryId, openingStock,openingWarehouseId,...(hasOpeningTransaction&&openingBusinessDate?{businessDate:openingBusinessDate}:{}),...(product?{replaceOpeningStock:openingDirty,relocateOpeningStock:openingDirty&&openingWarehouseChanged,openingCost:desiredOpeningCost}:{}) ,confirmSensitive:confirmed},product?tr("تم تعديل المنتج"):tr("تم إنشاء المنتج"));close()}}>
    <div className="product-form-head"><div><small>{product?tr("بيانات المنتج"):tr("منتج جديد")}</small><h2>{product?tr("تعديل المنتج"):tr("إضافة منتج جديد")}</h2></div><button type="button" className="icon" aria-label={tr("إغلاق")} onClick={close}><X /></button></div>
    <div className="product-form-halves">
      <FramedSection title={tr("المعلومات الأساسية")} className="product-form-group">
        <label>{tr("اسم المنتج")}<input required value={name} onChange={event=>setName(event.target.value)}/></label>
        <label>{tr("الفئة")}{product&&["decant","bottle"].includes(product.perfumeForm??"")?<input readOnly value={categories.find(category=>category.id===product.categoryId)?.name??tr(product.perfumeForm==="bottle"?"زجاج التقسيمات":"التقسيمات")} title={tr("الفئة تلقائية حسب نوع المنتج")}/>:<SearchableSelect value={categoryId} onChange={value=>setCategoryId(value||defaultCategoryId)} options={ordinaryCategories.map(category=>({value:category.id,label:category.name}))} placeholder={defaultCategory?.name??tr("العطور")} searchPlaceholder={tr("ابحث عن فئة")} floating/>}</label>
        <label className="barcode-field">{tr("الباركود")}<input ref={barcodeInput} dir="ltr" autoComplete="off" value={barcode} onChange={event=>setBarcode(event.target.value)} onKeyDown={event=>{if(event.key==="Enter")event.preventDefault()}}/><button type="button" className="soft" onClick={()=>barcodeInput.current?.focus()}>{tr("مسح الباركود")}</button></label>
        <label>{tr("تاريخ انتهاء الصلاحية — اختياري")}<input type="date" dir="ltr" value={expiryDate} onChange={event=>setExpiryDate(event.target.value)}/></label>
        <label>{tr("ملاحظة عن المنتج — اختياري")}<textarea maxLength={1000} rows={2} value={note} onChange={event=>setNote(event.target.value)}/></label>
      </FramedSection>
      <FramedSection title={tr("الأسعار والمخزون")} className="product-form-group">
        {!["decant","bottle"].includes(product.perfumeForm??"")&&<label>{locale==="ar"?"عدد الأفراد في الكرتون":"Unités par carton"}<Num value={packSize} onChange={v=>{setPackSize(v);setCartonCost(null);setCartonPrice(null)}}/></label>}
        <label>{tr("سعر الشراء للفرد")}<Num value={cost} onChange={v=>{setCost(v);setCartonCost(null)}}/></label>
        <label>{tr("سعر البيع للفرد")}<Num value={price} onChange={v=>{setPrice(v);setCartonPrice(null)}}/></label>
        {invalidSize?<small className="error">{locale==="ar"?"أدخل عددًا صحيحًا من 2 فما فوق للكرتون":"Saisir un nombre entier ≥ 2"}</small>:!!packSize&&<>
          <label>{locale==="ar"?"سعر شراء الكرتون":"Achat / carton"}<Num value={boxCost} onChange={v=>{setCartonCost(v);setCost(pricePair(v,+packSize,true)[0])}}/></label>
          <label>{locale==="ar"?"سعر بيع الكرتون":"Vente / carton"}<Num value={boxPrice} onChange={v=>{setCartonPrice(v);setPrice(pricePair(v,+packSize,true)[0])}}/></label>
        </>}<label>{tr("سعر البيع بالجملة")}<Num value={wholesalePrice} onChange={setWholesalePrice}/></label>
        <label>{tr("رصيد البداية")}<Num value={openingStock} disabled={!openingEditable} onChange={value=>{setOpeningStock(value);if(!value||Number(value)<=0)setOpeningWarehouseId("");else if(!openingWarehouseId)setOpeningWarehouseId(defaultWarehouseId)}} /></label>
        {product&&openingLoading&&<small>{tr("opening.loading")}</small>}
        {product&&openingError&&<small className="error">{openingError} — {tr("opening.failed")}</small>}
        {product&&openingState&&<small>{tr("opening.consumed")}: <b>{number(openingState.consumed)}</b> · {tr("opening.remaining")}: <b>{number(openingState.remaining)}</b>{desiredOpening>=openingState.consumed&&desiredOpening!==openingState.total?<> · {tr("opening.after")}: <b>{number(desiredOpening-openingState.consumed)}</b></>:null}{openingState.consumed>0&&<button type="button" className="link opening-movements-link" onClick={()=>{close();openProductMovements(product.id)}}>{tr("عرض حركات المنتج")}</button>}</small>}
        {historyLocked&&<small className="error">{tr("opening.locked")}</small>}
        {product&&openingState?.legacySnapshot&&!openingState.hasNativeOpening&&<small>{tr("opening.legacy")}</small>}
        {product&&openingState?.hasNativeOpening&&<label>{tr("opening.cost")}<Num value={openingCost} disabled={!openingEditable} onChange={setOpeningCost}/></label>}
        {!product&&desiredOpening>0&&<small>{tr("opening.cardCost")}</small>}
        {desiredOpening>0&&<label>{tr("مخزن رصيد البداية")}<SearchableSelect value={openingWarehouseId} onChange={setOpeningWarehouseId} disabled={!openingEditable||openingLoading} placeholder={tr("اختر المخزن")} searchPlaceholder={tr("ابحث عن مخزن")} options={openingWarehouseOptions} floating preferUp resultsMaxHeight={126}/></label>}
        {hasOpeningTransaction&&<label className="stock-accounting-date">{tr("invoice.accountingDate")}<input type="date" dir="ltr" required value={openingBusinessDate||openingToday} onChange={event=>setOpeningBusinessDate(event.target.value===openingToday?"":event.target.value)}/></label>}
        {product&&!canAdjustOpening&&<small>{tr("opening.permission")}</small>}
      </FramedSection>
    </div><div className="product-form-actions"><button type="button" className="soft" onClick={close}>{tr("إلغاء")}</button><button className="primary" disabled={invalidSize||Boolean(product&&openingLoading)||Boolean((!product||openingDirty)&&openingInvalid)}>{product?tr("حفظ التعديلات"):tr("حفظ المنتج")}</button></div>
  </form>;
}
function StockDraftTable({ mode, lines, products, warehouseId, onChange, onRemove, lockedProducts=false }: { mode: "transfer" | "adjust"; lines: DraftLine[]; products: Product[]; warehouseId: string; onChange: (line: DraftLine) => void; onRemove: (id: string) => void; lockedProducts?:boolean }) {
  const adjustment = mode === "adjust";
  return <div className="erp-table-wrap stock-draft"><table className="erp-table" aria-label={tr("المنتجات الجاري تنفيذ العملية عليها")}><colgroup><col style={{width:"7%"}}/><col style={{width:"37%"}}/><col style={{width:"18%"}}/><col style={{width:"30%"}}/><col style={{width:"8%"}}/></colgroup><thead><tr><th>{tr("رقم")}</th><th>{tr("المنتج")}</th><th>{adjustment ? tr("المخزون الحالي") : tr("المتوفر")}</th><th>{adjustment ? tr("الكمية الفعلية") : tr("الكمية للتحويل")}</th><th>{tr("حذف")}</th></tr></thead><tbody>{lines.map((line,index)=>{const product=products.find(item=>item.id===line.productId),available=Number(product?.stocks?.[warehouseId]??0);return <tr key={line.productId}><td className="num-cell">{number(index+1)}</td><td><ProductName name={product?.name??line.productId}/></td><td className="num-cell">{number(available)}</td><td><Num value={adjustment?line.actualQuantity:line.quantity} onChange={value=>onChange(adjustment?{...line,actualQuantity:value}:{...line,quantity:value})}/></td><td className="action-cell"><button type="button" className="icon danger" disabled={lockedProducts} aria-label={tr("ui.deleteItem",{name:product?.name??line.productId})} onClick={()=>onRemove(line.productId)}><X/></button></td></tr>})}{!lines.length&&<tr><td colSpan={5} className="draft-empty">{tr("أضف منتجًا لبدء العملية")}</td></tr>}</tbody></table></div>;
}

function MultiStockForm({
  data,
  mode,
  run,
  openDoc,
  prefill,
  clearPrefill,
  editingDocument,
  onCancelEdit,
  registerEditorGuard,
}: {
  data: BootstrapData;
  mode: "transfer" | "adjust";
  run: RunCommand;
  openDoc: (id: string) => void;
  prefill?: AdjustmentPrefill | null;
  clearPrefill?: () => void;
  editingDocument?: DocumentRecord | null;
  onCancelEdit?: () => void;
  registerEditorGuard: RegisterEditorGuard;
}) {
  const [fromDraft, setFrom] = useSessionDraft(`${mode}-from`, prefill?.warehouseId ?? ""),
    [to, setTo] = useSessionDraft(`${mode}-to`, ""),
    [q, setQ] = useState(""),
    [reason, setReason] = useSessionDraft(`${mode}-reason`, ""),
    [businessDate, setBusinessDate] = useSessionDraft(`${mode}-business-date`, ""),
    [lines, setLines] = useSessionDraft<DraftLine[]>(`${mode}-lines`, (() => {
      const product = data.products.find((item) => item.id === prefill?.productId);
      return product ? [lineFor(product)] : [];
    })());
  const from=warehouseSelectionId(data.warehouses,fromDraft,Boolean(editingDocument||prefill));
  const today = useCurrentShopDay();
  const editingBusinessDate = editingDocument ? invoiceHistoryDisplayDay(editingDocument) : today;
  const selectedBusinessDate = businessDate || editingBusinessDate;
  useEffect(() => {
    if (editingDocument || mode !== "adjust" || !prefill) return;
    const product = data.products.find(item => item.id === prefill.productId);
    setFrom(prefill.warehouseId);
    setLines(product ? [{ ...lineFor(product), actualQuantity: "", unitPrice: "" }] : []);
    setReason("");
  }, [data.products, editingDocument, mode, prefill, setFrom, setLines, setReason]);
  const editorBaseline=useRef(""),editorSnapshot=()=>JSON.stringify({from,to,reason,lines,businessDate:selectedBusinessDate}),draftDirty=()=>editingDocument?editorSnapshot()!==editorBaseline.current:Boolean(lines.length||reason.trim()||(businessDate&&businessDate!==today));
  useEffect(()=>{
    if(!editingDocument)return;
    const values={from:editingDocument.warehouseId??"",to:editingDocument.destinationWarehouseId??"",reason:editingDocument.title??"",lines:editingDocument.lines.filter(line=>line.productId).map(line=>({productId:String(line.productId),quantity:String(line.quantity),piecePrice:"",unitPrice:"",actualQuantity:mode==="adjust"?adjustmentActualQuantity(editingDocument,String(line.productId)):""})),businessDate:invoiceHistoryDisplayDay(editingDocument)};
    setFrom(values.from);
    setTo(values.to);
    setReason(values.reason);
    setLines(values.lines);
    setBusinessDate(values.businessDate);
    editorBaseline.current=JSON.stringify(values);
  },[editingDocument,mode,setBusinessDate,setFrom,setLines,setReason,setTo]);
  const resetEditor=()=>{const leavingEdit=Boolean(editingDocument);if(leavingEdit){clearStockOperationDraft(sessionStorage,mode);setFrom("");setTo("")}setLines([]);setReason("");setBusinessDate("");setQ("");onCancelEdit?.();if(mode==="adjust")clearPrefill?.()};
  const discardEditor=()=>{clearStockOperationDraft(sessionStorage,mode);setFrom("");setTo("");setLines([]);setReason("");setBusinessDate("");setQ("");onCancelEdit?.();if(mode==="adjust")clearPrefill?.()};
  useEffect(()=>{registerEditorGuard({isEditing:()=>Boolean(editingDocument)||draftDirty(),isDirty:draftDirty,discard:discardEditor});return()=>registerEditorGuard(null)});
  async function submit() {
    const body = mode === "transfer"
      ? {type:editingDocument?"transfer.update":"transfer.post",...(editingDocument?{documentId:editingDocument.id}:{}),fromWarehouseId:from,toWarehouseId:to,lines:lines.map(l=>({productId:l.productId,quantity:val(l.quantity)}))}
      : {type:editingDocument?"adjustment.update":"adjustment.post",...(editingDocument?{documentId:editingDocument.id}:{}),warehouseId:from,reason,lines:lines.map(l=>({productId:l.productId,actualQuantity:val(l.actualQuantity)}))};
    const date = businessDate && (!editingDocument || selectedBusinessDate !== editingBusinessDate) ? { businessDate: selectedBusinessDate } : {};
    const id=await run({...body,...date},mode==="transfer"?tr("تم التحويل بين المخازن"):tr("تم تسجيل تصحيح المخزون"),resetEditor);
    openDoc(id);
  }
  const invalidAdjustment = mode === "adjust" && lines.some(line => {
    const product = data.products.find(item => item.id === line.productId);
    const hasWarehouseFootprint = Boolean(product && from && (Object.prototype.hasOwnProperty.call(product.stocks ?? {}, from) || data.movements.some(movement => movement.productId === product.id && movement.warehouseId === from)));
    return line.actualQuantity === "" || !hasWarehouseFootprint;
  });
  const lockedAdjustmentProducts=mode==="adjust"&&Boolean(editingDocument);
  const stockSearchActive=!lockedAdjustmentProducts&&Boolean(q.trim());
  return <div className={`form-stack stock-operation-panel${stockSearchActive ? " searching" : ""}`}>
      <div className="form-row stock-operation-fields"><label>{mode === "transfer" ? tr("من") : tr("المخزن")}<SearchableSelect value={from} onChange={setFrom} placeholder={tr("اختر المخزن")} searchPlaceholder={tr("ابحث عن مخزن")} options={activeWarehouses(data.warehouses).map(w => ({ value: w.id, label: w.name }))} /></label>{mode === "transfer" && <label>{tr("إلى")}<SearchableSelect value={to} onChange={setTo} placeholder={tr("اختر الوجهة")} searchPlaceholder={tr("ابحث عن مخزن الوجهة")} options={activeWarehouses(data.warehouses).filter(w => w.id !== from).map(w => ({ value: w.id, label: w.name }))} /></label>}<label className="stock-accounting-date">{tr("invoice.accountingDate")}<input type="date" dir="ltr" value={selectedBusinessDate} onChange={event=>setBusinessDate(!editingDocument && event.target.value===today ? "" : event.target.value)}/></label></div>
      {!lockedAdjustmentProducts&&<SearchProducts data={data} query={q} setQuery={setQ} mode={mode === "adjust" ? "adjustment" : "transfer"} warehouseId={from} stockScope="selected-warehouse" collapseResultsWhenIdle onPick={(p) => {setLines(x => x.some(l => l.productId === p.id) ? x : [...x, mode === "adjust" ? { ...lineFor(p), unitPrice: "" } : lineFor(p)]);setQ("")}} />}
      {!stockSearchActive&&<StockDraftTable mode={mode} lines={lines} products={data.products} warehouseId={from} lockedProducts={lockedAdjustmentProducts} onChange={(line) => setLines(current => current.map(item => item.productId === line.productId ? line : item))} onRemove={(productId) => setLines(current => current.filter(item => item.productId !== productId))} />}
      {mode === "adjust" && <label>{tr("سبب التصحيح")}<input value={reason} onChange={(e) => setReason(e.target.value)} placeholder={tr("مثال: نتيجة الجرد الفعلي")} /></label>}
      <div className="dialog-actions stock-operation-actions"><button className="primary stock-primary-action" disabled={!from || (mode === "transfer" && !to) || !lines.length || (mode === "adjust" && (!reason.trim() || invalidAdjustment))} onClick={() => void submit()}>{editingDocument?tr("حفظ التعديل"):mode === "transfer" ? tr("اعتماد التحويل") : tr("اعتماد التصحيح")}</button>{editingDocument&&<button type="button" className="soft" onClick={resetEditor}>{tr("إلغاء التعديل")}</button>}</div>
    </div>;
}
function Transfer(p: {data: BootstrapData;run: RunCommand;openDoc: (id: string) => void;editRequest?:string|null;clearEditRequest?:()=>void;registerEditorGuard:RegisterEditorGuard;prepareEditorReplacement:()=>Promise<boolean>;}) {
  const confirmAction=useAppConfirm(),[editing,setEditing]=useState<DocumentRecord|null>(null);
  const canEdit=canUseCapability(p.data.principal,"warehouses.transfer.edit"),canDelete=canUseCapability(p.data.principal,"warehouses.transfer.delete");
  const transfers = p.data.documents.filter(document => document.kind === "transfer");
  // eslint-disable-next-line react-hooks/exhaustive-deps, react-hooks/set-state-in-effect
  useEffect(()=>{const document=p.editRequest?transfers.find(item=>item.id===p.editRequest):null;if(document&&canEdit){setEditing(document);p.clearEditRequest?.()}},[p.editRequest]);
  const startEdit=async(document:DocumentRecord)=>{if(await p.prepareEditorReplacement())setEditing(document)};
  const remove=async(document:DocumentRecord)=>{if(!await confirmAction({message:tr("stock.transferDeleteConfirm",{number:displayDocumentNumber(document)}),confirmLabel:tr("حذف"),tone:"danger"}))return;await p.run({type:"transfer.void",documentId:document.id},tr("تم إلغاء تحويل المخزون"),()=>{if(editing?.id===document.id){clearStockOperationDraft(sessionStorage,"transfer");setEditing(null)}})};
  const transferColumns=useMemo(()=>[{key:"date",type:"date" as const,get:invoiceDateSortValue},{key:"number",type:"number" as const,get:(d:DocumentRecord)=>displayDocumentNumber(d)},{key:"from",type:"text" as const,get:(d:DocumentRecord)=>d.warehouseName},{key:"to",type:"text" as const,get:(d:DocumentRecord)=>d.destinationWarehouseName},{key:"quantity",type:"number" as const,get:(d:DocumentRecord)=>d.lines.reduce((sum,line)=>sum+Number(line.quantity),0)}],[]),{sort:transferSort,sortedRows:sortedTransfers,toggle:toggleTransferSort}=useSortableRows(transfers,transferColumns);
  return <section className="stock-workspace">
      <FramedSection title={editing?`${tr("تعديل")} · ${tr("تحويل بين المخازن")}`:tr("تحويل بين المخازن")} className="stock-workspace-main" allowOverflow><MultiStockForm key={editing?.id??"new-transfer"} {...p} mode="transfer" editingDocument={editing} onCancelEdit={()=>setEditing(null)}/></FramedSection>
      <FramedSection title={tr("سجل التحويلات")} className="records transfer-history"><div className="erp-table-wrap transfer-list"><table className="erp-table" aria-label={tr("سجل التحويلات")}><colgroup><col style={{width:"16%"}}/><col style={{width:"18%"}}/><col style={{width:"17%"}}/><col style={{width:"17%"}}/><col style={{width:"12%"}}/><col style={{width:"20%"}}/></colgroup><thead><tr><SortableTableHeader column="date" label={tr("التاريخ")} sort={transferSort} toggle={toggleTransferSort}/><SortableTableHeader column="number" label={tr("المستند")} sort={transferSort} toggle={toggleTransferSort}/><SortableTableHeader column="from" label={tr("من")} sort={transferSort} toggle={toggleTransferSort}/><SortableTableHeader column="to" label={tr("إلى")} sort={transferSort} toggle={toggleTransferSort}/><SortableTableHeader column="quantity" label={tr("الكمية")} sort={transferSort} toggle={toggleTransferSort}/><th>{tr("إجراءات")}</th></tr></thead><tbody>{sortedTransfers.map(document => <tr key={document.id} onClick={() => p.openDoc(document.id)}><td>{formatInvoiceReportDay(document)}</td><td dir="ltr">{displayDocumentNumber(document)}</td><td>{document.warehouseName ?? "—"}</td><td>{document.destinationWarehouseName ?? "—"}</td><td className="num-cell">{number(document.lines.reduce((sum, line) => sum + Number(line.quantity), 0))}</td><td className="action-cell"><LifecycleActions onEdit={canEdit?()=>void startEdit(document):undefined} onVoid={canDelete?()=>void remove(document):undefined}/></td></tr>)}{!transfers.length && <tr><td colSpan={6}>{tr("لا توجد تحويلات مسجلة")}</td></tr>}</tbody></table></div></FramedSection>
    </section>;
}
function Adjustment(p: {data: BootstrapData;run: RunCommand;openDoc: (id: string) => void;openSource: (id: string) => void;openOpeningSource: (productId: string) => void;openProductMovements: (productId: string) => void;prefill?: AdjustmentPrefill | null;clearPrefill?: () => void;editRequest?:string|null;clearEditRequest?:()=>void;registerEditorGuard:RegisterEditorGuard;prepareEditorReplacement:()=>Promise<boolean>;}) {
  const confirmAction=useAppConfirm(),[editing,setEditing]=useState<DocumentRecord|null>(null);
  const canEdit=canUseCapability(p.data.principal,"warehouses.adjust.edit"),canDelete=canUseCapability(p.data.principal,"warehouses.adjust.delete");
  const openingDocs = p.data.documents.filter(document => isOpeningStockDocument(document));
  const adjustmentDocs = p.data.documents.filter(document => document.kind === "adjustment" && !isOpeningStockDocument(document) && !managementKind(document));
  // eslint-disable-next-line react-hooks/exhaustive-deps, react-hooks/set-state-in-effect
  useEffect(()=>{const document=p.editRequest?adjustmentDocs.find(item=>item.id===p.editRequest):null;if(document&&canEdit&&!isProductArchiveStockClearanceDocument(document)){setEditing(document);p.clearEditRequest?.()}},[p.editRequest]);
  const startEdit=async(document:DocumentRecord)=>{if(await p.prepareEditorReplacement())setEditing(document)};
  const remove=async(document:DocumentRecord)=>{if(!await confirmAction({message:tr("stock.adjustmentDeleteConfirm",{number:displayDocumentNumber(document)}),confirmLabel:tr("حذف"),tone:"danger"}))return;await p.run({type:"adjustment.void",documentId:document.id},tr("تم إلغاء تصحيح المخزون"),()=>{if(editing?.id===document.id){clearStockOperationDraft(sessionStorage,"adjust");setEditing(null)}})};
  return <section className="stock-workspace adjustment-workspace">
      <FramedSection title={editing?`${tr("تعديل")} · ${tr("تصحيح المخزون")}`:tr("تصحيح المخزون")} className="stock-workspace-main" allowOverflow><MultiStockForm key={editing?.id??"new-adjustment"} {...p} mode="adjust" editingDocument={editing} onCancelEdit={()=>setEditing(null)}/></FramedSection>
      <Recent title={tr("سجل التصحيحات")} docs={adjustmentDocs} openDoc={p.openDoc} actions={document=>{const archiveClearance=isProductArchiveStockClearanceDocument(document);return <LifecycleActions onEdit={canEdit&&!archiveClearance?()=>void startEdit(document):undefined} onVoid={canDelete?()=>void remove(document):undefined}/>}}/>
      <OpeningStockHistory data={p.data} docs={openingDocs} openDoc={p.openDoc} openSource={p.openSource} openOpeningSource={p.openOpeningSource} openProductMovements={p.openProductMovements} run={p.run} canEdit={canEdit} canDelete={canDelete} />
    </section>;
}

function Records({ data, openDoc }: { data: BootstrapData; openDoc: (id: string, onMissing?: () => void) => void }) {
  const [financialDetail,setFinancialDetail]=useState<FinancialDetail|null>(null);
  type Resource="documents"|"stockMovements"|"financialMovements";
  const {locale}=useI18n(),today=useCurrentShopDay(),[resource,setResource]=useState<Resource>("documents"),[scope,setScope]=useState(""),[status,setStatus]=useState("all"),[kind,setKind]=useState("sale"),[q,setQ]=useState(""),[from,setFrom,to,setTo]=useShopRange(today),[allTime,setAllTime]=useState(false),[page,setPage]=useState(1),[totalPages,setTotalPages]=useState(1),[total,setTotal]=useState(0),[docs,setDocs]=useState<DocumentRecord[]>([]),[stockRows,setStockRows]=useState<BootstrapData["movements"]>([]),[financialRows,setFinancialRows]=useState<BootstrapData["financialMovements"]>([]),[busy,setBusy]=useState(false),[failure,setFailure]=useState("");
  const accountName=(id:string)=>data.paymentAccounts.find(account=>account.id===id||account.code===id)?.name??id;
  const financialAuditLabel=(row:BootstrapData["financialMovements"][number])=>{const raw=String(row.type??""),reversal=row.isReversal===true||raw.endsWith(":reversal"),baseRaw=reversal?raw.slice(0,-":reversal".length):raw,kind=financialMovementKind(baseRaw),party=row.partyId?data.parties.find(item=>item.id===row.partyId):undefined,base=kind==="party-receipt"||kind==="party-payment"?tr(documentKindLabel({kind:"payment",partyCashDirection:kind==="party-receipt"?"receive":"pay"},party?resolvePartyType(party):undefined)):movementLabels[kind]?tr(movementLabels[kind]):kind;return reversal?`${tr("عكس الحركة")}: ${base}`:row.status==="reversed"?`${base} · ${tr("تم عكسها")}`:base};
  useEffect(()=>{
    const controller=new AbortController(),timer=window.setTimeout(()=>{void(async()=>{
      const params=new URLSearchParams({resource,page:String(page),pageSize:"100"});
      if(scope)params.set("scope",scope);if(resource==="documents"){params.set("status",status);if(scope)params.set("latest","true")}
      if(resource==="documents"&&kind)params.set("kind",kind);if(resource==="documents"&&q.trim())params.set("q",q.trim());if(!allTime){if(from)params.set("from",from);if(to)params.set("to",to)}
      setBusy(true);setFailure("");
      try{const result=await readApiResponse(await fetch("/api/history?"+params.toString(),{signal:controller.signal})) as {rows:unknown[];total:number;totalPages:number};if(controller.signal.aborted)return;setDocs(resource==="documents"?result.rows as DocumentRecord[]:[]);setStockRows(resource==="stockMovements"?result.rows as BootstrapData["movements"]:[]);setFinancialRows(resource==="financialMovements"?result.rows as BootstrapData["financialMovements"]:[]);setTotal(result.total);setTotalPages(Math.max(1,result.totalPages));if(page>Math.max(1,result.totalPages))setPage(Math.max(1,result.totalPages))}
      catch(error){if((error as Error).name!=="AbortError")setFailure(error instanceof Error?translateApiError(locale,error.message):tr("تعذر تحميل السجلات"))}
      finally{if(!controller.signal.aborted)setBusy(false)}
    })()},120);return()=>{controller.abort();window.clearTimeout(timer)};
  },[resource,kind,q,from,to,allTime,page,locale,scope,status]);
  function openFinancialRow(row: BootstrapData["financialMovements"][number]) {
    const show = () => setFinancialDetail({ kind: financialMovementKind(row.type), type: financialAuditLabel(row),
      direction: row.direction, occurredAt: row.occurredAt, businessDate: row.businessDate, operationDateVersion: row.operationDateVersion,
      recordedAt: row.recordedAt, amount: row.amount, reference: row.documentNumber, account: accountName(row.paymentMethod),
      note: statementNote(row) || row.reason, balanceBefore: row.balanceBefore, balanceAfter: row.balanceAfter });
    if (row.documentId) openDoc(row.documentId, show);
    else show();
  }
  const chooseResource=(next:Resource)=>{setResource(next);setPage(1);setQ("");setKind("");};
  const pagination=<div className="report-pagination"><button type="button" className="soft" disabled={page<=1} onClick={()=>setPage(current=>Math.max(1,current-1))}>{tr("السابق")}</button><span>{tr("الصفحة")} {number(page)} / {number(totalPages)} · {number(total)} {tr("سجل")}</span><button type="button" className="soft" disabled={page>=totalPages} onClick={()=>setPage(current=>Math.min(totalPages,current+1))}>{tr("التالي")}</button></div>;
  return <section className="records-workspace"><FramedSection title={tr("بحث السجلات")} className="records-filters"><div className="filters"><div className="choice-row">{([["documents",tr("المستندات")],["stockMovements",tr("حركة المخزون")],["financialMovements",tr("الحركة المالية")]] as Array<[Resource,string]>).map(([id,label])=><button key={id} type="button" className="selection-option" aria-pressed={resource===id} onClick={()=>chooseResource(id)}>{label}</button>)}</div><select aria-label={tr("القسم")} value={scope} onChange={e=>{setScope(e.target.value);setKind("");setPage(1)}}><option value="">{tr("كل الأقسام")}</option><option value="perfume">{tr("التقسيمات")}</option></select>{resource==="documents"&&<><select aria-label={tr("الحالة")} value={status} onChange={e=>{setStatus(e.target.value);setPage(1)}}><option value="all">{tr("كل الحالات")}</option><option value="posted">{tr("pm.posted")}</option><option value="voided">{tr("pm.voided")}</option></select><CompactSearch value={q} onChange={value=>{setQ(value);setPage(1)}} placeholder={tr("رقم المستند أو الطرف")} /><select className="records-kind-filter" value={kind} onChange={e=>{setKind(e.target.value);setPage(1)}}><option value="">{tr("كل المعاملات")}</option>{Object.entries(visibleDocumentKindLabels).filter(([k])=>!["employee-accrual","employee-payment","employee-closure","employee-opening"].includes(k)||canUseCapability(data.principal,"employees.view")).map(([k,v])=><option key={k} value={k}>{tr(v)}</option>)}</select></>}<CompactDateRange from={from} to={to} allTime={allTime} onAllTime={()=>{setFrom("");setTo("");setQ("");setKind("");setAllTime(true);setPage(1)}} onFromChange={value=>{setFrom(value);setAllTime(false);setPage(1)}} onToChange={value=>{setTo(value);setAllTime(false);setPage(1)}} /></div></FramedSection>{failure&&<div className="error">{failure}</div>}{busy?<div className="report-loading">{tr("جاري تحميل السجلات…")}</div>:resource==="documents"?<><Recent title={tr("كل السجلات القابلة للتتبع")} docs={docs} openDoc={openDoc} parties={data.parties}/>{pagination}</>:resource==="stockMovements"?<><div className="erp-table-wrap"><table className="erp-table"><thead><tr><th>{tr("التاريخ")}</th><th>{tr("العملية")}</th><th>{tr("المنتج")}</th><th>{tr("المخزن")}</th><th>{tr("قبل")}</th><th>{tr("التغيير")}</th><th>{tr("وحدة الرصيد")}</th><th>{tr("بعد")}</th><th>{tr("المستند")}</th></tr></thead><tbody>{stockRows.map(row=><tr key={row.id} onClick={()=>row.documentId&&openDoc(row.documentId)}><td>{formatOperationDateTime(row)}</td><td>{(()=>{const presentation=stockMovementPresentationType(row.type,row.quantityDelta);return movementLabels[presentation]?tr(movementLabels[presentation]):presentation})()}</td><td title={row.productName}>{row.productName}</td><td>{row.warehouseName}</td><td className="num-cell">{number(row.balanceBefore)}</td><td className="num-cell">{number(row.quantityDelta)}</td><td>{tr(row.quantityUnit==="ml"?"مل":String(row.quantityUnit)==="portion"?"تقسيمة":"قطعة")}</td><td className="num-cell">{number(row.balanceAfter)}</td><td dir="ltr">{row.documentNumber}</td></tr>)}</tbody></table></div>{pagination}</>:<><div className="erp-table-wrap"><table className="erp-table"><thead><tr><th>{tr("التاريخ")}</th><th>{tr("النوع")}</th><th>{tr("الحساب")}</th><th>{tr("الطرف")}</th><th>{tr("الحركة")}</th><th>{tr("المبلغ")}</th><th>{tr("المستند")}</th></tr></thead><tbody>{financialRows.map(row=><tr key={row.id} onClick={()=>openFinancialRow(row)}><td>{formatOperationDateTime(row)}</td><td>{financialAuditLabel(row)}{row.note?.trim()&&<small className="record-movement-note" title={row.note.trim()}>{tr("ملاحظة")}: {row.note.trim()}</small>}</td><td>{accountName(row.paymentMethod)}</td><td>{financialMovementPartyName(row)}</td><td>{row.direction==="in"?tr("داخل"):tr("خارج")}</td><td className="num-cell">{money(row.amount)}</td><td dir="ltr">{row.documentNumber}</td></tr>)}</tbody></table></div>{pagination}</>}{financialDetail&&<FinancialOperationDetail detail={financialDetail} close={()=>setFinancialDetail(null)} branding={data.branding}/>}</section>;
}
const reportNames: Record<ReportType,string> = { overview:"التقرير الشامل",sales:"حركة المبيعات",purchases:"حركة المشتريات","product-sales":"حركة المنتجات",stock:"حركة المخزون",profit:"تحليل الأرباح",debts:"الحسابات والديون","party-ledger":"كشف حسابات الأطراف",financial:"الحركة المالية",expenses:"المصاريف" };
const reportColumns = (type: ReportType, productId: string, groupBy: string, financialNotes = false): Array<[string,string,TableValueType]> =>
  type === "financial" && financialNotes ? [
    ["occurredAt", tr("التاريخ"), "date"],
    ["movementType", tr("نوع العملية"), "text"],
    ["description", tr("البيان"), "text"],
    ["incoming", tr("financialNotes.saleDebt"), "money"],
    ["outgoing", tr("financialNotes.purchaseDebt"), "money"],
    ["party", tr("الطرف"), "text"],
    ["documentNumber", tr("المستند"), "text"],
  ] : type === "sales" && groupBy === "product" ? [
    ["product", tr("اسم المنتج"), "text"],
    ["quantity", tr("الكمية المباعة"), "number"],
    ["revenue", tr("قيمة البيع"), "money"],
  ] : ({
 overview:[["date",tr("التاريخ"),"date"],["sales",tr("المبيعات"),"money"],["purchases",tr("المشتريات"),"money"],["expenses",tr("المصاريف"),"money"],["received",tr("المقبوض"),"money"],["paid",tr("المدفوع"),"money"],["net",tr("صافي الحركة"),"money"]],
 sales:productId?[["number",tr("رقم الفاتورة"),"number"],["occurredAt",tr("التاريخ"),"date"],["product",tr("المنتج"),"text"],["quantity",tr("الكمية"),"number"],["revenue",tr("قيمة البيع"),"money"],["cost",tr("تكلفة الشراء"),"money"],["profit",tr("الربح"),"money"]]:[["number",tr("رقم الفاتورة"),"number"],["occurredAt",tr("التاريخ"),"date"],["party",tr("العميل / بيع مباشر"),"text"],["total",tr("قيمة البيع"),"money"],["cost",tr("تكلفة الشراء"),"money"],["profit",tr("الربح"),"money"]],
 purchases:productId?[["number",tr("رقم الفاتورة"),"number"],["occurredAt",tr("التاريخ"),"date"],["party",tr("المورد"),"text"],["product",tr("المنتج"),"text"],["quantity",tr("الكمية"),"number"],["unitPrice",tr("سعر الشراء"),"money"],["total",tr("إجمالي المنتج"),"money"]]:[["number",tr("رقم الفاتورة"),"number"],["occurredAt",tr("التاريخ"),"date"],["party",tr("المورد"),"text"],["paymentMethod",tr("طريقة التسوية"),"text"],["total",tr("الإجمالي"),"money"],["paid",tr("المدفوع"),"money"],["due",tr("المستحق"),"money"]],
 "product-sales":[["product",tr("اسم المنتج"),"text"],["soldQuantity",tr("المباع بالعدد"),"number"],["soldVolumeMl",tr("المباع بالمل"),"number"],["currentQuantity",tr("الكمية الحالية"),"number"],["quantityUnit",tr("وحدة الرصيد"),"text"],["netSales",tr("صافي المبيعات"),"money"],["purchasedQuantity",tr("الكمية المشتراة"),"number"],["purchases",tr("إجمالي المشتريات"),"money"],["netPurchases",tr("صافي المشتريات"),"money"],["averagePrice",tr("متوسط سعر البيع"),"money"],["averagePurchasePrice",tr("متوسط سعر الشراء"),"money"],["profit",tr("الربح"),"money"]],
 stock:[["occurredAt",tr("التاريخ"),"date"],["product",tr("المنتج"),"text"],["warehouse",tr("المخزن"),"text"],["unit",tr("وحدة الرصيد"),"text"],["movementType",tr("العملية"),"text"],["before",tr("قبل"),"number"],["change",tr("التغيير"),"number"],["after",tr("بعد"),"number"],["documentNumber",tr("المستند"),"text"]],
 profit:groupBy==="product"?[["product",tr("اسم المنتج"),"text"],["quantity",tr("الكمية"),"number"],["revenue",tr("صافي المبيعات"),"money"],["cost",tr("التكلفة"),"money"],["profit",tr("الربح"),"money"],["margin",tr("الهامش %"),"number"],["invoiceCount",tr("عدد الفواتير"),"number"]]:[["number",tr("رقم الفاتورة"),"number"],["occurredAt",tr("التاريخ"),"date"],["revenue",tr("صافي المبيعات"),"money"],["cost",tr("التكلفة"),"money"],["profit",tr("الربح"),"money"],["margin",tr("الهامش %"),"number"]],
 debts:[["name",tr("اسم الحساب"),"text"],["accountType",tr("نوع الحساب"),"text"],["phone",tr("الهاتف"),"text"],["balance",tr("الرصيد المستحق"),"money"],["lastMovement",tr("آخر حركة"),"date"]],
 "party-ledger": [
    ["occurredAt", tr("التاريخ"), "date"],
    ["party", tr("اسم الحساب"), "text"],
    ["movementType", tr("نوع العملية"), "text"],
    ["documentNumber", tr("رقم المستند"), "text"],
    ["description", tr("البيان"), "text"],
    ["balanceBefore", tr("الرصيد قبل"), "money"],
    ["balanceChange", tr("التغيّر"), "money"],
    ["balanceAfter", tr("الرصيد بعد"), "money"],
    ["paymentMethod", tr("وسيلة الدفع"), "text"],
  ],
 financial:[["occurredAt",tr("التاريخ"),"date"],["paymentMethod",tr("وسيلة الدفع"),"text"],["movementType",tr("نوع العملية"),"text"],["balanceBefore",tr("الرصيد قبل"),"money"],["balanceChange",tr("التغيير"),"money"],["balanceAfter",tr("الرصيد بعد"),"money"],["party",tr("الطرف"),"text"],["documentNumber",tr("المستند"),"text"]],
 expenses:[["occurredAt",tr("التاريخ"),"date"],["title",tr("عنوان المصروف"),"text"],["expenseCategory",tr("فئة المصروف"),"text"],["expenseCategoryKind",tr("نوع الفئة"),"text"],["paymentMethod",tr("وسيلة الدفع"),"text"],["total",tr("المبلغ"),"money"],["number",tr("المستند"),"number"]],
} as Record<ReportType,Array<[string,string,TableValueType]>>)[type];
// Legacy stock rows can appear in the unfiltered audit view but are not selectable.
const movementLabels: Record<string,MessageKey>={"employee-opening":"رصيد بداية عامل","employee-payment":"حركة حساب عامل","party-opening":"رصيد بداية الديون","decant-unit-conversion":"تهيئة الرصيد بالمل","decant-split":"pm.split","decant-recombine":"pm.recombine","decant-split-void":"pm.splitVoid","decant-recombine-void":"pm.recombineVoid",sale:"بيع","sale-edit":"تعديل بيع","sale-edit-return":"إرجاع بيع","sale-edit-extra":"زيادة بيع","sale-void":"إلغاء بيع",purchase:"شراء","purchase-edit":"تعديل شراء","purchase-edit-extra":"زيادة شراء","purchase-edit-return":"إرجاع شراء","purchase-edit-reversal":"عكس شراء","purchase-void":"إلغاء شراء","sale-return":"حركة تاريخية","transfer-in":"تحويل داخل","transfer-out":"تحويل خارج","transfer-edit":"تعديل تحويل","transfer-edit-reversal":"عكس تحويل","transfer-void":"إلغاء تحويل",adjustment:"تصحيح مخزون","adjustment-edit":"تعديل تصحيح","adjustment-edit-reversal":"عكس تصحيح","adjustment-void":"إلغاء تصحيح",opening:"رصيد بداية","opening-void":"إلغاء رصيد البداية","opening-correction":"تصحيح رصيد البداية","opening-correction-edit":"تعديل تصحيح رصيد البداية","opening-correction-void":"إلغاء تصحيح رصيد البداية","decant-opening":"رصيد افتتاحي تقسيمات","decant-opening-void":"إلغاء رصيد افتتاحي تقسيمات","decant-consumption":"استهلاك/هالك تقسيمات","decant-consumption-void":"إلغاء استهلاك/هالك تقسيمات","decant-yield-correction":"تصحيح ناتج تقسيمات","decant-yield-correction-void":"إلغاء تصحيح ناتج تقسيمات","decant-reconciliation-void":"إلغاء تسوية مخزون التقسيمات","legacy-opening":"رصيد بداية",expense:"مصروف","party-receipt":"تحصيل من طرف","party-payment":"دفع لطرف",payment:"دفعة",settlement:"تسوية",offset:"مقاصة","manual-deposit":"إيداع","manual-withdrawal":"سحب","opening-balance":"رصيد بداية","opening-balance-correction":"تصحيح رصيد البداية","balance-correction":"تصحيح رصيد سابق"};
function Reports({ data, openDoc, openSource, type, sourceRequest, clearSourceRequest }: { data: BootstrapData; openDoc: (id: string, onMissing?: () => void) => void; openSource:(target:SummarySourceTarget)=>void; type: ReportType; sourceRequest:{reportType:ReportType;period:CommittedPeriod}|null; clearSourceRequest:()=>void }) {
  const {locale}=useI18n();
  const today=useCurrentShopDay(),[draftFrom,setDraftFrom,draftTo,setDraftTo]=useShopRange(today),[committedPeriod,setCommittedPeriod,followShopDay]=useShopPeriod(today),[partyId,setPartyId]=useState(""),[productId,setProductId]=useState(""),[categoryId,setCategoryId]=useState(""),[expenseCategoryId,setExpenseCategoryId]=useState(""),[accountId,setAccountId]=useState(""),[groupBy,setGroupBy]=useState("invoice"),[sortState,setSortState]=useState<{key:string;direction:"asc"|"desc"}|null>(null),[movementType,setMovementType]=useState(""),[direction,setDirection]=useState(""),[debtSide,setDebtSide]=useState(""),[search,setSearch]=useState(""),[result,setResult]=useState<ReportResponse|null>(null),[printResult,setPrintResult]=useState<ReportResponse|null>(null),[summaryDetail,setSummaryDetail]=useState<SummaryBreakdown|null>(null),[busy,setBusy]=useState(false),[printingReport,setPrintingReport]=useState(false),[reportOutputOpen,setReportOutputOpen]=useState(false),[reportError,setReportError]=useState("");
  const [salesGroup, setSalesGroup] = useState<ReportGroup>("invoice");
  const [completedSalesQuery, setCompletedSalesQuery] = useState("");
  const [completedLedgerQuery, setCompletedLedgerQuery] = useState("");
  const [movementSources, setMovementSources] = useState<FinancialMovementSource[]>(() => [...FINANCIAL_MOVEMENT_SOURCES]);
  const [financialNotes, setFinancialNotes] = useState(false);
  const [financialDetail, setFinancialDetail] = useState<FinancialDetail | null>(null);
  const [completedFinancialQuery, setCompletedFinancialQuery] = useState("");
  const [printedFinancialQuery, setPrintedFinancialQuery] = useState("");
  const [printedSalesQuery, setPrintedSalesQuery] = useState("");
  const salesByProduct = type === "sales" && salesGroup === "product";
  const reportTitle = financialNotes ? tr("financialNotes.title") : salesByProduct ? tr("حركة المبيعات حسب المنتج") : tr(reportNames[type]);
  const [partyTypeFilter,setPartyTypeFilter]=useState<typeof reportAccountRoles[number]>("customer");
  const [expenseCategoryKindFilter, setExpenseCategoryKindFilter] = useState<ExpenseCategoryKind | "">("");
  const expenseKindLabel = expenseCategoryKindFilter ? tr(expenseCategoryKindLabel({ kind: expenseCategoryKindFilter })) : tr("كل أنواع الفئات");
  const expenseCategoryLabel=expenseCategoryId==="__uncategorized"?tr("بدون فئة"):(data.expenseCategories??[]).find(c=>c.id===expenseCategoryId)?.name??tr("كل فئات المصاريف");
  const reportRequest=useRef<AbortController|null>(null),reportPageSize=100;
  const reportFilterTimer = useRef<number | null>(null);
  const allLedgerParties = (role: unknown) => tr(
    role === "employee" ? "كل العمال" : role === "supplier" ? "كل الموردين" : role === "trader" ? "كل التجار" : "كل العملاء"
  );
  const ledgerScopeName = (report: ReportResponse) =>
    String(report.summary.name || allLedgerParties(report.summary.partyType ?? partyTypeFilter));
  const ledgerLegend = tr("+ مستحق لنا، − مستحق علينا");
  const ledgerWarningText = (report: ReportResponse) =>
    reportNumber(report.summary.unreconciledAccounts) > 0
      ? tr("بعض الأرصدة المحسوبة من الحركات تختلف عن الأرصدة المسجلة.")
      : "";
  const ledgerHeading = (report: ReportResponse | null) => report && type === "party-ledger"
    ? <span className="report-ledger-identity"><strong>{ledgerScopeName(report)}</strong><small>{ledgerLegend}</small></span>
    : null;
  const openReportRow = (row: ReportResponse["rows"][number]) => {
    if (financialNotes) {
      if (row.documentId) openDoc(row.documentId);
      return;
    }
    if (type === "financial") {
      const kind = financialMovementKind(row.movementType);
      const incoming = reportNumber(row.incoming);
      const showMovement = () => setFinancialDetail({
        kind, type: movementLabels[kind] ? tr(movementLabels[kind]) : kind,
        direction: incoming > 0 ? "in" : "out",
        occurredAt: String(row.occurredAt ?? ""),
        businessDate: typeof row.businessDate === "string" ? row.businessDate : undefined,
        operationDateVersion: row.operationDateVersion === 1 ? 1 : undefined,
        recordedAt: typeof row.recordedAt === "string" || row.recordedAt === null ? row.recordedAt : undefined,
        amount: incoming || reportNumber(row.outgoing),
        reference: String(row.documentNumber || "—"),
        note: statementNote({ note: row.note }),
        ...(typeof row.fromAccountId === "string" && typeof row.toAccountId === "string"
          ? { from: accountName(row.fromAccountId), to: accountName(row.toAccountId) }
          : { account: accountName(row.paymentMethod) }),
      });
      if (row.documentId) openDoc(row.documentId, showMovement);
      else showMovement();
      return;
    }
    if (row.documentId) { openDoc(String(row.documentId)); return; }
    if (row.partyType === "employee") {
      openSource({ kind: "employee", employeeId: String(row.employeeId??row.partyId??row.id) });
    } else if (row.partyId || type === "debts") openSource({ kind: "party", partyId: String(row.partyId??row.id) });
  };
  const reportQuery = (
    period: CommittedPeriod,
    requestedPage: number,
    requestedSort: {key:string;direction:"asc"|"desc"} | null,
    requestedSalesGroup: ReportGroup = salesGroup,
    requestedFinancialNotes = financialNotes,
  ) => {
    const q = new URLSearchParams({type,page:String(requestedPage),pageSize:String(reportPageSize)});
    const add = (key: string, value: string) => { if (value) q.set(key, value); };
    if (requestedSort) {
      q.set("sortKey",requestedSort.key);
      q.set("sortDirection",requestedSort.direction);
    }
    if (type !== "debts") {
      for (const [key, value] of Object.entries(reportDateQuery(period === null, period?.from ?? "", period?.to ?? ""))) q.set(key, value);
    }
    if (["sales", "purchases", "product-sales", "profit", "stock"].includes(type)) {
      add("categoryId",categoryId);
      add("productId", productId);
    }
    if (type === "party-ledger") {
      add("partyId", partyId);
      add("partyType", partyTypeFilter);
    }
    if (["sales", "purchases", "expenses"].includes(type)) add("paymentAccountId", accountId);
    if (type === "expenses") {
      add("expenseCategoryId", expenseCategoryId);
      add("expenseCategoryKind", expenseCategoryKindFilter);
    }
    if (type === "profit") add("groupBy", groupBy);
    if (type === "sales") add("groupBy", requestedSalesGroup);
    if (type === "stock") add("movementType", movementType);
    if (type === "financial") {
      add("direction", direction);
      if (requestedFinancialNotes) {
        q.set("movementMode", "notes");
      } else {
        add("paymentAccountId", accountId);
        if (movementSources.length === 0) q.set("movementSource", NO_FINANCIAL_MOVEMENT_SOURCES);
        else if (movementSources.length < FINANCIAL_MOVEMENT_SOURCES.length) {
          for (const source of movementSources) q.append("movementSource", source);
        }
      }
    }
    if (type === "debts") {
      add("debtSide", debtSide);
      add("search", search);
    }
    return q;
  };
  const financialScopeSummary = (query: URLSearchParams): Array<[string, string]> => {
    const direction = query.get("direction");
    const directionScope: [string, string] = [tr("نوع الحركة"), tr(direction === "in" ? "داخل" : direction === "out" ? "خارج" : "داخل وخارج")];
    if (query.get("movementMode") === "notes") return [directionScope];
    const account = query.get("paymentAccountId");
    const sources = query.has("movementSource") ? query.getAll("movementSource") : undefined;
    return [
      [tr("financialSources.label"), financialSourceText(sources?.[0] === NO_FINANCIAL_MOVEMENT_SOURCES ? [] : sources)],
      directionScope,
      ...(account ? [[tr("وسيلة الدفع"), accountName(account)] as [string, string]] : []),
    ];
  };
  const completedSalesScope = new URLSearchParams(completedSalesQuery);
  completedSalesScope.set("page", "1");
  const salesOutputPending = type === "sales" && Boolean(result) &&
    completedSalesScope.toString() !== reportQuery(committedPeriod, 1, sortState).toString();
  const completedFinancialScope = new URLSearchParams(completedFinancialQuery);
  completedFinancialScope.set("page", "1");
  const financialOutputPending = type === "financial" && Boolean(result) &&
    completedFinancialScope.toString() !== reportQuery(committedPeriod, 1, sortState).toString();
  const fetchReport = async (query: URLSearchParams, signal?: AbortSignal) => {const response=await fetch(`/api/reports?${query}`,{signal}),json=await response.json();if(!response.ok){redirectExpiredSession(response);throw new Error(json.error)}return json as ReportResponse};
  const runReport = async (
    period: CommittedPeriod,
    requestedPage = 1,
    requestedSort = sortState,
    query = reportQuery(period, requestedPage, requestedSort),
  ) => {
    if (reportFilterTimer.current !== null) {
      window.clearTimeout(reportFilterTimer.current);
      reportFilterTimer.current = null;
    }
    reportRequest.current?.abort();
    const controller = new AbortController();
    reportRequest.current = controller;
    setBusy(true);
    setReportError("");
    try {
      const report = await fetchReport(query, controller.signal);
      if (!controller.signal.aborted) {
        if (type === "sales") setCompletedSalesQuery(query.toString());
        if (type === "party-ledger") setCompletedLedgerQuery(query.toString());
        if (type === "financial") setCompletedFinancialQuery(query.toString());
        setResult(report);
      }
    } catch (error) {
      if ((error as Error).name !== "AbortError") {
        setReportError(translateApiError(locale, error instanceof Error ? error.message : tr("تعذر إنشاء التقرير")));
      }
    } finally {
      if (reportRequest.current === controller) setBusy(false);
    }
  };
  const changeSalesGroup = (next: ReportGroup) => {
    if (next === salesGroup || printingReport) return;
    setSalesGroup(next);
    setSortState(null);
    setResult(null);
    setCompletedSalesQuery("");
    void runReport(committedPeriod, 1, null, reportQuery(committedPeriod, 1, null, next));
  };
  const toggleFinancialNotes = () => {
    if (printingReport) return;
    const next = !financialNotes;
    setFinancialNotes(next);
    setSortState(null);
    setResult(null);
    setCompletedFinancialQuery("");
    void runReport(committedPeriod, 1, null, reportQuery(committedPeriod, 1, null, salesGroup, next));
  };
  const printReport=async(choice:OutputChoice)=>{if(!result||printingReport||((type==="sales"||type==="financial")&&(busy||salesOutputPending||financialOutputPending)))return;setReportOutputOpen(false);setPrintingReport(true);setReportError("");try{const base=exportFileBase(reportTitle);if(type==="overview"){const printable=result;if(choice==="excel"){const sheets:ExcelSheet[]=[{name:tr("الملخص"),rows:[[tr("البيان"),tr("القيمة")],[tr("إجمالي الأرصدة الحالية"),reportNumber(printable.summary.currentAccountsBalance)],[tr("إجمالي قيمة المخزون"),reportNumber(printable.summary.currentInventoryValue)],[tr("إجمالي المستحق لنا"),reportNumber(printable.summary.currentReceivable)],[tr("إجمالي المستحق علينا"),reportNumber(printable.summary.currentPayable)],[tr("صافي المبيعات"),reportNumber(printable.summary.sales)],[tr("إجمالي المشتريات"),reportNumber(printable.summary.purchases)],[tr("إجمالي المصاريف"),reportNumber(printable.summary.expenses)],[tr("خسائر مخزون التقسيمات"),reportNumber(printable.summary.inventoryLoss)],[tr("زيادة جرد التقسيمات"),reportNumber(printable.summary.inventoryGain)],[tr("حقوق العمال غير المصروفة"),-reportNumber(printable.summary.currentWorkersUnpaidWages??printable.summary.currentWorkersOwed)],[tr("مصروف أجور العمال"),-reportNumber(printable.summary.workersExpense??printable.summary.workersPaid)],[tr("أجور العمال المستحقة في الفترة"),-reportNumber(printable.summary.workersProfitExpense)],[tr("الربح المتاح بعد حقوق العمال"),reportCostExportValue("netOperatingResult",printable.summary.ownerAvailableProfit,printable.summary,tr("ac.unknown"))]]},{name:tr("الحسابات"),rows:[[tr("رقم"),tr("اسم الحساب"),tr("نوع الحساب"),tr("مستحق له"),tr("مستحق عليه")],...orderedReportAccounts(printable.parties).map((p,i)=>[i+1,String(p.name??""),reportAccountLabel(p.partyType),reportNumber(p.payable),reportNumber(p.receivable)])]},{name:tr("الفواتير"),rows:[[tr("نوع الفاتورة"),tr("التاريخ"),tr("قيمة الفاتورة"),tr("التكلفة"),tr("الربح")],...(printable.invoices??[]).map(d=>[tr(d.type),formatInvoiceReportDay(d),reportNumber(d.invoiceValue),reportCostExportValue("cost",d.cost,d,tr("ac.unknown")),reportCostUnknown("profit",d)?tr("ac.unknown"):d.profit===null?"":reportNumber(d.profit)])]},{name:tr("الحسابات المالية"),rows:[[tr("الحساب"),tr("الرصيد")],...(printable.bankAccounts??[]).map(a=>[a.name,reportNumber(a.balance)])]},{name:tr("قيمة المخزون"),rows:[[tr("المخزن"),tr("القيمة")],...(printable.warehouseValues??[]).map(w=>[w.name,reportNumber(w.value)])]}];const saved=await saveExcelFile(base,createXlsx(sheets.map((sheet,index)=>({...sheet,cellFormats:sheet.rows.map((row,r)=>r===0?[]:row.map((_,c)=>[[1],[3,4],[2,3,4],[1],[1]][index].includes(c)?"number" as const:undefined))}))));if(!saved.ok&&!saved.canceled)throw new Error(saved.error||"xlsx-export-failed");return}setPrintResult(printable);if(choice==="printer")await printPreparedWorkspace();else{const saved=await savePreparedWorkspacePdf(base);if(!saved.ok&&!saved.canceled)throw new Error(saved.error||"pdf-export-failed")}return}
    // Export the scope that produced the visible results, across all pages.
    const query = type === "sales" ? new URLSearchParams(completedSalesQuery)
      : type === "party-ledger" ? new URLSearchParams(completedLedgerQuery)
      : type === "financial" ? new URLSearchParams(completedFinancialQuery)
      : reportQuery(committedPeriod, 1, sortState);
    query.set("page", "1");
    query.set("unpaged", "true");
    const outputByProduct = type === "sales" && query.get("groupBy") === "product";
    const outputFinancialNotes = type === "financial" && query.get("movementMode") === "notes";
    const outputProductFilter = type === "sales"
      ? query.get("productId") || query.get("categoryId") || ""
      : productId || categoryId;
    const printable = await fetchReport(query);
    if (choice === "excel") {
      const outputColumns = reportColumns(type, outputProductFilter, type === "sales" ? query.get("groupBy") ?? "invoice" : groupBy, outputFinancialNotes);
      // A mixed or liquid report needs units in Excel while keeping quantity numeric.
      if (outputByProduct && printable.summary.hasVolumeUnits) outputColumns.splice(2, 0, ["quantityUnit", tr("وحدة الكمية"), "text"]);
      const model = reportTableModel(outputColumns, printable);
      const rows: Array<Array<string | number>> = [
        ...(type === "party-ledger" ? [
          [tr("اسم الحساب"), ledgerScopeName(printable)],
          [tr("نوع الحساب"), reportAccountLabel(printable.summary.partyType ?? partyTypeFilter)],
          [tr("الفترة"), query.has("allTime") ? tr("كل الفترة") : `${formatDate(printable.from ?? "")} — ${formatDate(printable.to ?? "")}`],
          [ledgerLegend],
          ...(ledgerWarningText(printable) ? [[tr("ملاحظة"), ledgerWarningText(printable)]] : []),
        ] : []),
        ...(type === "expenses" ? [[tr("نوع الفئة"), expenseKindLabel], ...(expenseCategoryId ? [[tr("فئة المصروف"), expenseCategoryLabel]] : [])] : []),
        ...(type === "financial" ? [
          [tr("الفترة"), query.has("allTime") ? tr("كل الفترة") : `${formatDate(printable.from ?? "")} — ${formatDate(printable.to ?? "")}`],
          ...financialScopeSummary(query),
        ] : []),
        [...(outputByProduct ? [] : [tr("رقم")]), ...model.columns.map(([, label]) => label)],
        ...model.rows.map((row, index) => [
          ...(outputByProduct ? [] : [index + 1]),
          ...model.columns.map(([key, , columnType]) => {
            if (reportCostUnknown(key, row)) return tr("ac.unknown");
            return columnType === "number" || columnType === "money"
              ? reportNumber(row[key])
              : display(key, row[key], columnType, row);
          }),
        ]),
      ];
      const metrics = buildReportFooterMetrics({
        type, result: printable, productFiltered: Boolean(outputProductFilter),
        partyType: partyTypeFilter, salesByProduct: outputByProduct,
        financialSourceFiltered: query.has("movementSource"), financialNotes: outputFinancialNotes, translate: tr,
      });
      const summary: Array<Array<string | number>> = [
        [tr("البيان"), tr("القيمة")],
        ...metrics.map(metric => [metric.label, metric.uncertain ? tr("ac.unknown") : metric.value]),
      ];
      const formats = model.columns.map(([key, , columnType]) =>
        key === "margin" ? "percent" as const : columnType === "money" ? "number" as const : undefined
      );
      const saved = await saveExcelFile(base, createXlsx([
        {
          name: reportTitle, rows,
          cellFormats: rows.map((_, index) => index < rows.length - model.rows.length
            ? [] : [...(outputByProduct ? [] : [undefined]), ...formats]),
        },
        {
          name: tr("الملخص"), rows: summary,
          cellFormats: [[], ...metrics.map(metric => [
            undefined,
            metric.format === "percent" ? "percent" as const :
              metric.format === "number" || nonMoneySummaryKeys.has(metric.key) ? undefined : "number" as const,
          ])],
        },
      ]));
      if (!saved.ok && !saved.canceled) throw new Error(saved.error || "xlsx-export-failed");
      return;
    }
    if (type === "sales") setPrintedSalesQuery(query.toString());
    if (type === "financial") setPrintedFinancialQuery(query.toString());
    setPrintResult(printable);
    if (choice === "printer") {
      await printPreparedReport();
    } else {
      const saved = await savePreparedReportPdf(base);
      if (!saved.ok && !saved.canceled) throw new Error(saved.error || "pdf-export-failed");
    }
  } catch (error) {
    setReportError(translateApiError(locale, error instanceof Error ? error.message : tr("تعذر إنشاء التقرير")));
  } finally {
    setPrintResult(null);
    setPrintedSalesQuery("");
    setPrintedFinancialQuery("");
    setPrintingReport(false);
  }};
  const applyDraftPeriod=()=>{const issue=validateRequiredDateRange(draftFrom,draftTo);if(issue){setReportError(dateRangeIssueMessage(issue));return}const period={from:draftFrom,to:draftTo};setDraftFrom(draftFrom);setDraftTo(draftTo);setCommittedPeriod(period);void runReport(period,1)};
  const applyAllTime=()=>{setDraftFrom("");setDraftTo("");setCommittedPeriod(null);
    if (type === "financial") { void runReport(null, 1); return; }
    setCategoryId("");setProductId("");setAccountId("");setMovementType("");setDirection("");setDebtSide("");setSearch("");const query = reportQuery(null, 1, sortState);
    if (type === "sales") {
      for (const key of ["categoryId", "productId", "paymentAccountId"]) query.delete(key);
    }
    void runReport(null, 1, sortState, query);
  };
  // Refresh an open report only while its committed period is still automatic.
  // An explicitly applied range or a drill-down stays pinned through a cutoff.
  const lastReportDay = useRef(today);
  const refreshShopReport = useEffectEvent(() => {
    if (followShopDay && !sourceRequest && (result || busy || type === "financial" || type === "party-ledger")) {
      void runReport(committedPeriod, 1);
    }
  });
  useEffect(() => {
    if (lastReportDay.current === today) return;
    lastReportDay.current = today;
    refreshShopReport();
  }, [today]);
  // A source-navigation request carries the exact period used by the aggregate that produced the number.
  // eslint-disable-next-line react-hooks/exhaustive-deps, react-hooks/set-state-in-effect
  useEffect(()=>{if(!sourceRequest||sourceRequest.reportType!==type)return;const period=sourceRequest.period;if(period===null){setDraftFrom("");setDraftTo("");setCommittedPeriod(null);void runReport(null,1)}else{setDraftFrom(period.from);setDraftTo(period.to);setCommittedPeriod(period);void runReport(period,1)}clearSourceRequest()},[sourceRequest]);
  useEffect(() => {
    if (type === "party-ledger" || (type === "financial" && sourceRequest)) return;
    if (type !== "financial" && !result && !(type === "sales" && busy)) return;
    const timer = window.setTimeout(() => void runReport(committedPeriod, 1), 180);
    reportFilterTimer.current = timer;
    return () => {
      window.clearTimeout(timer);
      if (reportFilterTimer.current === timer) reportFilterTimer.current = null;
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [expenseCategoryId, expenseCategoryKindFilter, categoryId, productId, accountId, groupBy, movementType, movementSources, direction, debtSide, search, partyId]);
  const changeLedgerSelection = (role: typeof partyTypeFilter, id = "") => {
    if (printingReport || (role === partyTypeFilter && id === partyId)) return;
    setPartyTypeFilter(role);
    setPartyId(id);
    setResult(null);
    setCompletedLedgerQuery("");
    setSortState(null);
    const query = reportQuery(committedPeriod, 1, null);
    query.set("partyType", role);
    if (id) query.set("partyId", id);
    else query.delete("partyId");
    void runReport(committedPeriod, 1, null, query);
  };
  useEffect(() => {
    if (type !== "party-ledger") return;
    const timer = sourceRequest ? null : window.setTimeout(() => void runReport(committedPeriod, 1), 0);
    if (timer !== null) reportFilterTimer.current = timer;
    return () => {
      if (timer !== null) window.clearTimeout(timer);
      if (reportFilterTimer.current === timer) reportFilterTimer.current = null;
      reportRequest.current?.abort();
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [type]);
  const appliedSalesFilters = new URLSearchParams(completedSalesQuery);
  const printedSalesFilters = new URLSearchParams(printedSalesQuery);
  const displayedProductFilter = type === "sales" && result
    ? appliedSalesFilters.get("productId") || appliedSalesFilters.get("categoryId") || ""
    : productId || categoryId;
  const printedProductFilter = type === "sales"
    ? printedSalesFilters.get("productId") || printedSalesFilters.get("categoryId") || ""
    : productId || categoryId;
  const printSalesByProduct = type === "sales" && printedSalesFilters.get("groupBy") === "product";
  const printedFinancialFilters = new URLSearchParams(printedFinancialQuery);
  const printFinancialNotes = type === "financial" && printedFinancialFilters.get("movementMode") === "notes";
  const printTitle = printFinancialNotes ? tr("financialNotes.title") : printSalesByProduct ? tr("حركة المبيعات حسب المنتج") : tr(reportNames[type]);
  let printPeriod = committedPeriod;
  if (printResult && (type === "sales" || type === "financial")) {
    const printedFilters = type === "sales" ? printedSalesFilters : printedFinancialFilters;
    printPeriod = printedFilters.has("allTime") ? null : { from: printResult.from ?? "", to: printResult.to ?? "" };
  }
  const accountName = (id: unknown) => (
    data.paymentAccounts.find(account => account.id === id) ?? data.paymentAccounts.find(account => account.code === id)
  )?.name ?? (id ? tr("حساب غير متاح") : "—");
  const productReport=["sales","purchases","product-sales","profit","stock"].includes(type),categoryOptions=data.categories.map(category=>({value:category.id,label:category.name,search:category.name})),productOptions=data.products.filter(p=>!categoryId||p.categoryId===categoryId).map(p=>({value:p.id,label:`${p.name}${p.isArchived ? ` ${tr("(مؤرشف)")}` : ""}`,search:`${p.name} ${p.sku??""} ${p.barcode??""}`})),partyOptions=(partyTypeFilter==="employee"?(data.employees??[]).filter(employee => !employee.isDeleted):data.parties.filter(p=>resolvePartyType(p)===partyTypeFilter)).map(p=>({value:p.id,label:`${p.name}${p.isArchived?` ${tr("(مؤرشف)")}`:""}`,search:`${p.name} ${p.phone??""}`})),table=reportTableModel(reportColumns(type, displayedProductFilter, type === "sales" ? salesGroup : groupBy, financialNotes),result),columns=table.columns,showDates=type!=="debts";
  const display=(key:string,value:unknown,columnType:TableValueType,row?:Record<string,unknown>)=>{if(reportCostUnknown(key,row))return tr("ac.unknown");if(key==="expenseCategory")return value?String(value):tr("بدون فئة");if(key==="expenseCategoryKind")return tr(expenseCategoryKindLabel({kind:value}));if(key==="unit")return value==="مل"?tr("مل"):tr("بالعدد");if(key==="quantityUnit")return value==="ml"?tr("مل"):tr("بالعدد");if(key==="margin"&&value!=null&&value!==""&&Number.isFinite(Number(value)))return accountingPercent(Number(value));if(key==="quantity"&&type==="sales"&&row?.quantityUnit)return `${number(reportNumber(value))} ${tr(row.quantityUnit==="ml"?"مل":"بالعدد")}`;if(columnType==="number"){const numeric=Number(value);return value!=null&&value!==""&&Number.isFinite(numeric)?number(numeric):String(value??"—")}if(key==="paymentMethod"&&typeof row?.splitSettlement==="string"){const parts=JSON.parse(row.splitSettlement) as [string,number][];return parts.map(([method,amount])=>(method==="note"?tr("آجل"):accountName(method))+" "+money(amount)).join(" + ")}if(key==="paymentMethod")return type==="party-ledger"&&value==="note"?tr("آجل"):accountName(value);if(key==="party"){const partyId=String(row?.partyId??""),partyText=String(value??"");if(!partyId&&partyText==="بيع تقسيمات مباشر")return tr("بيع تقسيمات مباشر");if(!partyId&&partyText==="شراء زجاج مباشر")return tr("شراء زجاج مباشر");if(!partyId&&type==="sales")return tr("بيع مباشر");if(!partyId&&type==="purchases")return tr("شراء مباشر");if(!partyId&&type==="financial"&&row?.movementType==="sale")return tr("بيع مباشر");if(!partyId&&type==="financial"&&row?.movementType==="purchase")return tr("شراء مباشر");return partyText||"—"}if(key==="accountType"){if(row?.partyType==="employee")return tr("عامل");if(row?.partyType==="customer")return tr("عميل");if(row?.partyType==="supplier")return tr("مورد");if(row?.partyType==="trader")return tr("تاجر");return String(value??"—")}if(key==="product"&&row?.productMissing===true)return tr("منتج غير متاح");if(key==="movementType"){if(type==="financial"&&value==="employee-payment")return reportNumber(row?.incoming)>0?tr("إيداع العامل"):tr("سحب العامل");if(type==="party-ledger"){const code=String(row?.movementCode??"");if(code==="employee-opening")return tr("رصيد بداية عامل");if(code==="employee-accrual")return tr("استحقاق عامل");if(code==="employee-closure")return tr("إقفال حساب عامل محذوف");if(code==="employee-withdrawal")return tr("سحب العامل");if(code==="employee-deposit")return tr("إيداع العامل");if(code==="party-opening")return tr("رصيد بداية الديون");if(code==="sale")return tr("فاتورة بيع");if(code==="decant-sale")return tr("فاتورة التقسيمات");if(code==="purchase")return tr("فاتورة شراء");if(code==="decant-purchase")return tr("فاتورة شراء زجاج التقسيمات");if(code==="return")return tr("حركة تاريخية");if(code==="offset")return tr("مقاصة");if(code==="settlement")return tr("تسوية");if(code==="party-receipt")return row?.partyType === "trader" ? tr("استلام من التاجر") : `${tr("استلام من")} ${tr(partyPresentation[resolvePartyType(row)].noun)}`;if(code==="party-payment")return tr(partyPresentation[resolvePartyType(row)].pay);if(code==="payment")return tr("دفعة");return String(value??"—")}const presentation=type==="stock"?stockMovementPresentationType(value,row?.change):String(value);return movementLabels[presentation]?tr(movementLabels[presentation] as MessageKey):tr("عملية غير معروفة")}if(key==="description"&&statementNote(row))return statementNote(row);if(key==="description"&&type==="party-ledger"){if(row?.descriptionCode==="employee-opening")return tr("رصيد بداية عامل")+" — "+tr(reportNumber(row?.credit)>0?"مستحق للعامل":"مستحق على العامل");if(row?.descriptionCode==="employee-closure")return tr("إقفال حساب عامل محذوف");if(row?.descriptionCode==="party-receipt")return tr("استلام من الطرف");if(row?.descriptionCode==="party-payment")return tr("دفع للطرف");return String(value??"—")}
    if (key === "occurredAt" && type === "financial") return formatFinancialAccountingDay({ occurredAt: value, businessDate: row?.businessDate });
    if(key==="occurredAt"&&row?.businessDate&&typeof row.businessDate==="string"&&row?.operationDateVersion===1)return formatOperationDateTime({...row,occurredAt:String(value)});if(key==="occurredAt"||key==="lastMovement"){
    if(!value)return "—";
    const invoiceRow = row?.invoiceDateVersion===1 || ["sales","purchases","product-sales","profit"].includes(type)
      || (type==="party-ledger" && (row?.movementCode==="sale" || row?.movementCode==="purchase"));
    const day = key==="occurredAt" && invoiceRow ? validInvoiceDay(row?.businessDate) : null;
    if (day && row?.invoiceDateVersion === 1) return invoiceTableDate(day, row.recordedAt, tr("invoice.accountingDate"), tr("invoice.actualRecordedAt"));
    return day ? formatAccountingDateTime(day,String(value)) : formatDateTime(String(value));
  }if(key==="date")return value?formatDate(String(value)):"—";if(typeof value==="number")return number(reportNumber(value));if(typeof value==="boolean")return value?tr("متكرر"):tr("مرة واحدة");return String(value??"—")};
  const renderReportValue = (key: string, columnType: TableValueType, row: ReportResponse["rows"][number]) => {
    if (reportCostUnknown(key, row)) return <span className="report-cost-unknown">{tr("ac.unknown")}</span>;
    if (columnType !== "money") return display(key, row[key], columnType, row);
    const amount = reportNumber(row[key]);
    const ledgerValue = (type === "party-ledger" && ["balanceBefore", "balanceChange", "balanceAfter"].includes(key))
      || (type === "financial" && key === "balanceChange");
    const signedValue = ledgerValue || key === "profit" || key === "net" || key === "balance";
    const tone = signedValue && amount !== 0 ? (amount > 0 ? "positive" : "negative") : "neutral";
    if (ledgerValue && key === "balanceChange" && amount > 0) {
      return <span className="financial-amount money-positive" dir="ltr">+{money(amount)}</span>;
    }
    return <MoneyValue value={amount} tone={tone}/>;
  };
  const nonMoneySummaryKeys=new Set(["count","quantity","products","movements","margin","netChange"]);
  const financialSourceFiltered = type === "financial" && completedFinancialScope.has("movementSource");
  const printedFinancialSourceFiltered = type === "financial" && printedFinancialFilters.has("movementSource");
  const footerMetrics = result ? buildReportFooterMetrics({
    type, result, productFiltered: Boolean(displayedProductFilter), partyType: partyTypeFilter,
    salesByProduct, financialSourceFiltered, financialNotes, translate: tr,
  }) : [];
  const printTable = reportTableModel(reportColumns(type, printedProductFilter, type === "sales" ? (printSalesByProduct ? "product" : "invoice") : groupBy, printFinancialNotes), printResult);
  const printFooterMetrics = printResult ? buildReportFooterMetrics({
    type, result: printResult, productFiltered: Boolean(printedProductFilter), partyType: partyTypeFilter,
    salesByProduct: printSalesByProduct, financialSourceFiltered: printedFinancialSourceFiltered, financialNotes: printFinancialNotes, translate: tr,
  }) : [];
  const costWarning=(report:ReportResponse|null, productView=false)=>!productView&&report&&reportHasUnknownCost(report.summary)?<p className="report-summary-warning" role="status">{tr("ac.unknownWarning",{amount:money(reportNumber(report.summary.unknownRevenue))})}</p>:null;
  const ledgerWarning = (report: ReportResponse | null) => {
    const warning = type === "party-ledger" && report ? ledgerWarningText(report) : "";
    return warning ? <p className="report-summary-warning" role="status">{warning}</p> : null;
  };
  const totalsClass = type === "party-ledger" ? "report-kpis party-ledger-kpis" : "report-kpis";
  const reportTotalsClass = financialSourceFiltered ? "report-kpis financial-source-kpis" : totalsClass;
  const printTotalsClass = printedFinancialSourceFiltered ? "report-kpis financial-source-kpis" : totalsClass;
  const sortedRows=table.rows,currentReportPage=result?.meta.page??1,totalReportPages=result?.meta.totalPages??1;
  const toggleReportSort=(key:string)=>{const column=columns.find(([columnKey])=>columnKey===key),initial=column?.[2]==="number"||column?.[2]==="money"?"desc":"asc",next=sortState?.key===key?{key,direction:(sortState.direction==="asc"?"desc":"asc") as "asc"|"desc"}:{key,direction:initial as "asc"|"desc"};setSortState(next);if(result||type==="financial")void runReport(committedPeriod,1,next)};
  const goReportPage=(next:number)=>{if(busy||next<1||next>totalReportPages||next===currentReportPage)return;void runReport(committedPeriod,next,sortState)};
  const detailTotal=(rows:OverviewBreakdownRow[]|undefined,kind?:OverviewBreakdownRow["kind"])=>(rows??[]).filter(row=>!kind||row.kind===kind).reduce((sum,row)=>sum+reportNumber(row.value),0);
  const inventoryRows=(field:"inventoryLoss"|"inventoryGain"):SummaryBreakdownRow[]=>(result?.inventoryEffects?.[field==="inventoryLoss"?"loss":"gain"]??[]).map(row=>({id:row.documentId,label:row.product||row.number,meta:[tr(row.operation==="consumption"?"استهلاك":row.operation==="bottle-reconciliation"?"جرد الزجاج":"تسوية"),row.number,formatDateTime(row.occurredAt),row.warehouse,row.reason].filter(Boolean).join(" · "),value:row.value,tone:field==="inventoryLoss"?"negative":"positive",source:{kind:"document",documentId:row.documentId}}));
  const openInventorySummary=(field:"inventoryLoss"|"inventoryGain")=>{if(!result)return;setSummaryDetail({title:tr(field==="inventoryLoss"?"خسائر مخزون التقسيمات":"زيادة جرد التقسيمات"),total:reportNumber(result.summary[field]),tone:field==="inventoryLoss"?"negative":"positive",rows:inventoryRows(field)})};
  const accountSummaryDetail = (receivable: boolean): SummaryBreakdown => {
    const key = receivable ? "currentReceivable" : "currentPayable";
    const grouped = reportAccountRoles.map(role => ({
      id: role,
      label: reportAccountGroupLabel(role),
      ...(role === "employee" && !receivable ? { action: openWorkerBalanceSummary, actionLabel: tr("حقوق العمال غير المصروفة") } : {}),
      rows: orderedReportAccounts(result?.parties).filter(party => party.partyType === role && reportNumber(receivable ? party.receivable : party.payable) > 0).map(party => ({
        id: "overview-party-"+key+"-"+String(party.id), label: String(party.name ?? ""),
        value: reportNumber(receivable ? party.receivable : party.payable),
        source: role === "employee"
          ? (canUseCapability(data.principal,"employees.view") ? { kind: "employee" as const, employeeId: String(party.employeeId ?? party.partyId ?? party.id) } : undefined)
          : { kind: "party" as const, partyId: String(party.partyId ?? party.id) },
      })),
    }));
    return { title: receivable ? tr("إجمالي المستحق لنا") : tr("إجمالي المستحق علينا"), total: reportNumber(result?.summary[key]), tone: receivable ? "positive" : "negative", compact: true, rows: grouped.flatMap(group=>group.rows), groups: grouped };
  };
  const openWorkerBalanceSummary = () => {
    if (!result) return;
    const rows = (result.payroll?.rows ?? []).filter(row=>reportNumber(row.currentUnpaidWages ?? row.currentOwed)>0).map(row=>({
      id: row.employeeId, label: row.name, value: -reportNumber(row.currentUnpaidWages ?? row.currentOwed),
      source: canUseCapability(data.principal,"employees.view") ? { kind: "employee" as const, employeeId: row.employeeId } : undefined,
    }));
    setSummaryDetail({ title: tr("حقوق العمال غير المصروفة"), total: -reportNumber(result.summary.currentWorkersUnpaidWages ?? result.summary.currentWorkersOwed), tone: "positive", compact: true, rows, groups: [{ id: "employee", label: tr("العمال"), rows }] });
  };
  const openWorkerExpenseSummary = () => {
    if (!result) return;
    const rows = (result.overviewDetails?.expenses ?? []).filter(row=>row.kind==="employee-payment"||row.kind==="employee-accrual").map(row=>({
      id: row.documentId, label: String(row.number), meta: formatDate(row.occurredAt), value: reportNumber(row.value), source: { kind: "document" as const, documentId: row.documentId },
    }));
    setSummaryDetail({ title: tr("مصروف أجور العمال"), total: reportNumber(result.summary.workersExpense ?? result.summary.workersPaid), tone: "negative", rows });
  };
  const openWorkerProfitSummary = () => {
    if (!result) return;
    const rows = (result.overviewDetails?.workersAccrued ?? []).map(row=>({
      id: row.documentId, label: String(row.number), meta: formatDate(row.occurredAt), value: -reportNumber(row.value),
      source: { kind: "document" as const, documentId: row.documentId },
    }));
    setSummaryDetail({ title: tr("أجور العمال المستحقة في الفترة"), total: -reportNumber(result.summary.workersProfitExpense), tone: "negative", rows });
  };
  const openOtherExpenseSummary = () => {
    if (!result) return;
    const rows = (result.overviewDetails?.expenses ?? []).filter(row=>row.kind==="expense").map(row=>({
      id: row.documentId, label: String(row.number), meta: formatDate(row.occurredAt), value: reportNumber(row.value), source: { kind: "document" as const, documentId: row.documentId },
    }));
    setSummaryDetail({title:tr("المصاريف الأخرى"),total:rows.reduce((sum,row)=>sum+row.value,0),tone:"negative",rows});
  };
  const openOverviewSummary=(key:"currentAccountsBalance"|"currentInventoryValue"|"currentReceivable"|"currentPayable"|"sales"|"purchases"|"expenses"|"ownerAvailableProfit")=>{
    if(!result)return;
    const details=result.overviewDetails;
    if(key==="currentAccountsBalance")return setSummaryDetail({title:tr("إجمالي الأرصدة الحالية"),total:reportNumber(result.summary.currentAccountsBalance),rows:(result.bankAccounts??[]).map(account=>({id:"overview-account-"+account.id,label:account.name,value:reportNumber(account.balance),source:{kind:"view",view:"banks",bankTab:"accounts"}}))});
    if(key==="currentInventoryValue")return setSummaryDetail({title:tr("إجمالي قيمة المخزون"),total:reportNumber(result.summary.currentInventoryValue),rows:(result.warehouseValues??[]).map(warehouse=>({id:"overview-warehouse-"+warehouse.id,label:warehouse.name,meta:warehouse.archived?tr("مؤرشف"):undefined,value:reportNumber(warehouse.value),source:{kind:"view",view:"warehouses"}}))});
    if(key==="currentReceivable"||key==="currentPayable")return setSummaryDetail(accountSummaryDetail(key==="currentReceivable"));
    if(key==="sales"){
      const salesRows=details?.sales??[],sale=detailTotal(salesRows,"sale")+detailTotal(salesRows,"decant-sale"),returnRows=salesRows.filter(row=>row.kind==="return");
      return setSummaryDetail({title:tr("صافي المبيعات"),total:reportNumber(result.summary.sales),rows:[{id:"overview-sales-total",label:tr("بيع"),value:sale,source:{kind:"report",reportType:"sales",period:committedPeriod}},...returnRows.map(row=>({id:"overview-return-"+row.id,label:tr("حركة تاريخية")+" · "+String(row.number??""),meta:row.occurredAt?formatDate(row.occurredAt):undefined,value:reportNumber(row.value),source:{kind:"document" as const,documentId:row.documentId}}))]});
    }
    if(key==="purchases")return setSummaryDetail({title:tr("إجمالي المشتريات"),total:reportNumber(result.summary.purchases),rows:[{id:"overview-purchases-total",label:tr("شراء"),value:reportNumber(result.summary.purchases),source:{kind:"report",reportType:"purchases",period:committedPeriod}}]});
    if(key==="expenses"){
      const workerExpense = reportNumber(result.summary.workersExpense ?? result.summary.workersPaid);
      return setSummaryDetail({title:tr("إجمالي المصاريف"),total:reportNumber(result.summary.expenses),tone:"negative",rows:[
        {id:"overview-other-expenses",label:tr("المصاريف الأخرى"),value:reportNumber(result.summary.expenses)-workerExpense,openDetail:openOtherExpenseSummary},
        {id:"overview-worker-expenses",label:tr("مصروف أجور العمال"),value:workerExpense,openDetail:openWorkerExpenseSummary},
      ]});
    }
    const expenses=reportNumber(result.summary.expenses),workerExpense=reportNumber(result.summary.workersExpense??result.summary.workersPaid),ordinaryExpenses=reportNumber(result.summary.ordinaryExpenses??expenses-workerExpense),workerProfitExpense=reportNumber(result.summary.workersProfitExpense);
    return setSummaryDetail({title:tr("الربح المتاح بعد حقوق العمال"),total:reportNumber(result.summary.ownerAvailableProfit),uncertain:reportHasUnknownCost(result.summary),rows:[
      {id:"profit-sales",label:tr("صافي المبيعات"),value:reportNumber(result.summary.sales),source:{kind:"report",reportType:"sales",period:committedPeriod}},
      {id:"profit-sales-cost",label:tr("تكلفة المبيعات"),value:-reportNumber(result.summary.salesCost),uncertain:reportHasUnknownCost(result.summary),source:{kind:"report",reportType:"sales",period:committedPeriod}},
      {id:"profit-other-expenses",label:tr("المصاريف الأخرى"),value:-ordinaryExpenses,openDetail:openOtherExpenseSummary},
      {id:"profit-worker-expenses",label:tr("أجور العمال المستحقة في الفترة"),value:-workerProfitExpense,openDetail:openWorkerProfitSummary},
      {id:"profit-inventory-loss",label:tr("خسائر مخزون التقسيمات"),value:-reportNumber(result.summary.inventoryLoss),openDetail:()=>openInventorySummary("inventoryLoss")},
      {id:"profit-inventory-gain",label:tr("زيادة جرد التقسيمات"),value:reportNumber(result.summary.inventoryGain),openDetail:()=>openInventorySummary("inventoryGain")},
    ]});
  };
  if(type==="overview") {
    const invoiceFamilies = [
      { kind: "sale", label: tr("فواتير البيع"), matches: (kind: string) => commercialDocumentFamily(kind as DocumentRecord["kind"]) === "sale" },
      { kind: "purchase", label: tr("فواتير الشراء"), matches: (kind: string) => commercialDocumentFamily(kind as DocumentRecord["kind"]) === "purchase" },
      { kind: "expense", label: tr("فواتير المصاريف"), matches: (kind: string) => kind === "expense" || kind === "employee-payment" || kind === "employee-accrual" },
    ] as const;
    const groups = invoiceFamilies.map(group => ({ kind: group.kind, label: group.label, rows: (result?.invoices ?? []).filter(invoice => group.matches(invoice.kind)) })).filter(group => group.rows.length);
    const printGroups = printResult ? invoiceFamilies.map(group => ({ kind: group.kind, label: group.label, rows: (printResult.invoices ?? []).filter(invoice => group.matches(invoice.kind)) })).filter(group => group.rows.length) : [];
    return <>{reportOutputOpen&&<OutputChoiceDialog title={tr("التقرير الشامل")} busy={printingReport} close={()=>setReportOutputOpen(false)} onChoose={printReport}/>} {printResult&&createPortal(<div className="workspace-print-portal overview-print-portal" dir={locale==="ar"?"rtl":"ltr"}>
      <header className="workspace-print-header"><div><strong>{data.branding.storeName||APP_NAME}</strong><h1>{tr("التقرير الشامل")}</h1></div><div className="workspace-print-meta"><span><small>{tr("الفترة")}</small><b>{committedPeriod===null?tr("كل الفترة"):`${formatDate(committedPeriod?.from??draftFrom)} — ${formatDate(committedPeriod?.to??draftTo)}`}</b></span></div></header>
      <section className="workspace-print-section"><h2>{tr("الوضع الحالي")}</h2><div className="workspace-print-kpis overview-print-kpis"><span><small>{tr("إجمالي الأرصدة الحالية")}</small><b>{money(reportNumber(printResult.summary.currentAccountsBalance))}</b></span><span><small>{tr("إجمالي قيمة المخزون")}</small><b>{money(reportNumber(printResult.summary.currentInventoryValue))}</b></span><span><small>{tr("إجمالي المستحق لنا")}</small><b>{money(reportNumber(printResult.summary.currentReceivable))}</b></span><span><small>{tr("إجمالي المستحق علينا")}</small><b>{money(reportNumber(printResult.summary.currentPayable))}</b></span></div></section>
      {costWarning(printResult)}<section className="workspace-print-section"><h2>{tr("أداء الفترة")}</h2><div className="workspace-print-kpis overview-print-kpis"><span><small>{tr("صافي المبيعات")}</small><b>{money(reportNumber(printResult.summary.sales))}</b></span><span><small>{tr("إجمالي المشتريات")}</small><b>{money(reportNumber(printResult.summary.purchases))}</b></span><span><small>{tr("إجمالي المصاريف")}</small><b>{money(reportNumber(printResult.summary.expenses))}</b></span><span><small>{tr("خسائر مخزون التقسيمات")}</small><b>{money(reportNumber(printResult.summary.inventoryLoss))}</b></span><span><small>{tr("زيادة جرد التقسيمات")}</small><b>{money(reportNumber(printResult.summary.inventoryGain))}</b></span><span><small>{tr("الربح المتاح بعد حقوق العمال")}</small><b>{reportCostUnknown("netOperatingResult",printResult.summary)?tr("ac.unknown"):money(reportNumber(printResult.summary.ownerAvailableProfit))}</b></span></div></section>
      <section className="workspace-print-section"><h2>{tr("الحسابات")}</h2><table className="workspace-print-table overview-party-print-table"><thead><tr><th>{tr("رقم")}</th><th>{tr("اسم الحساب")}</th><th>{tr("نوع الحساب")}</th><th>{tr("مستحق له")}</th><th>{tr("مستحق عليه")}</th></tr></thead><tbody>{orderedReportAccounts(printResult.parties).map((p,i)=><tr key={String(p.id)}><td>{number(i+1)}</td><td>{p.name}</td><td>{reportAccountLabel(p.partyType)}</td><td>{reportNumber(p.payable)>0?money(reportNumber(p.payable)):"—"}</td><td>{reportNumber(p.receivable)>0?money(reportNumber(p.receivable)):"—"}</td></tr>)}</tbody></table></section>
      <section className="workspace-print-section"><h2>{tr("الفواتير")}</h2><table className="workspace-print-table overview-invoice-print-table"><thead><tr><th>{tr("رقم")}</th><th>{tr("نوع الفاتورة")}</th><th>{tr("التاريخ")}</th><th>{tr("قيمة الفاتورة")}</th><th>{tr("التكلفة")}</th><th>{tr("الربح")}</th></tr></thead><tbody>{printGroups.map(group=><Fragment key={group.kind}><tr className="workspace-print-group-row"><th colSpan={6}>{group.label}</th></tr>{group.rows.map((d,i)=><tr key={d.id}><td>{number(i+1)}</td><td>{tr(d.type)}</td><td>{formatInvoiceReportDay(d)}</td><td>{money(reportNumber(d.invoiceValue))}</td><td>{reportCostUnknown("cost",d)?tr("ac.unknown"):money(reportNumber(d.cost))}</td><td>{reportCostUnknown("profit",d)?tr("ac.unknown"):d.profit===null?"—":money(reportNumber(d.profit))}</td></tr>)}</Fragment>)}</tbody></table></section>
      <section className="workspace-print-section workspace-print-split"><div><h2>{tr("الحسابات المالية")}</h2><table className="workspace-print-table compact-print-table"><thead><tr><th>{tr("الحساب")}</th><th>{tr("الرصيد")}</th></tr></thead><tbody>{(printResult.bankAccounts??[]).map(account=><tr key={account.id}><td>{account.name}</td><td>{money(reportNumber(account.balance))}</td></tr>)}</tbody></table></div><div><h2>{tr("قيمة المخزون")}</h2><table className="workspace-print-table compact-print-table"><thead><tr><th>{tr("المخزن")}</th><th>{tr("القيمة")}</th></tr></thead><tbody>{(printResult.warehouseValues??[]).map(warehouse=><tr key={warehouse.id}><td>{warehouse.name}</td><td>{money(reportNumber(warehouse.value))}</td></tr>)}</tbody></table></div></section>
      <footer className="workspace-print-footer"><span>{data.branding.footerNote||tr("التقرير الشامل")}</span><small>{tr("تم إنشاء هذا المستند بواسطة")} {APP_NAME}</small></footer>
    </div>,document.body)}{summaryDetail&&<SummaryBreakdownDialog key={summaryDetail.title} detail={summaryDetail} close={()=>setSummaryDetail(null)} openSource={openSource}/>}<section className="reports-workspace overview-workspace comprehensive-report" onKeyDown={e=>{if(e.key==="Enter"&&e.target===e.currentTarget)void applyDraftPeriod()}}><div className="overview-print-title"><strong>{APP_NAME}</strong><h2>{tr("التقرير الشامل")}</h2><span>{committedPeriod===null?tr("الفترة: كل السجلات"):tr("report.periodRange",{from:formatDate(committedPeriod?.from??draftFrom),to:formatDate(committedPeriod?.to??draftTo)})}</span></div><FramedSection title={tr("بيانات التقرير")} className="report-toolbar overview-toolbar no-print"><CompactDateRange from={draftFrom} to={draftTo} allTime={committedPeriod===null} onApply={()=>void applyDraftPeriod()} onAllTime={()=>void applyAllTime()} onFromChange={setDraftFrom} onToChange={setDraftTo}/><button className="report-print-button" disabled={!result||busy||printingReport} onClick={()=>setReportOutputOpen(true)}><Printer/>  {tr("طباعة")}</button></FramedSection>{reportError&&<div className="error">{reportError}</div>}{busy&&<div className="report-loading">{tr("جاري إعداد التقرير…")}</div>}{costWarning(result)}{result?<div className="overview-grid"><FramedSection title={tr("الحسابات")} className="overview-accounts"><OverviewAccounts rows={result.parties} openSource={openSource} canOpenEmployees={canUseCapability(data.principal,"employees.view")}/></FramedSection><FramedSection title={tr("الفواتير")} className="overview-invoices"><div className="erp-table-wrap"><table className="erp-table overview-invoice-table"><thead><tr><th>{tr("رقم")}</th><th>{tr("نوع الفاتورة")}</th><th>{tr("التاريخ")}</th><th>{tr("قيمة الفاتورة")}</th><th>{tr("التكلفة")}</th><th>{tr("الربح")}</th></tr></thead><tbody>{groups.map(group=><Fragment key={group.kind}><tr className="invoice-group-row"><th colSpan={6}>{group.label}</th></tr>{group.rows.map((d,i)=><tr key={d.id} onClick={()=>openDoc(d.documentId)}><td>{number(i+1)}</td><td>{tr(d.type)}</td><td>{formatInvoiceReportDay(d)}</td><td className="num-cell"><MoneyValue value={reportNumber(d.invoiceValue)}/></td><td className="num-cell">{reportCostUnknown("cost",d)?<span className="report-cost-unknown">{tr("ac.unknown")}</span>:<MoneyValue value={reportNumber(d.cost)}/>}</td><td className={`num-cell ${d.profit===null?"":d.profit>0?"positive":d.profit<0?"negative":""}`}>{reportCostUnknown("profit",d)?<span className="report-cost-unknown">{tr("ac.unknown")}</span>:d.profit===null?"—":<MoneyValue value={reportNumber(d.profit)} tone={d.profit>0?"positive":d.profit<0?"negative":"neutral"}/>}</td></tr>)}</Fragment>)}</tbody></table></div></FramedSection><div className="report-summary-area overview-summary-area"><div className="overview-summary-groups"><section className="overview-summary-group overview-current-status" aria-label={tr("الوضع الحالي")}><h3>{tr("الوضع الحالي")}</h3><div className="report-kpis"><button type="button" className="report-kpi summary-drilldown-button" onClick={()=>openOverviewSummary("currentAccountsBalance")}><small>{tr("إجمالي الأرصدة الحالية")}</small><span className="report-kpi-value"><b className={`summary-${reportNumber(result.summary.currentAccountsBalance)>0?"positive":reportNumber(result.summary.currentAccountsBalance)<0?"negative":"neutral"}`}><MoneyValue value={reportNumber(result.summary.currentAccountsBalance)} tone={reportNumber(result.summary.currentAccountsBalance)>0?"positive":reportNumber(result.summary.currentAccountsBalance)<0?"negative":"neutral"} className="financial-amount-summary"/></b></span></button><button type="button" className="report-kpi summary-drilldown-button" onClick={()=>openOverviewSummary("currentInventoryValue")}><small>{tr("إجمالي قيمة المخزون")}</small><span className="report-kpi-value"><b className="summary-neutral"><MoneyValue value={reportNumber(result.summary.currentInventoryValue)} tone="neutral" className="financial-amount-summary"/></b></span></button><button type="button" className="report-kpi summary-drilldown-button" onClick={()=>openOverviewSummary("currentReceivable")}><small>{tr("إجمالي المستحق لنا")}</small><span className="report-kpi-value"><b className="summary-positive"><MoneyValue value={reportNumber(result.summary.currentReceivable)} tone="positive" className="financial-amount-summary"/></b></span></button><button type="button" className="report-kpi summary-drilldown-button" onClick={()=>openOverviewSummary("currentPayable")}><small>{tr("إجمالي المستحق علينا")}</small><span className="report-kpi-value"><b className="summary-negative"><MoneyValue value={reportNumber(result.summary.currentPayable)} tone="negative" className="financial-amount-summary"/></b></span></button></div></section><section className="overview-summary-group overview-period-performance" aria-label={tr("أداء الفترة")}><h3>{tr("أداء الفترة")}</h3><div className="report-kpis"><button type="button" className="report-kpi summary-drilldown-button" onClick={()=>openOverviewSummary("sales")}><small>{tr("صافي المبيعات")}</small><span className="report-kpi-value"><b className="summary-positive"><MoneyValue value={reportNumber(result.summary.sales)} tone="positive" className="financial-amount-summary"/></b></span></button><button type="button" className="report-kpi summary-drilldown-button" onClick={()=>openOverviewSummary("purchases")}><small>{tr("إجمالي المشتريات")}</small><span className="report-kpi-value"><b className="summary-neutral"><MoneyValue value={reportNumber(result.summary.purchases)} tone="neutral" className="financial-amount-summary"/></b></span></button><button type="button" className="report-kpi summary-drilldown-button" onClick={()=>openOverviewSummary("expenses")}><small>{tr("إجمالي المصاريف")}</small><span className="report-kpi-value"><b className="summary-negative"><MoneyValue value={reportNumber(result.summary.expenses)} tone="negative" className="financial-amount-summary"/></b></span></button><button type="button" className="report-kpi summary-drilldown-button" onClick={()=>openInventorySummary("inventoryLoss")}><small>{tr("خسائر مخزون التقسيمات")}</small><span className="report-kpi-value"><b className="summary-negative"><MoneyValue value={reportNumber(result.summary.inventoryLoss)} tone="negative" className="financial-amount-summary"/></b></span></button><button type="button" className="report-kpi summary-drilldown-button" onClick={()=>openInventorySummary("inventoryGain")}><small>{tr("زيادة جرد التقسيمات")}</small><span className="report-kpi-value"><b><MoneyValue value={reportNumber(result.summary.inventoryGain)} tone="positive" className="financial-amount-summary"/></b></span></button><button type="button" className="report-kpi summary-drilldown-button" onClick={()=>openOverviewSummary("ownerAvailableProfit")}><small>{tr("الربح المتاح بعد حقوق العمال")}</small><span className="report-kpi-value"><b className={`summary-${reportNumber(result.summary.ownerAvailableProfit)>0?"positive":reportNumber(result.summary.ownerAvailableProfit)<0?"negative":"neutral"}`}>{reportCostUnknown("netOperatingResult",result.summary)?<span className="report-cost-unknown">{tr("ac.unknown")}</span>:<MoneyValue value={reportNumber(result.summary.ownerAvailableProfit)} tone={reportNumber(result.summary.ownerAvailableProfit)>0?"positive":reportNumber(result.summary.ownerAvailableProfit)<0?"negative":"neutral"} className="financial-amount-summary"/>}</b></span></button></div></section></div></div></div>:<div className="overview-empty">{tr("اختر الفترة ثم اضغط عرض")}</div>}</section></>;
  }
  const reportDates = showDates
    ? <CompactDateRange from={draftFrom} to={draftTo} allTime={committedPeriod===null} onApply={()=>void applyDraftPeriod()} onAllTime={()=>void applyAllTime()} onFromChange={setDraftFrom} onToChange={setDraftTo}/>
    : <button className="primary" onClick={applyDraftPeriod}>{tr("عرض")}</button>;
  const reportOutputButton = <button className="report-print-button" disabled={!result||busy||printingReport||salesOutputPending||financialOutputPending} onClick={()=>setReportOutputOpen(true)}><Printer/>  {tr("طباعة")}</button>;
  return <>{financialDetail&&<FinancialOperationDetail detail={financialDetail} close={()=>setFinancialDetail(null)} branding={data.branding}/>}{reportOutputOpen&&<OutputChoiceDialog title={reportTitle} busy={printingReport} close={()=>setReportOutputOpen(false)} onChoose={printReport}/>} {printResult&&createPortal(<div className="report-print-portal" dir={locale==="ar"?"rtl":"ltr"}><div className="print-report-title"><h2>{printTitle}</h2>{type==="financial"&&financialScopeSummary(printedFinancialFilters).map(([label,value])=><span key={label}>{label} · {value}</span>)}{type==="party-ledger"&&ledgerHeading(printResult??result)}{type==="expenses"&&<><span>{tr("نوع الفئة")}: {expenseKindLabel}</span>{expenseCategoryId&&<span>{tr("فئة المصروف")}: {expenseCategoryLabel}</span>}</>}{showDates&&<span>{(type === "party-ledger" ? !printResult.from || !printResult.to : printPeriod===null) ? tr("كل الفترة") : <>{tr("من")} {formatDate(type === "party-ledger" ? printResult.from! : printPeriod?.from??draftFrom)}  {tr("إلى")} {formatDate(type === "party-ledger" ? printResult.to! : printPeriod?.to??draftTo)}</>}</span>}</div><fieldset className="erp-fieldset report-body report-print-body"><legend>{printTitle}</legend><div className="erp-table-wrap"><table className={`erp-table report-table report-table-${type}${printSalesByProduct ? " report-table-sales-products" : ""}`}><colgroup>{type==="sales"&&!printSalesByProduct&&(printedProductFilter?<><col style={{width:"5%"}}/><col style={{width:"17%"}}/><col style={{width:"18%"}}/><col style={{width:"18%"}}/><col style={{width:"10%"}}/><col style={{width:"11%"}}/><col style={{width:"11%"}}/><col style={{width:"10%"}}/></>:<><col style={{width:"5%"}}/><col style={{width:"18%"}}/><col style={{width:"18%"}}/><col style={{width:"20%"}}/><col style={{width:"13%"}}/><col style={{width:"13%"}}/><col style={{width:"13%"}}/></>)}</colgroup><thead><tr>{!printSalesByProduct&&<th className="serial">{tr("رقم")}</th>}{printTable.columns.map(([key,label])=><th key={key} style={type==="financial"&&key==="occurredAt"?{width:"96px"}:undefined}>{label}</th>)}</tr></thead><tbody>{printTable.rows.map((row,i)=><tr key={String(row.id??i)}>{!printSalesByProduct&&<td className="num-cell">{number(i+1)}</td>}{printTable.columns.map(([key,,columnType])=><td key={key} data-column={key} style={type==="financial"&&key==="occurredAt"?{whiteSpace:"nowrap",overflowWrap:"normal"}:undefined} dir={key==="description"?"auto":undefined} title={key==="number"||key==="product"?String(row[key]??""):undefined} className={`${columnType==="number"||columnType==="money"?"num-cell ":""}${key==="occurredAt"?"date-cell":""}`}>{renderReportValue(key, columnType, row)}</td>)}</tr>)}</tbody></table></div></fieldset><div className="report-summary-area">{costWarning(printResult, printSalesByProduct)}{ledgerWarning(printResult)}<div className={printTotalsClass}>{printFooterMetrics.map(metric=><span className="report-kpi" key={metric.key}><small>{metric.label}</small><span className="report-kpi-value"><b className={`summary-${metric.tone}`}>{metric.uncertain?<span className="report-cost-unknown">{tr("ac.unknown")}</span>:metric.format==="percent"||metric.format==="number"||nonMoneySummaryKeys.has(metric.key)?<span className="financial-amount">{metric.format==="percent"?accountingPercent(metric.value):number(metric.value)}</span>:<MoneyValue value={metric.value} tone={metric.tone} className="financial-amount-summary"/>}</b>{metric.note&&<em>{metric.note}</em>}</span></span>)}</div></div></div>,document.body)}{summaryDetail&&<SummaryBreakdownDialog key={summaryDetail.title} detail={summaryDetail} close={()=>setSummaryDetail(null)} openSource={openSource}/>}<section className="reports-workspace" onKeyDown={e=>{if(e.key==="Enter"&&e.target===e.currentTarget)void applyDraftPeriod()}}><FramedSection title={tr("بيانات البحث")} allowOverflow={type==="financial"} className={`report-toolbar no-print${type === "sales" ? " sales-report-toolbar" : type === "party-ledger" ? " party-ledger-toolbar" : type === "financial" ? " financial-report-toolbar" : ""}`}>
    {type === "party-ledger" ? <>
      <div className="party-ledger-toolbar-scope">
        <div className="party-ledger-filter">
          <select className="party-ledger-role-select" aria-label={tr("نوع الحساب")} value={partyTypeFilter} disabled={printingReport}
            onChange={event=>changeLedgerSelection(event.target.value as typeof partyTypeFilter)}>
            {reportAccountRoles.map(role=><option key={role} value={role}>{reportAccountGroupLabel(role)}</option>)}
          </select>
          <SearchableSelect key={partyTypeFilter} value={partyId}
            onChange={id=>changeLedgerSelection(partyTypeFilter,id)} options={partyOptions}
            placeholder={allLedgerParties(partyTypeFilter)} disabled={printingReport} allowEmpty
            searchPlaceholder={partyTypeFilter==="employee"?tr("ابحث عن عامل بالاسم أو الهاتف"):partyTypeFilter==="customer"?tr("ابحث عن عميل بالاسم أو الهاتف"):partyTypeFilter==="trader"?tr("ابحث عن تاجر بالاسم أو الهاتف"):tr("ابحث عن مورد بالاسم أو الهاتف")}/>
        </div>
        <small className="party-ledger-sign" title={ledgerLegend}>{tr("+ لنا، − علينا")}</small>
      </div>
      <div className="party-ledger-toolbar-actions">{reportDates}{reportOutputButton}</div>
    </> : <>
      {reportDates}{productReport&&<div className="report-category-filter"><SearchableSelect value={categoryId} onChange={value=>{setCategoryId(value);if(productId&&!data.products.some(product=>product.id===productId&&(!value||product.categoryId===value)))setProductId("")}} options={categoryOptions} placeholder={tr("الفئات")} searchPlaceholder={tr("ابحث عن فئة")} allowEmpty /></div>}{reportOutputButton}
      {type === "financial" && <button type="button" className="selection-option financial-notes-toggle"
        aria-pressed={financialNotes} disabled={printingReport} onClick={toggleFinancialNotes}>
        {tr("financialNotes.toggle")}
      </button>}
      <div className="report-filters">
  {type === "sales" && <div className="sales-view-toggle" role="group" aria-label={tr("العرض حسب")}>
    <button type="button" className="selection-option" data-sales-view="invoices"
      aria-pressed={salesGroup === "invoice"} disabled={printingReport}
      onClick={() => changeSalesGroup("invoice")}>{tr("حسب الفواتير")}</button>
    <button type="button" className="selection-option" data-sales-view="products"
      aria-pressed={salesGroup === "product"} disabled={printingReport}
      onClick={() => changeSalesGroup("product")}>{tr("حسب المنتجات")}</button>
  </div>}
  {productReport&&<SearchableSelect value={productId} onChange={setProductId} options={productOptions} placeholder={tr("كل المنتجات")} searchPlaceholder={tr("ابحث بالاسم أو الرمز أو الباركود")} allowEmpty/>}
  {type==="financial"&&<FinancialSourceFilter key={financialNotes ? "notes" : "cash"} value={movementSources} onChange={setMovementSources} disabled={financialNotes || printingReport}/>}
  {["sales","purchases","financial","expenses"].includes(type)&&<PaymentAccountSelect accounts={data.paymentAccounts} value={accountId} onChange={setAccountId} disabled={type==="financial"&&(financialNotes||printingReport)} aria-label={tr("وسيلة الدفع")} placeholder={tr(type==="financial"?"financialSources.accountsShort":"كل وسائل الدفع")}/>}
  {type==="expenses"&&<label className="report-expense-category">{tr("فئة المصروف")}<select aria-label={tr("فئة المصروف")} value={expenseCategoryId} onChange={e=>setExpenseCategoryId(e.target.value)}><option value="">{tr("كل فئات المصاريف")}</option><option value="__uncategorized">{tr("بدون فئة")}</option>{(data.expenseCategories??[]).map(c=><option key={c.id} value={c.id}>{c.name}{c.isArchived?` (${tr("مؤرشف")})`:""}</option>)}</select></label>}{type==="expenses"&&<label className="report-expense-kind">{tr("نوع الفئة")}<select aria-label={tr("نوع الفئة")} value={expenseCategoryKindFilter} onChange={e=>setExpenseCategoryKindFilter(e.target.value as ExpenseCategoryKind|"")}><option value="">{tr("كل أنواع الفئات")}</option><option value="recurring">{tr("متكررة")}</option><option value="nonrecurring">{tr("غير متكررة")}</option></select></label>}
  {type==="profit"&&<select value={groupBy} onChange={e=>setGroupBy(e.target.value)}><option value="invoice">{tr("حسب الفاتورة")}</option><option value="product">{tr("حسب المنتج")}</option></select>}
  {type==="stock"&&<select value={movementType} onChange={e=>setMovementType(e.target.value)}><option value="">{tr("كل الحركات")}</option>{Object.entries(movementLabels).filter(([k])=>["sale","purchase","transfer-in","transfer-out","adjustment","opening","opening-correction"].includes(k)).map(([k,v])=><option value={k} key={k}>{tr(v)}</option>)}</select>}
  {type==="financial"&&<select className="financial-direction-select" aria-label={tr("نوع الحركة")} value={direction} disabled={printingReport} onChange={e=>setDirection(e.target.value)}><option value="">{tr("financialSources.allDirectionsShort")}</option><option value="in">{tr("داخل")}</option><option value="out">{tr("خارج")}</option></select>}
  {type==="debts"&&<><select value={debtSide} onChange={e=>setDebtSide(e.target.value)}><option value="">{tr("الجميع")}</option><option value="receivable">{tr("لنا عليه")}</option><option value="payable">{tr("له علينا")}</option><option value="clear">{tr("حساب خالص")}</option></select><input value={search} onChange={e=>setSearch(e.target.value)} placeholder={tr("بحث بالاسم أو الهاتف")}/></>}
  </div></>}</FramedSection><div className="print-report-title"><h2>{reportTitle}</h2>{type==="party-ledger"&&ledgerHeading(printResult??result)}{type==="expenses"&&<><span>{tr("نوع الفئة")}: {expenseKindLabel}</span>{expenseCategoryId&&<span>{tr("فئة المصروف")}: {expenseCategoryLabel}</span>}</>}{showDates&&<span>{committedPeriod===null ? tr("كل الفترة") : <>{tr("من")} {formatDate(committedPeriod?.from??draftFrom)}  {tr("إلى")} {formatDate(committedPeriod?.to??draftTo)}</>}</span>}</div>{reportError&&<div className="error report-error">{reportError}</div>}<FramedSection title={reportTitle} className="report-body">{busy&&<div className="report-loading">{tr("جاري إعداد التقرير…")}</div>}<div className="erp-table-wrap"><table className={`erp-table report-table report-table-${type}${salesByProduct ? " report-table-sales-products" : ""}`}><colgroup>{type==="sales"&&!salesByProduct&&(displayedProductFilter?<><col style={{width:"5%"}}/><col style={{width:"17%"}}/><col style={{width:"18%"}}/><col style={{width:"18%"}}/><col style={{width:"10%"}}/><col style={{width:"11%"}}/><col style={{width:"11%"}}/><col style={{width:"10%"}}/></>:<><col style={{width:"5%"}}/><col style={{width:"18%"}}/><col style={{width:"18%"}}/><col style={{width:"20%"}}/><col style={{width:"13%"}}/><col style={{width:"13%"}}/><col style={{width:"13%"}}/></>)}</colgroup><thead><tr>{!salesByProduct&&<th className="serial">{tr("رقم")}</th>}{columns.map(([key,label])=><th key={key} style={type==="financial"&&key==="occurredAt"?{width:"96px"}:undefined}><button type="button" className="report-sort-header" onClick={()=>toggleReportSort(key)}>{label}{sortState?.key===key&&(sortState.direction==="asc"?" ↑":" ↓")}</button></th>)}</tr></thead><tbody>{sortedRows.map((row,i)=><tr key={String(row.id??i)} onClick={salesByProduct?undefined:()=>openReportRow(row)}>{!salesByProduct&&<td className="num-cell">{number((currentReportPage-1)*(result?.meta.pageSize??reportPageSize)+i+1)}</td>}{columns.map(([key,,columnType])=><td key={key} data-column={key} style={type==="financial"&&key==="occurredAt"?{whiteSpace:"nowrap",overflowWrap:"normal"}:undefined} dir={key==="description"?"auto":undefined} title={key==="number"||key==="product"?String(row[key]??""):undefined} className={`${columnType==="number"||columnType==="money"?"num-cell ":""}${key==="occurredAt"?"date-cell":""}`}>{renderReportValue(key, columnType, row)}</td>)}</tr>)}{(type === "party-ledger" || type === "financial") && result && !sortedRows.length && <tr><td colSpan={columns.length + 1}>{tr("لا توجد حركات")}</td></tr>}</tbody></table></div>{result&&<div className="report-pagination no-print"><button type="button" className="soft" disabled={busy||financialOutputPending||currentReportPage<=1} onClick={()=>goReportPage(currentReportPage-1)}>{tr("السابق")}</button><span>{tr("الصفحة")} {number(currentReportPage)} / {number(totalReportPages)} · {number(result.meta.totalRows)} {tr("سجل")}</span><button type="button" className="soft" disabled={busy||financialOutputPending||currentReportPage>=totalReportPages} onClick={()=>goReportPage(currentReportPage+1)}>{tr("التالي")}</button></div>}</FramedSection>{result&&<div className="report-summary-area">{costWarning(result, salesByProduct)}{ledgerWarning(result)}<div className={reportTotalsClass}>{footerMetrics.map(metric=>{const contents=<><small>{metric.label}</small><span className="report-kpi-value"><b className={`summary-${metric.tone}`}>{metric.uncertain?<span className="report-cost-unknown">{tr("ac.unknown")}</span>:metric.format==="percent"||metric.format==="number"||nonMoneySummaryKeys.has(metric.key)?<span className="financial-amount">{metric.format==="percent"?accountingPercent(metric.value):number(metric.value)}</span>:<MoneyValue value={metric.value} tone={metric.tone} className="financial-amount-summary"/>}</b>{metric.note&&<em>{metric.note}</em>}</span></>;return metric.key==="inventoryLoss"||metric.key==="inventoryGain"?<button type="button" className="report-kpi summary-drilldown-button" key={metric.key} onClick={()=>openInventorySummary(metric.key as "inventoryLoss"|"inventoryGain")}>{contents}</button>:<span className="report-kpi" key={metric.key}>{contents}</span>})}</div></div>}</section></>;
}
type OfficialPresentation={title:string;meta:Array<[string,string]>;columns?:string[];rows?:string[][];totals?:Array<[string,string]>;tone?:"positive"|"negative"|"neutral"};
function documentKindName(record:DocumentRecord, parties?:Party[]){
 const management=managementKind(record);if(management)return tr(managementLabel[management]);
 const party=record.partyId?parties?.find(item=>item.id===record.partyId):undefined;
 return tr(documentKindLabel(record,party?resolvePartyType(party):undefined));
}
function paymentName(record:DocumentRecord,data:BootstrapData){
  if(record.tenders&&record.tenders.length>1)return record.tenders.map(t=>{
    const label=t.method==="note"?tr("ملاحظة / دين"):data.paymentAccounts.find(a=>a.id===t.method||a.code===t.method)?.name??"—";
    return label+" "+money(t.amount);
  }).join(" + ");
  return record.paymentMethod==="note"?tr("ملاحظة / دين"):data.paymentAccounts.find(a=>a.id===record.paymentMethod||a.code===record.paymentMethod)?.name??"—"}
function buildDocumentPresentation(record:DocumentRecord,data:BootstrapData):OfficialPresentation{
 const note=statementNote(record),presentation=buildDocumentBodyPresentation({...record,note},data);
 // Ordinary counts store the user's reason in title rather than note. Opening
 // and perfume management titles are system/source labels, not that field.
 const ordinaryCount=record.kind==="adjustment"&&!isOpeningStockDocument(record)&&!managementKind(record)&&!record.perfumeStockOperationType&&!record.perfumeConversionType&&!record.productArchiveStockClearance;
 return appendDocumentNote(presentation,note?{note}:ordinaryCount?{note:record.title}:record,tr(note?"ملاحظة":ordinaryCount?"البيان":"ملاحظة"),[tr("ملاحظة"),tr("البيان")]);
}
function buildDocumentBodyPresentation(record:DocumentRecord,data:BootstrapData):OfficialPresentation{
 const remaining=Math.max(0,record.dueTotal),reference=displayDocumentNumber(record),payment=paymentName(record,data),family=commercialDocumentFamily(record.kind),saleLike=family==="sale",purchaseLike=family==="purchase",partySnapshot=record.partyName?.trim()||(record.partyId?data.parties.find(p=>p.id===record.partyId)?.name:null),partyName=record.partyId==null&&record.kind==="sale"?tr("بيع مباشر"):record.partyId==null&&record.kind==="decant-sale"?tr("بيع تقسيمات مباشر"):record.partyId==null&&record.kind==="purchase"?tr("شراء مباشر"):record.partyId==null&&record.kind==="decant-purchase"?tr("شراء زجاج مباشر"):partySnapshot||(saleLike?tr("بيع مباشر"):tr("شراء مباشر")),warehouseName=record.warehouseName?.trim()||(record.warehouseId?data.warehouses.find(w=>w.id===record.warehouseId)?.name:null)||"—";
 const workerDates=payrollOperationDates(record);
 const accountingDay=workerDates.businessDate??validInvoiceDay(record.businessDate)??validInvoiceDay(invoiceEffectiveDay(record));
 const alreadyRecorded=workerDates.recordedAt!==undefined?workerDates.recordedAt:record.recordedAt;
 // An explicitly unknown legacy clock stays unknown. For older native
 // documents only, occurredAt was their recording clock; payroll/expense
 // records can instead have a synthetic effective timestamp.
 const recordedAt=alreadyRecorded!==undefined?alreadyRecorded:record.createdAt??(!record.legacyKey&&record.invoiceDateVersion!==1&&!isPayrollDocumentKind(record.kind)&&record.kind!=="expense"?record.occurredAt:null);
 const lastEdit=formatKnownRecordingTime(record.updatedAt);
 const common:Array<[string,string]>=[[tr("المرجع"),reference],
   [tr("invoice.accountingDate"),formatFinancialAccountingDay({occurredAt:record.occurredAt,businessDate:accountingDay})],
   [tr("invoice.actualRecordedAt"),formatKnownRecordingTime(recordedAt)??"—"],
   ...(lastEdit&&(Number(record.revision??0)>0||record.updatedAt!==recordedAt)?[[tr("آخر تعديل"),lastEdit] as [string,string]]:[])];
 if(record.kind==="party-opening")return{title:tr("رصيد بداية الديون"),meta:[...common,[tr("الطرف"),partySnapshot||"—"],[tr("النوع"),tr(record.partyOpeningDirection==="receivable"?"مستحق لنا":"مستحق علينا")],[tr("الحالة"),tr(record.status==="posted"?"معتمد":"ملغى")],...(record.note?[[tr("ملاحظة"),record.note] as [string,string]]:[])],totals:[[tr("المبلغ"),money(record.total)]]};
 if(record.kind==="employee-accrual"||record.kind==="employee-payment"||record.kind==="employee-closure"||record.kind==="employee-opening")return{title:documentKindName(record),meta:[...common,[tr("العمال"),data.employees?.find(e=>e.id===record.employeeId)?.name||record.employeeName||"—"],[tr("الحالة"),tr(record.status==="posted"?"معتمد":"ملغى")],...(record.kind==="employee-opening"?[[tr("workerOpening.direction"),tr(record.employeeOpeningDirection==="payable"?"مستحق للعامل":"مستحق على العامل")]] as [string,string][]:[]),...(record.periodStart?[[tr("الفترة"),formatDate(record.periodStart)+" — "+formatDate(record.periodEnd??record.periodStart)]] as [string,string][]:[]),...(record.paymentMethod?[[tr("وسيلة الدفع"),payment]] as [string,string][]:[]),...(record.note?[[tr("ملاحظة"),record.note]] as [string,string][]:[])],totals:[[tr("المبلغ"),money(record.total)]],tone:record.kind==="employee-closure"||record.kind==="employee-opening"?"neutral":record.kind==="employee-payment"&&record.employeePaymentDirection!=="deposit"?"negative":"positive"};
 if(saleLike||purchaseLike){const invoiceStatus=record.status==="voided"?tr("ملغى"):saleLike?(remaining>0?tr("متبقي / دين"):tr("مدفوعة")):tr("معتمد");return{title:record.kind==="decant-sale"?tr("فاتورة التقسيمات"):record.kind==="decant-purchase"?tr("فاتورة شراء زجاج التقسيمات"):saleLike?tr("فاتورة بيع"):tr("فاتورة شراء"),meta:[...common,[saleLike?tr("العميل"):tr("المورد"),partyName],[saleLike?tr("المخزن"):tr("المخزن المستلم"),warehouseName],[saleLike?tr("طريقة الدفع"):tr("طريقة التسوية"),payment],[tr("الحالة"),invoiceStatus]],columns:[tr("رقم"),tr("المنتج"),tr("الكمية"),purchaseLike?tr("سعر الشراء"):tr("سعر الوحدة"),tr("المجموع")],rows:record.lines.map((l,i)=>[number(i+1),l.description,quantity(l.quantity),money(l.unitPrice),money(l.lineTotal)]),totals:[[tr("الإجمالي"),money(record.total)],...(record.dueTotal>0?[[tr("المدفوع"),money(record.paidTotal)],[tr("المتبقي"),money(remaining)]] as Array<[string,string]>:[])]}};
 if(record.kind==="transfer")return{title:tr("سند تحويل مخزون"),meta:[...common,[tr("من المخزن"),record.warehouseName||"—"],[tr("إلى المخزن"),record.destinationWarehouseName||"—"]],columns:[tr("رقم"),tr("المنتج"),tr("الكمية")],rows:record.lines.map((l,i)=>[number(i+1),l.description,quantity(l.quantity)])};
 const management=managementKind(record);
 if(management){
  const meta:Array<[string,string]>=[...common,[tr("الحالة"),tr(record.replacedByDocumentId?"pm.superseded":record.status==="posted"?"pm.posted":"pm.voided")],[tr("المخزن"),record.warehouseName||"—"],[tr("البيان"),record.title||"—"]];
  const linkedReference=(id:string)=>{const linked=data.documents.find(d=>d.id===id);return linked?displayDocumentNumber(linked):id};
  if(management==="bottle-stock"){
   meta.push([tr("pm.bottleReason"),tr(bottleStockReasonLabels[record.bottleStockReason??"correction"])]);
   if(!record.bottleStockReason||record.bottleStockReason==="correction")meta.push([tr("البيان"),tr("pm.bottleCorrectionHelp")]);
  }
  if(record.note)meta.push([tr("ملاحظة"),record.note]);
  if(record.replacesDocumentId)meta.push([tr("pm.replaces"),linkedReference(record.replacesDocumentId)]);
  if(record.replacedByDocumentId)meta.push([tr("pm.replacedBy"),linkedReference(record.replacedByDocumentId)]);
  if(record.bookValueBefore!=null)meta.push([`${tr("pm.remainingValue")} — ${tr("قبل")}`,money(record.bookValueBefore)]);
  if(record.bookValueAfter!=null)meta.push([`${tr("pm.remainingValue")} — ${tr("بعد")}`,money(record.bookValueAfter)]);
  if(management==="bottle"){
   meta.push([tr("pm.bottleDefinition"),String(record.managementInput?.name??record.title??"")],[tr("الحجم (ml)"),String(record.managementInput?.sizeMl??"—")],[tr("التكلفة المرجعية"),money(Number(record.managementInput?.cost??0))]);
   return{title:tr(managementLabel[management]),meta};
  }
  return{title:tr(managementLabel[management]),meta,columns:[tr("رقم"),tr("المنتج"),tr("التغيير"),tr("التكلفة")],rows:record.lines.map((l,i)=>[number(i+1),l.description,quantity(l.quantity),money(l.unitPrice)]),...((record.inventoryLoss||record.inventoryGain)?{totals:[[tr("خسائر مخزون التقسيمات"),money(record.inventoryLoss??0)],[tr("زيادة جرد التقسيمات"),money(record.inventoryGain??0)]] as [string,string][]}:{})};
 }
 if(record.kind==="adjustment"){if(isOpeningStockDocument(record)){const correction=isOpeningStockCorrectionDocument(record),before=optionalFiniteNumber(record.openingStockBefore),after=optionalFiniteNumber(record.openingStockAfter),costBefore=optionalFiniteNumber(record.openingCostBefore),costAfter=optionalFiniteNumber(record.openingCostAfter)??optionalFiniteNumber(record.lines[0]?.unitPrice),meta:Array<[string,string]>=[...common,[tr("المخزن"),record.warehouseName||"—"]];if(record.destinationWarehouseName&&record.destinationWarehouseName!==record.warehouseName)meta.push([tr("إلى المخزن"),record.destinationWarehouseName]);if(before!==null)meta.push([tr("قبل"),number(before)]);if(after!==null)meta.push([tr("بعد"),number(after)]);if(costBefore!==null)meta.push([`${tr("opening.cost")} — ${tr("قبل")}`,money(costBefore)]);if(costAfter!==null)meta.push([`${tr("opening.cost")} — ${tr("بعد")}`,money(costAfter)]);return{title:correction?tr("تصحيح رصيد البداية"):tr("رصيد بداية"),meta,columns:[tr("رقم"),tr("المنتج"),tr("التغيير"),tr("opening.cost")],rows:record.lines.map((l,i)=>[number(i+1),l.description,quantity(l.quantity),money(l.unitPrice)])}}return{title:tr("سند تصحيح مخزون"),meta:[...common,[tr("المخزن"),record.warehouseName||"—"]],columns:[tr("رقم"),tr("المنتج"),tr("الكمية")],rows:record.lines.map((l,i)=>[number(i+1),l.description,quantity(l.quantity)])};}
 if(record.kind==="account-adjustment"){const source=data.financialMovements.find(movement=>movement.documentId===record.id),kind=source?financialMovementKind(source.type):null,direction=record.accountAdjustmentDirection??(kind==="manual-withdrawal"?"withdrawal":kind==="manual-deposit"?"deposit":null),withdrawal=direction==="withdrawal",label=direction?tr(withdrawal?"سحب":"إيداع"):tr("عملية سحب أو إيداع");return{title:direction?tr(withdrawal?"سند صرف":"سند قبض"):label,meta:[...common,[tr("الحساب"),payment],[tr("النوع"),label],[tr("الحالة"),tr(record.status==="posted"?"معتمد":"ملغى")],[tr("البيان"),movementStatement(record,label)]],totals:[[tr("المبلغ"),money(record.total)]],tone:direction?withdrawal?"negative":"positive":"neutral"}}
 if(record.kind==="account-transfer")return{title:tr("سند تحويل بين الحسابات"),meta:[...common,[tr("من الحساب"),paymentName({...record,paymentMethod:record.fromAccountId??null},data)],[tr("إلى الحساب"),paymentName({...record,paymentMethod:record.toAccountId??null},data)],[tr("البيان"),movementStatement(record,tr("سند تحويل بين الحسابات"))]],totals:[[tr("المبلغ"),money(record.total)]]};
 if(record.kind==="payment"){const receive=record.partyCashDirection?record.partyCashDirection==="receive":!/دفع|صرف/.test(record.title??""),statement=movementStatement(record,record.partyCashDirection?(receive?tr("استلام من الطرف"):tr("دفع للطرف")):(record.title||"—"));return{title:receive?tr("سند قبض"):tr("سند صرف"),meta:[...common,[receive?tr("استلام من"):tr("دفع إلى"),record.partyName||"—"],[tr("الحساب"),payment],[tr("البيان"),statement]],totals:[[tr("المبلغ"),money(record.cashAmount??record.paidTotal??record.total)]],tone:receive?"positive":"negative"}}
 if(record.kind==="expense"&&record.ownerId)return{title:tr("owners.drawVoucher"),meta:[...common,[tr("owners.name"),record.ownerName||"—"],[tr("وسيلة الدفع"),payment],[tr("الحالة"),tr(record.status==="posted"?"معتمد":"ملغى")]],totals:[[tr("المبلغ"),money(record.total)]],tone:"negative"};
 if(record.kind==="expense")return{title:tr("سند مصروف"),meta:[...common,[tr("عنوان المصروف"),record.title||tr("مصروف")],[tr("فئة المصروف"),record.expenseCategoryName||tr("بدون فئة")],[tr("وسيلة الدفع"),payment]],totals:[[tr("المبلغ"),money(record.total)]],tone:"negative"};
 return{title:record.kind==="offset"?tr("سند مقاصة"):record.kind==="settlement"?tr("تسوية حساب"):tr(kindLabels[record.kind]),meta:[...common,[tr("الطرف"),record.partyName||"—"],[tr("البيان"),movementStatement(record,record.title||"—")]],totals:record.total?[[tr("المبلغ"),money(record.total)]]:undefined};
}
function OfficialRecordSheet({presentation,branding}:{presentation:OfficialPresentation;branding:InvoiceBrandingSettings}){const {t}=useI18n(),style={fontFamily:invoiceFontFamilies[branding.nameFont],fontSize:`${branding.nameFontSize}pt`,fontWeight:branding.nameFontWeight} as CSSProperties,businessLine=branding.storeAddress.trim(),registrationLine=[branding.registrationNumber&&`${t("رقم السجل التجاري")}: ${branding.registrationNumber}`,branding.taxNumber&&`${t("الرقم الضريبي")}: ${branding.taxNumber}`].filter(Boolean).join(" · ");return <article className="official-record-sheet"><header className="official-record-header"><div className="official-record-brand">{branding.storeLogoDataUrl&&<img className="official-record-logo" src={branding.storeLogoDataUrl} alt=""/>}<div className="official-record-brand-copy"><div className="official-record-name-line"><strong style={style}>{branding.storeName}</strong>{branding.storePhone&&<span className="official-brand-phone" dir="ltr">{branding.storePhone}</span>}</div>{businessLine&&<span className="official-business-meta">{businessLine}</span>}</div></div>{registrationLine&&<span className="official-business-meta">{registrationLine}</span>}<h1>{presentation.title}</h1><span>{presentation.meta.slice(0,2).map(([label,value])=>label===tr("invoice.accountingDate")?label+": "+value:value).join(" · ")}</span></header><div className="official-record-meta">{presentation.meta.slice(2).map(([label,value])=><span key={label} className={label===tr("ملاحظة")||label===tr("البيان")?"official-record-meta-note":undefined}><small>{label}</small><b>{value}</b></span>)}</div>{presentation.columns&&<div className="official-record-table-wrap"><table className="official-record-table"><thead><tr>{presentation.columns.map(c=><th key={c}>{c}</th>)}</tr></thead><tbody>{presentation.rows?.map((row,i)=><tr key={i}>{row.map((v,j)=><td key={j} data-label={presentation.columns?.[j]??""} title={presentation.columns?.[j]===tr("المنتج")&&typeof v==="string"?v:undefined}>{v}</td>)}</tr>)}</tbody></table></div>}{presentation.totals&&<div className={`official-record-totals ${presentation.tone??"neutral"}`}>{presentation.totals.map(([label,value])=><span key={label}><small>{label}</small><strong>{value}</strong></span>)}</div>}<footer>{branding.footerNote&&<span>{branding.footerNote}</span>}<small>{t("تم إنشاء هذا المستند بواسطة")} {APP_NAME}</small></footer></article>}
function PrintableDocument({document:record,data}:{document:DocumentRecord;data:BootstrapData}){return createPortal(<div className="document-print-portal"><OfficialRecordSheet presentation={buildDocumentPresentation(record,data)} branding={data.branding}/></div>,window.document.body)}
function DocumentDetail({document,data,close,onEdit,onVoid,onSource,openLinked}:{document:DocumentRecord;data:BootstrapData;close:()=>void;onEdit?: () => void;onVoid?: () => void;onSource?: () => void;openLinked?: (id:string) => void}){
 const {locale}=useI18n(),sourceUnavailable=document.ownerId&&!canUseCapability(data.principal,"owners.view")?tr("owners.readOnlySource"):document.employeeId&&!data.employees?.some(employee=>employee.id===document.employeeId)?tr("حساب العامل محذوف — السجل محفوظ للقراءة فقط"):document.status==="voided"?tr("المستند ملغى — المصدر غير متاح"):document.legacyKey?tr("سجل تاريخي — المصدر غير متاح"):"",[outputOpen,setOutputOpen]=useState(false),[outputBusy,setOutputBusy]=useState(false),presentation=buildDocumentPresentation(document,data);
 const runOutput=async(choice:OutputChoice)=>{if(outputBusy)return;setOutputOpen(false);setOutputBusy(true);try{const base=exportFileBase(`${presentation.title}-${displayDocumentNumber(document)}`);if(choice==="printer")await printPreparedDocument(await loadPrintSettings(),false);else if(choice==="pdf"){const saved=await savePreparedDocumentPdf(await loadPrintSettings(),base);if(!saved.ok&&!saved.canceled)throw new Error(saved.error||"pdf-export-failed")}else{const saved=await saveExcelFile(base,createXlsx(presentationExcelSheets(presentation,data.branding)));if(!saved.ok&&!saved.canceled)throw new Error(saved.error||"xlsx-export-failed")}}catch{showTransientNotice(locale==="ar"?"تعذر تجهيز الإخراج.":"Échec de la préparation de l’export.")}finally{setOutputBusy(false)}};
 function download(){const p=presentation,content=[`${p.title} ${displayDocumentNumber(document)}`,...p.meta.map(x=>`${x[0]}: ${x[1]}`),...(p.rows??[]).map(x=>x.join(" | ")),...(p.totals??[]).map(x=>`${x[0]}: ${x[1]}`)].join("\n"),a=window.document.createElement("a");a.href=URL.createObjectURL(new Blob([content],{type:"text/plain;charset=utf-8"}));a.download=`${displayDocumentNumber(document)}.txt`;a.click();URL.revokeObjectURL(a.href)}
 return <section className="official-document-layout">{outputOpen&&<OutputChoiceDialog title={presentation.title} busy={outputBusy} close={()=>setOutputOpen(false)} onChoose={runOutput}/>}<div className="official-document-toolbar"><button className="back" onClick={close}>{tr("← العودة")}</button>{onEdit && (<button className="primary" onClick={onEdit}><PencilLine />  {tr("تعديل الفاتورة")}</button>)}{onVoid&&<button type="button" className="danger" onClick={onVoid}>{tr("legacyParty.deleteOldTransaction")}</button>}{onSource&&!onEdit&&(sourceUnavailable?<button type="button" className="soft" disabled title={sourceUnavailable}>{sourceUnavailable}</button>:<button className="primary" onClick={onSource}>{tr("الانتقال إلى المصدر")}</button>)}<button className="soft" disabled={outputBusy} onClick={()=>setOutputOpen(true)}><Printer/>  {tr("طباعة")}</button><button className="soft" onClick={download}>{tr("تنزيل")}</button></div><div className="official-document-scroll"><OfficialRecordSheet presentation={presentation} branding={data.branding}/><Linked document={document} data={data} openDoc={openLinked}/></div><PrintableDocument document={document} data={data}/></section>
}
function Linked({
  document,
  data,
  openDoc,
}: {
  document: DocumentRecord;
  data: BootstrapData;
  openDoc?:(id:string)=>void;
}) {
  const linked = data.documents.filter(
    (d) =>
      d.parentDocumentId === document.id || d.id === document.parentDocumentId || d.id === document.replacesDocumentId || d.id === document.replacedByDocumentId || d.replacesDocumentId === document.id || d.replacedByDocumentId === document.id,
  );
  return linked.length ? (<div className="panel"><Heading title={tr("المعاملات المرتبطة")} /><div className="erp-table-wrap"><table className="erp-table"><colgroup><col style={{width:"34%"}}/><col style={{width:"36%"}}/><col style={{width:"30%"}}/></colgroup><thead><tr><th>{tr("المعاملة")}</th><th>{tr("المستند")}</th><th>{tr("المبلغ")}</th></tr></thead><tbody>{linked.map(d => <tr key={d.id} onClick={()=>openDoc?.(d.id)}><td>{documentKindName(d,data.parties)}</td><td dir="ltr">{displayDocumentNumber(d)}</td><td className="num-cell"><MoneyValue value={d.total}/></td></tr>)}</tbody></table></div></div>) : null;
}

function InvoiceQuickBrowser({ title, docs, openDoc }: { title: string; docs: DocumentRecord[]; openDoc: (id: string) => void }) {
  const today = useCurrentShopDay();
  const [period, setPeriod] = useState<{from:string;to:string}|null>(null), [allTime, setAllTime] = useState(false), [page, setPage] = useState(1);
  const {from,to} = period ?? {from:today,to:today};
  const setFrom = (value:string) => setPeriod({from:value,to});
  const setTo = (value:string) => setPeriod({from,to:value});
  const visible = useMemo(() => filterDocumentsByDate(docs, from, to, allTime), [docs, from, to, allTime]);
  const statusCustomer = (document: DocumentRecord) => { const credit = document.paymentMethod === "note" || document.dueTotal > 0 || document.paidTotal < document.total; const customer = invoicePartyName(document) || tr("بيع مباشر"); if(credit)return customer+" · "+(document.dueTotal<document.total?money(document.dueTotal)+" ":"")+tr("ملاحظة / دين"); if (document.status === "posted" || document.paidTotal >= document.total) return `${customer} · ${tr("مدفوعة")}`; return `${customer} · ${tr("معتمد")}`; };
  const columns=useMemo(()=>[{key:"number",type:"number" as const,get:(d:DocumentRecord)=>displayDocumentNumber(d)},{key:"party",type:"text" as const,get:(d:DocumentRecord)=>statusCustomer(d)},{key:"total",type:"money" as const,get:(d:DocumentRecord)=>d.total}],[]),{sort,sortedRows,toggle}=useSortableRows(visible,columns);
  const pageSize=100,totalPages=Math.max(1,Math.ceil(sortedRows.length/pageSize)),currentPage=Math.min(page,totalPages);
  const pageRows=useMemo(()=>sortedRows.slice((currentPage-1)*pageSize,currentPage*pageSize),[sortedRows,currentPage]);
  const listRef=useRef<HTMLDivElement>(null);
  useEffect(()=>{if(listRef.current)listRef.current.scrollTop=0},[currentPage,from,to,allTime,sort]);
  const toggleHistorySort=(key:string)=>{setPage(1);toggle(key)};
  return <FramedSection title={title} className="quick-invoices">
    <div className="quick-invoice-head"><CompactDateRange from={from} to={to} allTime={allTime} onAllTime={() => { setAllTime(true); setPage(1); }} onFromChange={value => { setFrom(value); setAllTime(false); setPage(1); }} onToChange={value => { setTo(value); setAllTime(false); setPage(1); }} /></div>
    <div ref={listRef} className="erp-table-wrap quick-invoice-list"><table className="erp-table"><colgroup><col style={{width:"30%"}}/><col style={{width:"44%"}}/><col style={{width:"26%"}}/></colgroup><thead><tr><SortableTableHeader column="number" label={tr("رقم الفاتورة")} sort={sort} toggle={toggleHistorySort}/><SortableTableHeader column="party" label={tr("الحالة / العميل")} sort={sort} toggle={toggleHistorySort}/><SortableTableHeader column="total" label={tr("المبلغ")} sort={sort} toggle={toggleHistorySort}/></tr></thead><tbody>{pageRows.map(document => <tr key={document.id} onClick={() => openDoc(document.id)}><td dir="ltr">{displayDocumentNumber(document)}</td><td>{statusCustomer(document)}</td><td className="num-cell"><MoneyValue value={document.total}/></td></tr>)}{!sortedRows.length && <tr><td colSpan={3}>{tr("لا توجد فواتير في هذه الفترة")}</td></tr>}</tbody></table></div>
    {totalPages>1&&<div className="report-pagination no-print" aria-label={title}><button type="button" className="soft" disabled={currentPage<=1} onClick={()=>setPage(Math.max(1,currentPage-1))}>{tr("السابق")}</button><span>{tr("الصفحة")} {number(currentPage)} / {number(totalPages)} · {number(sortedRows.length)} {tr("سجل")}</span><button type="button" className="soft" disabled={currentPage>=totalPages} onClick={()=>setPage(Math.min(totalPages,currentPage+1))}>{tr("التالي")}</button></div>}
  </FramedSection>;
}

function LifecycleActions({onEdit,onVoid}:{onEdit?:()=>void;onVoid?:()=>void}) {
  if(!onEdit&&!onVoid)return null;
  return <div className="party-row-actions lifecycle-row-actions">{onEdit&&<button type="button" className="soft" onClick={event=>{event.stopPropagation();onEdit()}}><PencilLine/>{tr("تعديل")}</button>}{onVoid&&<button type="button" className="danger compact-delete" onClick={event=>{event.stopPropagation();onVoid()}}>{tr("حذف")}</button>}</div>;
}
function Recent({
  title,
  docs,
  openDoc,
  parties,
  dateFilter = false,
  bare = false,
  privateAmounts = false,
  actions,
}: {
  title: string;
  docs: DocumentRecord[];
  openDoc: (id: string) => void;
  parties?: Party[];
  dateFilter?: boolean;
  bare?: boolean;
  privateAmounts?: boolean;
  actions?: (document: DocumentRecord) => ReactNode;
}) {
  const {locale}=useI18n();
  const today = useCurrentShopDay();
  const [from, setFrom, to, setTo] = useShopRange(dateFilter ? today : "");
  const visibleDocs = dateFilter
    ? docs.filter(document => {
        const occurredOn = invoiceHistoryDisplayDay(document);
        if (!from && !to) return occurredOn === today;
        return (!from || occurredOn >= from) && (!to || occurredOn <= to);
      })
    : docs;
  const statusLabel=(document:DocumentRecord)=>document.status==="voided"?tr("ملغى"):document.dueTotal>0&&document.paidTotal<document.dueTotal?tr("مستحق"):tr("معتمد");
  const columns=useMemo(()=>[{key:"date",type:"date" as const,get:invoiceDateSortValue},{key:"number",type:"number" as const,get:(d:DocumentRecord)=>displayDocumentNumber(d)},{key:"kind",type:"text" as const,get:(d:DocumentRecord)=>documentKindName(d,parties)},{key:"party",type:"text" as const,get:(d:DocumentRecord)=>invoicePartyName(d)??d.title},{key:"status",type:"text" as const,get:(d:DocumentRecord)=>statusLabel(d)},{key:"total",type:"money" as const,get:(d:DocumentRecord)=>d.total}],[parties,locale]),{sort,sortedRows,toggle}=useSortableRows(visibleDocs,columns);
  const hasActions=Boolean(actions);
  const table = <>{dateFilter && <div className="filters recent-date-filters"><label>{tr("من تاريخ")}<input type="date" value={from} onChange={event => setFrom(event.target.value)} /></label><label>{tr("إلى تاريخ")}<input type="date" value={to} onChange={event => setTo(event.target.value)} /></label></div>}<div className="erp-table-wrap"><table className="erp-table">{hasActions?<colgroup><col style={{width:"5%"}}/><col style={{width:"14%"}}/><col style={{width:"15%"}}/><col style={{width:"12%"}}/><col style={{width:"17%"}}/><col style={{width:"10%"}}/><col style={{width:"12%"}}/><col style={{width:"15%"}}/></colgroup>:<colgroup><col style={{width:"6%"}}/><col style={{width:"17%"}}/><col style={{width:"18%"}}/><col style={{width:"15%"}}/><col style={{width:"20%"}}/><col style={{width:"12%"}}/><col style={{width:"12%"}}/></colgroup>}<thead><tr><th>{tr("رقم")}</th><SortableTableHeader column="date" label={tr("التاريخ")} sort={sort} toggle={toggle}/><SortableTableHeader column="number" label={tr("المستند")} sort={sort} toggle={toggle}/><SortableTableHeader column="kind" label={tr("النوع")} sort={sort} toggle={toggle}/><SortableTableHeader column="party" label={tr("الطرف")} sort={sort} toggle={toggle}/><SortableTableHeader column="status" label={tr("الحالة")} sort={sort} toggle={toggle}/><SortableTableHeader column="total" label={tr("المبلغ")} sort={sort} toggle={toggle}/>{hasActions&&<th>{tr("إجراءات")}</th>}</tr></thead><tbody>{sortedRows.map((d,index) => <tr key={d.id} onClick={() => openDoc(d.id)}><td className="num-cell">{number(index+1)}</td><td>{formatInvoiceDateTime(d)}</td><td dir="ltr">{displayDocumentNumber(d)}</td><td>{documentKindName(d,parties)}</td><td className="name-cell">{invoicePartyName(d) ?? d.title ?? "—"}{(d.kind==="payment"||d.kind==="party-opening")&&statementNote(d)&&<small className="record-movement-note" dir="auto" title={statementNote(d)}>{tr("ملاحظة")}: {statementNote(d)}</small>}</td><td>{statusLabel(d)}</td><td className="num-cell">{privateAmounts?<MoneyValue value={d.total}/>:money(d.total)}</td>{hasActions&&<td className="action-cell">{actions?.(d)??"—"}</td>}</tr>)}{!sortedRows.length && <tr><td colSpan={hasActions?8:7}>{tr("لا توجد فواتير ضمن الفترة المحددة")}</td></tr>}</tbody></table></div></>;
  return bare ? table : <FramedSection title={title} className="records recent-table">{table}</FramedSection>;
}

function Heading({ title }: { title: string }) {
  return (
    <div className="heading">
      <h2>{title}</h2>
    </div>
  );
}
function Empty({ text }: { text: string }) {
  return <div className="empty">{text}</div>;
}

function InlineCreate({
  label,
  onSave,
}: {
  label: string;
  onSave: (v: string) => Promise<void>;
}) {
  const [v, setV] = useState("");
  return (
    <div className="mini-form">
      <input
        value={v}
        onChange={(e) => setV(e.target.value)}
        placeholder={label}
      />
      <button className="primary" onClick={() => void onSave(v)}>

        {tr("حفظ")}
      </button>
    </div>
  );
}
