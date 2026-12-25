import assert from "node:assert/strict";
import { localShopDay } from "../lib/invoice-dates.ts";
import { displayDocumentNumber } from "../lib/document-sequences.ts";
import { captureControlLayouts } from "./ui-control-bounds.mjs";
import { formatFinancialAccountingDay } from "../app/invoice-date-display.ts";

/** This uses the actual mounted perfume workspace, actual API, and a synthetic
 * CI database. It must run after the other report/journal assertions. */
export async function runPerfumeEditorGuardScenarios({ cdp, origin, command, database, screenshot }) {
  const evaluate = code => cdp.evaluate(code);
  const until = async (check, label) => {
    const end = Date.now() + 20000;
    while (Date.now() < end) {
      if (await check()) return;
      await new Promise(resolve => setTimeout(resolve, 50));
    }
    throw Error("Timed out waiting for " + label);
  };
  const click = selector => evaluate(`(()=>{const e=document.querySelector(${JSON.stringify(selector)});if(!e||e.disabled)throw Error('Unavailable '+${JSON.stringify(selector)});e.click()})()`);
  const fill = (selector, value) => evaluate(`(()=>{const e=document.querySelector(${JSON.stringify(selector)});if(!e)throw Error('Missing '+${JSON.stringify(selector)});Object.getOwnPropertyDescriptor(e.tagName==='SELECT'?HTMLSelectElement.prototype:HTMLInputElement.prototype,'value').set.call(e,${JSON.stringify(String(value))});e.dispatchEvent(new Event('input',{bubbles:true}));e.dispatchEvent(new Event('change',{bubbles:true}))})()`);
  const getDoc = id => database.collection("documents").findOne({id});
  const getProduct = id => database.collection("products").findOne({id});
  const countCommands = () => evaluate('window.__smokeCommandCount||0');
  const saleWorkspace = ".decant-sale-workspace", purchaseWorkspace = ".decant-purchase-workspace";
  const linePrice = scope => scope+" .invoice-table tbody tr input[type=number]:nth-of-type(1)";
  const price = scope => evaluate(`Array.from(document.querySelectorAll(${JSON.stringify(linePrice(scope))})).at(-1)?.value`);
  const fillPrice = async (scope, value) => evaluate(`(()=>{const e=Array.from(document.querySelectorAll(${JSON.stringify(linePrice(scope))})).at(-1);if(!e)throw Error('Missing invoice price');Object.getOwnPropertyDescriptor(HTMLInputElement.prototype,'value').set.call(e,${JSON.stringify(String(value))});e.dispatchEvent(new Event('input',{bubbles:true}));e.dispatchEvent(new Event('change',{bubbles:true}))})()`);
  const number = scope => evaluate(`document.querySelector(${JSON.stringify(scope+" .invoice-number-status b")})?.textContent`);
  const empty = scope => evaluate(`Boolean(document.querySelector(${JSON.stringify(scope+" .invoice-empty-row")}))`);
  const tab = i => click(`.decant-invoice-mode-tabs [role=tab]:nth-child(${i+1})`);
  const hasDialog = () => evaluate('Boolean(document.querySelector(".app-confirm-dialog"))');
  const confirm = async yes => { await until(hasDialog,"discard confirmation");await click(yes?".app-confirm-actions button.primary":".app-confirm-actions button.soft");await until(async()=>!await hasDialog(),"confirmation closed"); };
  const navigate = async next => {
    await evaluate(`(()=>{window.__perfumeGuardNavigation=null;void window.__smokeSetView(${JSON.stringify(next)}).then(value=>window.__perfumeGuardNavigation=value);return true})()`);
  };
  const navigationDone = value => until(()=>evaluate(`window.__perfumeGuardNavigation===${JSON.stringify(value)}`),"navigation result "+value);
  const editHistory = async (scope, stored) => {
    await click(scope+" .quick-invoice-head button");
    const target=displayDocumentNumber(stored);
    await until(()=>evaluate(`Array.from(document.querySelectorAll(${JSON.stringify(scope+" .quick-invoice-list tbody tr")})).some(row=>row.cells[0]?.textContent?.trim()===${JSON.stringify(target)})`),"history invoice "+target);
    await evaluate(`(()=>{const row=Array.from(document.querySelectorAll(${JSON.stringify(scope+" .quick-invoice-list tbody tr")})).find(r=>r.cells[0]?.textContent?.trim()===${JSON.stringify(target)});const button=row?.querySelector('button[aria-label]');if(!button)throw Error('Missing explicit history Edit');button.click()})()`);
  };
  const assertStored = async (id, original) => assert.deepEqual(await getDoc(id),original,"navigation did not change the posted document");
  const cleaned = mode => evaluate(`(()=>{const prefix=${JSON.stringify("conta:decant-") }+${JSON.stringify(mode)}+'-';const raw=key=>sessionStorage.getItem(prefix+key);const decoded=key=>{try{return JSON.parse(raw(key))}catch{return raw(key)}};return !decoded('editing')&&!decoded('editor-version')&&(!decoded('lines')||decoded('lines').length===0)&&!decoded('party')})()`);

  const warehouse=await database.collection("warehouses").findOne({isSalesDefault:true,isArchived:{$ne:true}}), account=await database.collection("paymentAccounts").findOne({code:"cash",isActive:true});
  assert(warehouse&&account,"CI cashier fixture");const warehouseId=String(warehouse.id??warehouse._id);
  const sourceId=await command({type:"product.create",name:"Franklin Black Ink guard fixture",pieceCost:1000,piecePrice:3000,openingStock:1,openingWarehouseId:warehouseId});
  const bottleId=await command({type:"perfume-bottle.create",name:"Guard test bottle 10ml",sizeMl:10,cost:5});
  const purchaseId=await command({type:"decant-purchase.post",warehouseId,paymentMethod:account.id,lines:[{productId:bottleId,quantity:30,unitPrice:5}]});
  const conversionId=await command({type:"perfume-split.post",sourceProductId:sourceId,warehouseId,volumeMl:100,priceBasisMl:10,salePrice:3000});
  const conversion=await getDoc(conversionId),productId=conversion.decantProductId,lotId=conversion.perfumeLotId;
  const saleLine={productId,bottleProductId:bottleId,quantity:1,fillMl:10,unitPrice:3000};
  const firstId=await command({type:"decant-sale.post",warehouseId,paymentMethod:account.id,lines:[saleLine]});
  const first=await getDoc(firstId),purchase=await getDoc(purchaseId),product=await getProduct(productId);
  const remainderId=await command({type:"perfume-remainder-sale.post",warehouseId,paymentMethod:account.id,productId,lotId,quantityMl:5,totalPrice:500});
  const remainder=await getDoc(remainderId);

  await evaluate('window.__smokeNotesReadMode=false;window.__smokeSetLocale("ar")');
  assert.equal(await evaluate('window.__smokeSetView("perfume")'),true);
  await until(()=>evaluate('Boolean(document.querySelector(".decant-sale-workspace"))'),"perfume sales editor");
  const originalCount=await countCommands();
  // A normal history row is read-only, not an implicit edit request.
  await click(saleWorkspace+" .quick-invoice-head button");
  const firstNumber=displayDocumentNumber(first);
  await until(()=>evaluate(`Array.from(document.querySelectorAll('.decant-sale-workspace .quick-invoice-list tbody tr')).some(row=>row.cells[0]?.textContent?.trim()===${JSON.stringify(firstNumber)})`),"saved Franklin sale");
  await evaluate(`Array.from(document.querySelectorAll('.decant-sale-workspace .quick-invoice-list tbody tr')).find(row=>row.cells[0]?.textContent?.trim()===${JSON.stringify(firstNumber)}).click()`);
  await until(()=>evaluate(`window.__openedPerfumeDocument===${JSON.stringify(firstId)}`),"view-only history selection");
  assert.equal(await empty(saleWorkspace),true,"history view must not load an edit draft");
  // An explicit edit followed by abandoning the page is the reported failure.
  await editHistory(saleWorkspace,first);
  await until(async()=>await number(saleWorkspace)===firstNumber&&await price(saleWorkspace)==="3000","explicit sale edit");
  await fillPrice(saleWorkspace,3333);
  await until(async()=>await price(saleWorkspace)==="3333","dirty edit price");
  await navigate("records");await confirm(false);await navigationDone(false);
  assert.equal(await number(saleWorkspace),firstNumber);assert.equal(await price(saleWorkspace),"3333");
  assert.equal(await countCommands(),originalCount);await assertStored(firstId,first);
  await navigate("records");await confirm(true);await navigationDone(true);
  assert.equal(await cleaned("sale"),true,"confirmed departure clears the stored target, revision and draft");
  assert.equal(await countCommands(),originalCount);await assertStored(firstId,first);
  await navigate("perfume");await navigationDone(true);
  await until(()=>empty(saleWorkspace),"return is an empty new invoice");
  assert.notEqual(await number(saleWorkspace),firstNumber);

  // Also verify switching between sale/purchase tabs, including a new dirty draft.
  await editHistory(saleWorkspace,first);await until(async()=>await number(saleWorkspace)===firstNumber&&await price(saleWorkspace)==="3000","reopen history edit");
  await fillPrice(saleWorkspace,3444);await tab(1);await confirm(false);
  assert.equal(await price(saleWorkspace),"3444");await tab(1);await confirm(true);
  await until(()=>empty(purchaseWorkspace),"purchase tab opens without a retained sales edit");
  assert.equal(await cleaned("sale"),true);
  await editHistory(purchaseWorkspace,purchase);await until(async()=>await number(purchaseWorkspace)===displayDocumentNumber(purchase)&&await price(purchaseWorkspace)==="5","purchase history edit");
  await fillPrice(purchaseWorkspace,6);await tab(0);await confirm(false);assert.equal(await price(purchaseWorkspace),"6");
  await tab(0);await confirm(true);await until(()=>empty(saleWorkspace),"sales tab restored empty");
  assert.equal(await cleaned("purchase"),true);await assertStored(purchaseId,purchase);

  // The remainder editor is separate management state; cancel/accept must work
  // through the same hub, and no unsaved management edit may survive.
  await editHistory(saleWorkspace,remainder);
  await until(()=>evaluate('Boolean(document.querySelector(".pm-remainder-payment"))'),"remainder edit opened from history");
  await evaluate(`(()=>{const e=Array.from(document.querySelectorAll('.pm-editor input[type=number]')).find(e=>e.value==='500');if(!e)throw Error('Missing remainder total');Object.getOwnPropertyDescriptor(HTMLInputElement.prototype,'value').set.call(e,'550');e.dispatchEvent(new Event('input',{bubbles:true}));e.dispatchEvent(new Event('change',{bubbles:true}))})()`);
  await tab(0);await confirm(false);assert.equal(await evaluate('Boolean(document.querySelector(".pm-remainder-payment"))'),true);
  await tab(0);await confirm(true);await until(()=>empty(saleWorkspace),"remainder discarded to new sale");await assertStored(remainderId,remainder);
  assert.equal(await countCommands(),originalCount,"view, edit and discard issued no save/void commands");await assertStored(firstId,first);

  const addProduct = async () => {
    await fill(saleWorkspace+' .decant-invoice-product-search input[data-barcode-scanner-input=true]',product.name);
    await until(()=>evaluate(`Boolean(document.getElementById(${JSON.stringify("decant-product-result-"+productId)}))`),"synthetic Franklin product selected");
    await evaluate(`document.getElementById(${JSON.stringify("decant-product-result-"+productId)}).querySelector('button').click()`);
    await until(async()=>!await empty(saleWorkspace),"new product line");
    await click(saleWorkspace+" .decant-fill-trigger");await until(()=>evaluate('Boolean(document.querySelector(".decant-fill-popover select"))'),"bottle pick");
    await fill(".decant-fill-popover select",bottleId);await click(".decant-fill-popover button");
    await fillPrice(saleWorkspace,3000);
    await fill(saleWorkspace+" .payment-account-select",account.id);
  };
  await addProduct();await tab(1);await confirm(false);assert.equal(await price(saleWorkspace),"3000");
  // Pending save guard: hold the real API command at the CI transport seam.
  // No UI/API invocation is faked and the delayed command is released below.
  const docsBefore=await database.collection("documents").countDocuments({kind:"decant-sale"});
  await until(()=>evaluate('!document.querySelector(".decant-sale-workspace .checkout-footer .primary").disabled'),"new invoice submit enabled");
  await evaluate('window.__smokePauseNextCommand=true');await click(saleWorkspace+" .checkout-footer .primary");
  await until(()=>evaluate('typeof window.__smokeReleaseCommand==="function"'),"real save pending");
  assert.equal(await database.collection("documents").countDocuments({kind:"decant-sale"}),docsBefore);
  await navigate("records");await navigationDone(false);assert.equal(await hasDialog(),false);
  await evaluate('document.querySelectorAll(".decant-invoice-mode-tabs [role=tab]")[1].click()');
  assert.equal(await evaluate('Boolean(document.querySelector(".decant-sale-workspace"))'),true,"pending transaction blocks tab departure");
  assert.equal(await hasDialog(),false);
  await evaluate('window.__smokeReleaseCommand()');
  await until(async()=>await database.collection("documents").countDocuments({kind:"decant-sale"})===docsBefore+1&&await evaluate('!window.__payrollBusy'),"actual new sale record committed");
  const secondId=await evaluate('window.__lastPayrollResult.id'),second=await getDoc(secondId);
  assert.notEqual(secondId,firstId);assert.notEqual(second.number,first.number);assert.notEqual(second.sequence,first.sequence);
  assert.equal(second.lines[0].productId,productId);assert.equal(second.lines[0].bottleProductId,bottleId);assert.equal(second.total,3000);assert.equal(second.revision,0);await assertStored(firstId,first);
  await until(()=>empty(saleWorkspace),"successful new invoice resets editor");

  // A revision received after an editor was opened must never silently
  // authorize replacing a more recent invoice with old on-screen inputs.
  await editHistory(saleWorkspace,first);await until(async()=>await number(saleWorkspace)===firstNumber&&await price(saleWorkspace)==="3000","open first sale to observe stale revision");
  await fillPrice(saleWorkspace,3999);
  await command({type:"decant-sale.update",warehouseId,paymentMethod:account.id,documentId:firstId,expectedRevision:first.revision??0,lines:[{...saleLine,unitPrice:3100}]});
  const newer=await getDoc(firstId);assert.equal(newer.revision,1);assert.equal(newer.total,3100);
  const afterExternal=await countCommands();await evaluate('window.__smokeLastError=null;window.__smokeRefresh()');
  await until(()=>evaluate('Boolean(document.querySelector(".decant-invoice-error"))'),"refreshed invoice revision rejected as stale");
  assert.equal(await price(saleWorkspace),"3999","draft survived background data change");
  const isDisabled=await evaluate('document.querySelector(".decant-sale-workspace .checkout-footer .primary").disabled');
  if(!isDisabled){await click(saleWorkspace+" .checkout-footer .primary");await until(()=>evaluate('!window.__payrollBusy&&(Boolean(document.querySelector(".decant-invoice-error"))||Boolean(window.__smokeLastError))'),"stale save refused");}
  await assertStored(firstId,newer);await assertStored(secondId,second);
  assert((await countCommands())<=afterExternal+1,"stale attempt may be blocked locally or rejected once by the API");
  // Leave the synthetic editor clean for any future scenario.
  await navigate("records");await confirm(true);await navigationDone(true);
  await screenshot("perfume-editor-guard-verified",1280);
  return {first: firstId,second:secondId,remainder:remainderId,checkpoints:["History preview is read-only; explicit Edit is separate","Dirty sales and purchases cancel or discard without DB writes, without retained invoice identity","Remainder edit shares the navigation guard","Pending save prevents navigation","Same-product new sale creates distinct invoice and preserves old sale","Stale revision cannot overwrite a newer posted invoice"]};
}

