import { isCloudRequest, cloudScope } from "../../../lib/cloud-runtime.ts";
import { cloudRoute } from "../../../lib/cloud-gateway.ts";
import { CommandAdmissionError, withCommandAdmission, type CommandAdmissionContext } from "../../../lib/command-admission.ts";
import { requireValidLicense } from "../../../lib/license.ts";
import type { SqliteSession as ClientSession, SqliteDatabase as Db } from "../../../lib/sqlite.ts";
import { getDatabase } from "../../../lib/sqlite.ts";
import { log } from "../../../lib/log.ts";
import { saveDayCutoff } from "../../../lib/shop-day-settings.ts";
import { consumeInvoiceReview, prepareInvoiceReview } from "../../../lib/invoice-date-review.ts";
import { activityActor, beginActivity, finishActivity } from "../../../lib/activity.ts";
import { getPrincipalFromRequest, hasCapability, requireCapability, validSameOrigin, type Capability } from "../../../lib/auth.ts";
import { serializeBusinessError } from "../../../lib/business-error.ts";
import { resolvePartyType } from "../../domain.ts";
import { partyCapabilities } from "../../party-access.ts";
import { handlePerfumeManagementCommand } from "../../perfume-management-commands.ts";
import { execute as executeBaseCommand } from "./base-route.ts";
import { execute as executeCoreCommand } from "./core-route.ts";
import { restoreLegacySaleAllocations } from "../../perfume-split-reversal.ts";
import {createExpenseCategory,updateExpenseCategory,deleteExpenseCategory} from "../../../lib/expense-categories.ts";
import { assertPerfumeCategoryCanBeDeleted, ensurePerfumeSystemCategories, perfumeSystemCategoryKind } from "../../../lib/perfume-system-categories.ts";

import { postPartyOpening, updatePartyOpening, voidPartyOpening } from "../../../lib/party-opening.ts";
import { handlePayrollCommand } from "../../../lib/payroll.ts";
import { handleOwnerCommand } from "../../../lib/owners.ts";
import { assignPendingVoucherNumbers } from "../../../lib/document-sequences.ts";
type Input = Record<string, unknown>;
class CommandError extends Error { status: number; constructor(message: string, status = 400) { super(message); this.status = status; } }
const id = (prefix: string) => `${prefix}-${crypto.randomUUID()}`;
const text = (value: unknown) => typeof value === "string" ? value.trim() : "";

async function executePerfumeCommand(db: Db, session: ClientSession, body: Input) {
  const result = await executeBaseCommand(db, session, body);
  await ensurePerfumeSystemCategories(db, session);
  return result;
}

