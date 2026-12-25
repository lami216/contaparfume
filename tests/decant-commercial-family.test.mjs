import assert from "node:assert/strict";
import test from "node:test";
import { readFile } from "node:fs/promises";

const source = async path => readFile(new URL("../" + path, import.meta.url), "utf8");

test("decant documents keep specialized kinds but have normal commercial families", async () => {
  const domain = await source("app/domain.ts");
  assert.match(domain, /commercialDocumentFamily/);
  assert.match(domain, /kind === "sale" \|\| kind === "decant-sale"/);
  assert.match(domain, /kind === "purchase" \|\| kind === "decant-purchase"/);
});

test("overview groups decant invoices with normal sales and purchases", async () => {
  const app = await source("app/conta-app.tsx");
  assert.match(app, /invoiceFamilies/);
  assert.match(app, /label: tr\("فواتير البيع"\).*commercialDocumentFamily/s);
  assert.match(app, /label: tr\("فواتير الشراء"\).*commercialDocumentFamily/s);
  assert.doesNotMatch(app, /\["sale","decant-sale","purchase","decant-purchase","expense"\]/);
});

test("decant invoices reuse standard transaction workspace without entering POS history", async () => {
  const [app, invoices] = await Promise.all([
    source("app/conta-app.tsx"),
    source("app/perfume-invoices.tsx"),
  ]);
  assert.match(invoices, /transaction-workspace pos-workspace decant-sale-workspace/);
  assert.match(invoices, /transaction-workspace purchase-workspace decant-purchase-workspace/);
  assert.match(invoices, /workspace-discovery/);
  assert.match(invoices, /workspace-invoice/);
  assert.match(invoices, /workspace-checkout/);
  assert.match(invoices, /document\.kind === "decant-sale"/);
  assert.match(invoices, /document\.kind === "decant-purchase"/);
  for (const [name, kind] of [["Pos", "sale"], ["Purchases", "purchase"]]) {
    const start = app.indexOf(`function ${name}(`), end = app.indexOf("\nfunction ", start + 1);
    assert.ok(start >= 0);
    const editor = app.slice(start, end < 0 ? undefined : end);
    const history = editor.match(/const historyDocuments\s*=\s*useMemo\([\s\S]+?\[data\.documents\]\)/)?.[0];
    assert.ok(history, `${name} must retain a history scoped to the current documents`);
    assert.match(history, new RegExp(`\\.kind\\s*===\\s*"${kind}"`));
    assert.match(history, /\.status\s*===\s*"posted"/);
    assert.doesNotMatch(history, /decant-sale|decant-purchase|commercialDocumentFamily/);
    assert.match(editor, /docs=\{historyDocuments\}/);
  }
});

test("decant invoices follow the same all-paid-or-note settlement rule", async () => {
  const commands = await source("app/perfume-invoice-commands.ts");
  const matches = commands.match(/الدفع الجزئي داخل الفاتورة غير مدعوم/g) ?? [];
  assert.equal(matches.length, 2);
  assert.match(commands, /paymentMethod === "note" \? doc\.total : 0/);
  assert.match(commands, /dueTotal \? await applyPartyNetDelta\(db, session, partyId, dueTotal\)/);
  assert.equal((commands.match(/return finishSaleInvoice\(db, session, body, doc, party, partyId, existing\)/g) ?? []).length, 2);
  assert.match(commands, /partyDelta = -dueTotal/);
});


