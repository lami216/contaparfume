import type { SqliteDatabase } from "./sqlite.ts";
import { MIDNIGHT, validDayCutoff } from "./shop-day.ts";

export const SHOP_DAY_SETTINGS_ID = "shop-day-settings";
export async function getDayCutoff(db: SqliteDatabase) {
  const value = await db.collection("appSettings").findOne({ _id: SHOP_DAY_SETTINGS_ID });
  return validDayCutoff(value?.dayCutoff) ? value.dayCutoff : MIDNIGHT;
}

export async function saveDayCutoff(db: SqliteDatabase, dayCutoff: unknown) {
  if (!validDayCutoff(dayCutoff)) throw Object.assign(new Error("وقت انتهاء اليوم المحاسبي غير صالح"), { status: 400 });
  await db.collection("appSettings").updateOne({ _id: SHOP_DAY_SETTINGS_ID },
    { $set: { dayCutoff, schemaVersion: 1, updatedAt: new Date() } }, { upsert: true });
  return { id: SHOP_DAY_SETTINGS_ID, dayCutoff };
}