type InvoiceReview = ReturnType<typeof consumeInvoiceReview>;
async function executeCommand(db: Db, session: ClientSession, body: Input, review?: InvoiceReview) {
  const type = text(body.type);
  if (type === "day-cutoff.update") return saveDayCutoff(db, body.dayCutoff);
  if(type.startsWith("owner.")||type.startsWith("owner-draw.")||type.startsWith("owner-month."))return handleOwnerCommand(db,session,body,executeCoreCommand);
  if(["expense.post","expense.update","expense.void"].includes(type)){
    if(Object.hasOwn(body,"ownerId")||Object.hasOwn(body,"ownerName"))throw new CommandError("استخدم أوامر سحب الملاك لهذا السند",409);
    if(type!=="expense.post"){
      const original=await db.collection("documents").findOne({id:text(body.documentId),kind:"expense"},{session});
      if(original&&(original.ownerId!=null||original.ownerName!=null))throw new CommandError("عدّل أو ألغِ السحب من حساب المالك",409);
    }
  }
  if(type.startsWith("employee.")||type.startsWith("employee-payment.")||type.startsWith("employee-accrual.")||type.startsWith("employee-opening."))return handlePayrollCommand(db,session,body);
  if(type==="party-opening.post")return postPartyOpening(db,session,body);
  if(type==="party-opening.update")return updatePartyOpening(db,session,body);
  if(type==="party-opening.void")return voidPartyOpening(db,session,body);
  if((type==="party.create"||type==="trader.create")&&body.opening!==undefined){
    if(!body.opening||typeof body.opening!=="object"||Array.isArray(body.opening))throw new CommandError("رصيد البداية غير صالح");
    const partyId=await executeCoreCommand(db,session,body);
    await postPartyOpening(db,session,{...(body.opening as Input),partyId});return partyId;
  }
  if(type==="expense-category.create")return createExpenseCategory(db,session,body);
  if(type==="expense-category.update")return updateExpenseCategory(db,session,body);
  if(type==="expense-category.delete")return deleteExpenseCategory(db,session,body);
  if(["sale.post","sale.update","purchase.post","purchase.update"].includes(type)){
    const productIds=(Array.isArray(body.lines)?body.lines:[]).map(raw=>text((raw as Input).productId));
    const forbidden=type.startsWith("sale")?["decant","bottle"]:["decant","bottle","partial"];
    if(await db.collection("products").findOne({id:{$in:productIds},perfumeForm:{$in:forbidden}},{session}))throw new CommandError("استخدم فاتورة التقسيمات للعطر المقسم والزجاج؛ لا يمكن ترحيلها من الفاتورة العامة",409);
  }
  if(["product.delete","product.stock-zero"].includes(type)){
    const p=await db.collection("products").findOne({id:text(body.id),perfumeForm:{$in:["decant","bottle"]}},{session});
    if(p&&(Object.values((p.stocks??{}) as Input).some(value=>Number(value)!==0)||(Array.isArray(p.perfumeLots)&&p.perfumeLots.some(lot=>Number((lot as Input).remainingQuantity)!==0))))throw new CommandError("سوِّ رصيد السائل أو الزجاج من التقسيمات مع تحديد سبب الفرق قبل أرشفة الصنف",409);
  }
  const management = await handlePerfumeManagementCommand(db, session, body, executePerfumeCommand, executeCoreCommand);
  if (management.handled) { await ensurePerfumeSystemCategories(db, session); return management.result; }
  if (type === "sale.void") {
    const original = await db.collection("documents").findOne({ id: text(body.documentId), kind: "sale", status: "posted" }, { session });
    const result = await executeCoreCommand(db, session, body);
    if (original) await restoreLegacySaleAllocations(db, session, original);
    return result;
  }
  if (type === "product-category.create" || type === "product-category.update") {
    const { fragranceCategoryId } = await ensurePerfumeSystemCategories(db, session);
    const categoryId = text(body.id), name = text(body.name);
    if (type === "product-category.create" && (perfumeSystemCategoryKind(categoryId) || perfumeSystemCategoryKind(categoryId, fragranceCategoryId) || body.systemKind !== undefined)) throw new CommandError("فئات التقسيمات تلقائية؛ يمكنك تغيير اسم الفئة الموجودة فقط", 409);
    if (!name) throw new CommandError("اسم الفئة مطلوب");
    if (name.length > 80) throw new CommandError("اسم الفئة طويل جدًا");
    if (type === "product-category.update" && perfumeSystemCategoryKind(categoryId, fragranceCategoryId) && (await db.collection("productCategories").findOne({ id: categoryId }, { session }))?.name === name) return categoryId;
    const categories = await db.collection("productCategories").find({}, { session, projection: { id: 1, name: 1 } }).toArray();
    const normalized = name.toLocaleLowerCase();
    const duplicate = categories.some(category => String(category.name ?? "").trim().toLocaleLowerCase() === normalized && (type !== "product-category.update" || String(category.id) !== categoryId));
    if (duplicate) throw new CommandError("هذه الفئة موجودة بالفعل", 409);
    if (type === "product-category.update") {
      if (!categoryId) throw new CommandError("الفئة غير موجودة", 404);
      const result = await db.collection("productCategories").updateOne({ id: categoryId }, { $set: { name, updatedAt: new Date() } }, { session });
      if (!result.matchedCount) throw new CommandError("الفئة غير موجودة", 404);
      return categoryId;
    }
    const category = { id: id("category"), name, createdAt: new Date() };
    await db.collection("productCategories").insertOne(category, { session });
    return category.id;
  }
  if (type === "product-category.delete") {
    const { fragranceCategoryId } = await ensurePerfumeSystemCategories(db, session);
    const categoryId = text(body.id);
    assertPerfumeCategoryCanBeDeleted(categoryId, fragranceCategoryId);
    const category = categoryId ? await db.collection("productCategories").findOne({ id: categoryId }, { session }) : null;
    if (!category) throw new CommandError("الفئة غير موجودة", 404);
    await db.collection("products").updateMany({ categoryId }, { $set: { categoryId: fragranceCategoryId } }, { session });
    await db.collection("productCategories").deleteOne({ id: categoryId }, { session });
    await ensurePerfumeSystemCategories(db, session);
    return categoryId;
  }
  const perfumeCommands = new Set(["perfume-volume.migrate","perfume-defaults.update","product.delete","product.stock-zero","product.restore","perfume-bottle.create","decant-sale.post","decant-sale.update","decant-sale.void","decant-purchase.post","decant-purchase.update","decant-purchase.void","perfume-remainder-sale.post","perfume-remainder-sale.update","perfume-split.post","perfume-recombine.post","perfume-opening.post","perfume-lot-consume.post","perfume-lot-correct.post","perfume-stock-operation.void"]);
  return perfumeCommands.has(type) ? executePerfumeCommand(db, session, body) : executeCoreCommand(db, session, body, review);
}