test("new decant invoices use the default sales warehouse and edits preserve the original", async () => {
  const [invoices, commands] = await Promise.all([
    source("app/perfume-invoices.tsx"),
    source("app/perfume-invoice-commands.ts"),
  ]);
  assert.match(invoices, /preferredWarehouse\(data\.warehouses\)/);
  assert.doesNotMatch(invoices, /setWarehouseId/);
  assert.match(invoices, /className="decant-fixed-warehouse"/); // The warehouse is visible but read-only; the command still uses the default.
  assert.doesNotMatch(invoices, /type: "decant-sale\.post",\s*warehouseId/s);
  assert.doesNotMatch(invoices, /type: "decant-purchase\.post",\s*warehouseId/s);
  assert.match(commands, /find\(\{ isArchived: \{ \$ne: true \} \}/);
  assert.match(commands, /choices\.length===1/);
  assert.doesNotMatch(commands, /text\(body\.warehouseId\)/);
  assert.match(commands, /warehouseId: String\(warehouse\._id\)/);
  assert.match(commands, /existing\s*\? warehouses\(db\)\.findOne\(\{ _id: String\(existing\.warehouseId\) \}/);
});

test("management separates tasks and keeps forms before their scrollable registers", async () => {
  const [css, ui] = await Promise.all([source("app/perfume-ui-fixes.css"), source("app/perfume-divisions.tsx")]);
  const hub = await source("app/decant-invoices-page.tsx");
  for(const tab of ["convert","stock","bottles"])assert.ok(hub.includes(`id:"${tab}"`));
  assert.match(ui, /className="erp-fieldset popover-host pm-editor"/);
  assert.match(ui, /className="erp-fieldset pm-register"/);
  assert.ok(ui.indexOf('className="erp-fieldset popover-host pm-editor"') < ui.indexOf('className="erp-fieldset pm-register"'));
  assert.match(css, /\.perfume-management-page \.pm-workspace[^}]*grid-template-columns/);
  assert.match(css, /\.perfume-management-page \.pm-table-scroll[^}]*overflow: auto/);
  assert.match(css, /@media \(max-width: 1050px\)[^}]*grid-template-columns: minmax\(0,1fr\)/);
  assert.match(ui, /canManage/);
});


