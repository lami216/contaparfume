import { readFileSync } from "node:fs";
import assert from "node:assert/strict";
import test from "node:test";
import { shopDayAt } from "../lib/shop-day.ts";
import { invoiceDayChoice, invoiceDayFields, invoiceEditorDay, newInvoiceDayFields } from "../app/invoice-editor-date.ts";
import { filterDocumentsByDate, localBusinessDay } from "../app/history-filters.ts";

const night = new Date(2027, 0, 1, 0, 30);
const cutoff = "03:15";
const workDay = shopDayAt(night, cutoff);
const civil = localBusinessDay(night);

test("a draft crosses midnight with no override or review, and follows the configured cutoff", async () => {
  assert.equal(workDay, "2026-12-31");
  assert.equal(civil, "2027-01-01");
  const automatic = invoiceDayChoice(workDay, null, workDay);
  assert.deepEqual(invoiceDayFields(automatic, null), {});
  assert.deepEqual(await newInvoiceDayFields(automatic, async () => assert.fail("no review"), () => workDay), {});
  for (const instant of [new Date(2026, 11, 31, 23, 58), night, new Date(2027, 0, 1, 3, 14, 59, 999)]) {
    assert.equal(invoiceEditorDay(automatic, null, shopDayAt(instant, cutoff)), workDay);
  }
  assert.equal(invoiceEditorDay(automatic, null, shopDayAt(new Date(2027, 0, 1, 3, 15), cutoff)), civil);
  assert.equal(invoiceEditorDay(automatic, null, shopDayAt(night, "00:00")), civil);
});

test("choosing the civil date at 00:30 is explicit, and is never shifted a second time", async () => {
  const choice = invoiceDayChoice(civil, null, workDay);
  assert.deepEqual(invoiceDayFields(choice, null), { businessDate: civil });
  let reviews = 0;
  const confirmed = await newInvoiceDayFields(choice, async (day, today) => {
    assert.deepEqual([day, today], [civil, workDay]);
    reviews++;
    return true;
  }, () => workDay);
  assert.equal(reviews, 1);
  assert.deepEqual(confirmed, { businessDate: civil, confirmedOn: workDay });
});

test("a new cutoff does not re-date saved entries or infer a different date for old imports", () => {
  const occurredAt = night.toISOString();
  const saved = { id: "sale", kind: "sale", invoiceDateVersion: 1, businessDate: workDay, occurredAt, revision: 3 };
  const legacy = { id: "old", kind: "payment", occurredAt };
  const manual = { id: "manual", kind: "payment", businessDate: civil, operationDateVersion: 1, occurredAt };
  const today = shopDayAt(night, "00:00");
  assert.equal(invoiceEditorDay("", saved, today), workDay);
  assert.deepEqual(invoiceDayFields("", saved), {});
  assert.deepEqual(invoiceDayFields(invoiceDayChoice(today, saved, today), saved), {businessDate: civil, expectedRevision: 3});
  const rows = [saved, legacy, manual];
  assert.deepEqual(filterDocumentsByDate(rows, workDay, workDay, false).map(row => row.id), ["sale"]);
  assert.deepEqual(filterDocumentsByDate(rows, today, today, false).map(row => row.id), ["old", "manual"]);
});

test("every new posting uses the server clock by default, including after resume", () => {
  const source = file => readFileSync(new URL("../app/" + file, import.meta.url), "utf8");
  const clock = source("use-current-shop-day.ts");
  assert.match(clock,/shopDayAt\(new Date\(\), dayCutoff\)/);
  for (const event of ["focus", "pageshow", "visibilitychange"]) {
    assert.ok(clock.includes('addEventListener("' + event + '"'));
  }
  const app = source("conta-app.tsx");
  assert.match(app, /shopDayAt\(new Date\(\), dayCutoff\) === today/);
  assert.match(app, /invoiceDayChoice\(event\.target\.value, document, today\)/);
  assert.match(app, /!editingExpenseId && e\.target\.value===today/);
  assert.match(app, /!editingPaymentId && e\.target\.value===today/);
  assert.match(app, /!editingDocument && event\.target\.value===today/);
  assert.match(app, /setOpeningBusinessDate\(event\.target\.value===openingToday/);
  assert.match(source("employees-page.tsx"), /!editing&&event\.target\.value===currentDay/);
  assert.match(source("pack-components.jsx"), /setOpeningDate\(e\.target\.value===today/);
  assert.match(source("party-opening-panel.tsx"), /!editing && event\.target\.value\s*===\s*today/);
});