export async function execute(db: Db, session: ClientSession, body: Input, review?: InvoiceReview) {
  const result = await executeCommand(db, session, body, review);
  await assignPendingVoucherNumbers(db, session);
  return result;
}

export async function POST(request: Request) {
  if(isCloudRequest(request))return cloudRoute(request,POST);

  try { return await withCommandAdmission(request, admission => executeAdmittedPost(request, admission)); }
  catch (error) {
    log("error", "api.command.admission.failed", { error });
    if (error instanceof CommandAdmissionError) return Response.json({ error: error.message }, { status: error.status });
    const response = serializeBusinessError(error);
    return Response.json(response.body, { status: response.status });
  }
}
async function executeAdmittedPost(request: Request, admission: CommandAdmissionContext) {
  const licenseDenied = await admission.preflight(requireValidLicense());
  if (licenseDenied) return licenseDenied;
  let type = "unknown";
  try {
    const body = await admission.readJson() as Input;
    type = text(body.type);
    if (type === "day-cutoff.update") {
      const manager = await getPrincipalFromRequest(request);
      if (!manager || (manager.principalType === "user" && !cloudScope())) return Response.json({error:"ليس لديك صلاحية تنفيذ هذه العملية"}, {status:manager ? 403 : 401});
    }
    const map: Record<string, Capability> = {
      "day-cutoff.update":"settings.view",
      "owner.create":"owners.manage","owner.update":"owners.manage","owner-month.update":"owners.manage","owner-month.close":"owners.manage","owner-draw.post":"owners.draw","owner-draw.update":"owners.draw","owner-draw.void":"owners.draw",
      "party-opening.post":"party.opening.manage","party-opening.update":"party.opening.manage","party-opening.void":"party.opening.manage",
      "employee.create":"employees.manage","employee.update":"employees.manage","employee.archive":"employees.manage","employee.restore":"employees.manage","employee.delete":"employees.manage","employee-opening.post":"employees.manage","employee-opening.update":"employees.manage","employee-opening.void":"employees.manage","employee-accrual.sync":"employees.manage","employee-accrual.update":"employees.manage","employee-accrual.void":"employees.manage",
      "employee-payment.post":"employees.pay","employee-payment.update":"employees.pay","employee-payment.void":"employees.pay",
      "product.delete":"products.delete","product.stock-zero":"products.delete","product.restore":"products.edit","product.create":"products.create","product.update":"products.edit",
      "product-category.create":"products.create","product-category.update":"products.edit","product-category.delete":"products.delete",
      "warehouse.create":"warehouses.create","warehouse.update":"warehouses.edit","warehouse.default":"warehouses.edit","warehouse.delete":"warehouses.delete",
      "sale.post":"pos.create","sale.update":"pos.edit","sale.void":"pos.delete","purchase.post":"purchases.create","purchase.update":"purchases.edit","purchase.void":"purchases.delete",
      "perfume-volume.migrate":"perfume.divisions.manage","perfume-defaults.update":"perfume.divisions.manage",
      "perfume-remainder-sale.post":"perfume.divisions.manage","perfume-remainder-sale.update":"perfume.divisions.manage",
      "perfume-management.update":"perfume.divisions.manage","perfume-management.void":"perfume.divisions.manage","perfume-bottle-stock.post":"perfume.divisions.manage","perfume-bottle.update":"perfume.divisions.manage","perfume-bottle.archive":"perfume.divisions.manage","perfume-bottle.restore":"perfume.divisions.manage",
      "perfume-bottle.create":"perfume.divisions.manage","decant-sale.post":"perfume.divisions.manage","decant-sale.update":"perfume.divisions.manage","decant-sale.void":"perfume.divisions.manage","decant-purchase.post":"perfume.divisions.manage","decant-purchase.update":"perfume.divisions.manage","decant-purchase.void":"perfume.divisions.manage","perfume-split.post":"perfume.divisions.manage","perfume-recombine.post":"perfume.divisions.manage","perfume-opening.post":"perfume.divisions.manage","perfume-lot-consume.post":"perfume.divisions.manage","perfume-lot-correct.post":"perfume.divisions.manage","perfume-stock-operation.void":"perfume.divisions.manage",
      "transfer.post":"warehouses.transfer","transfer.update":"warehouses.transfer.edit","transfer.void":"warehouses.transfer.delete",
      "adjustment.post":"warehouses.adjust","adjustment.update":"warehouses.adjust.edit","adjustment.void":"warehouses.adjust.delete",
      "opening-stock-correction.update":"warehouses.adjust.edit","opening-stock-correction.void":"warehouses.adjust.delete","opening-stock-initial.void":"warehouses.adjust.delete",
      "party-cash.post":text(body.partyType)==="supplier"?"suppliers.pay":"customers.collect","party-cash.update":"customers.collect.edit","party-cash.void":"customers.collect.delete","legacy-party-document.void":"customers.collect.delete",
      "expense.post":"expenses.create","expense.update":"expenses.edit","expense.void":"expenses.delete",
      "expense-category.create":"expenses.create","expense-category.update":"expenses.edit","expense-category.delete":"expenses.delete",
      "payment-account.create":"banks.create","payment-account.update":"banks.edit","payment-account.delete":"banks.delete","payment-account.restore":"banks.edit",
      "account-adjustment.post":"banks.deposit_withdraw","account-adjustment.update":"banks.deposit_withdraw.edit","account-adjustment.void":"banks.deposit_withdraw.delete",
      "account-transfer.post":"banks.transfer","account-transfer.update":"banks.transfer.edit","account-transfer.void":"banks.transfer.delete",
      "account-opening-balance-correction.post":"banks.balance_correct","account-opening-balance-correction.update":"banks.balance_correct.edit","account-opening-balance-correction.void":"banks.balance_correct.delete",
      "party.create":body.partyType==="customer"?"customers.create":"suppliers.create","party.update":"customers.edit","party.delete":"customers.delete","party.restore":"customers.edit",
    };
    let capability=map[type], requiredCapabilities: Capability[] | undefined;
    if(type==="trader.create")requiredCapabilities=partyCapabilities("trader","create");
    if(["party-cash.post","party.update","party.delete","party.restore"].includes(type)){
      const party=await getDatabase().collection("parties").findOne({id:text(type==="party-cash.post"?body.partyId:body.id)});
      if(party){const supplier=resolvePartyType(party)==="supplier";capability=type==="party-cash.post"?(supplier?"suppliers.pay":"customers.collect"):type==="party.delete"?(supplier?"suppliers.delete":"customers.delete"):(supplier?"suppliers.edit":"customers.edit");
        if(resolvePartyType(party)==="trader")requiredCapabilities=partyCapabilities("trader",type==="party-cash.post"?"cash-post":type==="party.delete"?"delete":type==="party.restore"?"restore":"edit");}
    }
    if(["party-cash.update","party-cash.void"].includes(type)){
      const database=await getDatabase(),document=await database.collection("documents").findOne({id:text(body.documentId),kind:"payment"});
      const party=document?.partyId?await database.collection("parties").findOne({id:String(document.partyId)}):null;
      if(party){const supplier=resolvePartyType(party)==="supplier",editing=type==="party-cash.update";capability=supplier?(editing?"suppliers.pay.edit":"suppliers.pay.delete"):(editing?"customers.collect.edit":"customers.collect.delete");
        if(resolvePartyType(party)==="trader")requiredCapabilities=partyCapabilities("trader",editing?"cash-edit":"cash-delete");}
    }
    if(type==="legacy-party-document.void"){
      const database=await getDatabase(),document=await database.collection("documents").findOne({id:text(body.documentId),kind:{$in:["payment","settlement","offset"]}});
      const party=document?.partyId?await database.collection("parties").findOne({id:String(document.partyId)}):null;
      const historical=!party&&document?.partyId?await database.collection("documents").findOne({partyId:String(document.partyId),kind:{$in:["purchase","sale","decant-purchase","decant-sale"]}}):null;
      if(party){capability=resolvePartyType(party)==="supplier"?"suppliers.pay.delete":"customers.collect.delete";
        if(resolvePartyType(party)==="trader")requiredCapabilities=partyCapabilities("trader","cash-delete");}
      else if(historical)capability=["purchase","decant-purchase"].includes(String(historical.kind))?"suppliers.pay.delete":"customers.collect.delete";
      else{
        const principal=await getPrincipalFromRequest(request);
        capability=hasCapability(principal,"suppliers.pay.delete")?"suppliers.pay.delete":"customers.collect.delete";
      }
    }
    if(["party-opening.post","party-opening.update","party-opening.void"].includes(type)){
      const database=await getDatabase(),document=type==="party-opening.post"?null:await database.collection("documents").findOne({id:text(body.documentId),kind:"party-opening"});
      const partyId=type==="party-opening.post"?text(body.partyId):text(document?.partyId);
      const party=partyId?await database.collection("parties").findOne({id:partyId}):null;
      if(party&&resolvePartyType(party)==="trader")requiredCapabilities=partyCapabilities("trader","opening");
    }
    const capabilities=requiredCapabilities??(capability?[capability]:[]);
    if(!capabilities.length)return Response.json({error:"العملية غير مدعومة"},{status:400});
    for(const required of capabilities){const denied=await requireCapability(request,required);if(denied)return denied;}
    if((type==="party.create"||type==="trader.create")&&body.opening!==undefined){const openingDenied=await requireCapability(request,"party.opening.manage");if(openingDenied)return openingDenied;}
    if((type==="product.update"&&body.replaceOpeningStock===true)||(type==="product.create"&&Number(body.openingStock??0)>0)){const stockDenied=await requireCapability(request,"warehouses.adjust");if(stockDenied)return stockDenied;}
    if (!validSameOrigin(request)) return Response.json({ error: "طلب غير صالح" }, { status: 403 });
    const idempotencyKey = text(request.headers.get("Idempotency-Key"));
    if (!idempotencyKey || idempotencyKey.length > 200) return Response.json({ error: "مفتاح العملية مطلوب" }, { status: 400 });
    const fingerprint = Buffer.from(await crypto.subtle.digest("SHA-256", new TextEncoder().encode(JSON.stringify(body)))).toString("hex");
    const db = await getDatabase(), receipts = db.collection("commandReceipts"), prior = await receipts.findOne({ _id: idempotencyKey as never });
    if(db.native.prepare("SELECT 1 FROM sqlite_master WHERE type='table' AND name='v7_mirror_backup'").get()&&db.native.prepare("SELECT 1 FROM v7_mirror_backup WHERE phase IN ('frozen','ack')").get())return Response.json({error:"Mirror restore pending"},{status:409});
    if (prior) {
      if (prior.fingerprint !== fingerprint) return Response.json({ error: "مفتاح العملية مستخدم لطلب مختلف" }, { status: 409 });
      if (prior.status === "committed") return Response.json(prior.result);
      return Response.json({ error: "العملية قيد التنفيذ" }, { status: 409 });
    }
    const activityPrincipal=await getPrincipalFromRequest(request);if(!activityPrincipal)return Response.json({error:"غير مصرح"},{status:401});
    if (request.headers.get("X-Invoice-Date-Review") === "prepare") {
      return await prepareInvoiceReview(db, request, body, idempotencyKey, fingerprint);
    }
    const review = consumeInvoiceReview(request, idempotencyKey, fingerprint);
    let result: unknown = "", response: unknown;
    try {
      admission.assertCanMutate();
      await db.transaction(async session => {
        admission.assertCanMutate();
        await receipts.insertOne({ _id: idempotencyKey as never, commandType: type, fingerprint, status: "processing", createdAt: new Date() }, { session });
        await db.collection("auditEvents").insertOne({ id: id("audit"), action: type, status: "started", createdAt: new Date() }, { session });
        const activity=await beginActivity(db,type,body,activityActor(activityPrincipal));
        result = await execute(db, session, body, review);
        response = typeof result === "object" && result ? result : { id: result };
        await finishActivity(db,activity,result);
        await db.collection("auditEvents").insertOne({ id: id("audit"), action: type, entityId: typeof result === "object" && result ? (result as { id?: unknown }).id : result, status: "committed", createdAt: new Date() }, { session });
        await receipts.updateOne({ _id: idempotencyKey as never }, { $set: { status: "committed", result: response, committedAt: new Date() } }, { session });
      });
    } catch (error) {
      if ((error as { code?: number }).code === 11000) {
        const duplicate = await receipts.findOne({ _id: idempotencyKey as never });
        if (duplicate?.fingerprint !== fingerprint) return Response.json({ error: "مفتاح العملية مستخدم لطلب مختلف" }, { status: 409 });
        if (duplicate?.status === "committed") return Response.json(duplicate.result);
        return Response.json({ error: "العملية قيد التنفيذ" }, { status: 409 });
      }
      throw error;
    }
    log("info", "api.command.completed", { commandType: type, entityId: result });
    return Response.json(response);
  } catch (error) {
    const response = serializeBusinessError(error);
    log("error", "api.command.failed", { commandType: type, error });
    return Response.json(response.body, { status: response.status });
  }
}