test("special sale and purchase invoices reuse the ordinary quick-browse and new-party controls", async () => {
  const [invoices, hub, app] = await Promise.all([
    source("app/perfume-invoices.tsx"), source("app/decant-invoices-page.tsx"),
    source("app/conta-app.tsx"),
  ]);
  assert.match(invoices, /function InvoicePartyPicker/);
  assert.match(invoices, /function QuickInvoiceParty/);
  assert.match(invoices, /type: "party.create", partyType: kind/);
  assert.match(invoices, /canUseCapability\(data\.principal, "customers.create"\)/);
  assert.match(invoices, /canUseCapability\(data\.principal, "suppliers.create"\)/);
  assert.match(invoices, /onDone=\{id => \{ onChange\(id\); setQuick\(false\); \}\}/);
  assert.match(invoices, /filterDocumentsByDate\(documents\.filter\(document => document\.status === "posted"\)/);
  assert.match(invoices, /SortableTableHeader column="number"/);
  assert.match(invoices, /SortableTableHeader column="party"/);
  assert.match(invoices, /SortableTableHeader column="total"/);
  assert.match(invoices, /displayDocumentNumber\(document\)/);
  // Browsing a posted invoice is deliberately read-only. The edit action
  // still exists, but only for authorized staff and never bubbles to preview.
  assert.match(invoices, /onClick=\{\(\) => openDoc\(document\.id\)\}/);
  assert.match(invoices, /\{canManage && <td[^>]*><button[^>]*aria-label=\{tr\("[^"]+"\)\}[^>]*onClick=\{event=>\{event\.stopPropagation\(\);onEdit\(document\);\}\}/);
  assert.doesNotMatch(invoices, /canManage \? onEdit\(document\) : openDoc\(document\.id\)/);
  assert.match(invoices, /printAfterSave && typeof savedId === "string" && savedId\) requestPrint\(savedId\)/);
  assert.match(hub, /requestPrint=\{requestPrint\}/);
  assert.match(app, /<DecantInvoicesPage[^>]*requestPrint=\{setAutoPrintId\}/);
  assert.match(invoices, /className="compact-date-range"/);
  assert.match(invoices, /combobox-pos-customer/);
  assert.match(invoices, /className="pos-quick-customer-button"/);
});

test("special invoice lifecycle uses atomic in-place amendments, not a new unrelated invoice", async () => {
  const invoices = await source("app/perfume-invoices.tsx");
  assert.match(invoices, /type: editingDocumentId \? "decant-sale.update" : "decant-sale.post"/);
  assert.match(invoices, /type: editingDocumentId \? "decant-purchase.update" : "decant-purchase.post"/);
  assert.equal([...invoices.matchAll(/\.\.\.\(editingDocumentId \? \{ documentId: editingDocumentId, expectedRevision: editorVersion!\.revision \} : \{\}\)/g)].length,2,"both updates retain the original invoice identity and opened revision");
  assert.equal([...invoices.matchAll(/if \(!decantEditorIsCurrent\(editingDocumentId, editorVersion, editingDocument\)\) \{[^}]+return; \}/g)].length,2,"neither editor can turn a missing/stale target into a new invoice");
  assert.match(invoices, /type: "decant-sale.void"/);
  assert.match(invoices, /type: "decant-purchase.void"/);
  assert.doesNotMatch(invoices, /type: "sale.post"/);
  assert.doesNotMatch(invoices, /type: "purchase.post"/);
});


test("regular and specialized invoices keep separate session drafts", async () => {
  const [normal, specialized] = await Promise.all([
    source("app/conta-app.tsx"), source("app/perfume-invoices.tsx"),
  ]);
  assert.match(normal, /useSessionDraft<DraftLine\[\]>\("sale-lines"/);
  assert.match(normal, /useSessionDraft<DraftLine\[\]>\("purchase-lines"/);
  assert.match(specialized, /useDecantSessionDraft<DraftLine\[\]>\("sale-lines", \[\]\)/);
  assert.match(specialized, /useDecantSessionDraft<DraftLine\[\]>\("purchase-lines", \[\]\)/);
  assert.match(specialized, /const storageKey = `conta:decant-\$\{key\}`/);
  assert.match(specialized, /sessionStorage\.getItem\(storageKey\)/);
  assert.match(specialized, /sessionStorage\.setItem\(storageKey, JSON\.stringify\(next\)\)/);
  const draftHook=specialized.slice(specialized.indexOf('function useDecantSessionDraft'),specialized.indexOf('type DecantEditorVersion'));
  assert(draftHook.indexOf('sessionStorage.setItem(storageKey, JSON.stringify(next))')<draftHook.indexOf('setValue(next)'),"draft persistence must finish synchronously before navigation/unmount");
  // A recovered old edit identity must be reopened explicitly before posting:
  // retain the target, but never trust a revision token recovered from storage.
  assert.match(specialized, /useDecantSessionDraft<string \| null>\("sale-editing", null\)/);
  assert.match(specialized, /useDecantSessionDraft<string \| null>\("purchase-editing", null\)/);
  assert.match(specialized, /useDecantSessionDraft<DecantEditorVersion \| null>\("sale-editor-version", null, false\)/);
  assert.match(specialized, /useDecantSessionDraft<DecantEditorVersion \| null>\("purchase-editor-version", null, false\)/);
  assert.match(draftHook,/if \(!restore \|\| typeof window === "undefined"\) return initial;/);
  assert.match(specialized, /sessionStorage\.removeItem\(`conta:decant-\$\{mode\}-\$\{suffix\}`\)/);
  assert.match(specialized, /\["editing", "editor-version", "lines", "party", "parts", "payment", "business-date"\]/);
  assert.match(specialized, /setEditingDocumentId\(null\); setEditorVersion\(null\);[^\n]+clearDecantDraft\("sale"\)/);
  assert.match(specialized, /setEditingDocumentId\(null\); setEditorVersion\(null\);[^\n]+clearDecantDraft\("purchase"\)/);
  assert.doesNotMatch(specialized, /const \[lines, setLines\] = useState<DraftLine\[\]>\(\[\]\)/);
});
