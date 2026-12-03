import assert from "node:assert/strict";
import { captureControlLayouts } from "./ui-control-bounds.mjs";

export async function runOwnerAccountsScenarios({ cdp, origin, command, database, screenshot }) {
  assert.equal(process.env.GITHUB_ACTIONS, "true");
  assert.equal(process.platform, "win32");
  const evaluate = expression => cdp.evaluate(expression);
  const until = async (match, label) => {
    const deadline = Date.now() + 25000;
    while (Date.now() < deadline) {
      if (await match()) return;
      await new Promise(resolve => setTimeout(resolve, 50));
    }
    throw new Error("Timed out waiting for owner UI " + label);
  };
  const click = selector => evaluate(`(()=>{const el=document.querySelector(${JSON.stringify(selector)});if(!el||el.disabled)throw Error('Owner UI control unavailable: '+${JSON.stringify(selector)});el.click()})()`);
  const fill = (selector, value) => evaluate(`(()=>{const el=document.querySelector(${JSON.stringify(selector)});if(!el)throw Error('Missing owner field');const proto=el.tagName==='SELECT'?HTMLSelectElement.prototype:HTMLInputElement.prototype;Object.getOwnPropertyDescriptor(proto,'value').set.call(el,${JSON.stringify(String(value))});el.dispatchEvent(new Event('input',{bubbles:true}));el.dispatchEvent(new Event('change',{bubbles:true}))})()`);
  const report = async () => {
    const response = await fetch(origin + "/api/owners"), payload = await response.json();
    assert.equal(response.status, 200, JSON.stringify(payload));
    return payload;
  };
  const snapshot = async () => Object.fromEntries(await Promise.all(["products", "parties", "employees", "stockMovements"].map(async name =>
    [name, await database.collection(name).find().sort({ id: 1 }).toArray()])));
  const accountId = await command({ type: "payment-account.create", name: "صندوق اختبار الملاك", openingBalance: 1000 });
  const cash = async () => (await database.collection("paymentAccounts").findOne({ id: accountId })).balance;
  const initialCash = await cash(), initialRecords = await snapshot();
  const checkpoints = [];
  await evaluate('window.__smokeNotesReadMode=false;window.__smokeSetLocale("ar")');
  await evaluate('window.__smokeSetView("owners")');
  await until(() => evaluate('Boolean(document.querySelector(".owner-new-button"))'), "owner management");
  assert.equal((await report()).owners.length, 0);

  for (const name of ["مالك فحص أول", "مالك فحص ثان"]) {
    await click(".owner-new-button");
    await until(() => evaluate('Boolean(document.querySelector(".owners-owner-form input"))'), "founder form");
    await fill(".owners-owner-form input", name);
    await evaluate('document.querySelector(".owners-owner-form").requestSubmit()');
    await until(() => evaluate(`[...document.querySelectorAll('.owners-list tbody button')].some(button=>button.textContent===${JSON.stringify(name)})&&!document.querySelector('.owners-owner-form')`), "saved founder");
  }
  const initial = await report(), first = initial.owners.find(owner => owner.name === "مالك فحص أول");
  assert(first);
  const initialMonth = initial.months.find(row => row.month === initial.currentMonth);
  assert.deepEqual(initialMonth.shares.map(share => [share.percent, share.drawn, share.openingBalance]), [[50, 0, 0], [50, 0, 0]]);
  assert.equal(await cash(), initialCash);
  assert.deepEqual(await snapshot(), initialRecords);
  checkpoints.push("Two founders are registered through the actual management page; monthly shares are provisional and create no accounting movement");

  const selectOwner = name => evaluate(`(()=>{const button=[...document.querySelectorAll('.owners-list tbody button')].find(value=>value.textContent===${JSON.stringify(name)});button.click()})()`);
  await selectOwner(first.name);
  await until(() => evaluate(`document.querySelector('.owners-account legend')?.textContent===${JSON.stringify(first.name)}`), "selected founder");
  await click(".owner-draw-button");
  await until(() => evaluate('Boolean(document.querySelector(".owners-draw-form input[type=number]"))'), "draw form");
  await fill('.owners-draw-form input[type="number"]', 50);
  await fill(".owners-draw-form select", accountId);
  await fill('.owners-draw-form input[maxlength="1000"]', "سحب فعلي للاختبار");
  await evaluate('document.querySelector(".owners-draw-form").requestSubmit()');
  await until(() => evaluate('document.querySelector(".owners-withdrawals tbody")?.textContent.includes("سحب فعلي للاختبار")&&!document.querySelector(".owners-draw-form")'), "stored withdrawal");
  const recorded = await database.collection("documents").findOne({ ownerId: first.id, kind: "expense", status: "posted" });
  assert.equal(recorded.total, 50);
  assert.equal(await cash(), initialCash - 50);
  const afterDraw = await report();
  const drawnMonth = afterDraw.months.find(row => row.month === afterDraw.currentMonth);
  assert.equal(drawnMonth.shares.find(share => share.ownerId === first.id).drawn, 50);
  assert.equal(drawnMonth.shares.find(share => share.ownerId !== first.id).drawn, 0);
  assert.equal(drawnMonth.drawn, initialMonth.drawn + 50);
  if (initialMonth.costKnown) {
    assert(Math.abs(drawnMonth.profitBeforeDraws - initialMonth.profitBeforeDraws) < 1e-8);
    assert(Math.abs(drawnMonth.availableProfit - (initialMonth.availableProfit - 50)) < 1e-8);
  }
  const layouts = await captureControlLayouts({ cdp, screenshot, scope: ".owners-workspace", name: "owner-accounts-ar", widths: [1280, 760] });
  await click(".owners-row-actions .soft");
  await until(() => evaluate('Boolean(document.querySelector(".owners-draw-form input[type=number]"))'), "draw correction");
  await fill('.owners-draw-form input[type="number"]', 30);
  await evaluate('document.querySelector(".owners-draw-form").requestSubmit()');
  await until(async () => (await database.collection("documents").findOne({ id: recorded.id }))?.total === 30 &&
    await evaluate('!document.querySelector(".owners-draw-form")'), "updated withdrawal");
  assert.equal(await cash(), initialCash - 30);
  await until(async () => (await report()).owners.find(owner => owner.id === first.id)?.drawn === 30, "corrected ledger amount");
  await click(".owners-row-actions .compact-delete");
  await until(() => evaluate('Boolean(document.querySelector(".app-confirm-dialog"))'), "withdrawal cancellation confirmation");
  await click(".app-confirm-actions button:first-child");
  await until(async () => (await database.collection("documents").findOne({ id: recorded.id }))?.status === "voided" &&
    await evaluate('document.querySelector(".owners-withdrawals tbody")?.textContent.includes("ملغى")'), "voided withdrawal");
  assert.equal(await cash(), initialCash);
  const afterVoid = await report();
  assert.deepEqual(afterVoid.months.find(row => row.month === afterVoid.currentMonth).shares, initialMonth.shares);
  assert.deepEqual(await snapshot(), initialRecords);
  checkpoints.push("A posted owner withdrawal is an actual expense, affects only the selected owner and store profit, and edit/void restore the exact cash and accounting effects");
  await click(".owners-edit-shares");
  const other = initial.owners.find(owner => owner.id !== first.id);
  await fill('.owners-share-percent[data-owner-id="' + first.id + '"]', 70);
  await fill('.owners-share-percent[data-owner-id="' + other.id + '"]', 30);
  await click(".owners-save-shares");
  await until(async () => {
    const accounts = await report();
    return accounts.months.find(row => row.month === accounts.currentMonth)?.shares.some(share => share.ownerId === first.id && share.percent === 70);
  }, "saved current month percentages");
  const lastDay = new Date(initial.currentMonth + "-01T12:00:00Z");
  lastDay.setUTCDate(0);
  const historicalDay = lastDay.toISOString().slice(0, 10);
  const historicalMonth = historicalDay.slice(0, 7);
  await command({ type: "expense.post", title: "مصروف سابق على تسجيل الملاك", amount: 2, paymentMethod: accountId, occurredAt: historicalDay });
  await evaluate('window.__smokeSetView("expenses")');
  await evaluate('window.__smokeSetView("owners")');
  await until(() => evaluate(`[...document.querySelectorAll(".owners-month-select option")].some(option=>option.value===${JSON.stringify(historicalMonth)})`), "historical accounting month");
  await fill(".owners-month-select", historicalMonth);
  await until(() => evaluate('Boolean(document.querySelector(".owners-close-month:not([disabled])"))'), "close historical month");
  await click(".owners-close-month");
  await until(() => evaluate('Boolean(document.querySelector(".owners-close-dialog"))'), "review closing and carry choices");
  const confirmClose = ".owners-close-dialog .owners-confirm-close";
  await click(confirmClose);
  await until(async () => (await report()).months.find(row => row.month === historicalMonth)?.closed === true, "closed zero-percent historical month");
  await until(() => evaluate('!document.querySelector(".owners-edit-shares:not([disabled])")'), "closed percentage controls locked");
  assert.equal(await cash(), initialCash - 2);
  assert.deepEqual(await snapshot(), initialRecords);
  checkpoints.push("Monthly shares are edited through the UI; a month before enrollment is selectable and closes with zero allocation without affecting cash");
  return { checkpoints, layouts, cashBefore: initialCash, cashAfterVoid: await cash(), withdrawalId: recorded.id };
}
