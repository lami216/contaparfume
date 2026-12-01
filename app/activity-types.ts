export type ActivityEntityType = "document" | "product" | "product-category" | "party" | "employee" | "owner" | "warehouse" | "payment-account" | "expense-category" | "user" | "settings" | "backup" | "import" | "session";
export type ActivityActor = { type: "owner" | "user" | "local" | "system"; id?: string; name: string };
export type ActivityValues = Record<string, unknown>;
export type ActivityChange = { entityType: ActivityEntityType; entityId: string; before: ActivityValues | null; after: ActivityValues | null };
export type ActivityRow = { id: string; sequence: number; recordedAt: string; action: string; entityType: ActivityEntityType; entityId: string; reference: string; documentKind?: string; actor: ActivityActor; origin: "live" | "system" | "imported"; reason?: string; businessDate?: string; changes: ActivityChange[] };
export type ActivityResult = { rows: ActivityRow[]; total: number; page: number; pageSize: number; nextCursor: number; through: number; actions: string[]; actors: ActivityActor[] };
