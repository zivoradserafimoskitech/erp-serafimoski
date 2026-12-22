import { z } from "zod";
import { eq } from "drizzle-orm";
// PostgreSQL compat
import { createRouter, publicQuery } from "./middleware";
import { getDb, getPool } from "./queries/connection";
import { companySettings, units, unitConversions } from "@db/schema";

export const settingsRouter = createRouter({
  nextDocNumber: publicQuery
    .input(z.object({ kind: z.enum(["quote","workOrder","deliveryNote","proforma","incomingInvoice","receipt","invoice","creditNote","transfer","count","order","po"]) }))
    .query(async ({ input }) => {
      const { peekNextDocNumber } = await import("./counters-helper");
      return peekNextDocNumber(input.kind);
    }),

  // ===== COMPANY SETTINGS =====
  settingsGet: publicQuery.query(async () => {
    const db = getDb();
    const result = await db.select().from(companySettings);
    if (!result[0]) return null;
    // Паролата за е-пошта не смее да стигне до прелистувачот (ја чита само серверот)
    const { emailPassword, smtpPassword, ...safe } = result[0] as any;
    return { ...safe, emailPasswordSet: !!emailPassword, smtpPasswordSet: !!smtpPassword };
  }),

  settingsUpsert: publicQuery
    .input(z.object({
      name: z.string().min(1),
      address: z.string().optional(),
      edb: z.string().min(1),
      embs: z.string().optional(),
      bankName: z.string().optional(),
      bankAccount: z.string().optional(),
      phone: z.string().optional(),
      email: z.preprocess((v) => (v === "" ? undefined : v), z.preprocess((v) => (v === "" ? undefined : v), z.string().email().optional())),
      logoUrl: z.string().optional(),
      defaultVatRate: z.string().default("18"),
      valuationMethod: z.enum(["weighted_average", "fifo"]).default("weighted_average"),
      currency: z.string().default("MKD"),
      timezone: z.string().default("Europe/Skopje"),
      cutKerfMm: z.string().optional(),
      minRemnantMm: z.string().optional(),
      nameEn: z.string().optional(),
      addressEn: z.string().optional(),
      iban: z.string().optional(),
      swift: z.string().optional(),
      bankNameEn: z.string().optional(),
      bankAddress: z.string().optional(),
      smtpHost: z.string().optional(),
      smtpPort: z.number().int().optional(),
      smtpSecure: z.number().int().optional(),
      smtpUser: z.string().optional(),
      smtpPassword: z.string().optional(),
      smtpFrom: z.string().optional(),
      accountantEmail: z.preprocess((v) => (v === "" ? null : v), z.string().email().nullable().optional()),
    }))
    .mutation(async ({ input }) => {
      const db = getDb();
      if (!input.smtpPassword) delete (input as any).smtpPassword;
      const existing = await db.select().from(companySettings);
      if (existing.length === 0) {
        await db.insert(companySettings).values(input as any);
      } else {
        await db.update(companySettings).set(input as any).where(eq(companySettings.id, existing[0].id));
      }
      return { success: true };
    }),

  // Е-пошта на сметководителот — се памти од прозорецот „Прати до сметководител“
  accountantEmailSet: publicQuery
    .input(z.object({ email: z.string().email() }))
    .mutation(async ({ input }) => {
      await getPool().query(`UPDATE company_settings SET accountant_email = $1, updated_at = now()`, [input.email]);
      return { success: true };
    }),

  // ===== UNITS =====
  unitList: publicQuery.query(async () => {
    const db = getDb();
    return await db.select().from(units).orderBy(units.name);
  }),

  unitCreate: publicQuery
    .input(z.object({
      code: z.string().min(1),
      name: z.string().min(1),
      nameMk: z.string().optional(),
      category: z.enum(["weight", "length", "area", "volume", "piece", "time", "other"]).default("other"),
    }))
    .mutation(async ({ input }) => {
      const db = getDb();
      await db.insert(units).values(input as any);
      return { success: true };
    }),

  unitDelete: publicQuery
    .input(z.object({ id: z.number() }))
    .mutation(async ({ input }) => {
      const db = getDb();
      const { assertNoLinks } = await import("./delete-guard");
      await assertNoLinks("Единицата", input.id, [
        { label: "претворања", sql: `SELECT 1 FROM unit_conversions WHERE from_unit_id = $1 OR to_unit_id = $1` },
      ], "Прво избришете ги претворањата што ја користат.");
      await db.delete(units).where(eq(units.id, input.id));
      return { success: true };
    }),

  // ===== UNIT CONVERSIONS =====
  conversionList: publicQuery.query(async () => {
    const db = getDb();
    return await db.select().from(unitConversions).orderBy(unitConversions.id);
  }),

  conversionCreate: publicQuery
    .input(z.object({
      fromUnitId: z.number(),
      toUnitId: z.number(),
      factor: z.string(),
      materialType: z.string().optional(),
      description: z.string().optional(),
    }))
    .mutation(async ({ input }) => {
      const db = getDb();
      await db.insert(unitConversions).values(input as any);
      return { success: true };
    }),

  conversionDelete: publicQuery
    .input(z.object({ id: z.number() }))
    .mutation(async ({ input }) => {
      const db = getDb();
      await db.delete(unitConversions).where(eq(unitConversions.id, input.id));
      return { success: true };
    }),
});
