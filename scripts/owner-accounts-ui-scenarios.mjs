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
  assert.deepEqual(initial.owners.map(owner => [owner.allocated, owner.drawn, owner.balance]), [[0, 0, 0], [0, 0, 0]]);
  assert.equal(await cash(), initialCash);
  assert.deepEqual(await snapshot(), initialRecords);
  checkpoints.push("Two founders are registered through the actual management page; the current month makes no allocation or accounting movement");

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
  assert.equal(afterDraw.owners.find(owner => owner.id === first.id).balance, -50);
  assert.equal(afterDraw.owners.find(owner => owner.id !== first.id).balance, 0);
  const initialMonth = initial.months.find(row => row.month === initial.currentMonth), drawnMonth = afterDraw.months.find(row => row.month === afterDraw.currentMonth);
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
  assert.deepEqual(afterVoid.owners.map(owner => [owner.allocated, owner.drawn, owner.balance]), [[0, 0, 0], [0, 0, 0]]);
  assert.deepEqual(await snapshot(), initialRecords);
  checkpoints.push("A posted owner withdrawal is an actual expense, affects only the selected owner and store profit, and edit/void restore the exact cash and accounting effects");
  return { checkpoints, layouts, cashBefore: initialCash, cashAfterVoid: await cash(), withdrawalId: recorded.id };
}