export async function runInvoiceActivityScenarios({ cdp, origin, command, database, screenshot, perfumeSettlements }) {
  assert.equal(process.env.CI, "true");
  assert.equal(process.env.GITHUB_ACTIONS, "true");
  assert.equal(process.platform, "win32");
  const evaluate = code => cdp.evaluate(code);
  const query = async path => {
    const result = await fetch(origin + path);
    const json = await result.json();
    assert.equal(result.status, 200, JSON.stringify(json));
    return json;
  };
  async function until(check, label) {
    const end = Date.now() + 25000;
    while (Date.now() < end) {
      if (await check()) return;
      await new Promise(resolve => setTimeout(resolve, 50));
    }
    throw Error("Timed out waiting for " + label);
  }
  const printedDay = day => new Intl.DateTimeFormat("ar-MR-u-nu-latn", { day: "numeric", month: "long", year: "numeric", timeZone: "UTC" }).format(new Date(day));
  const click = selector => evaluate(`(()=>{const e=document.querySelector(${JSON.stringify(selector)});if(!e||e.disabled)throw Error('Unavailable '+${JSON.stringify(selector)});e.click()})()`);
  const fill = (selector, value) => evaluate(`(()=>{const e=document.querySelector(${JSON.stringify(selector)});if(!e)throw Error('Missing '+${JSON.stringify(selector)});Object.getOwnPropertyDescriptor(e.tagName==='SELECT'?HTMLSelectElement.prototype:HTMLInputElement.prototype,'value').set.call(e,${JSON.stringify(String(value))});e.dispatchEvent(new Event('input',{bubbles:true}));e.dispatchEvent(new Event('change',{bubbles:true}))})()`);
  async function choose(selector, label) {
    await click(selector);
    await until(() => evaluate(`[...document.querySelectorAll('.combobox-popover [role=option]')].some(e=>e.title===${JSON.stringify(label)})`), label);
    await evaluate(`[...document.querySelectorAll('.combobox-popover [role=option]')].find(e=>e.title===${JSON.stringify(label)}).dispatchEvent(new PointerEvent('pointerdown',{bubbles:true,cancelable:true}))`);
  }

  const { saleId: decantSaleId, settlementId } = perfumeSettlements;
  const decantSale = await database.collection("documents").findOne({ id: decantSaleId });
  const settlement = await database.collection("documents").findOne({ id: settlementId });
  assert.equal(decantSale.kind, "decant-sale");
  assert.equal(decantSale.status, "voided");
  assert.equal(decantSale.invoiceDateVersion, undefined, "The existing decant sale is not assigned an ordinary accounting date");
  assert.equal(settlement.status, "posted");
  assert.equal(settlement.inventoryLoss, 0);
  assert.equal(settlement.voucherPrefix, "AD");
  for (const reference of ["AD" + settlement.voucherSequence, settlement.number]) {
    const parameters = new URLSearchParams({ resource: "documents", scope: "perfume", managementKind: "yield-correction", q: reference });
    const history = await query("/api/history?" + parameters);
    assert(history.rows.some(row => row.id === settlementId), "Decant settlement remains findable with both references");
  }
  for (const action of ["decant-sale.post", "decant-sale.update", "decant-sale.void"]) {
    const journal = await query("/api/activity?action=" + action + "&pageSize=250");
    const operation = journal.rows.find(row => row.entityId === decantSaleId);
    assert(operation, "Actual decant workflow is journaled: " + action);
    assert.equal(operation.documentKind, "decant-sale");
    if (action === "decant-sale.void") {
      const change = operation.changes.find(entry => entry.entityId === decantSaleId);
      assert.equal(change.before.status, "posted");
      assert.equal(change.after.status, "voided");
      assert.equal(change.before.lines[0].costAtSale, change.after.lines[0].costAtSale);
    }
  }
  const data = await query("/api/bootstrap");
  const warehouse = data.warehouses.find(row => !row.isArchived && row.isSalesDefault);
  assert(warehouse);
  const partyName = "تاجر فحص التاريخ المحتسب", productName = "منتج فحص التاريخ المحتسب";
  const partyId = await command({ type: "trader.create", name: partyName, phone: "00007913" });
  const productId = await command({ type: "product.create", name: productName, piecePrice: 25 });
  const dates = { purchase: "2025-10-10", sale: "2025-10-11" }, stored = {};
  const layouts = [];
  await evaluate('window.__smokeNotesReadMode=false;window.__smokeSetLocale("ar")');
  for (const kind of ["purchase", "sale"]) {
    const workspace = kind === "sale" ? ".pos-workspace" : ".purchase-workspace";
    const paymentRow = ".p2-pay";
    await cdp.call("Emulation.setDeviceMetricsOverride", { width: 1280, height: 900, deviceScaleFactor: 1, mobile: false });
    assert.equal(await evaluate(`window.__smokeSetView(${JSON.stringify(kind)})`), true);
    await until(() => evaluate(`Boolean(document.querySelector(${JSON.stringify(workspace)}))`), kind);
    const placement = await evaluate(`(() => {
      const root = document.querySelector(${JSON.stringify(workspace)});
      const toolbar = root.querySelector(".invoice-editor-toolbar");
      const reportDate = root.querySelector(".workspace-checkout .invoice-accounting-date");
      const checkoutRow = root.querySelector(${JSON.stringify(paymentRow)});
      const center = element => { const rect = element.getBoundingClientRect(); return rect.top + rect.height / 2; };
      const headerCenters = [...toolbar.children].map(center);
      const checkoutCenters = [...checkoutRow.querySelectorAll(".combobox-trigger, .pos-quick-customer-button")].map(center);
      return {
        dateBelowParty: checkoutRow.nextElementSibling === reportDate,
        dateInToolbar: Boolean(toolbar.querySelector(".invoice-accounting-date")),
        headerSpread: Math.max(...headerCenters) - Math.min(...headerCenters),
        paymentFirst: center(checkoutRow.querySelector(".payment-account-select")) < Math.min(...checkoutCenters),
        checkoutCount: checkoutCenters.length,
        checkoutSpread: Math.max(...checkoutCenters) - Math.min(...checkoutCenters),
      };
    })()`);
    assert(placement.dateBelowParty && !placement.dateInToolbar, kind + " accounting date belongs beneath the party selector");
    assert(placement.headerSpread <= 2, kind + " desktop toolbar controls share one row");
    assert(placement.paymentFirst && placement.checkoutCount === 2 && placement.checkoutSpread <= 2, kind + " payment comes first and the party selector aligns with the add-party button");
    if (kind === "purchase") await choose(workspace + " .purchase-details > label .combobox-trigger", warehouse.name);
    await fill(workspace + ' .search-panel input[aria-label="بحث المنتج"]', productName);
    await until(() => evaluate(`Boolean(document.getElementById(${JSON.stringify("product-result-" + productId)}))`), "product search");
    await evaluate(`document.getElementById(${JSON.stringify("product-result-" + productId)}).click()`);
    const row = workspace + " .invoice-table tbody tr:not(.invoice-empty-row)";
    await until(() => evaluate(`Boolean(document.querySelector(${JSON.stringify(row)}))`), "product in invoice");
    await fill(row + " td:nth-child(2) input", kind === "purchase" ? 2 : 1);
    await fill(row + " td:nth-child(3) input", kind === "purchase" ? 10 : 25);
    await fill(workspace + " .invoice-accounting-date input", dates[kind]);
    await fill(workspace + " .workspace-checkout .payment-account-select", "note");
    assert(await evaluate(`Boolean(document.querySelector(${JSON.stringify(workspace + " .p2-party[data-required=true]") }))`), "Debt requires a party");
    await choose(workspace + (kind === "sale" ? " .pos-customer-compact" : " .purchase-supplier") + " .combobox-trigger", partyName + " (تاجر)");
    layouts.push(...await captureControlLayouts({ cdp, screenshot, scope: workspace + " .invoice-accounting-date", name: "invoice-accounting-date-" + kind + "-ar", widths: [1280, 760, 480] }));
    const started = Date.now();
    await click(workspace + " .checkout-footer button.primary.wide");
    await until(() => evaluate('Boolean(document.querySelector(".app-confirm-actions button.warn"))'), "different accounting date warning");
    assert((await evaluate('document.querySelector(".app-confirm-dialog").textContent')).includes(printedDay(dates[kind])));
    await click(".app-confirm-actions button.warn");
    await until(async () => {
      stored[kind] = (await database.collection("documents").find({ kind, status: "posted", partyId }).toArray()).find(item => item.lines?.some(line => line.productId === productId));
      return stored[kind] && await evaluate('!window.__payrollBusy');
    }, kind + " persisted");
    assert.equal(stored[kind].businessDate, dates[kind]);
    assert.equal(stored[kind].recordedAt, stored[kind].occurredAt);
    assert(Date.parse(stored[kind].recordedAt) >= started, "Real event time is the actual save time");
    const receipt = await query("/api/reports?type=" + (kind === "sale" ? "sales" : "purchases") + "&from=" + dates[kind] + "&to=" + dates[kind] + "&productId=" + productId);
    assert(receipt.rows.some(row => row.documentId === stored[kind].id));
  }
  assert.equal(stored.sale.lines[0].costAtSale, 10);
  assert.equal((await database.collection("products").findOne({ id: productId })).stocks[warehouse.id], 1);
  assert.equal(await evaluate(`window.__smokeOpenNoteDocument(${JSON.stringify(stored.sale.id)})`),true);
  await until(()=>evaluate('Boolean(document.querySelector(".official-document-layout .official-record-sheet"))'),"backdated invoice official preview");
  const datePreview=await evaluate(`(()=>{const sheet=document.querySelector('.official-record-sheet');const meta=Object.fromEntries(Array.from(sheet.querySelectorAll('.official-record-meta span')).map(row=>[row.querySelector('small')?.textContent?.trim(),row.querySelector('b')?.textContent?.trim()]));return {header:sheet.querySelector('.official-record-header').textContent,meta,text:sheet.textContent}})()`);
  assert(datePreview.text.includes("التاريخ المحتسب"),"Accounting date is explicitly labeled in the official detail");
  assert(datePreview.meta["وقت التسجيل الفعلي"]?.includes(":"),"The actual recording timestamp is separate and includes the real clock time");
  assert(datePreview.header.endsWith("التاريخ المحتسب"+": "+formatFinancialAccountingDay({businessDate:dates.sale})),"The official header explicitly renders only the effective accounting day, with no recording hour");
  await click(".official-document-toolbar .back");
  await until(async()=>!await evaluate('Boolean(document.querySelector(".official-document-layout"))'),"close official preview");
  const paymentId = await command({type:"party-cash.post",partyId,partyType:"trader",direction:"receive",amount:5,paymentMethod:"cash",note:"بيان اختبار السجل"});
  const payment = await database.collection("documents").findOne({ id: paymentId });
  assert.equal(payment.voucherPrefix, "PT");
  const short = payment.voucherPrefix + payment.voucherSequence;
  for (const reference of [short, payment.number]) {
    assert((await query("/api/history?resource=documents&q=" + encodeURIComponent(reference))).rows.some(row => row.id === paymentId));
  }
  await command({type:"sale.update",documentId:stored.sale.id,warehouseId:warehouse.id,partyId,paymentMethod:"note",lines:[{productId,quantity:1,piecePrice:27}]});
  await command({type:"sale.void",documentId:stored.sale.id});
  assert.equal((await database.collection("products").findOne({ id: productId })).stocks[warehouse.id], 2);
  const actual = localShopDay(new Date(stored.sale.recordedAt));
  const journal = await query("/api/activity?from=" + actual + "&to=" + actual + "&search=" + encodeURIComponent(partyName) + "&pageSize=100");
  const affected = journal.rows.filter(row => row.entityId === stored.sale.id);
  assert.deepEqual(affected.map(row => row.action).sort(), ["sale.post","sale.update","sale.void"]);
  const updated = affected.find(row => row.action === "sale.update").changes.find(change => change.entityId === stored.sale.id);
  assert.equal(updated.before.total, 25);
  assert.equal(updated.after.total, 27);
  assert((await query("/api/activity?search=" + short)).rows.some(row => row.entityId === paymentId && row.reference === short));
  assert(!(await query("/api/activity?from=" + dates.sale + "&to=" + dates.sale)).rows.some(row => row.entityId === stored.sale.id));
  assert(!(await query("/api/activity?scope=changes&search=" + short)).rows.some(row => row.entityId === paymentId));
  await command({type:"party-cash.update",documentId:paymentId,direction:"receive",amount:6,paymentMethod:"cash",note:"بيان اختبار السجل"});
  assert.equal(await evaluate('window.__smokeSetView("activity-report")'), true);
  await until(() => evaluate('Boolean(document.querySelector(".activity-workspace input[type=search]"))'), "journal filters");
  await fill('.activity-workspace input[type=search]', short);
  await evaluate('document.querySelector(".activity-filters").requestSubmit()');
  await until(() => evaluate(`document.querySelector(".activity-results tbody")?.textContent.includes(${JSON.stringify(short)})`), "short number in actual journal");
  await click(".activity-results tbody button");
  await until(() => evaluate('Boolean(document.querySelector("dialog.activity-detail[open]"))'), "activity details");
  assert.match(await evaluate('document.querySelector("dialog.activity-detail").textContent'), /بيان اختبار السجل/);
  layouts.push(...await captureControlLayouts({ cdp, screenshot, scope: "dialog.activity-detail", name: "activity-detail-ar", widths: [480] }));
  await click("dialog.activity-detail .activity-detail-heading button");
  const exportButton = ".activity-filter-actions button:last-child";
  await until(() => evaluate("!document.querySelector('.activity-filter-actions button:last-child')?.disabled"), "journal output ready");
  await evaluate("(()=>{window.__journalPrevPrinting=window.alkarnaPrinting;window.__journalOutput=null;const capture=async kind=>{const portal=document.querySelector('.report-print-portal');if(!portal)throw Error('Missing journal print data');window.__journalOutput={kind,rows:[...portal.querySelectorAll('tbody tr')].map(row=>row.innerText)};return{ok:true}};window.alkarnaPrinting={getSettings:async()=>({deviceName:null,profile:'a4'}),print:()=>capture('printer'),pdf:()=>capture('pdf'),saveExport:async ({data,format})=>{window.__journalOutput={kind:'excel',text:new TextDecoder().decode(data),format};return{ok:true}}}})()");
  try {
    for (const [index, kind] of ["printer", "pdf", "excel"].entries()) {
      await evaluate("window.__journalOutput=null");
      await click(exportButton);
      await until(() => evaluate('Boolean(document.querySelector(".output-choice-dialog"))'), "journal output choice");
      await click(".output-choice-card:nth-child(" + (index + 1) + ")");
      await until(() => evaluate('Boolean(window.__journalOutput)'), "journal " + kind);
      const exported = await evaluate("window.__journalOutput");
      assert.equal(exported.kind, kind);
      if (kind === "excel") {
        assert.equal(exported.format, "xlsx");
        assert(exported.text.includes(short) && exported.text.includes("بيان اختبار السجل"));
      } else {
        assert.equal(exported.rows.length, 1, "Output keeps the filtered scope");
        assert(exported.rows[0].includes(short));
      }
      await until(() => evaluate("!document.querySelector('.activity-filter-actions button:last-child')?.disabled"), "finished journal " + kind);
    }
  } finally {
    await evaluate("window.alkarnaPrinting=window.__journalPrevPrinting;delete window.__journalPrevPrinting;delete window.__journalOutput");
  }
  const searchJournal = async term => {
    await fill('.activity-workspace input[type=search]', term);
    await evaluate('document.querySelector(".activity-filters").requestSubmit()');
    await until(() => evaluate(`document.querySelector('.activity-results[aria-busy="false"] tbody')?.textContent.includes(${JSON.stringify(term)})`), "journal rows for " + term);
  };
  const openJournalRow = async action => {
    const selector = '.activity-results tbody [data-activity-action="' + action + '"] button';
    await until(() => evaluate(`Boolean(document.querySelector(${JSON.stringify(selector)}))`), action + " row");
    await click(selector);
    await until(() => evaluate('Boolean(document.querySelector("dialog.activity-detail[open]"))'), action + " detail");
  };
  const detailsText = selector => evaluate(`document.querySelector(${JSON.stringify("dialog.activity-detail " + selector)})?.textContent ?? ""`);
  const closeDetails = () => click("dialog.activity-detail .activity-detail-heading button");
  await searchJournal(partyName);
  await openJournalRow("sale.update");
  assert.match(await detailsText(".activity-invoice-lines"), new RegExp(productName));
  assert.match(await detailsText(".activity-document-totals"), /27/);
  const changedInvoice = await detailsText(".activity-change-list");
  assert.match(changedInvoice, /25/);
  assert.match(changedInvoice, /27/);
  layouts.push(...await captureControlLayouts({ cdp, screenshot, scope: "dialog.activity-detail", name: "activity-invoice-detail-ar", widths: [1280, 480] }));
  await closeDetails();
  await openJournalRow("sale.void");
  assert.match(await detailsText(".activity-invoice-lines"), new RegExp(productName));
  assert(await detailsText(".activity-void-status"), "The cancellation annotation belongs to the recorded event");
  await closeDetails();
  await command({type:"party-cash.update",documentId:paymentId,direction:"receive",amount:8,paymentMethod:"cash",note:"تغيير مبلغ القبض التجريبي"});
  await searchJournal("تغيير مبلغ القبض التجريبي");
  await openJournalRow("party-cash.update");
  assert.match(await detailsText(".activity-detail-facts"), /تغيير مبلغ القبض التجريبي/);
  const changedPayment = await detailsText(".activity-change-list");
  assert.match(changedPayment, /6/);
  assert.match(changedPayment, /8/);
  await closeDetails();
  layouts.push(...await captureControlLayouts({ cdp, screenshot, scope: ".activity-filters", name: "activity-report-ar", widths: [1280, 760, 480] }));
  await evaluate('window.__smokeSetLocale("fr")');
  await until(() => evaluate('document.querySelector(".activity-results legend")?.textContent==="Journal des modifications"'), "French journal");
  layouts.push(...await captureControlLayouts({ cdp, screenshot, scope: ".activity-filters", name: "activity-report-fr", widths: [1280, 480] }));
  await evaluate('window.__smokeSetLocale("ar")');
  return { invoiceIds: [stored.purchase.id, stored.sale.id], paymentReference: short, activityCount: affected.length, verifiedDecantSettlement: settlementId, verifiedDecantSale: decantSaleId, layouts };
}
