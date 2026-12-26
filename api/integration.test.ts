// Интеграциски тест на целиот тек, на вистинска Postgres база.
// Се извршува САМО со TEST_DATABASE_URL (посебна празна база) — никогаш врз продукција:
//   TEST_DATABASE_URL=postgres://user:pass@localhost:5432/erp_test npm test
import { afterAll, beforeAll, describe, expect, it } from "vitest";

const url = process.env.TEST_DATABASE_URL;

describe.skipIf(!url)("целосен тек (интеграциски)", () => {
  let caller: any;
  const today = new Date().toISOString().slice(0, 10);
  const ids: Record<string, number> = {};

  beforeAll(async () => {
    process.env.DATABASE_URL = url;
    process.env.DATABASE_SSL = "false";
    delete process.env.APP_PASSWORD;
    // Интеграциските тестови користат createCaller со actor; отвори ја капијата експлицитно.
    process.env.DISABLE_USER_GATE = "true";
    process.env.DISABLE_AUTO_LEDGER = "true"; // тестот сам ја повикува синхронизацијата и ги брои промените
    const { getPool } = await import("./queries/connection");
    const pool = getPool();
    // празна база: избриши ја шемата и создај ја одново
    await pool.query("DROP SCHEMA public CASCADE; CREATE SCHEMA public;");
    const { getInitSql } = await import("./init-db-sql");
    for (const stmt of getInitSql()) {
      try { await pool.query(stmt); } catch (e: any) { if (!["42P07", "42710", "42701"].includes(e.code)) throw new Error(`${e.message}\n${stmt.slice(0, 200)}`); }
    }
    const { appRouter } = await import("./router");
    caller = appRouter.createCaller({ req: new Request("http://test"), resHeaders: new Headers(), actor: { id: null, name: "test", role: "admin" } } as any);
  });

  it("магацин, материјал и приемница", async () => {
    await caller.warehouse.warehouseCreate({ code: "M1", name: "Магацин", type: "raw_materials" });
    ids.wh = (await caller.warehouse.warehouseList())[0].id;
    ids.mat = (await caller.storage.materialCreate({ name: "Лим 3мм", code: "L3", type: "steel_sheet", unit: "kg" })).id;
    await caller.procurement.supplierCreate({ name: "Челик" });
    ids.sup = (await caller.procurement.supplierList())[0].id;
    const rc = await caller.accounting.receiptCreate({ receiptNumber: "ПР-001/2026", supplierId: ids.sup, warehouseId: ids.wh, receiptDate: today,
      items: [{ materialId: ids.mat, quantity: "1000", unit: "kg", unitPrice: "60", totalPrice: "60000" }] });
    await caller.storage.processReceipt({ receiptId: rc.id, warehouseId: ids.wh, items: [{ materialId: ids.mat, quantity: "1000", unitPrice: "60", totalPrice: "60000" }] });
    const m = (await caller.storage.materialList()).find((x: any) => x.id === ids.mat);
    expect(Number(m.currentStock)).toBe(1000);
    // двојно потврдување не смее двапати да ја зголеми залихата
    await expect(caller.storage.processReceipt({ receiptId: rc.id, warehouseId: ids.wh, items: [{ materialId: ids.mat, quantity: "1000", unitPrice: "60", totalPrice: "60000" }] })).rejects.toThrow(/веќе потврдена/);
    await expect(caller.accounting.receiptDelete({ id: rc.id })).rejects.toThrow(/не може да се брише/);
  });

  it("приемница во нацрт се менува, потврдена не", async () => {
    const r = await caller.accounting.receiptCreate({ receiptNumber: "ПР-050/2026", warehouseId: ids.wh, receiptDate: today });
    await expect(caller.storage.processReceipt({ receiptId: r.id, warehouseId: ids.wh, items: [] })).rejects.toThrow(/нема ставки/);
    await caller.accounting.receiptEdit({ id: r.id, receiptNumber: "ПР-050/2026", supplierId: ids.sup, warehouseId: ids.wh, receiptDate: today,
      items: [{ materialId: ids.mat, quantity: "5", unit: "kg", unitPrice: "60", totalPrice: "300" }] });
    const full = await caller.accounting.receiptById({ id: r.id });
    expect(full.items).toHaveLength(1);
    expect(Number(full.totalAmount)).toBe(300);
    await caller.storage.processReceipt({ receiptId: r.id, warehouseId: ids.wh, items: [] });
    await expect(caller.accounting.receiptEdit({ id: r.id, receiptNumber: "ПР-050/2026", warehouseId: ids.wh, receiptDate: today, items: [] })).rejects.toThrow(/Само приемница во нацрт/);
    await caller.storage.transactionCreate({ materialId: ids.mat, warehouseId: ids.wh, type: "adjustment", quantity: "1000" });
  });

  it("набавна нарачка → приемница по нарачка → делумен и целосен прием", async () => {
    const po = await caller.procurement.poCreate({ poNumber: "НН-001/2026", supplierId: ids.sup, items: [{ materialId: ids.mat, description: "Лим", quantity: "100", unitPrice: "60", totalPrice: "6000" }] });
    const r1 = await caller.accounting.receiptCreate({ receiptNumber: "ПР-010/2026", poId: po.id, warehouseId: ids.wh, receiptDate: today,
      items: [{ materialId: ids.mat, quantity: "40", unit: "kg", unitPrice: "60", totalPrice: "2400" }] });
    await caller.storage.processReceipt({ receiptId: r1.id, warehouseId: ids.wh, items: [{ materialId: ids.mat, quantity: "40", unitPrice: "60", totalPrice: "2400" }] });
    let d = await caller.procurement.poById({ id: po.id });
    expect(d.status).toBe("partial");
    expect(Number(d.items[0].receivedQuantity)).toBe(40);
    const rcRow = (await caller.accounting.receiptList({})).find((r: any) => r.id === r1.id);
    expect(rcRow.status).toBe("confirmed");
    expect(Number(rcRow.supplierId)).toBe(ids.sup); // добавувачот доаѓа од нарачката
    const r2 = await caller.accounting.receiptCreate({ receiptNumber: "ПР-011/2026", poId: po.id, warehouseId: ids.wh, receiptDate: today,
      items: [{ materialId: ids.mat, quantity: "60", unit: "kg", unitPrice: "60", totalPrice: "3600" }] });
    await caller.storage.processReceipt({ receiptId: r2.id, warehouseId: ids.wh, items: [{ materialId: ids.mat, quantity: "60", unitPrice: "60", totalPrice: "3600" }] });
    d = await caller.procurement.poById({ id: po.id });
    expect(d.status).toBe("received");
    expect(Number(d.items[0].receivedQuantity)).toBe(100);
    // по примена роба: не се враќа во нацрт/откажана, ставките не се менуваат
    await expect(caller.procurement.poUpdate({ id: po.id, status: "draft" })).rejects.toThrow(/примена роба/);
    await expect(caller.procurement.poItemCreate({ purchaseOrderId: po.id, materialId: ids.mat, description: "Лим", quantity: "1", unitPrice: "60", totalPrice: "60" })).rejects.toThrow(/не се менуваат/);
    // нова нарачка: „Примена“ рачно без приемница не оди; ставка → износот се пресметува одново
    const po2 = await caller.procurement.poCreate({ poNumber: "НН-002/2026", supplierId: ids.sup, items: [{ materialId: ids.mat, description: "Лим", quantity: "10", unitPrice: "60", totalPrice: "600" }] });
    await expect(caller.procurement.poUpdate({ id: po2.id, status: "received" })).rejects.toThrow(/нема примена роба/);
    await expect(caller.procurement.poCreate({ poNumber: "НН-002/2026", supplierId: ids.sup })).rejects.toThrow(/веќе постои/);
    await caller.procurement.poItemCreate({ purchaseOrderId: po2.id, materialId: ids.mat, description: "Лим 2", quantity: "5", unitPrice: "60", totalPrice: "300" });
    expect(Number((await caller.procurement.poById({ id: po2.id })).totalAmount)).toBe(900);
    const it2 = (await caller.procurement.poById({ id: po2.id })).items.find((i: any) => i.description === "Лим 2");
    await caller.procurement.poItemDelete({ id: it2.id });
    expect(Number((await caller.procurement.poById({ id: po2.id })).totalAmount)).toBe(600);
    await caller.procurement.poUpdate({ id: po2.id, status: "cancelled" });
    // залихата назад на 1000 за следните тестови
    await caller.storage.transactionCreate({ materialId: ids.mat, warehouseId: ids.wh, type: "adjustment", quantity: "1000" });
  });

  it("понуда → нарачка → налог → издавање (без двојно издавање) → трошок", async () => {
    await caller.customers.customerCreate({ name: "Клиент" });
    ids.cust = (await caller.customers.customerList({}))[0].id;
    const q = await caller.quotation.quotationCreate({ quoteNumber: "ПО-001/2026", customerId: ids.cust, subtotal: "10000", vatAmount: "1800", totalAmount: "11800",
      items: [{ itemType: "material", referenceId: ids.mat, description: "Лим", quantity: "100", unit: "kg", unitPrice: "100", totalPrice: "10000", unitCost: "60", totalCost: "6000" }] });
    await caller.quotation.quotationUpdate({ id: q.id, status: "accepted" });
    const conv = await caller.quotation.quotationConvert({ quotationId: q.id, orderNumber: "НАР-001/2026" });
    await caller.production.orderFromChain({ orderId: conv.orderId });
    ids.wo = (await caller.production.workOrderList({}))[0].id;
    await caller.production.woMaterialCreate({ workOrderId: ids.wo, materialId: ids.mat, quantity: "20" });
    const wom = (await caller.production.workOrderById({ id: ids.wo })).materials[0];
    // резервирано пред издавање
    const before = (await caller.storage.materialList()).find((x: any) => x.id === ids.mat);
    expect(Number(before.reservedQty)).toBe(20);
    await caller.storage.issueMaterial({ materialId: ids.mat, warehouseId: ids.wh, quantity: "20", sourceDocType: "work_order", sourceDocId: ids.wo, woMaterialId: wom.id });
    await expect(caller.storage.issueMaterial({ materialId: ids.mat, warehouseId: ids.wh, quantity: "20", sourceDocType: "work_order", sourceDocId: ids.wo, woMaterialId: wom.id }))
      .rejects.toThrow(/веќе издаден/);
    const after = (await caller.storage.materialList()).find((x: any) => x.id === ids.mat);
    expect(Number(after.currentStock)).toBe(980);
    expect(Number(after.reservedQty)).toBe(0);
    await caller.production.operationCreate({ workOrderId: ids.wo, operation: "cutting_laser", sequence: 1, estimatedTime: "2", costRate: "1000" });
    const cost = await caller.production.workOrderUpdateCost({ id: ids.wo });
    expect(Number(cost.totalCost)).toBeCloseTo(2000 + 20 * 60, 0);
  });

  it("распоред закажува отворени операции", async () => {
    const r = await caller.ops.scheduleAuto({ from: "2026-10-05" });
    expect(r.scheduled).toBeGreaterThan(0);
  });

  it("испратница и фактура од налог (порано паѓаа)", async () => {
    await caller.production.workOrderUpdate({ id: ids.wo, status: "completed", producedQty: "1", producedUnit: "ком" });
    const dn = await caller.production.workOrderToDeliveryNote({ workOrderId: ids.wo });
    expect(dn.dnNumber).toMatch(/^ИС-\d{3}\/\d{4}$/);
    // налог за цела нарачка: на испратницата се ставките од нарачката (опис, количина, единица, цена), нарачката е испорачана
    const dnFull: any = await caller.accounting.deliveryNoteById({ id: dn.id });
    expect(dnFull.items).toHaveLength(1);
    expect(dnFull.items[0]).toMatchObject({ description: "Лим", unit: "kg" });
    expect(Number(dnFull.items[0].quantity)).toBe(100);
    expect(Number(dnFull.items[0].unitPrice)).toBe(100);
    expect(dnFull.items[0].orderItemId).toBeTruthy();
    const next = await caller.settings.nextDocNumber({ kind: "deliveryNote" });
    expect(next).not.toBe(dn.dnNumber);
    const inv = await caller.production.workOrderToInvoice({ workOrderId: ids.wo });
    const full = await caller.accounting.invoiceById({ id: inv.id });
    expect(full.invoiceType).toBe("standard");
    expect(Number(full.subtotal)).toBe(10000); // цената од нарачката, не трошок + маржа
    await expect(caller.production.workOrderToInvoice({ workOrderId: ids.wo })).rejects.toThrow(/веќе постои фактура/);
    ids.inv = inv.id;
  });

  it("главна книга: книжење, рамнотежа, благајна, ДДВ", async () => {
    // нацрт не се издава со промена на статус — само со „Издади“ (број, датум, ставки)
    await expect(caller.accounting.invoiceUpdate({ id: ids.inv, status: "issued" })).rejects.toThrow(/Издади/);
    const iss = await caller.accounting.invoiceIssue({ id: ids.inv });
    expect(iss.invoiceNumber).toMatch(/^\d{3}\/\d{4}$/);
    await expect(caller.accounting.invoiceUpdate({ id: ids.inv, status: "draft" })).rejects.toThrow(/не се враќа во нацрт/);
    await caller.accounting.incomingInvoiceCreate({ supplierInvoiceNumber: "F-1", supplierId: ids.sup, receivedDate: today, issueDate: today, subtotal: "60000", vatAmount: "10800", totalAmount: "70800" });
    await caller.finance.cashCreate({ txDate: today, direction: "in", amount: 1000, invoiceId: ids.inv });
    // благајната го менува статусот и салдото исто како банката
    expect((await caller.accounting.invoiceById({ id: ids.inv }))?.status).toBe("partial");
    await caller.accounting.invoiceUpdate({ id: ids.inv, status: "sent" });
    expect((await caller.accounting.invoiceById({ id: ids.inv }))?.status).toBe("partial");
    await expect(caller.accounting.invoiceDelete({ id: ids.inv })).rejects.toThrow(/благајнички/);
    const pr = await caller.accounting.payablesReceivables();
    expect(Number(pr.totalReceivables)).toBe(10800);
    expect(Number(pr.totalPayables)).toBe(70800);
    const s1 = await caller.finance.ledgerSync();
    expect(s1.problems).toEqual([]);
    // фактура + влезна фактура + благајна + потрошен материјал (издавање за налогот) + 2 корекции на залиха (кусок)
    expect(s1.created).toBe(6);
    const s2 = await caller.finance.ledgerSync();
    expect(s2.created + s2.updated + s2.removed).toBe(0);
    const tb = await caller.finance.trialBalance({ from: "2000-01-01", to: "2100-01-01" });
    expect(tb.totals.debit).toBe(tb.totals.credit);
    expect(tb.accounts.find((a: any) => a.code === "400")?.closing ?? 0).toBeGreaterThan(0); // потрошен материјал
    expect(tb.accounts.find((a: any) => a.code === "469")?.closing ?? 0).toBeGreaterThan(0); // кусок
    const vat = await caller.finance.vatBooks({ from: "2000-01-01", to: "2100-01-01" });
    expect(vat.summary.outVat).toBe(1800);
    expect(vat.summary.inVat).toBe(10800);
    await caller.accounting.invoiceUpdate({ id: ids.inv, status: "cancelled" });
    const s3 = await caller.finance.ledgerSync();
    expect(s3.removed).toBeGreaterThanOrEqual(1);
  });

  it("добивка по нарачка", async () => {
    const r = await caller.ops.profitabilityReport({ from: "2000-01-01", to: "2100-01-01" });
    expect(r.rows).toHaveLength(1);
    expect(r.rows[0].actualCost).toBeGreaterThan(0);
    expect(r.rows[0].costSource).toBe("workorders");
    expect(r.totals.counted).toBe(1);
    expect(r.totals.profit).toBe(r.rows[0].profit);
  });

  it("извештај за сметководител: само книжени фактури, во денари, со име на партнер", async () => {
    const r = await caller.accounting.accountantReport({ startDate: "2000-01-01", endDate: "2100-01-01" });
    for (const i of r.outgoing.items as any[]) {
      expect(["draft", "cancelled"]).not.toContain(i.status);
      expect(["standard", "credit_note"]).toContain(i.invoiceType);
      expect(typeof i.customerName).toBe("string");
      expect(typeof i.totalMkd).toBe("number");
    }
    for (const i of r.incoming.items as any[]) {
      expect(i.status).not.toBe("cancelled");
      // скенот не се праќа во извештајот (тежок е) — само знак дали постои
      expect("fileUrl" in i).toBe(false);
      expect(typeof i.hasFile).toBe("boolean");
    }
    expect(r.incoming.vatGroups).toBeTypeOf("object");
    await caller.settings.accountantEmailSet({ email: "smetkovoditel@primer.mk" });
    expect((await caller.settings.settingsGet() as any)?.accountantEmail ?? "smetkovoditel@primer.mk").toBe("smetkovoditel@primer.mk");
    const vat = await caller.finance.vatBooks({ from: "2000-01-01", to: "2100-01-01" });
    expect(Number(r.vatRecapitulation.outgoingVat)).toBeCloseTo(vat.summary.outVat, 1);
    expect(Number(r.vatRecapitulation.incomingVat)).toBeCloseTo(vat.summary.inVat, 1);
  });

  it("материјал со движења не се брише (се деактивира); движење без материјал се отстранува заедно со налогот", async () => {
    const r: any = await caller.storage.materialDelete({ id: ids.mat });
    expect(r.deactivated).toBe(true);
    const { getPool } = await import("./queries/connection");
    const pool = getPool();
    expect((await pool.query(`SELECT is_active FROM materials WHERE id = $1`, [ids.mat])).rows[0]?.is_active).toBe("inactive");
    await pool.query(`UPDATE materials SET is_active = 'active' WHERE id = $1`, [ids.mat]);
    // старо движење чиј материјал бил избришан
    const mv = (await pool.query(`INSERT INTO inventory_transactions (material_id, warehouse_id, type, quantity, unit_cost, total_cost, created_at)
      VALUES (987654, $1, 'issue', -50, 855, 42750, '2026-07-17') RETURNING id`, [ids.wh])).rows[0].id;
    await caller.finance.ledgerSync();
    const j = await caller.finance.journalList({ from: "2026-07-01", to: "2026-07-31", limit: 50, offset: 0 });
    const e: any = j.entries.find((x: any) => x.sourceType === "stock_move" && x.sourceId === Number(mv));
    expect(e.description).toContain("избришан материјал #987654");
    expect(e.source.orphan).toBe(true);
    // вистинско движење (материјалот постои) не смее да се отстрани одовде
    const real = (await pool.query(`SELECT id FROM inventory_transactions WHERE material_id = $1 LIMIT 1`, [ids.mat])).rows[0].id;
    await expect(caller.finance.orphanStockMoveDelete({ moveId: Number(real) })).rejects.toThrow();
    const res = await caller.finance.orphanStockMoveDelete({ moveId: Number(mv) });
    expect(res.removed).toBeGreaterThanOrEqual(1);
    const j2 = await caller.finance.journalList({ from: "2026-07-01", to: "2026-07-31", limit: 50, offset: 0 });
    expect(j2.entries.some((x: any) => x.sourceId === Number(mv) && x.sourceType === "stock_move")).toBe(false);
  });

  it("терк: шема без износи, се зачувува под име и се користи за налог", async () => {
    await expect(caller.finance.terkSave({ name: "Само должи", lines: [{ account: "412", side: "D" }, { account: "130", side: "D" }] })).rejects.toThrow(/Должи и едно на Побарува/);
    await expect(caller.finance.terkSave({ name: "Лошо конто", lines: [{ account: "99999", side: "D" }, { account: "220", side: "P" }] })).rejects.toThrow(/Непостоечки/);
    const { id } = await caller.finance.terkSave({ name: "Закупнина", description: "месечна закупнина на хала",
      lines: [{ account: "412", side: "D", note: "закупнина" }, { account: "130", side: "D", note: "ДДВ 18%" }, { account: "220", side: "P" }] });
    await expect(caller.finance.terkSave({ name: "закупнина", lines: [{ account: "412", side: "D" }, { account: "220", side: "P" }] })).rejects.toThrow(/Веќе постои/);
    const list = await caller.finance.terkList();
    const t = list.find((x: any) => x.id === id)!;
    expect(t.lines.map((l: any) => `${l.account}${l.side}`)).toEqual(["412D", "130D", "220P"]);
    // измена: редоследот и страните се зачувуваат точно
    await caller.finance.terkSave({ id, name: "Закупнина", lines: [{ account: "220", side: "P" }, { account: "412", side: "D" }] });
    expect((await caller.finance.terkList()).find((x: any) => x.id === id)!.lines.map((l: any) => l.account)).toEqual(["220", "412"]);
    const r = await caller.finance.manualEntryCreate({ date: "2026-09-30", description: "Закупнина 09", templateName: "Закупнина",
      lines: [{ account: "412", debit: 10000, credit: 0 }, { account: "220", debit: 0, credit: 10000, partnerType: "supplier", partnerId: ids.sup }] });
    const j = await caller.finance.journalList({ from: "2026-09-30", to: "2026-09-30", search: r.number, limit: 5, offset: 0 });
    expect(j.entries[0].templateName).toBe("Закупнина");
    // партнер: на 220 без добавувач не смее; со добавувач влегува во „неплатено кон добавувачи“
    await expect(caller.finance.manualEntryCreate({ date: "2026-09-30", description: "Без партнер",
      lines: [{ account: "412", debit: 500, credit: 0 }, { account: "220", debit: 0, credit: 500 }] })).rejects.toThrow(/добавувач/);
    await expect(caller.finance.manualEntryCreate({ date: "2026-09-30", description: "Погрешен вид",
      lines: [{ account: "412", debit: 500, credit: 0 }, { account: "220", debit: 0, credit: 500, partnerType: "supplier", partnerId: 99999999 }] })).rejects.toThrow(/Непостоечки/);
    const before = (await caller.dashboard.stats()).kpi;
    const r2 = await caller.finance.manualEntryCreate({ date: "2026-09-30", description: "Закупнина 10", templateName: "Закупнина",
      lines: [{ account: "412", debit: 700, credit: 0 }, { account: "220", debit: 0, credit: 700, partnerType: "supplier", partnerId: ids.sup }] });
    const after = (await caller.dashboard.stats()).kpi;
    expect(after.payables).toBeCloseTo(before.payables + 700, 2);
    expect(after.manualPayables).toBeCloseTo(before.manualPayables + 700, 2);
    const jl = await caller.finance.journalList({ from: "2026-09-30", to: "2026-09-30", search: r2.number, limit: 5, offset: 0 });
    expect(jl.entries[0].lines.find((l: any) => l.account === "220")?.partner).toBeTruthy();
    await caller.finance.terkRemove({ id });
    expect((await caller.finance.terkList()).some((x: any) => x.id === id)).toBe(false);
    // налогот останува и по бришење на теркот
    expect((await caller.finance.journalList({ from: "2026-09-30", to: "2026-09-30", search: r.number, limit: 5, offset: 0 })).total).toBe(1);
  });

  it("плати: пресметка и книжење", async () => {
    await caller.hr.employeeUpsert({ fullName: "Марко Марковски", grossSalary: 60000 });
    await caller.hr.payrollCalculate({ period: "2026-09", params: { contributionRate: 28, incomeTaxRate: 10, personalExemption: 10000 } });
    const run = await caller.hr.payrollGet({ period: "2026-09" });
    expect(run.lines[0].net).toBe(39880);
    await caller.hr.payrollPost({ period: "2026-09", post: true });
    const tb = await caller.finance.trialBalance({ from: "2000-01-01", to: "2100-01-01" });
    expect(tb.accounts.find((a: any) => a.code === "420")?.debit).toBe(60000);
  });

  it("тек на нарачка со аванс: про-фактура → уплата → нарачка → налог → фактура → наплата, аванс се затвора", async () => {
    const q = await caller.quotation.quotationCreate({ quoteNumber: "ПО-050/2026", customerId: ids.cust, subtotal: "10000", vatAmount: "1800", totalAmount: "11800",
      paymentSchedule: JSON.stringify([{ percent: 50, when: "advance" }, { percent: 50, when: "on_delivery" }]),
      items: [{ itemType: "material", referenceId: ids.mat, description: "Лим", quantity: "100", unit: "kg", unitPrice: "100", totalPrice: "10000", unitCost: "60", totalCost: "6000" }] });
    let f = await caller.ops.dealFlow({ quotationId: q.id });
    expect(f.currentStage).toBe("quote");
    await caller.quotation.quotationUpdate({ id: q.id, status: "accepted" });
    f = await caller.ops.dealFlow({ quotationId: q.id });
    expect(f.currentStage).toBe("proforma");
    const pf = await caller.quotation.quotationToProforma({ quotationId: q.id, issueDate: today, vatRate: "18" });
    await caller.finance.cashCreate({ txDate: today, direction: "in", amount: 5900, invoiceId: pf.id });
    f = await caller.ops.dealFlow({ quotationId: q.id });
    expect(f.stages.find((s: any) => s.key === "advance").status).toBe("done");
    expect(f.currentStage).toBe("order");
    const conv = await caller.quotation.quotationConvert({ quotationId: q.id, orderNumber: "НАР-050/2026" });
    const link = await caller.ops.dealCreateWorkOrder({ quotationId: q.id });
    if (!link.linked) await caller.production.orderFromChain({ orderId: conv.orderId });
    f = await caller.ops.dealFlow({ quotationId: q.id });
    expect(f.currentStage).toBe("wo");
    const woId = f.stages.find((s: any) => s.key === "wo").refId;
    // телефон: издај друг материјал
    await caller.ops.floorIssue({ workOrderId: woId, materialId: ids.mat, quantity: 5, operator: "Марко" });
    const scan = await caller.production.woScanById({ id: woId });
    expect(scan.materials.some((m: any) => m.isActual === "actual" && Number(m.quantity) === 5)).toBe(true);
    await expect(caller.ops.floorIssue({ workOrderId: woId, materialId: ids.mat, quantity: 99999 })).rejects.toThrow(/залиха/);
    expect((await caller.production.woScanById({ id: woId })).materials).toHaveLength(1); // празниот ред е тргнат
    await caller.production.workOrderUpdate({ id: woId, status: "completed", producedQty: "1", producedUnit: "ком" });
    await caller.production.workOrderToDeliveryNote({ workOrderId: woId });
    const inv = await caller.production.workOrderToInvoice({ workOrderId: woId });
    await caller.accounting.invoiceIssue({ id: inv.id });
    await caller.finance.cashCreate({ txDate: today, direction: "in", amount: 5900, invoiceId: inv.id });
    expect((await caller.accounting.invoiceById({ id: inv.id }))?.status).toBe("paid");
    f = await caller.ops.dealFlow({ quotationId: q.id });
    expect(f.closed).toBe(true);
    // книжење: аванс 235 е затворен, купувачот 120 за оваа нарачка е на нула
    const s = await caller.finance.ledgerSync();
    expect(s.problems).toEqual([]);
    const tb = await caller.finance.trialBalance({ from: "2000-01-01", to: "2100-01-01" });
    expect(tb.accounts.find((a: any) => a.code === "235")?.closing ?? 0).toBe(0);
    expect(tb.totals.debit).toBe(tb.totals.credit);
    expect((await caller.ops.dealList({})).some((d: any) => d.quotationId === q.id)).toBe(false); // завршена -> не е во тек
  });

  it("влезна фактура: несигурно конто се прашува, одговорот се памети", async () => {
    const supId = (await caller.procurement.supplierCreate({ name: "Непознат Партнер ДОО" })).id;
    const inv = await caller.accounting.incomingInvoiceCreate({ supplierInvoiceNumber: "NP-1", supplierId: supId, receivedDate: today, subtotal: "100", vatAmount: "18", totalAmount: "118" });
    expect((await caller.accounting.incomingAccountReview()).some((r: any) => r.id === inv.id)).toBe(true);
    await caller.accounting.incomingInvoiceUpdate({ id: inv.id, expenseAccount: "413" });
    expect((await caller.accounting.incomingAccountReview()).some((r: any) => r.id === inv.id)).toBe(false);
    // следната фактура од истиот добавувач не прашува
    expect(await caller.accounting.incomingAccountSuggest({ supplierId: supId })).toMatchObject({ account: "413", sure: true });
    const evn = (await caller.procurement.supplierCreate({ name: "ЕВН Македонија" })).id;
    const e = await caller.accounting.incomingInvoiceCreate({ supplierInvoiceNumber: "E-1", supplierId: evn, receivedDate: today, subtotal: "100", vatAmount: "18", totalAmount: "118" });
    expect((await caller.accounting.incomingInvoiceById({ id: e.id }))?.expenseAccount).toBe("401");
    expect((await caller.accounting.incomingAccountReview()).some((r: any) => r.id === e.id)).toBe(false);
  });

  it("неусогласеност: налог -> клиент само, налог за доработка", async () => {
    const qi = await caller.ops.qualityCreate({ date: today, kind: "internal", title: "Погрешна мера на отвори", workOrderId: ids.wo });
    let row = (await caller.ops.qualityList()).find((r: any) => r.id === qi.id);
    expect(row.customerId).toBe(ids.cust); // клиентот од нарачката на налогот
    const rw = await caller.ops.qualityRework({ id: qi.id });
    row = (await caller.ops.qualityList()).find((r: any) => r.id === qi.id);
    expect(row).toMatchObject({ reworkWoId: rw.woId, reworkWoNumber: rw.woNumber, status: "in_progress" });
    const w = await caller.production.workOrderById({ id: rw.woId });
    expect(w.priority).toBe("high");
    await expect(caller.ops.qualityRework({ id: qi.id })).rejects.toThrow(/Веќе постои/);
    // врските може да се сменат
    await caller.ops.qualityUpdate({ id: qi.id, customerId: null });
    expect((await caller.ops.qualityList()).find((r: any) => r.id === qi.id).customerId).toBe(null);
    const opt = await caller.ops.qualityLinkOptions();
    expect(opt.wos.find((x: any) => x.id === ids.wo)?.customerId).toBe(ids.cust);
  });

  it("брзо пребарување", async () => {
    const hits = await caller.search.globalSearch({ q: "ПО-050" });
    expect(hits[0]).toMatchObject({ type: "Понуда", title: "ПО-050/2026" });
    expect((await caller.search.globalSearch({ q: "Лим" })).some((h: any) => h.type === "Материјал")).toBe(true);
  });

  it("потсетници: преглед", async () => {
    await caller.reminders.remindersSet({ enabled: true, bossEmail: "sef@test.mk", overdueToCustomer: true, overdueEveryDays: 7, quoteFollowupDays: 7, quoteFollowup: true, weekly: true, weeklyWeekday: 1, sendHour: 8 });
    const p = await caller.reminders.remindersPreview();
    expect(Array.isArray(p.overdue)).toBe(true);
    expect(p.weekly.woDone).toBeGreaterThanOrEqual(1);
  });
  // ───────── ревизија на финансиите ─────────
  it("ревизија: непрекината нумерација, бришење само нацрт, лимит на книжно одобрување", async () => {
    const { getPool } = await import("./queries/connection");
    const pool = getPool();
    const next = await caller.accounting.nextInvoiceNumber();
    const y = next.slice(-4);
    // предлогот не троши број (повеќе прашања = ист број)
    expect(await caller.accounting.nextInvoiceNumber()).toBe(next);
    await expect(caller.accounting.invoiceCreate({ invoiceNumber: "999/" + y, customerId: ids.cust, issueDate: `${y}-10-01`, status: "issued", subtotal: "100", vatAmount: "18", totalAmount: "118" })).rejects.toThrow(/по ред/);
    // нацрт не зема број од низата (го добива при издавање)
    const dr = await caller.accounting.invoiceCreate({ invoiceNumber: "999/" + y, customerId: ids.cust, issueDate: `${y}-10-01`, subtotal: "100", vatAmount: "18", totalAmount: "118" });
    expect(dr.invoiceNumber).toBe(`НАЦРТ-${dr.id}`);
    expect(await caller.accounting.nextInvoiceNumber()).toBe(next);
    await caller.accounting.invoiceDelete({ id: dr.id });
    const a = await caller.accounting.invoiceCreate({ invoiceNumber: next, customerId: ids.cust, issueDate: `${y}-10-01`, status: "issued", subtotal: "1000", vatRate: "18", vatAmount: "180", totalAmount: "1180" });
    // издадена фактура не се брише
    await expect(caller.accounting.invoiceDelete({ id: a.id })).rejects.toThrow(/не се брише/);
    // книжно одобрување: не повеќе од фактурираното
    const kn1 = await caller.accounting.nextCreditNoteNumber();
    await expect(caller.accounting.creditNoteCreate({ originalInvoiceId: a.id, creditNoteNumber: kn1, issueDate: `${y}-10-02`, subtotal: "1500", vatAmount: "270", totalAmount: "1770" })).rejects.toThrow(/најмногу/);
    await caller.accounting.creditNoteCreate({ originalInvoiceId: a.id, creditNoteNumber: kn1, issueDate: `${y}-10-02`, subtotal: "600", vatAmount: "108", totalAmount: "708" });
    const kn2 = await caller.accounting.nextCreditNoteNumber();
    expect(kn2).not.toBe(kn1);
    await expect(caller.accounting.creditNoteCreate({ originalInvoiceId: a.id, creditNoteNumber: kn2, issueDate: `${y}-10-02`, subtotal: "500", vatAmount: "90", totalAmount: "590" })).rejects.toThrow(/најмногу 400/);
    // нацрт што е последен број смее да се избрише; следниот број пак е истиот
    const n2 = await caller.accounting.nextInvoiceNumber();
    const d = await caller.accounting.invoiceCreate({ invoiceNumber: n2, customerId: ids.cust, issueDate: `${y}-10-03`, subtotal: "10", vatAmount: "1.8", totalAmount: "11.8" });
    await caller.accounting.invoiceDelete({ id: d.id });
    expect(await caller.accounting.nextInvoiceNumber()).toBe(n2);
    void pool;
  });

  it("ревизија: ДДВ проверка, ДДВ период и обратно оданочување", async () => {
    await expect(caller.accounting.incomingInvoiceCreate({ supplierInvoiceNumber: "MN-77", supplierId: ids.sup, receivedDate: "2026-10-01",
      subtotal: "3000", vatRate: "0", vatAmount: "540", totalAmount: "3540" })).rejects.toThrow(/не одговара/);
    // фактура од септември примена во октомври -> во октомвриската пријава
    const inc = await caller.accounting.incomingInvoiceCreate({ supplierInvoiceNumber: "SEP-1", supplierId: ids.sup, issueDate: "2026-09-28", receivedDate: "2026-10-03",
      subtotal: "1000", vatRate: "18", vatAmount: "180", totalAmount: "1180", expenseAccount: "413" });
    const sep = await caller.finance.vatBooks({ from: "2026-09-01", to: "2026-09-30" });
    const oct = await caller.finance.vatBooks({ from: "2026-10-01", to: "2026-10-31" });
    expect(sep.incoming.some((r: any) => r.id === inc.id)).toBe(false);
    expect(oct.incoming.some((r: any) => r.id === inc.id)).toBe(true);
    // обратно оданочување: 18% и во КИФ и во КУФ, книжење 130/230
    await expect(caller.accounting.incomingInvoiceCreate({ supplierInvoiceNumber: "RC-0", supplierId: ids.sup, receivedDate: "2026-10-04", reverseCharge: true,
      subtotal: "1000", vatRate: "18", vatAmount: "180", totalAmount: "1180" })).rejects.toThrow(/нема ДДВ/);
    const rc = await caller.accounting.incomingInvoiceCreate({ supplierInvoiceNumber: "RC-1", supplierId: ids.sup, receivedDate: "2026-10-04", reverseCharge: true,
      subtotal: "1000", vatRate: "18", vatAmount: "0", totalAmount: "1000", expenseAccount: "413" });
    const b = await caller.finance.vatBooks({ from: "2026-10-01", to: "2026-10-31" });
    expect(b.incoming.find((r: any) => r.id === rc.id)?.vatMkd).toBe(180);
    expect(b.outgoing.some((r: any) => r.reverseCharge && r.id === rc.id && r.vatMkd === 180)).toBe(true);
    await caller.finance.ledgerSync();
    const j = await caller.finance.journalList({ from: "2026-10-04", to: "2026-10-04", search: "RC-1", limit: 5, offset: 0 });
    const lines = j.entries[0].lines as any[];
    expect(lines.find(l => l.account === "130" && l.debit === 180)).toBeTruthy();
    expect(lines.find(l => l.account === "230" && l.credit === 180)).toBeTruthy();
  });

  it("ревизија: банка — секоја ставка се книжи, провизија, усогласување", async () => {
    const { getPool } = await import("./queries/connection");
    const pool = getPool();
    const st = (await pool.query(`INSERT INTO bank_statements (account_number, statement_no, statement_date, prev_balance, new_balance, currency)
      VALUES ('300000000000001', '77', '2026-10-05', 0, -30150, 'MKD') RETURNING id`)).rows[0].id;
    const tx = (await pool.query(`INSERT INTO bank_transactions (statement_id, account_number, tx_date, direction, amount, provision, counterparty_name, purpose, match_status, dedupe_key)
      VALUES ($1, '300000000000001', '2026-10-05', 'out', 30000, 150, 'Вработени', 'исплата на плата за септември', 'unmatched', 'test-pl-1') RETURNING id`, [st])).rows[0].id;
    const sug = await caller.bank.bankKindSuggest({ txId: tx });
    expect(sug?.suggestion?.key).toBe("salary");
    await caller.bank.bankPostToAccount({ txId: tx, accountCode: "240" });
    await caller.finance.ledgerSync();
    const j = await caller.finance.journalList({ from: "2026-10-05", to: "2026-10-05", limit: 20, offset: 0 });
    expect(j.entries.some((e: any) => e.sourceType === "bank_other" && e.lines.some((l: any) => l.account === "240" && l.debit === 30000))).toBe(true);
    expect(j.entries.some((e: any) => e.sourceType === "bank_fee" && e.lines.some((l: any) => l.account === "100" && l.credit === 150))).toBe(true);
    const rec = await caller.bank.bankReconcile();
    expect(rec.rows.find((r: any) => r.currency === "MKD")?.statement).toBe(-30150);
  });

  it("ревизија: аванс со ДДВ", async () => {
    await caller.finance.ledgerSync();
    const all = await caller.finance.journalList({ from: "2000-01-01", to: "2100-01-01", search: "Аванс по", limit: 50, offset: 0 });
    const e: any = all.entries[0];
    expect(e).toBeTruthy();
    // уплатата по про-фактура (домашна, 18%) се дели на 235 и 230
    expect(e.lines.some((l: any) => l.account === "230" && l.credit > 0)).toBe(true);
    const settle = await caller.finance.journalList({ from: "2000-01-01", to: "2100-01-01", search: "Затворање аванс", limit: 5, offset: 0 });
    if (settle.entries.length) expect((settle.entries[0] as any).lines.some((l: any) => l.account === "230" && l.debit > 0)).toBe(true);
  });

  it("ревизија: заклучен период — ништо не се менува, сторно, дневник", async () => {
    const { getPool } = await import("./queries/connection");
    const m = await caller.finance.manualEntryCreate({ date: "2026-09-20", description: "Проба за сторно", lines: [{ account: "449", debit: 100, credit: 0 }, { account: "103", debit: 0, credit: 100 }] });
    const sepInc = await caller.accounting.incomingInvoiceCreate({ supplierInvoiceNumber: "SEP-LOCK", supplierId: ids.sup, receivedDate: "2026-09-25",
      subtotal: "1000", vatRate: "18", vatAmount: "180", totalAmount: "1180", expenseAccount: "413" });
    await caller.finance.ledgerSync();
    await expect(caller.finance.periodLockSet({ date: "2099-01-01" })).rejects.toThrow(/иден/);
    await caller.finance.periodLockSet({ date: "2026-09-30", reason: "ДДВ пријава за септември" });
    await expect(caller.finance.manualEntryCreate({ date: "2026-09-15", description: "Во заклучен", lines: [{ account: "449", debit: 1, credit: 0 }, { account: "103", debit: 0, credit: 1 }] })).rejects.toThrow(/заклучен/);
    await expect(caller.accounting.incomingInvoiceCreate({ supplierInvoiceNumber: "LOCK-1", supplierId: ids.sup, receivedDate: "2026-09-02", subtotal: "100", vatRate: "18", vatAmount: "18", totalAmount: "118" })).rejects.toThrow(/заклучен/);
    await expect(caller.accounting.incomingInvoiceDelete({ id: sepInc.id })).rejects.toThrow(/заклучен/);
    const j = await caller.finance.journalList({ from: "2026-09-20", to: "2026-09-20", search: m.number, limit: 5, offset: 0 });
    const ent: any = j.entries[0];
    expect(ent.locked).toBe(true);
    await expect(caller.finance.manualEntryDelete({ id: ent.id })).rejects.toThrow(/заклучен/);
    // документ сменет директно во базата по заклучувањето: налогот останува, проблемот се пријавува
    await getPool().query(`UPDATE incoming_invoices SET subtotal = 2000, vat_amount = 360, total_amount = 2360 WHERE id = $1`, [sepInc.id]);
    const sync = await caller.finance.ledgerSync();
    expect(sync.problems.some((p: any) => /заклучувањето/.test(p.reason))).toBe(true);
    const sj = await caller.finance.journalList({ from: "2026-09-25", to: "2026-09-25", search: "SEP-LOCK", limit: 5, offset: 0 });
    expect((sj.entries[0] as any).lines.find((l: any) => l.account === "413")?.debit).toBe(1000);
    // сторно во отворен период
    const s = await caller.finance.manualEntryStorno({ id: ent.id, date: "2026-10-02" });
    await expect(caller.finance.manualEntryStorno({ id: ent.id, date: "2026-10-02" })).rejects.toThrow(/веќе сторниран/);
    const sl = await caller.finance.journalList({ from: "2026-10-02", to: "2026-10-02", search: s.number, limit: 5, offset: 0 });
    expect((sl.entries[0] as any).lines.find((l: any) => l.account === "449")?.credit).toBe(100);
    const log = await caller.finance.glAuditList({ search: s.number });
    expect(log.rows.some((r: any) => r.action === "storno")).toBe(true);
    expect((await caller.finance.glAuditList({})).rows.some((r: any) => r.action === "lock")).toBe(true);
    await caller.finance.periodLockSet({ date: null });
    await getPool().query(`UPDATE incoming_invoices SET subtotal = 1000, vat_amount = 180, total_amount = 1180 WHERE id = $1`, [sepInc.id]);
    await caller.finance.ledgerSync();
  });

  it("ревизија: fail-safe затворена капија; DISABLE_USER_GATE ја отвора; админ се најавува со код", async () => {
    const { gateActive, needsSetup, clearActorCache, resolveActor } = await import("./context");
    clearActorCache();
    // со DISABLE_USER_GATE=true (beforeAll) капијата е отворена
    expect(await gateActive()).toBe(false);
    expect((await resolveActor(null))?.role).toBe("admin");
    // без DISABLE_USER_GATE → затворено; без админ → needsSetup
    delete process.env.DISABLE_USER_GATE;
    clearActorCache();
    expect(await gateActive()).toBe(true);
    expect(await needsSetup()).toBe(true);
    expect(await resolveActor(null)).toBeUndefined();
    process.env.DISABLE_USER_GATE = "true";
    clearActorCache();
    const r: any = await caller.appUsers.appUsersCreate({ name: "Шеф", passcode: "tajna-1234", role: "admin" });
    delete process.env.DISABLE_USER_GATE;
    clearActorCache();
    expect(await needsSetup()).toBe(false);
    expect(await gateActive()).toBe(true);
    expect(await resolveActor(null)).toBeUndefined();
    expect((await resolveActor("tajna-1234"))?.name).toBe("Шеф");
    process.env.DISABLE_USER_GATE = "true";
    clearActorCache();
    await caller.appUsers.appUsersUpdate({ id: r.id, isActive: "inactive" });
    delete process.env.DISABLE_USER_GATE;
    clearActorCache();
    expect(await needsSetup()).toBe(true);
    process.env.DISABLE_USER_GATE = "true";
    clearActorCache();
  });
  it("ревизија (средно): залихи на производи, месечна амортизација, затворање година, ЕЦД", async () => {
    const { getPool } = await import("./queries/connection");
    const pool = getPool();
    // залихи: книжи се само промената
    await caller.finance.inventoryValuationSave({ date: "2026-08-31", wip: 5000, fg: 2000 });
    await caller.finance.inventoryValuationSave({ date: "2026-09-30", wip: 3000, fg: 2500 });
    await expect(caller.finance.inventoryValuationSave({ date: "2026-07-31", wip: 1, fg: 1 })).rejects.toThrow(/по ред/);
    await caller.finance.ledgerSync();
    const iv = await caller.finance.journalList({ from: "2026-09-30", to: "2026-09-30", search: "Залихи на производи", limit: 5, offset: 0 });
    const l = (iv.entries[0] as any).lines;
    expect(l.find((x: any) => x.account === "600")?.credit).toBe(2000);
    expect(l.find((x: any) => x.account === "630")?.debit).toBe(500);
    expect(l.find((x: any) => x.account === "490")?.debit).toBe(1500);
    // амортизација 2026: месечно 1/12
    await pool.query(`INSERT INTO depreciation_entries (asset_id, year, months, amount) VALUES (999001, 2026, 12, 12000)`);
    await caller.finance.ledgerSync();
    const dep = (await caller.finance.journalList({ from: "2026-01-01", to: "2026-12-31", search: "Амортизација", limit: 50, offset: 0 })).entries.filter((e: any) => e.sourceType === "depreciation_m");
    expect(dep.length).toBe(new Date().getMonth() + 1);
    expect((dep[0] as any).lines.find((x: any) => x.account === "430")?.debit).toBe(1000);
    await pool.query(`DELETE FROM depreciation_entries WHERE asset_id = 999001`);
    // затворање на 2025: приходи и расходи на 800
    await caller.finance.manualEntryCreate({ date: "2025-06-30", description: "Приход 2025", lines: [{ account: "103", debit: 5000, credit: 0 }, { account: "740", debit: 0, credit: 5000 }] });
    await caller.finance.manualEntryCreate({ date: "2025-06-30", description: "Трошок 2025", lines: [{ account: "449", debit: 2000, credit: 0 }, { account: "103", debit: 0, credit: 2000 }] });
    await expect(caller.finance.yearClose({ year: new Date().getFullYear() })).rejects.toThrow(/не е завршена/);
    await caller.finance.yearClose({ year: 2025 });
    const yc = await caller.finance.journalList({ from: "2025-12-31", to: "2025-12-31", search: "Затворање на 2025", limit: 5, offset: 0 });
    const yl = (yc.entries[0] as any).lines;
    expect(yl.find((x: any) => x.account === "800")?.credit).toBe(3000);
    expect(yl.find((x: any) => x.account === "740")?.debit).toBe(5000);
    const tb = await caller.finance.trialBalance({ from: "2026-01-01", to: "2026-12-31" });
    expect(tb.accounts.find((a: any) => a.code === "740")?.opening ?? 0).toBe(0);
    expect(tb.accounts.find((a: any) => a.code === "800")?.opening).toBe(-3000);
    await caller.finance.yearReopen({ year: 2025 });
    await caller.finance.ledgerSync();
    expect((await caller.finance.journalList({ from: "2025-12-31", to: "2025-12-31", search: "Затворање", limit: 5, offset: 0 })).total).toBe(0);
    // ЕЦД: извоз со 0% без декларација -> предупредување; со декларација -> чисто
    const next = await caller.accounting.nextInvoiceNumber();
    const ex = await caller.accounting.invoiceCreate({ invoiceNumber: next, customerId: ids.cust, issueDate: "2026-10-03", status: "issued", currency: "EUR", subtotal: "100", vatRate: "0", vatAmount: "0", totalAmount: "100" });
    await pool.query(`UPDATE customers SET country = 'Austria' WHERE id = $1`, [ids.cust]);
    let vb = await caller.finance.vatBooks({ from: "2026-10-01", to: "2026-10-31" });
    expect(vb.warnings.some((w: string) => w.includes(next) && /ЕЦД/.test(w))).toBe(true);
    await caller.accounting.invoiceUpdate({ id: ex.id, customsDeclaration: "MK0001-26-123", customsDate: "2026-10-03" });
    vb = await caller.finance.vatBooks({ from: "2026-10-01", to: "2026-10-31" });
    expect(vb.warnings.some((w: string) => w.includes(next) && /ЕЦД/.test(w))).toBe(false);
    await pool.query(`UPDATE customers SET country = NULL WHERE id = $1`, [ids.cust]);
  });

  it("безбедност: кодот само како хеш, сесии со рок, нов код ги одјавува уредите", async () => {
    const { getPool } = await import("./queries/connection");
    const pool = getPool();
    const auth = await import("./auth");
    const { resolveActor, clearActorCache } = await import("./context");
    // стар корисник со чист код (пред миграцијата) → се хешира при подигање
    await pool.query(`INSERT INTO app_users (name, passcode, role) VALUES ('Стар', '445566', 'operator')`);
    auth.resetAuth();
    await auth.ensureAuthReady();
    const stored = (await pool.query(`SELECT passcode, passcode_hint FROM app_users WHERE name = 'Стар'`)).rows[0];
    expect(stored.passcode.startsWith("s2$")).toBe(true);
    expect(stored.passcode).not.toContain("445566");
    expect(stored.passcode_hint).toBe("••••66");
    clearActorCache();
    expect((await resolveActor("445566"))?.name).toBe("Стар");

    // нов корисник: во базата нема чист код; листата не го враќа
    const u: any = await caller.appUsers.appUsersCreate({ name: "Магационер", passcode: "778899", role: "operator" });
    const raw = (await pool.query(`SELECT passcode FROM app_users WHERE id = $1`, [u.id])).rows[0].passcode;
    expect(raw).not.toBe("778899");
    const list: any[] = await caller.appUsers.appUsersList();
    expect(JSON.stringify(list)).not.toContain("778899");
    expect(list.find((x) => x.id === u.id).passcodeHint).toBe("••••99");
    await expect(caller.appUsers.appUsersCreate({ name: "Дупликат", passcode: "778899" })).rejects.toThrow(/друг корисник/);

    // сесија: токен (не кодот), во базата само хеш на токенот
    const actor = await auth.actorFromCode("778899");
    const token = await auth.createSession(actor!, { ip: "1.2.3.4" });
    expect(token.startsWith("st_")).toBe(true);
    expect((await pool.query(`SELECT COUNT(*)::int AS n FROM app_sessions WHERE token_hash = $1`, [token])).rows[0].n).toBe(0);
    clearActorCache();
    expect((await resolveActor(token))?.name).toBe("Магационер");
    // истечена сесија не важи
    await pool.query(`UPDATE app_sessions SET expires_at = now() - interval '1 minute' WHERE user_id = $1`, [u.id]);
    clearActorCache();
    expect(await resolveActor(token)).toBeUndefined();
    // нов код → стариот не важи, сесиите се бришат
    const t2 = await auth.createSession(actor!, {});
    const r: any = await caller.appUsers.appUsersResetCode({ id: u.id });
    expect(r.code).toMatch(/^\d{6}$/);
    clearActorCache();
    expect(await resolveActor(t2)).toBeUndefined();
    expect(await resolveActor("778899")).toBeUndefined();
    expect((await resolveActor(r.code))?.name).toBe("Магационер");
    // одјава
    const t3 = await auth.createSession({ id: u.id, name: "Магационер", role: "operator" }, {});
    await auth.deleteSession(t3);
    clearActorCache();
    expect(await resolveActor(t3)).toBeUndefined();
    // погрешни обиди → пауза
    auth._resetLoginLimits();
    for (let i = 0; i < 5; i++) auth.loginFailed("9.9.9.9");
    expect(auth.loginWait("9.9.9.9")).toBeGreaterThan(0);
    expect(auth.loginWait("8.8.8.8")).toBe(0);
  });

  it("бекап: доследна копија, проверка во привремена шема, враќање", async () => {
    const { getPool } = await import("./queries/connection");
    const pool = getPool();
    const bk = await import("./backup");
    const before = Number((await pool.query(`SELECT COUNT(*)::int AS n FROM invoices`)).rows[0].n);
    const custName = (await pool.query(`SELECT name FROM customers WHERE id = $1`, [ids.cust])).rows[0].name;
    const { gz, summary } = await bk.backupToBuffer();
    expect(summary.tables).toBeGreaterThan(30);
    expect(gz[0]).toBe(0x1f);
    const { header, data } = bk.parseBackup(gz);
    expect(header.tables.find((t) => t.name === "invoices")!.rows).toBe(before);
    expect(data.has("app_sessions")).toBe(false);

    const chk = await bk.checkRestore(gz);
    expect(chk.problems).toEqual([]);
    expect(chk.ok).toBe(true);
    expect(chk.rows).toBe(summary.rows);
    // проверката не остава траги
    expect((await pool.query(`SELECT COUNT(*)::int AS n FROM information_schema.schemata WHERE schema_name LIKE 'bk_check_%'`)).rows[0].n).toBe(0);
    await expect(bk.checkRestore(Buffer.from("не е бекап"))).rejects.toThrow(/бекап/);

    // промени по бекапот → враќање ги поништува; броевите продолжуваат
    await pool.query(`UPDATE customers SET name = 'ИЗМЕНЕТО' WHERE id = $1`, [ids.cust]);
    await pool.query(`DELETE FROM gl_audit`);
    const r = await bk.restoreBackup(gz);
    expect(r.ok).toBe(true);
    expect((await pool.query(`SELECT name FROM customers WHERE id = $1`, [ids.cust])).rows[0].name).toBe(custName);
    expect(Number((await pool.query(`SELECT COUNT(*)::int AS n FROM invoices`)).rows[0].n)).toBe(before);
    const maxId = Number((await pool.query(`SELECT MAX(id) AS m FROM customers`)).rows[0].m);
    const ins = await pool.query(`INSERT INTO customers (name) VALUES ('По враќање') RETURNING id`);
    expect(Number(ins.rows[0].id)).toBeGreaterThan(maxId);
    // кодовите важат и по враќањето
    const { resolveActor, clearActorCache } = await import("./context");
    clearActorCache();
    expect((await resolveActor("445566"))?.name).toBe("Стар");
  });

  it("биланси и ДДВ-04 од главната книга", async () => {
    await caller.finance.ledgerSync();
    const fs: any = await caller.finance.financialStatements({ date: "2026-12-31" });
    expect(fs.balanceSheet.totalAssets).toBeGreaterThan(0);
    expect(Math.abs(fs.balanceSheet.difference)).toBeLessThan(0.01);
    expect(fs.balanceSheet.unmapped).toEqual([]);
    // резултатот во билансот на успех = приходи − расходи од бруто билансот (класи 7 и 4) без затворањето
    const tb: any = await caller.finance.trialBalance({ from: "2026-01-01", to: "2026-12-31" });
    const cls = (c: string) => tb.accounts.filter((a: any) => a.code.startsWith(c)).reduce((s: number, a: any) => s + a.debit - a.credit, 0);
    expect(fs.incomeStatement.beforeTax).toBeCloseTo(-(cls("7") + cls("4") + cls("5")), 1);
    // купувачите во актива = салдо на 12x
    const rec = fs.balanceSheet.assets.flatMap((x: any) => x.rows).find((r: any) => r.key === "a_receivables");
    expect(rec.accounts.every((a: any) => a.code.startsWith("12"))).toBe(true);
    // 235 (аванси) не е во „даноци“
    const tax = fs.balanceSheet.liabilities.flatMap((x: any) => x.rows).find((r: any) => r.key === "l_tax");
    expect(tax.accounts.some((a: any) => a.code === "235")).toBe(false);

    const v: any = await caller.finance.vat04({ from: "2026-01-01", to: "2026-12-31" });
    const vb: any = await caller.finance.vatBooks({ from: "2026-01-01", to: "2026-12-31" });
    expect(v.lines.find((l: any) => l.key === "t_pay").vat).toBeCloseTo(vb.summary.payable, 2);
    expect(v.lines.find((l: any) => l.key === "t_out").vat).toBeCloseTo(vb.summary.outVat, 2);
    await caller.finance.statementCodesSave({ kind: "vat04", codes: { o18: " 01 ", o10: "" } });
    expect((await caller.finance.vat04({ from: "2026-01-01", to: "2026-12-31" })).codes).toEqual({ o18: "01" });
  });

  it("компензација, ИОС и налози за плаќање", async () => {
    const { getPool } = await import("./queries/connection");
    const pool = getPool();
    const c = await caller.customers.customerCreate({ name: "Двострана ДОО", taxNumber: "4030999999999" });
    const custId = Number((c as any).id ?? (await pool.query(`SELECT id FROM customers WHERE name = 'Двострана ДОО'`)).rows[0].id);
    const sup = (await caller.procurement.supplierCreate({ name: "Двострана ДОО", edb: "4030999999999", bankAccount: "300 0000 1234 5678" }));
    const supId = Number(sup.id || (await pool.query(`SELECT id FROM suppliers WHERE name = 'Двострана ДОО'`)).rows[0].id);
    const num = await caller.accounting.nextInvoiceNumber();
    const inv = await caller.accounting.invoiceCreate({ invoiceNumber: num, customerId: custId, issueDate: "2026-10-10", status: "issued", subtotal: "10000", vatRate: "18", vatAmount: "1800", totalAmount: "11800" });
    const inc = await caller.accounting.incomingInvoiceCreate({ supplierInvoiceNumber: "DV-5", supplierId: supId, issueDate: "2026-10-11", receivedDate: "2026-10-11", dueDate: "2026-10-20",
      subtotal: "5000", vatRate: "18", vatAmount: "900", totalAmount: "5900", expenseAccount: "413" });

    // предлог: истиот ЕДБ
    const cand: any = await caller.settle.compensationCandidates({ customerId: custId, supplierId: supId });
    expect(cand.suggestions.map((x: any) => x.id)).toContain(supId);
    expect(cand.receivables.find((r: any) => r.id === inv.id).open).toBe(11800);
    // страните мора да се еднакви; не повеќе од отвореното
    await expect(caller.settle.compensationCreate({ date: "2026-10-15", customerId: custId, supplierId: supId,
      items: [{ docType: "invoice", docId: inv.id, amount: 5900 }, { docType: "incoming_invoice", docId: inc.id, amount: 5000 }] })).rejects.toThrow(/еднакви/);
    await expect(caller.settle.compensationCreate({ date: "2026-10-15", customerId: custId, supplierId: supId,
      items: [{ docType: "invoice", docId: inv.id, amount: 6000 }, { docType: "incoming_invoice", docId: inc.id, amount: 6000 }] })).rejects.toThrow(/останува/);
    const comp: any = await caller.settle.compensationCreate({ date: "2026-10-15", customerId: custId, supplierId: supId,
      items: [{ docType: "invoice", docId: inv.id, amount: 5900 }, { docType: "incoming_invoice", docId: inc.id, amount: 5900 }] });
    expect(comp.number).toMatch(/^КОМП-001\/2026$/);
    expect((await pool.query(`SELECT status FROM incoming_invoices WHERE id = $1`, [inc.id])).rows[0].status).toBe("paid");
    expect((await pool.query(`SELECT status FROM invoices WHERE id = $1`, [inv.id])).rows[0].status).toBe("partial");
    // книжење: Д 220 / П 120 по партнер
    await caller.finance.ledgerSync();
    const j = await caller.finance.journalList({ from: "2026-10-15", to: "2026-10-15", search: "КОМП-001", limit: 5, offset: 0 });
    const lines = j.entries[0].lines as any[];
    expect(lines.find((l) => l.account === "220" && l.debit === 5900)).toBeTruthy();
    expect(lines.find((l) => l.account === "120" && l.credit === 5900)).toBeTruthy();
    // фактура со компензација не се брише
    await expect(caller.accounting.incomingInvoiceDelete({ id: inc.id })).rejects.toThrow(/компензации/);

    // ИОС: на 14.10 (пред компензацијата) отворено е сè; на 31.10 — остатокот
    const before: any = await caller.settle.iosData({ partnerType: "customer", partnerId: custId, asOf: "2026-10-14" });
    expect(before.balance).toBe(11800);
    const after: any = await caller.settle.iosData({ partnerType: "customer", partnerId: custId, asOf: "2026-10-31" });
    expect(after.balance).toBe(5900);
    const sIos: any = await caller.settle.iosData({ partnerType: "supplier", partnerId: supId, asOf: "2026-10-31" });
    expect(sIos.balance).toBe(0);
    const log = await caller.settle.iosRecord({ partnerType: "customer", partnerId: custId, asOf: "2026-10-31", balance: 5900, sentTo: "x@y.mk" });
    await expect(caller.settle.iosAnswer({ id: log.id, status: "disputed" })).rejects.toThrow(/оспорува/);
    await caller.settle.iosAnswer({ id: log.id, status: "confirmed" });
    expect((await caller.settle.iosPartners()).find((p: any) => p.partnerType === "customer" && p.partnerId === custId).lastIos.status).toBe("confirmed");

    // поништување: фактурите повторно отворени, книжењето се тргнува
    await caller.settle.compensationCancel({ id: comp.id });
    expect((await pool.query(`SELECT status FROM incoming_invoices WHERE id = $1`, [inc.id])).rows[0].status).toBe("received");
    await caller.finance.ledgerSync();
    expect((await caller.finance.journalList({ from: "2026-10-15", to: "2026-10-15", search: "КОМП-001", limit: 5, offset: 0 })).entries.length).toBe(0);

    // налози за плаќање: жиро-сметката од картонот, сметка од 15 цифри, износ најмногу отвореното
    const po: any = await caller.settle.paymentOrderCandidates({ dueBy: "2026-10-31" });
    const row = po.domestic.find((r: any) => r.id === inc.id);
    expect(row.account).toBe("300000012345678");
    expect(row.accountOk).toBe(true);
    await expect(caller.settle.paymentOrderCreate({ payDate: "2026-10-20", items: [{ incomingInvoiceId: inc.id, amount: 5900, payeeAccount: "123", purpose: "x" }] })).rejects.toThrow(/15 цифри/);
    await expect(caller.settle.paymentOrderCreate({ payDate: "2026-10-20", items: [{ incomingInvoiceId: inc.id, amount: 9999, payeeAccount: row.account, purpose: "x" }] })).rejects.toThrow(/останува/);
    const b: any = await caller.settle.paymentOrderCreate({ payDate: "2026-10-20", items: [{ incomingInvoiceId: inc.id, amount: 5900, payeeAccount: row.account, purpose: "Плаќање по фактура DV-5", reference: "DV-5" }] });
    expect(b.total).toBe(5900);
    const after2: any = await caller.settle.paymentOrderCandidates({ dueBy: "2026-10-31" });
    expect(after2.domestic.find((r: any) => r.id === inc.id).inBatch.amount).toBe(5900);
    const listed: any = await caller.settle.paymentOrderList();
    expect(listed.batches[0].items[0].payee).toBe("Двострана ДОО");
  });

  it("книжење се прескокнува кога ништо не е сменето", async () => {
    const fin = await import("./finance-router");
    const { getPool } = await import("./queries/connection");
    const pool = getPool();
    const a = await fin.ledgerFingerprint();
    expect(await fin.ledgerFingerprint()).toBe(a);
    await fin.syncLedgerIfChanged("тест");
    expect((await fin.syncLedgerIfChanged("тест") as any).skipped).toBe(true);
    // прилогот не влијае; сменет износ влијае
    await pool.query(`UPDATE incoming_invoices SET file_url = 'abc' WHERE id = (SELECT MIN(id) FROM incoming_invoices)`);
    expect(await fin.ledgerFingerprint()).toBe(a);
    await pool.query(`UPDATE cash_transactions SET description = COALESCE(description, '') || ' ' WHERE id = (SELECT MIN(id) FROM cash_transactions)`);
    expect(await fin.ledgerFingerprint()).not.toBe(a);
    expect((await fin.syncLedgerIfChanged("тест") as any).skipped).toBeUndefined();
  });

  it("DXF: поставки за сечење и зачуван цртеж", async () => {
    const st: any = await caller.quotation.dxfSettingsGet();
    expect(st.table.length).toBeGreaterThan(5);
    await caller.quotation.dxfSettingsSave({ table: [{ t: 5, speed: 3, pierce: 1 }, { t: 1, speed: 20, pierce: 0.2 }], machineId: null, margin: 25, edge: 5, setupMin: 10, materialBasis: "net" });
    const st2: any = await caller.quotation.dxfSettingsGet();
    expect(st2.table[0].t).toBe(1);
    expect(st2.margin).toBe(25);
    const { id } = await caller.quotation.drawingSave({ fileName: "deo.dxf", dxf: "0\nSECTION\n2\nENTITIES\n0\nENDSEC\n0\nEOF", stats: { cutLength: 1 } });
    const d: any = await caller.quotation.drawingGet({ id });
    expect(d.fileName).toBe("deo.dxf");
    expect(d.stats.cutLength).toBe(1);
  });

  it("производство: постапка, повеќестепен норматив, MRP, застои/OEE, квалитет, нестинг", async () => {
    const { getPool } = await import("./queries/connection");
    const pool = getPool();
    await caller.catalog.machineCreate({ name: "Ласер Тест", code: "LT-1", type: "laser", costPerHour: "3000" });
    const machineId = Number((await pool.query(`SELECT id FROM machines WHERE code = 'LT-1'`)).rows[0].id);
    await caller.quotation.productCreate({ name: "Носач", code: "SUB-1", category: "other", unit: "pcs", basis: "pcs", totalCost: "500" });
    await caller.quotation.productCreate({ name: "Рамка", code: "TOP-1", category: "other", unit: "pcs", basis: "pcs" });
    const sub = Number((await pool.query(`SELECT id FROM products WHERE code = 'SUB-1'`)).rows[0].id);
    const top = Number((await pool.query(`SELECT id FROM products WHERE code = 'TOP-1'`)).rows[0].id);
    // норматив: рамка = 2 носачи + 10 кг лим; носач = 3 кг лим (+10% отпад)
    await caller.catalog.bomCreate({ productId: sub, kind: "material", refId: ids.mat, perUnit: "3", wastePct: "10", scale: "fixed" });
    await caller.catalog.bomCreate({ productId: top, kind: "product", refId: sub, perUnit: "2", wastePct: "0", scale: "fixed" });
    await caller.catalog.bomCreate({ productId: top, kind: "material", refId: ids.mat, perUnit: "10", wastePct: "0", scale: "fixed" });
    // круг не смее
    await expect(caller.catalog.bomCreate({ productId: sub, kind: "product", refId: top, perUnit: "1", scale: "fixed" })).rejects.toThrow(/круг/);
    await expect(caller.catalog.bomCreate({ productId: top, kind: "product", refId: top, perUnit: "1", scale: "fixed" })).rejects.toThrow(/круг/);
    const ex: any[] = await caller.mfg.bomExplode({ productId: top, quantity: 5 });
    expect(ex.find((x) => x.materialId === ids.mat).quantity).toBeCloseTo(5 * (10 + 2 * 3.3), 3);
    const rc: any = await caller.catalog.productRecalc({ productId: top });
    expect(Number(rc.materialCost)).toBeGreaterThan(1000); // 2 × 500 (подсклоп) + лим

    // постапка → операциите на налогот се прават сами
    await caller.mfg.routingSave({ productId: top, steps: [
      { operation: "cutting_laser", description: "Сечење", machineId, setupMin: 15, runMin: 3 },
      { operation: "welding_mig", description: "Заварување", setupMin: 0, runMin: 12 },
    ] });
    expect((await caller.mfg.routingList({ productId: top })).length).toBe(2);
    await pool.query(`INSERT INTO suppliers (name, lead_time_days) VALUES ('Челичана', 10)`);
    const supL = Number((await pool.query(`SELECT id FROM suppliers WHERE name = 'Челичана'`)).rows[0].id);
    await pool.query(`UPDATE materials SET default_supplier_id = $1 WHERE id = $2`, [supL, ids.mat]);
    const ord = (await pool.query(`INSERT INTO orders (order_number, customer_id, status, total_amount, delivery_date) VALUES ('НАР-MRP/2026', $1, 'confirmed', 0, CURRENT_DATE + 5) RETURNING id`, [ids.cust])).rows[0].id;
    await pool.query(`INSERT INTO order_items (order_id, product_id, description, quantity, unit_price, total_price) VALUES ($1,$2,'Рамка',100,0,0)`, [ord, top]);
    // MRP: нарачка без налог → потреба по нормативот; „нарачај до“ = испорака − 10 дена (веќе поминато → итно)
    const needs: any = await caller.procurement.procurementNeeds({ includeMinStock: false });
    const row = needs.rows.find((r: any) => r.id === ids.mat);
    expect(row.orderQty).toBeCloseTo(100 * 16.6, 1);
    expect(row.orders).toContain("НАР-MRP/2026");
    expect(row.leadTimeDays).toBe(10);
    expect(row.urgent).toBe(true);
    // налог за нарачката → операции од постапката, потребата веќе не се брои двојно
    const wo = await caller.production.workOrderCreate({ woNumber: "РН-MRP-1", orderId: ord, description: "Рамки" });
    expect(wo.opsAdded).toBe(2);
    const ops = (await pool.query(`SELECT operation, estimated_time, machine_id, cost_rate FROM work_order_operations WHERE work_order_id = $1 ORDER BY sequence`, [wo.id])).rows;
    expect(Number(ops[0].estimated_time)).toBeCloseTo((15 + 3 * 100) / 60, 2);
    expect(Number(ops[0].machine_id)).toBe(machineId);
    expect(Number(ops[0].cost_rate)).toBe(3000);
    expect((await caller.mfg.woApplyRouting({ workOrderId: wo.id })).added).toBe(0); // не се дуплира
    const needs2: any = await caller.procurement.procurementNeeds({ includeMinStock: false });
    expect(needs2.rows.find((r: any) => r.id === ids.mat)?.orderQty ?? 0).toBe(0);

    // застои и OEE
    const today = new Date().toISOString().slice(0, 10);
    const st = new Date(); st.setHours(8, 0, 0, 0); const en = new Date(st.getTime() + 2 * 3600_000);
    await caller.mfg.downtimeStart({ machineId, reason: "breakdown", note: "лазер", startAt: st.toISOString(), endAt: en.toISOString() });
    await caller.mfg.downtimeStart({ machineId, reason: "maintenance", startAt: new Date(en.getTime() + 60_000).toISOString(), endAt: new Date(en.getTime() + 3600_000).toISOString() });
    const dt = await caller.mfg.downtimeStart({ machineId, reason: "no_material" });
    await expect(caller.mfg.downtimeStart({ machineId, reason: "other" })).rejects.toThrow(/веќе тече/);
    await caller.mfg.downtimeEnd({ id: dt.id });
    await pool.query(`UPDATE work_order_operations SET status = 'completed', actual_time = estimated_time * 1.25 WHERE work_order_id = $1`, [wo.id]);
    await pool.query(`UPDATE work_orders SET actual_end = now() WHERE id = $1`, [wo.id]);
    const weekAgo = new Date(Date.now() - 7 * 86400000).toISOString().slice(0, 10);
    const oee: any[] = await caller.mfg.oee({ from: weekAgo, to: today });
    const m = oee.find((x) => x.machineId === machineId);
    expect(m.downtimeHours).toBeCloseTo(2, 1);
    expect(m.excludedHours).toBeCloseTo(1, 1);
    expect(m.performance).toBeCloseTo(0.8, 2);
    expect(m.oee).toBeGreaterThan(0);

    // инструмент: неважечка калибрација блокира мерење; толеранција одлучува OK/NOK
    const ins = await caller.mfg.instrumentSave({ name: "Шублер 150", code: "SH-1", intervalMonths: 12, lastCalibration: "2024-01-10" });
    await caller.mfg.inspectionPlanSave({ productId: top, items: [{ characteristic: "Должина", nominal: 500, tolPlus: 1, tolMinus: 1, instrumentId: ins.id }] });
    const plan: any = await caller.mfg.inspectionForWorkOrder({ workOrderId: wo.id });
    expect(plan.plan.length).toBe(1);
    await expect(caller.mfg.inspectionRecord({ workOrderId: wo.id, characteristic: "Должина", nominal: 500, tolPlus: 1, tolMinus: 1, measured: 500.5, instrumentId: ins.id })).rejects.toThrow(/калибриран/);
    await caller.mfg.calibrationAdd({ instrumentId: ins.id, date: today, result: "pass", certificateNo: "К-1" });
    expect((await caller.mfg.instrumentList()).find((x: any) => x.id === ins.id).nextDue > today).toBe(true);
    expect((await caller.mfg.inspectionRecord({ workOrderId: wo.id, characteristic: "Должина", nominal: 500, tolPlus: 1, tolMinus: 1, measured: 500.5, instrumentId: ins.id })).result).toBe("ok");
    expect((await caller.mfg.inspectionRecord({ workOrderId: wo.id, characteristic: "Должина", nominal: 500, tolPlus: 1, tolMinus: 1, measured: 498.7, instrumentId: ins.id })).result).toBe("nok");
    await caller.mfg.calibrationAdd({ instrumentId: ins.id, date: today, result: "fail" });
    expect((await caller.mfg.instrumentList()).find((x: any) => x.id === ins.id).status).toBe("out");

    // 8D на неусогласеност
    const qi = (await pool.query(`INSERT INTO quality_issues (issue_number, issue_date, kind, title, supplier_id) VALUES ('НУ-8D', CURRENT_DATE, 'supplier', 'Лош лим', $1) RETURNING id`, [supL])).rows[0].id;
    await caller.mfg.eightDSave({ issueId: qi, d: { d2: "Рѓа на лимот", d4: "Складирање на отворено", d5: "Покриено складиште" } });
    expect((await pool.query(`SELECT root_cause FROM quality_issues WHERE id = $1`, [qi])).rows[0].root_cause).toBe("Складирање на отворено");
    expect((await caller.mfg.eightDGet({ issueId: qi })).d2).toBe("Рѓа на лимот");
    const rating: any[] = await caller.mfg.supplierRating({ from: "2026-01-01", to: "2026-12-31" });
    expect(rating.find((r) => r.supplierId === supL)?.issues).toBe(1);

    // нестинг: увоз → материјалот се издава на налогот (кг од таблите), остатокот се внесува
    await pool.query(`UPDATE materials SET current_stock = current_stock + 1000 WHERE id = $1`, [ids.mat]);
    await pool.query(`UPDATE material_stock SET quantity = quantity + 1000 WHERE material_id = $1`, [ids.mat]);
    const res: any = await caller.mfg.nestingImport({ workOrderId: wo.id, sheets: [{ materialId: ids.mat, sheets: 2, thicknessMm: 3, widthMm: 1500, lengthMm: 3000, utilization: 78,
      remnants: [{ widthMm: 400, lengthMm: 1500, quantity: 1 }] }] });
    expect(res.issued[0].quantity).toBeCloseTo(2 * 3 * 1500 * 3000 / 1e9 * 7850, 2);
    expect(res.remnants.length).toBe(1);
    expect(Number((await pool.query(`SELECT width_mm FROM material_remnants WHERE code = $1`, [res.remnants[0]])).rows[0].width_mm)).toBe(400);
  });

  it("Ф3: CRM, портал, продажни услови, отсуства и МПИН, RFQ/ценовници/одобрување, тристрано, извештаи и буџет", async () => {
    const { getPool } = await import("./queries/connection");
    const pool = getPool();
    // CRM: потенцијална продажба → понуда (врска назад) + timeline; изгубена бара причина; активност
    await expect(caller.crm.oppSave({ title: "без клиент", value: 1, stage: "new" } as any)).rejects.toThrow();
    const linked = await caller.crm.oppSave({ customerId: ids.cust, title: "Ласерски рез", value: 50000, stage: "new", products: "плоча 2 mm", owner: "Марко" });
    expect((await caller.crm.oppList({})).find((o: any) => o.id === linked.id)?.products).toBe("плоча 2 mm");
    const fromOpp = await caller.crm.oppToQuotation({ opportunityId: linked.id });
    expect(fromOpp.existing).toBe(false);
    expect(Number((await pool.query(`SELECT opportunity_id FROM quotations WHERE id = $1`, [fromOpp.id])).rows[0].opportunity_id)).toBe(linked.id);
    const tl = await caller.crm.oppTimeline({ id: linked.id });
    expect(tl.next.action).toBe("open_quote");
    expect(tl.steps.some((s: any) => s.kind === "quote")).toBe(true);
    expect((await caller.crm.oppList({ customerId: ids.cust, includeClosed: true })).some((o: any) => o.id === linked.id)).toBe(true);

    const opp = await caller.crm.oppSave({ customerId: ids.cust, title: "Ограда 40 m", value: 300000, stage: "new" });
    await expect(caller.crm.oppSave({ id: opp.id, customerId: ids.cust, title: "Ограда 40 m", value: 300000, stage: "lost" })).rejects.toThrow(/зошто/);
    await caller.crm.activityUpsert({ customerId: ids.cust, opportunityId: opp.id, kind: "call", subject: "Повик за мерки" });
    expect((await caller.crm.oppList({})).find((o: any) => o.id === opp.id).stage).toBe("contacted");
    await caller.crm.activityUpsert({ customerId: ids.cust, kind: "task", subject: "Прати понуда", dueDate: "2026-10-20" });
    expect((await caller.crm.activityFeedList({ openOnly: true })).some((a: any) => a.subject === "Прати понуда")).toBe(true);
    // претворена понуда не може да се означи како изгубена (се откажува нарачката)
    const convQt = (await pool.query(`SELECT id FROM quotations WHERE status = 'converted' ORDER BY id LIMIT 1`)).rows[0].id;
    await expect(caller.crm.quotationLost({ quotationId: convQt, reason: "price" })).rejects.toThrow(/откажете ја нарачката/);
    const qt = (await caller.quotation.quotationCreate({ quoteNumber: "ПО-077/2026", customerId: ids.cust, subtotal: "1000", vatAmount: "180", totalAmount: "1180", items: [] } as any)).id;
    await caller.crm.oppLinkQuotation({ id: opp.id, quotationId: qt });
    await caller.crm.quotationLost({ quotationId: qt, reason: "price", note: "конкурентот 10% поевтино" });
    expect((await caller.crm.oppList({ includeClosed: true })).find((o: any) => o.id === opp.id).stage).toBe("lost");
    const yr = new Date().getFullYear();
    const st: any = await caller.crm.crmStats({ from: `${yr}-01-01`, to: `${yr}-12-31` });
    expect(st.lostReasons.find((r: any) => r.reason === "price").count).toBeGreaterThan(0);

    // продажни услови: попуст, посебна цена, кредитен лимит
    await caller.crm.customerTermsSave({ customerId: ids.cust, discountPct: 5, creditLimit: 1000, paymentDays: 30 });
    expect((await caller.crm.priceFor({ customerId: ids.cust, itemType: "material", refId: ids.mat, basePrice: 100 })).price).toBe(95);
    await caller.crm.customerPriceSave({ customerId: ids.cust, itemType: "material", refId: ids.mat, price: 88, discountPct: null });
    expect((await caller.crm.priceFor({ customerId: ids.cust, itemType: "material", refId: ids.mat, basePrice: 100 })).price).toBe(88);
    const cc: any = await caller.crm.creditCheck({ customerId: ids.cust, amount: 5000 });
    expect(cc.limit).toBe(1000);
    expect(cc.over).toBe(true);

    // портал: само со важечки токен; барање за понуда → можност + задача
    const link: any = await caller.crm.portalLinkCreate({ customerId: ids.cust, days: 30 });
    const crm = await import("./crm-router");
    expect(await crm.portalCustomer(link.token)).toBe(ids.cust);
    expect(await crm.portalCustomer("x".repeat(32))).toBeNull();
    const pd: any = await crm.portalData(ids.cust);
    expect(Array.isArray(pd.invoices)).toBe(true);
    expect(pd.invoices.every((i: any) => i.status !== "draft")).toBe(true);
    const rfqP = await crm.portalRfq(ids.cust, { title: "Капак 2 mm", message: "200 парчиња", files: [{ name: "kapak.dxf", mime: "application/dxf", data: "0\nEOF" }] });
    expect((await caller.crm.oppFiles({ id: rfqP.id })).length).toBe(1);
    const linkRow = (await caller.crm.portalLinks({ customerId: ids.cust }))[0];
    await caller.crm.portalLinkRevoke({ id: linkRow.id });
    expect(await crm.portalCustomer(link.token)).toBeNull();

    // отсуства и платни листи, МПИН
    const emp = await caller.hr.employeeUpsert({ fullName: "Петар Петров", grossSalary: 50000, embg: "0101990450001", annualLeaveDays: 21 });
    await caller.hr.absenceSave({ employeeId: emp.id, kind: "annual", from: "2026-10-05", to: "2026-10-09" });
    await expect(caller.hr.absenceSave({ employeeId: emp.id, kind: "sick", from: "2026-10-08", to: "2026-10-12" })).rejects.toThrow(/веќе има/);
    const ab: any = await caller.hr.absenceList({ year: 2026 });
    expect(ab.balance.find((b: any) => b.employeeId === emp.id).annualLeft).toBe(16);
    await caller.hr.payrollCalculate({ period: "2026-10", params: { contributionRate: 28, incomeTaxRate: 10, personalExemption: 10270 } });
    const ps: any = await caller.hr.payslips({ period: "2026-10" });
    const slip = ps.slips.find((x: any) => x.employeeId === emp.id);
    expect(slip.contributionParts.reduce((s: number, c: any) => s + c.amount, 0)).toBeCloseTo(slip.contributions, 2);
    expect(slip.absences[0].days).toBe(5);
    const mp: any = await caller.hr.mpinXml({ period: "2026-10" });
    expect(mp.xml).toContain("<EMBG>0101990450001</EMBG>");
    expect(mp.xml).toContain("<BrutoPlata>50000.00</BrutoPlata>");

    // RFQ до двајца добавувачи → одговори → избор → нарачка; ценовник
    const s2 = (await pool.query(`INSERT INTO suppliers (name) VALUES ('Метал Б') RETURNING id`)).rows[0].id;
    const rfq: any = await caller.purch.rfqCreate({ title: "Лим 3 mm", items: [{ materialId: ids.mat, description: "Лим 3 mm", quantity: 500, unit: "kg" }], supplierIds: [ids.sup, s2] });
    const g: any = await caller.purch.rfqGet({ id: rfq.id });
    const [o1, o2] = g.offers;
    await caller.purch.rfqRespond({ rfqSupplierId: o1.id, prices: { [g.items[0].id]: 62 }, deliveryDays: 5 });
    await caller.purch.rfqRespond({ rfqSupplierId: o2.id, prices: { [g.items[0].id]: 58 }, deliveryDays: 10 });
    const g2: any = await caller.purch.rfqGet({ id: rfq.id });
    expect(g2.best[g.items[0].id]).toBe(58);
    expect((await caller.purch.priceList({ materialId: ids.mat })).length).toBeGreaterThanOrEqual(2);
    const ch: any = await caller.purch.rfqChoose({ rfqSupplierId: o2.id });
    const po = (await pool.query(`SELECT total_amount, supplier_id FROM purchase_orders WHERE id = $1`, [ch.poId])).rows[0];
    expect(Number(po.total_amount)).toBe(29000);
    // одобрување над прагот
    await caller.purch.approvalSettingsSave({ threshold: 10000 });
    await expect(caller.procurement.poUpdate({ id: ch.poId, status: "sent" })).rejects.toThrow(/одобри/);
    expect((await caller.purch.pendingApprovals()).list.some((x: any) => x.id === ch.poId)).toBe(true);
    await caller.purch.poApprove({ poId: ch.poId, approve: true });
    await caller.procurement.poUpdate({ id: ch.poId, status: "sent" });
    await caller.purch.approvalSettingsSave({ threshold: null });

    // тристрано: фактура со разлика во цената
    await pool.query(`INSERT INTO receipts (receipt_number, supplier_id, po_id, warehouse_id, status, receipt_date, total_amount) VALUES ('ПР-3W', $1, $2, $3, 'confirmed', '2026-10-15', 0)`, [s2, ch.poId, ids.wh]);
    const rcp = (await pool.query(`SELECT id FROM receipts WHERE receipt_number = 'ПР-3W'`)).rows[0].id;
    await pool.query(`INSERT INTO receipt_items (receipt_id, material_id, quantity, unit, unit_price, total_price) VALUES ($1,$2,500,'kg',58,29000)`, [rcp, ids.mat]);
    await pool.query(`INSERT INTO incoming_invoices (supplier_invoice_number, supplier_id, po_id, receipt_id, status, issue_date, received_date, subtotal, vat_rate, vat_amount, total_amount, currency)
      VALUES ('MB-3W', $1, $2, $3, 'received', '2026-10-16', '2026-10-16', 31000, 18, 5580, 36580, 'MKD')`, [s2, ch.poId, rcp]);
    const tw: any[] = await caller.purch.threeWayMatch({ from: "2026-10-01", to: "2026-10-31" });
    const m = tw.find((x) => x.invoice === "MB-3W");
    expect(m.ok).toBe(false);
    expect(m.diff).toBe(2000);

    // извештаи и буџет
    const pb: any = await caller.reports.profitBy({ from: "2026-01-01", to: "2026-12-31" });
    expect(Array.isArray(pb.byCustomer)).toBe(true);
    const yoy: any = await caller.reports.yearOverYear({ year: 2026 });
    expect(yoy.months.length).toBe(12);
    await caller.finance.ledgerSync();
    await caller.reports.budgetSave({ year: 2026, values: [{ line: "r_sales", month: 0, amount: 1200000 }, { line: "x_material", month: 10, amount: 5000 }] });
    const bva: any = await caller.reports.budgetVsActual({ year: 2026, upToMonth: 10 });
    expect(bva.rows.find((r: any) => r.key === "r_sales").budget).toBe(1000000);
    expect(bva.rows.find((r: any) => r.key === "x_material").budget).toBe(5000);
    expect((await caller.reports.profitByMachine({ from: "2026-01-01", to: "2026-12-31" })).length).toBeGreaterThan(0);
  });

  it("про-фактура → фактура (без нарачка): аванс се одбива, издавање по ред, книжење", async () => {
    const { getPool } = await import("./queries/connection");
    const qt = await caller.quotation.quotationCreate({ quoteNumber: "ПО-090/2026", customerId: ids.cust, subtotal: "10000", vatAmount: "1800", totalAmount: "11800",
      paymentSchedule: JSON.stringify([{ percent: 50, when: "advance" }, { percent: 50, when: "on_delivery" }]),
      items: [{ itemType: "material", referenceId: ids.mat, description: "Ограда", quantity: "10", unit: "m", unitPrice: "1000", totalPrice: "10000", unitCost: "600", totalCost: "6000" }] });
    await caller.quotation.quotationUpdate({ id: qt.id, status: "accepted" });
    const pf = await caller.quotation.quotationToProforma({ quotationId: qt.id, issueDate: today, vatRate: "18" });
    await caller.finance.cashCreate({ txDate: today, direction: "in", amount: 5900, invoiceId: pf.id });
    const pfFull = await caller.accounting.invoiceById({ id: pf.id });
    const items = pfFull.items.map((i: any) => ({ description: i.description, quantity: String(i.quantity), unit: i.unit, unitPrice: String(i.unitPrice), totalPrice: String(i.totalPrice), vatRate: String(i.vatRate) }));
    const other = await caller.customers.customerCreate({ name: "Друг Клиент ДОО" });
    const otherId = other.id ?? (await caller.customers.customerList({})).find((c: any) => c.name === "Друг Клиент ДОО").id;
    const base = { customerId: ids.cust, issueDate: today, subtotal: "10000", vatRate: "18", vatAmount: "1800", totalAmount: "11800", items, proformaId: pf.id };
    await expect(caller.accounting.invoiceCreate({ ...base, customerId: otherId, invoiceNumber: await caller.accounting.nextInvoiceNumber() })).rejects.toThrow(/истиот клиент/);
    const a = await caller.accounting.invoiceCreate({ ...base, invoiceNumber: await caller.accounting.nextInvoiceNumber() });
    // втора фактура од истата про-фактура не смее
    await expect(caller.accounting.invoiceCreate({ ...base, invoiceNumber: await caller.accounting.nextInvoiceNumber() })).rejects.toThrow(/веќе е фактурирана/);
    // втора про-фактура од истата понуда: зделката веќе има фактура (и нацрт) — нова би ја наплатила двапати
    const pf2 = await caller.quotation.quotationToProforma({ quotationId: qt.id, issueDate: today, vatRate: "18" });
    expect((await caller.accounting.invoiceById({ id: pf2.id })).madeInvoice?.id).toBe(a.id);
    await expect(caller.accounting.invoiceCreate({ ...base, proformaId: pf2.id, invoiceNumber: await caller.accounting.nextInvoiceNumber() })).rejects.toThrow(/веќе е фактурирана со фактура .*нацрт/);
    // нацрт: авансот се гледа (за печатење), но фактурата уште не е во книгите ни во наплатата
    let full = await caller.accounting.invoiceById({ id: a.id });
    expect(full.status).toBe("draft");
    expect(full.proforma?.id).toBe(pf.id);
    expect(full.advances).toEqual([{ proformaId: pf.id, number: pfFull.invoiceNumber, amount: 5900 }]);
    expect((await caller.accounting.invoiceById({ id: pf.id })).madeInvoice?.id).toBe(a.id);
    expect((await caller.accounting.invoiceList({})).find((r: any) => r.id === pf.id).madeInvoice?.number).toBe(a.invoiceNumber);
    let f = await caller.ops.dealFlow({ quotationId: qt.id });
    let st = f.stages.find((s: any) => s.key === "invoice");
    expect(st.detail).toMatch(/нацрт/);
    expect(st.action).toBe("open");
    // издавање: не во иднина, по ред со датумите
    await expect(caller.accounting.invoiceIssue({ id: a.id, issueDate: "2099-01-01" })).rejects.toThrow(/иднина/);
    const expectedNo = await caller.accounting.nextInvoiceNumber();
    const issuedA = await caller.accounting.invoiceIssue({ id: a.id, issueDate: today });
    expect(issuedA.invoiceNumber).toBe(expectedNo); // бројот се доделува дури сега
    await expect(caller.accounting.invoiceIssue({ id: a.id })).rejects.toThrow(/веќе е издадена/);
    full = await caller.accounting.invoiceById({ id: a.id });
    expect(full.status).toBe("partial"); // 5.900 аванс од 11.800
    expect(full.advances[0].amount).toBe(5900);
    f = await caller.ops.dealFlow({ quotationId: qt.id });
    st = f.stages.find((s: any) => s.key === "invoice");
    expect(st.status).toBe("done");
    await caller.finance.cashCreate({ txDate: today, direction: "in", amount: 5900, invoiceId: a.id });
    expect((await caller.accounting.invoiceById({ id: a.id })).status).toBe("paid");
    // следен нацрт со постар датум од издадената пред него не смее да се издаде со тој датум
    const b = await caller.accounting.invoiceCreate({ invoiceNumber: await caller.accounting.nextInvoiceNumber(), customerId: ids.cust, issueDate: "2026-10-15",
      subtotal: "100", vatRate: "18", vatAmount: "18", totalAmount: "118", items: [{ description: "Услуга", quantity: "1", unitPrice: "100", totalPrice: "100", vatRate: "18" }] });
    if (today > "2026-10-15") await expect(caller.accounting.invoiceIssue({ id: b.id })).rejects.toThrow(/пред претходната/);
    // нацрт без ставки / со погрешен ДДВ не се издава
    const c = await caller.accounting.invoiceCreate({ invoiceNumber: await caller.accounting.nextInvoiceNumber(), customerId: ids.cust, issueDate: today,
      subtotal: "100", vatRate: "18", vatAmount: "30", totalAmount: "130", items: [{ description: "Услуга", quantity: "1", unitPrice: "100", totalPrice: "100", vatRate: "18" }] });
    await caller.accounting.invoiceIssue({ id: b.id, issueDate: today });
    await expect(caller.accounting.invoiceIssue({ id: c.id })).rejects.toThrow(/ДДВ/);
    // книжење: авансот (235) се затвора со фактурата направена од про-фактурата, иако нема нарачка
    const s = await caller.finance.ledgerSync();
    expect(s.problems.filter((p: any) => [a.id, b.id, pf.id].includes(Number(p.sourceId)))).toEqual([]);
    const settle = (await getPool().query(`SELECT description FROM gl_entries WHERE source_type = 'advance_settle' AND source_id = $1`, [pf.id])).rows;
    expect(settle).toHaveLength(1);
    expect(settle[0].description).toContain(issuedA.invoiceNumber);
  });
  it("фактура по испратница (делумно): две испратници, аванс по ред, без двојно фактурирање", async () => {
    const pool = (await import("./queries/connection")).getPool();
    await caller.customers.customerCreate({ name: "Испорака ДОО" });
    const custId = (await caller.customers.customerList({})).find((c: any) => c.name === "Испорака ДОО").id;
    await pool.query(`UPDATE customers SET payment_days = 30 WHERE id = $1`, [custId]);
    const qt = await caller.quotation.quotationCreate({ quoteNumber: "ПО-120/2026", customerId: custId, subtotal: "10000", vatAmount: "1800", totalAmount: "11800",
      paymentSchedule: JSON.stringify([{ percent: 50, when: "advance" }, { percent: 50, when: "on_delivery" }]),
      items: [{ itemType: "material", referenceId: ids.mat, description: "Ограда Б", quantity: "10", unit: "m", unitPrice: "1000", totalPrice: "10000", unitCost: "600", totalCost: "6000" }] });
    await caller.quotation.quotationUpdate({ id: qt.id, status: "accepted" });
    const pf = await caller.quotation.quotationToProforma({ quotationId: qt.id, issueDate: today, vatRate: "18" });
    await caller.finance.cashCreate({ txDate: today, direction: "in", amount: 5900, invoiceId: pf.id });
    const conv = await caller.quotation.quotationConvert({ quotationId: qt.id, orderNumber: "НАР-120/2026" });
    const mkDn = (no: string, qty: string) => caller.accounting.deliveryNoteCreate({ dnNumber: no, customerId: custId, orderId: conv.orderId, status: "issued", issueDate: today, deliveryDate: today,
      items: [{ description: "Ограда Б", quantity: qty, unit: "m" }] });
    const dn1 = await mkDn("ИС-120/2026", "4");
    const d1 = await caller.accounting.deliveryNoteToInvoice({ deliveryNoteId: dn1.id });
    expect(d1.invoiceNumber).toMatch(/^НАЦРТ-\d+$/); // бројот се доделува при издавање
    let inv1 = await caller.accounting.invoiceById({ id: d1.id });
    expect(Number(inv1.subtotal)).toBe(4000); // цената од нарачката (испратницата нема цена)
    expect(Number(inv1.vatAmount)).toBe(720);
    expect(inv1.items[0].unit).toBe("m");
    expect(inv1.deliveryNote?.number).toBe("ИС-120/2026");
    expect(String(inv1.supplyDate).slice(0, 10)).toBe(today);
    const due = new Date(`${String(inv1.issueDate).slice(0, 10)}T12:00:00Z`); due.setUTCDate(due.getUTCDate() + 30);
    expect(String(inv1.dueDate instanceof Date ? inv1.dueDate.toISOString() : inv1.dueDate).slice(0, 10)).toBe(due.toISOString().slice(0, 10)); // рок од клиентот
    expect(inv1.advances[0].amount).toBe(4720); // авансот до износот на фактурата
    await expect(caller.accounting.deliveryNoteToInvoice({ deliveryNoteId: dn1.id })).rejects.toThrow(/веќе е фактурирана/);
    const no1 = await caller.accounting.nextInvoiceNumber();
    const i1 = await caller.accounting.invoiceIssue({ id: d1.id, issueDate: today });
    expect(i1.invoiceNumber).toBe(no1);
    expect((await caller.accounting.invoiceById({ id: d1.id })).status).toBe("paid"); // целосно од авансот
    // втора испратница: остатокот од авансот (1.180), првата фактура не се менува
    const dn2 = await mkDn("ИС-121/2026", "6");
    const d2 = await caller.accounting.deliveryNoteToInvoice({ deliveryNoteId: dn2.id });
    await caller.accounting.invoiceIssue({ id: d2.id, issueDate: today });
    const inv2 = await caller.accounting.invoiceById({ id: d2.id });
    expect(Number(inv2.totalAmount)).toBe(7080);
    expect(inv2.advances[0].amount).toBe(1180);
    expect(inv2.status).toBe("partial");
    inv1 = await caller.accounting.invoiceById({ id: d1.id });
    expect(inv1.advances[0].amount).toBe(4720);
    // про-фактурата е фактурирана (нема втора фактура за целата нарачка)
    expect((await caller.accounting.invoiceById({ id: pf.id })).madeInvoice).toBeTruthy();
    const dl = await caller.accounting.deliveryNoteList({});
    expect(dl.find((d: any) => d.id === dn1.id).invoice?.number).toBe(i1.invoiceNumber);
    // книжење: 235 се затвора по ред — две затворања, без проблеми
    const s = await caller.finance.ledgerSync();
    expect(s.problems.filter((p: any) => [d1.id, d2.id, pf.id].includes(Number(p.sourceId)))).toEqual([]);
    const settle = (await pool.query(`SELECT source_id FROM gl_entries WHERE source_type = 'advance_settle' AND source_id IN ($1, $2)`, [pf.id, pf.id * 1_000_000 + d2.id])).rows;
    expect(settle).toHaveLength(2);
    // нарачка фактурирана во целост → испратницата не се фактурира посебно
    const qt2 = await caller.quotation.quotationCreate({ quoteNumber: "ПО-121/2026", customerId: custId, subtotal: "500", vatAmount: "90", totalAmount: "590",
      items: [{ itemType: "material", referenceId: ids.mat, description: "Држач", quantity: "5", unit: "ком", unitPrice: "100", totalPrice: "500", unitCost: "60", totalCost: "300" }] });
    await caller.quotation.quotationUpdate({ id: qt2.id, status: "accepted" });
    const conv2 = await caller.quotation.quotationConvert({ quotationId: qt2.id, orderNumber: "НАР-121/2026" });
    await caller.accounting.invoiceCreate({ customerId: custId, orderId: conv2.orderId, issueDate: today, subtotal: "500", vatRate: "18", vatAmount: "90", totalAmount: "590",
      items: [{ description: "Држач", quantity: "5", unitPrice: "100", totalPrice: "500", vatRate: "18" }] });
    const dn3 = await caller.accounting.deliveryNoteCreate({ dnNumber: "ИС-122/2026", customerId: custId, orderId: conv2.orderId, status: "issued", issueDate: today, items: [{ description: "Држач", quantity: "5" }] });
    await expect(caller.accounting.deliveryNoteToInvoice({ deliveryNoteId: dn3.id })).rejects.toThrow(/во целост/);
    // нарачка на друг клиент не се врзува на фактурата
    await expect(caller.accounting.invoiceCreate({ customerId: ids.cust, orderId: conv2.orderId, issueDate: today, subtotal: "1", vatRate: "18", vatAmount: "0.18", totalAmount: "1.18" })).rejects.toThrow(/клиент/);
  });

  it("нацрт: уредување (збирови од ставките), ДДВ по стапки, УЈП само издадена и тест без запис, поврат само на издадена", async () => {
    const pool = (await import("./queries/connection")).getPool();
    const d = await caller.accounting.invoiceCreate({ customerId: ids.cust, issueDate: today, subtotal: "100", vatRate: "18", vatAmount: "18", totalAmount: "118",
      items: [{ description: "Услуга А", quantity: "1", unitPrice: "100", totalPrice: "100", vatRate: "18" }] });
    expect(d.invoiceNumber).toMatch(/^НАЦРТ-/);
    await caller.accounting.invoiceDraftUpdate({ id: d.id, supplyDate: today, language: "en", items: [
      { description: "Услуга А", quantity: "2", unitPrice: "100", totalPrice: "200", vatRate: "18" },
      { description: "Книга", quantity: "1", unitPrice: "100", totalPrice: "100", vatRate: "5" }] });
    const full = await caller.accounting.invoiceById({ id: d.id });
    expect([Number(full.subtotal), Number(full.vatAmount), Number(full.totalAmount)]).toEqual([300, 41, 341]);
    expect(full.items).toHaveLength(2);
    expect(full.language).toBe("en");
    await expect(caller.accounting.invoiceDraftUpdate({ id: d.id, dueDate: "2000-01-01" })).rejects.toThrow(/Рокот/);
    // во УЈП и поврат: нацрт не
    await expect(caller.accounting.ujpSendInvoice({ invoiceId: d.id })).rejects.toThrow(/нацрт/);
    const returnsBefore = (await pool.query(`SELECT COUNT(*)::int n FROM sales_returns`)).rows[0].n;
    await expect(caller.accounting.salesReturnCreate({ customerId: ids.cust, invoiceId: d.id, issueDate: today,
      items: [{ description: "Услуга А", quantity: "1", unitPrice: "100", totalPrice: "100", vatRate: "18" }] })).rejects.toThrow(/нацрт/);
    expect((await pool.query(`SELECT COUNT(*)::int n FROM sales_returns`)).rows[0].n).toBe(returnsBefore); // ништо не е запишано
    const iss = await caller.accounting.invoiceIssue({ id: d.id, issueDate: today });
    await expect(caller.accounting.invoiceDraftUpdate({ id: d.id, notes: "x" })).rejects.toThrow(/издадена/);
    // книга на излезни фактури: по еден ред за секоја стапка
    const vb = await caller.finance.vatBooks({ from: today, to: today });
    const rows = vb.outgoing.filter((r: any) => r.id === d.id);
    expect(rows.map((r: any) => r.number).sort()).toEqual([`${iss.invoiceNumber} · 18%`, `${iss.invoiceNumber} · 5%`].sort());
    expect(rows.reduce((a: number, r: any) => a + r.vatMkd, 0)).toBeCloseTo(41, 2);
    // УЈП без сертификат: тест, ништо не се зачувува
    const sim = await caller.accounting.ujpSendInvoice({ invoiceId: d.id, sellerEdb: "4030000000000", sellerName: "Тест ДООЕЛ", buyerEdb: "4030000000001" });
    expect(sim.simulated).toBe(true);
    expect(sim.euid).toBeUndefined();
    expect((await caller.accounting.invoiceById({ id: d.id })).eInvoiceId).toBeFalsy();
    expect((await pool.query(`SELECT COUNT(*)::int n FROM e_invoices WHERE invoice_id = $1`, [d.id])).rows[0].n).toBe(0);
    expect((await caller.accounting.ujpInvoiceList({})).some((r: any) => r.id === d.id)).toBe(true);
    const xml = await caller.accounting.ujpGenerateXml({ invoiceId: d.id });
    expect(xml).toContain("<cbc:Percent>18</cbc:Percent>");
    expect(xml).toContain("<cbc:Percent>5</cbc:Percent>");
    expect(xml).toContain(`<cbc:ActualDeliveryDate>${today}</cbc:ActualDeliveryDate>`);
    // сторно со ставки: книжното одобрување ги има истите стапки
    const cn = await caller.accounting.creditNoteCreate({ originalInvoiceId: d.id, creditNoteNumber: await caller.accounting.nextCreditNoteNumber(), issueDate: today,
      subtotal: "300", vatRate: "18", vatAmount: "41", totalAmount: "341",
      items: full.items.map((i: any) => ({ description: i.description, quantity: String(i.quantity), unitPrice: String(i.unitPrice), totalPrice: String(i.totalPrice), vatRate: String(i.vatRate) })) });
    const cnFull = await caller.accounting.invoiceById({ id: cn.id });
    expect(cnFull.items.map((i: any) => Number(i.vatRate)).sort()).toEqual([18, 5].sort());
    expect(cnFull.language).toBe("en");
    expect(cnFull.original?.id).toBe(d.id);
    expect((await caller.accounting.invoiceById({ id: d.id })).status).toBe("paid"); // целосно одобрена
  });

  it("уплата во друга валута без курс не се засметува (предупредување); со курс се засметува", async () => {
    const d = await caller.accounting.invoiceCreate({ customerId: ids.cust, issueDate: today, currency: "GBP", subtotal: "100", vatRate: "0", vatAmount: "0", totalAmount: "100",
      vatExemptReason: "export", items: [{ description: "Извоз", quantity: "1", unitPrice: "100", totalPrice: "100", vatRate: "0" }] });
    await caller.accounting.invoiceIssue({ id: d.id, issueDate: today });
    await caller.finance.cashCreate({ txDate: today, direction: "in", amount: 7000, invoiceId: d.id });
    let full = await caller.accounting.invoiceById({ id: d.id });
    expect(full.status).toBe("issued"); // не изгледа платена
    expect(full.paymentWarnings).toHaveLength(1);
    expect(full.paymentWarnings[0]).toMatch(/нема курс за GBP/);
    expect(full.vatExemptReason).toBe("export");
    await caller.finance.rateSet({ date: today, currency: "GBP", rate: 70 });
    full = await caller.accounting.invoiceById({ id: d.id });
    expect(full.paymentWarnings).toEqual([]);
    await caller.finance.cashCreate({ txDate: today, direction: "in", amount: 0.01, invoiceId: d.id });
    expect((await caller.accounting.invoiceById({ id: d.id })).status).toBe("paid"); // 7.000 ден. / 70 = 100 GBP
  });

  it("продажба: понуда → нарачка (број по ред, еднаш), испратница/фактура ја менуваат залихата и нарачката, откажувањето ја враќа", async () => {
    const pool = (await import("./queries/connection")).getPool();
    const fgh = await import("./fg-stock-helper");
    const one = async (sql: string, p: any[]) => (await pool.query(sql, p)).rows[0];
    await caller.customers.customerCreate({ name: "Продажба ДОО" });
    const custId = (await caller.customers.customerList({})).find((c: any) => c.name === "Продажба ДОО").id;
    await caller.quotation.productCreate({ name: "Конзола К1", code: "K1-SALE", category: "other", unit: "pcs", basis: "pcs" });
    const prodId = Number((await one(`SELECT id FROM products WHERE code = 'K1-SALE'`, [])).id);
    await fgh.restockFg(prodId, 10, { notes: "тест" });
    const matId = (await caller.storage.materialCreate({ name: "Профил 40", code: "P40-SALE", type: "steel_sheet", unit: "m" })).id;
    await caller.storage.transactionCreate({ materialId: matId, warehouseId: ids.wh, type: "adjustment", quantity: "100" });
    const fg = () => fgh.physicalFgQty(prodId);
    const matQty = async () => Number((await one(`SELECT COALESCE(SUM(quantity),0) AS q FROM material_stock WHERE material_id = $1`, [matId])).q);
    const delivered = async (orderId: number) => Number((await one(`SELECT COALESCE(SUM(delivered_qty),0) AS d FROM order_items WHERE order_id = $1`, [orderId])).d);
    const orderStatus = async (orderId: number) => (await one(`SELECT status FROM orders WHERE id = $1`, [orderId])).status;

    // понуда поврзана со потенцијална продажба: прифатена → продажбата е добиена
    const qt = await caller.quotation.quotationCreate({ quoteNumber: "ПО-200/2026", customerId: custId, subtotal: "6000", vatAmount: "1080", totalAmount: "7080",
      items: [{ itemType: "product", referenceId: prodId, description: "Конзола К1", quantity: "6", unit: "ком", unitPrice: "1000", totalPrice: "6000" }] });
    const opp = await caller.crm.oppSave({ customerId: custId, title: "Конзоли", value: 6000, stage: "new" });
    await caller.crm.oppLinkQuotation({ id: opp.id, quotationId: qt.id });
    await caller.quotation.quotationUpdate({ id: qt.id, status: "accepted" });
    expect((await one(`SELECT stage FROM crm_opportunities WHERE id = $1`, [opp.id])).stage).toBe("won");
    await expect(caller.quotation.quotationCreate({ quoteNumber: "ПО-201/2026", customerId: custId, status: "converted" } as any)).rejects.toThrow();

    // претворање: без внесен број → следниот по ред; двоен клик прави само една нарачка; износот е без ДДВ
    const both = await Promise.allSettled([caller.quotation.quotationConvert({ quotationId: qt.id }), caller.quotation.quotationConvert({ quotationId: qt.id })]);
    expect(both.filter((r) => r.status === "fulfilled")).toHaveLength(1);
    const conv: any = (both.find((r) => r.status === "fulfilled") as any).value;
    expect(conv.orderNumber).toMatch(/^НАР-/);
    expect(Number((await one(`SELECT COUNT(*)::int AS n FROM orders WHERE quote_id = $1`, [qt.id])).n)).toBe(1);
    expect(Number((await one(`SELECT total_amount FROM orders WHERE id = $1`, [conv.orderId])).total_amount)).toBe(6000);
    // претворената понуда е само за читање
    await expect(caller.quotation.quotationUpdate({ id: qt.id, subtotal: "1" } as any)).rejects.toThrow();
    await expect(caller.quotation.quotationDelete({ id: qt.id })).rejects.toThrow(/поврзани документи/);

    // испратница: производот без врска се поврзува со ставката од нарачката; материјалот излегува од магацин
    const dnNo1 = await caller.settings.nextDocNumber({ kind: "deliveryNote" });
    const dn1 = await caller.accounting.deliveryNoteCreate({ dnNumber: dnNo1, customerId: custId, orderId: conv.orderId, issueDate: today,
      items: [{ description: "Конзола К1", quantity: "4", itemType: "product", productId: prodId }, { description: "Профил 40", quantity: "20", unit: "m", itemType: "material", materialId: matId }] });
    expect((await one(`SELECT status FROM delivery_notes WHERE id = $1`, [dn1.id])).status).toBe("issued"); // не „нацрт“: робата веќе излегла
    expect(dn1.backorders).toEqual([expect.objectContaining({ remaining: 2 })]);
    expect(await fg()).toBe(6);
    expect(await matQty()).toBe(80);
    expect(await delivered(conv.orderId)).toBe(4);
    const mv = await one(`SELECT quantity, type FROM inventory_transactions WHERE source_doc_type = 'delivery_note' AND source_doc_id = $1`, [dn1.id]);
    expect(Number(mv.quantity)).toBe(20);
    expect(mv.type).toBe("issue");
    // повеќе од остатокот и ист број не се дозволени
    const dnNo2 = await caller.settings.nextDocNumber({ kind: "deliveryNote" });
    await expect(caller.accounting.deliveryNoteCreate({ dnNumber: dnNo2, customerId: custId, orderId: conv.orderId, issueDate: today,
      items: [{ description: "Конзола К1", quantity: "3", itemType: "product", productId: prodId }] })).rejects.toThrow(/останува уште 2/);
    await expect(caller.accounting.deliveryNoteCreate({ dnNumber: dnNo1, customerId: custId, issueDate: today, items: [] })).rejects.toThrow(/веќе постои/);
    await expect(caller.accounting.deliveryNoteCreate({ dnNumber: "ИС-999/2026", customerId: custId, issueDate: today, items: [] })).rejects.toThrow(/нема ставки/);
    // откажување: сè се враќа, бројот останува
    await caller.accounting.deliveryNoteCancel({ id: dn1.id });
    expect(await fg()).toBe(10);
    expect(await matQty()).toBe(100);
    expect(await delivered(conv.orderId)).toBe(0);
    expect(await one(`SELECT 1 AS x FROM inventory_transactions WHERE source_doc_type = 'delivery_note' AND source_doc_id = $1`, [dn1.id])).toBeUndefined();
    await expect(caller.accounting.deliveryNoteCancel({ id: dn1.id })).rejects.toThrow(/веќе откажана/);

    // целосна испорака → нарачката „Испорачана“; фактурирана испратница не се откажува; по бришење на нацртот се брише и се враќа
    const dn2 = await caller.accounting.deliveryNoteCreate({ dnNumber: dnNo2, customerId: custId, orderId: conv.orderId, issueDate: today,
      items: [{ description: "Конзола К1", quantity: "6", itemType: "product", productId: prodId }] });
    expect(await orderStatus(conv.orderId)).toBe("delivered");
    await expect(caller.customers.orderUpdate({ id: conv.orderId, status: "cancelled" })).rejects.toThrow(/испратници/);
    const dInv = await caller.accounting.deliveryNoteToInvoice({ deliveryNoteId: dn2.id });
    await expect(caller.accounting.deliveryNoteCancel({ id: dn2.id })).rejects.toThrow(/фактурирана/);
    await caller.accounting.invoiceDelete({ id: dInv.id });
    await caller.accounting.deliveryNoteDelete({ id: dn2.id });
    expect(await fg()).toBe(10);
    expect(await delivered(conv.orderId)).toBe(0);
    expect(await orderStatus(conv.orderId)).toBe("confirmed"); // назад, нема налози

    // фактура без испратница: издавањето ги изнесува производите и ја пишува испораката; откажувањето ги враќа
    const inv = await caller.accounting.invoiceCreate({ customerId: custId, orderId: conv.orderId, issueDate: today, subtotal: "5000", vatRate: "18", vatAmount: "900", totalAmount: "5900",
      items: [{ description: "Конзола К1", quantity: "5", unitPrice: "1000", totalPrice: "5000", vatRate: "18", productId: prodId, itemType: "product" }] });
    await caller.accounting.invoiceIssue({ id: inv.id, issueDate: today });
    expect(await fg()).toBe(5);
    expect(await delivered(conv.orderId)).toBe(5);
    expect((await one(`SELECT stock_moved FROM invoices WHERE id = $1`, [inv.id])).stock_moved).toBe(true);
    const dnNo3 = await caller.settings.nextDocNumber({ kind: "deliveryNote" });
    await expect(caller.accounting.deliveryNoteCreate({ dnNumber: dnNo3, customerId: custId, orderId: conv.orderId, issueDate: today,
      items: [{ description: "Конзола К1", quantity: "5", itemType: "product", productId: prodId }] })).rejects.toThrow(/останува уште 1/);
    await expect(caller.customers.orderUpdate({ id: conv.orderId, status: "cancelled" })).rejects.toThrow(/фактури/);
    await caller.accounting.invoiceUpdate({ id: inv.id, status: "cancelled" });
    expect(await fg()).toBe(10);
    expect(await delivered(conv.orderId)).toBe(0);
    expect((await one(`SELECT stock_moved FROM invoices WHERE id = $1`, [inv.id])).stock_moved).toBe(false);

    // нарачка без активни документи може да се откаже; бришење со историја не оди
    await caller.customers.orderUpdate({ id: conv.orderId, status: "cancelled" });
    expect(await orderStatus(conv.orderId)).toBe("cancelled");
    await expect(caller.customers.orderDelete({ id: conv.orderId })).rejects.toThrow(/Откажете ја нарачката/);
    // шифрарник со историја се деактивира наместо да се брише
    const cd = await caller.customers.customerDelete({ id: custId });
    expect(cd.deactivated).toBe(true);
    expect((await one(`SELECT is_active FROM customers WHERE id = $1`, [custId])).is_active).toBe("inactive");
    const pd = await caller.quotation.productDelete({ id: prodId });
    expect(pd.deactivated).toBe(true);
    await caller.customers.customerCreate({ name: "Без историја" });
    const freshId = (await caller.customers.customerList({})).find((c: any) => c.name === "Без историја").id;
    expect((await caller.customers.customerDelete({ id: freshId })).deactivated).toBe(false);
    expect(await one(`SELECT 1 AS x FROM customers WHERE id = $1`, [freshId])).toBeUndefined();
  });

  it("испратница од налог: откажувањето го враќа производот од налогот и испорачаното; втората е само за остатокот", async () => {
    const pool = (await import("./queries/connection")).getPool();
    const one = async (sql: string, p: any[]) => (await pool.query(sql, p)).rows[0];
    await caller.customers.customerCreate({ name: "Налог ДОО" });
    const custId = (await caller.customers.customerList({})).find((c: any) => c.name === "Налог ДОО").id;
    const qt = await caller.quotation.quotationCreate({ quoteNumber: "ПО-300/2026", customerId: custId, subtotal: "8000", vatAmount: "1440", totalAmount: "9440",
      items: [{ itemType: "service", description: "Ограда Ц", quantity: "20", unit: "m", unitPrice: "400", totalPrice: "8000" }] });
    await caller.quotation.quotationUpdate({ id: qt.id, status: "accepted" });
    const conv = await caller.quotation.quotationConvert({ quotationId: qt.id });
    await caller.production.orderFromChain({ orderId: conv.orderId });
    const woId = Number((await one(`SELECT id FROM work_orders WHERE order_id = $1`, [conv.orderId])).id);
    await caller.production.workOrderUpdate({ id: woId, status: "completed", producedQty: "1", producedUnit: "ком" });
    expect((await one(`SELECT status FROM orders WHERE id = $1`, [conv.orderId])).status).toBe("ready");
    const fgQty = async () => Number((await one(`SELECT COALESCE(SUM(quantity),0) AS q FROM finished_goods_stock WHERE work_order_id = $1`, [woId])).q);
    expect(await fgQty()).toBe(1);
    const dn = await caller.production.workOrderToDeliveryNote({ workOrderId: woId });
    const full: any = await caller.accounting.deliveryNoteById({ id: dn.id });
    expect(full.items.map((i: any) => [i.description, Number(i.quantity), i.unit, Number(i.unitPrice)])).toEqual([["Ограда Ц", 20, "m", 400]]);
    expect(await fgQty()).toBe(0);
    expect((await one(`SELECT status FROM orders WHERE id = $1`, [conv.orderId])).status).toBe("delivered");
    // фактурата по испратницата ја зема цената од нарачката: 20 × 400
    const d = await caller.accounting.deliveryNoteToInvoice({ deliveryNoteId: dn.id });
    expect(Number((await caller.accounting.invoiceById({ id: d.id })).subtotal)).toBe(8000);
    await caller.accounting.invoiceDelete({ id: d.id });
    await expect(caller.production.workOrderToDeliveryNote({ workOrderId: woId })).rejects.toThrow(/Нема залиха|целосно испорачана/);
    // откажување: производот од налогот се враќа, нарачката е повторно „Готова“ и испратницата може одново
    await caller.accounting.deliveryNoteCancel({ id: dn.id });
    expect(await fgQty()).toBe(1);
    expect(Number((await one(`SELECT COALESCE(SUM(delivered_qty),0) AS d FROM order_items WHERE order_id = $1`, [conv.orderId])).d)).toBe(0);
    expect((await one(`SELECT status FROM orders WHERE id = $1`, [conv.orderId])).status).toBe("ready");
    const dn2 = await caller.production.workOrderToDeliveryNote({ workOrderId: woId });
    expect(dn2.dnNumber).not.toBe(dn.dnNumber);
    expect((await one(`SELECT status FROM orders WHERE id = $1`, [conv.orderId])).status).toBe("delivered");
  });

  it("попис: залихата се израмнува на пребројаното и кога нешто влегло по отворањето; завршен не се менува", async () => {
    const pool = (await import("./queries/connection")).getPool();
    const matId = (await caller.storage.materialCreate({ name: "Цевка 30", code: "C30-CNT", type: "steel_sheet", unit: "m" })).id;
    await caller.storage.transactionCreate({ materialId: matId, warehouseId: ids.wh, type: "adjustment", quantity: "50" });
    const cnt = await caller.warehouse.countCreate({ countNumber: "ПП-900/2026", warehouseId: ids.wh, countDate: today });
    const item = (await pool.query(`SELECT id FROM inventory_count_items WHERE count_id = $1 AND material_id = $2`, [cnt.id, matId])).rows[0];
    await caller.warehouse.countUpdateItem({ id: item.id, countedQty: "47" }); // пребројани 47
    await caller.storage.transactionCreate({ materialId: matId, warehouseId: ids.wh, type: "adjustment", quantity: "10" }); // влегло по отворањето
    const both = await Promise.allSettled([caller.warehouse.countComplete({ id: cnt.id }), caller.warehouse.countComplete({ id: cnt.id })]);
    expect(both.filter((r) => r.status === "fulfilled")).toHaveLength(1);
    const qty = Number((await pool.query(`SELECT quantity FROM material_stock WHERE material_id = $1 AND warehouse_id = $2`, [matId, ids.wh])).rows[0].quantity);
    expect(qty).toBe(47);
    await expect(caller.warehouse.countUpdateItem({ id: item.id, countedQty: "40" })).rejects.toThrow(/завршен/);
  });

  it("тек на продажба: нарачка без понуда се гледа; уплатите се во валутата на фактурата", async () => {
    await caller.customers.customerCreate({ name: "Директна нарачка ДОО" });
    const custId = (await caller.customers.customerList({})).find((c: any) => c.name === "Директна нарачка ДОО").id;
    const ord = await caller.customers.orderCreate({ orderNumber: "НАР-900/2026", customerId: custId, status: "confirmed",
      items: [{ description: "Решетка", quantity: 2, unitPrice: "500", totalPrice: "1000" }] });
    const orderId = Number(ord.id);
    const list: any[] = await caller.ops.dealList({});
    const deal = list.find((d: any) => d.orderId === orderId);
    expect(deal).toBeTruthy();
    expect(deal.quotationId ?? null).toBeNull();
    const flow: any = await caller.ops.dealFlow({ orderId });
    expect(flow.stages.find((s: any) => s.key === "quote").status).toBe("skipped");
    // фактура во евра, платена во денари по курс: платено се прикажува во евра
    await caller.finance.rateSet({ date: today, currency: "EUR", rate: 61.5 });
    const inv = await caller.accounting.invoiceCreate({ customerId: custId, orderId, issueDate: today, currency: "EUR", subtotal: "100", vatRate: "0", vatAmount: "0", totalAmount: "100",
      vatExemptReason: "export", items: [{ description: "Решетка", quantity: "2", unitPrice: "50", totalPrice: "100", vatRate: "0" }] });
    await caller.accounting.invoiceIssue({ id: inv.id, issueDate: today });
    await caller.finance.cashCreate({ txDate: today, direction: "in", amount: 3075, invoiceId: inv.id });
    const flow2: any = await caller.ops.dealFlow({ orderId });
    // 3.075 ден. / 61,5 = 50 EUR — не се собираат денари со евра
    expect(flow2.stages.find((s: any) => s.key === "payment").detail).toBe("50 EUR од 100 EUR");
  });

  it("тек на продажба: испорачано од залиха без налог, дел од испораката, испратница без фактура, откажана нарачка", async () => {
    const pool = (await import("./queries/connection")).getPool();
    const fgh = await import("./fg-stock-helper");
    await caller.customers.customerCreate({ name: "Од залиха ДОО" });
    const custId = (await caller.customers.customerList({})).find((c: any) => c.name === "Од залиха ДОО").id;
    await caller.quotation.productCreate({ name: "Носач Н1", code: "N1-FLOW", category: "other", unit: "pcs", basis: "pcs" });
    const prodId = Number((await pool.query(`SELECT id FROM products WHERE code = 'N1-FLOW'`)).rows[0].id);
    await fgh.restockFg(prodId, 20, { notes: "тест" });
    const flowOf = async (orderId: number): Promise<any> => {
      const f: any = await caller.ops.dealFlow({ orderId });
      return { ...f, at: (key: string) => f.stages.find((s: any) => s.key === key) };
    };
    const listed = async (orderId: number, includeClosed = false) => (await caller.ops.dealList({ includeClosed })).some((d: any) => d.orderId === orderId);
    const newOrder = async (qty: number) => Number((await caller.customers.orderCreate({ orderNumber: (await caller.settings.nextDocNumber({ kind: "order" })), customerId: custId, status: "confirmed",
      items: [{ description: "Носач Н1", quantity: qty, unitPrice: "100", totalPrice: String(qty * 100), productId: prodId }] })).id);
    const deliver = async (orderId: number, qty: string) => (await caller.accounting.deliveryNoteCreate({ dnNumber: await caller.settings.nextDocNumber({ kind: "deliveryNote" }), customerId: custId, orderId, issueDate: today,
      items: [{ description: "Носач Н1", quantity: qty, itemType: "product", productId: prodId }] })).id;
    const number = async (dnId: number) => (await pool.query(`SELECT dn_number FROM delivery_notes WHERE id = $1`, [dnId])).rows[0].dn_number as string;

    // нова нарачка: чека производство (или испорака од залиха)
    const orderId = await newOrder(6);
    let f = await flowOf(orderId);
    expect([f.currentStage, f.at("wo").action]).toEqual(["wo", "workorder"]);
    // дел е испорачан од залиха: производство не се чека, следна е испратница за остатокот
    const dn1 = await deliver(orderId, "4");
    f = await flowOf(orderId);
    expect([f.at("wo").status, f.at("wo").action]).toEqual(["skipped", undefined]);
    expect(f.currentStage).toBe("delivery");
    expect(f.at("delivery").detail).toBe(`испорачан е дел (${await number(dn1)}), чека уште 1 ставка`);
    // сè е испорачано: следна е фактурата, по испратница
    const dn2 = await deliver(orderId, "2");
    f = await flowOf(orderId);
    expect([f.at("delivery").status, f.currentStage, f.at("invoice").action, f.at("invoice").actionLabel]).toEqual(["done", "invoice", "open", "Фактурирај ја испратницата"]);
    expect(f.at("invoice").href).toBe(`/ispratnici?q=${encodeURIComponent(await number(dn1))}`);
    // издадена е само фактурата од првата испратница: втората уште не е фактурирана
    const i1 = await caller.accounting.deliveryNoteToInvoice({ deliveryNoteId: dn1 });
    expect((await flowOf(orderId)).at("invoice").href).toBe(`/smetkovodstvo?open=${i1.id}`); // нацрт → за издавање
    const no1 = (await caller.accounting.invoiceIssue({ id: i1.id, issueDate: today })).invoiceNumber;
    f = await flowOf(orderId);
    expect(f.currentStage).toBe("invoice");
    expect(f.at("invoice").detail).toBe(`${no1}; без фактура: ${await number(dn2)}`);
    const i2 = await caller.accounting.deliveryNoteToInvoice({ deliveryNoteId: dn2 });
    await caller.accounting.invoiceIssue({ id: i2.id, issueDate: today });
    f = await flowOf(orderId);
    expect(f.currentStage).toBe("payment");
    expect(await listed(orderId)).toBe(true);
    // наплатени се двете: завршена, не стои „во тек“
    for (const i of [i1, i2]) {
      const inv = await caller.accounting.invoiceById({ id: i.id });
      await caller.finance.cashCreate({ txDate: today, direction: "in", amount: Number(inv.totalAmount), invoiceId: i.id });
    }
    f = await flowOf(orderId);
    expect([f.closed, f.currentStage]).toEqual([true, null]);
    expect([await listed(orderId), await listed(orderId, true)]).toEqual([false, true]);

    // фактура без испратница (робата излегува со фактурата): останува само наплатата
    const direct = await newOrder(3);
    const inv = await caller.accounting.invoiceCreate({ customerId: custId, orderId: direct, issueDate: today, subtotal: "300", vatRate: "18", vatAmount: "54", totalAmount: "354",
      items: [{ description: "Носач Н1", quantity: "3", unitPrice: "100", totalPrice: "300", vatRate: "18", productId: prodId, itemType: "product" }] });
    await caller.accounting.invoiceIssue({ id: inv.id, issueDate: today });
    f = await flowOf(direct);
    expect([f.at("wo").status, f.at("delivery").status, f.at("delivery").detail, f.currentStage]).toEqual(["skipped", "skipped", "испорачано без испратница", "payment"]);

    // отворен налог: и кога робата е испорачана, прво се завршува налогот
    const made = await newOrder(2);
    await caller.production.orderFromChain({ orderId: made });
    await deliver(made, "2");
    f = await flowOf(made);
    expect(f.currentStage).toBe("wo");
    expect(f.at("wo").detail).toMatch(/робата е испорачана, налогот уште е отворен/);

    // откажана нарачка (и од понуда): нема следен чекор и не стои „во тек“
    const qt = await caller.quotation.quotationCreate({ quoteNumber: await caller.settings.nextDocNumber({ kind: "quote" }), customerId: custId, subtotal: "100", vatAmount: "18", totalAmount: "118",
      items: [{ itemType: "product", referenceId: prodId, description: "Носач Н1", quantity: "1", unit: "ком", unitPrice: "100", totalPrice: "100" }] });
    await caller.quotation.quotationUpdate({ id: qt.id, status: "accepted" });
    const conv = await caller.quotation.quotationConvert({ quotationId: qt.id });
    expect(await listed(conv.orderId)).toBe(true);
    await caller.customers.orderUpdate({ id: conv.orderId, status: "cancelled" });
    f = await flowOf(conv.orderId);
    expect([f.cancelled, f.closed, f.currentStage, f.stages.some((s: any) => s.action)]).toEqual([true, false, null, false]);
    expect([await listed(conv.orderId), await listed(conv.orderId, true)]).toEqual([false, false]);
  });

  describe("пренос меѓу магацини", () => {
    const T: Record<string, number> = {};
    let pool: any;
    const val = async (sql: string, p: any[]) => Number((await pool.query(sql, p)).rows[0]?.v ?? 0);
    const qty = (m: number, w: number) => val(`SELECT quantity AS v FROM material_stock WHERE material_id = $1 AND warehouse_id = $2`, [m, w]);
    const avg = (m: number, w: number) => val(`SELECT avg_cost AS v FROM material_stock WHERE material_id = $1 AND warehouse_id = $2`, [m, w]);
    const total = (m: number) => val(`SELECT current_stock AS v FROM materials WHERE id = $1`, [m]);
    const value = (m: number) => val(`SELECT SUM(quantity * avg_cost) AS v FROM material_stock WHERE material_id = $1`, [m]);
    const lots = async (m: number, w: number) => (await pool.query(`SELECT heat_number AS h, remaining_qty AS q FROM material_lots
      WHERE material_id = $1 AND warehouse_id = $2 AND remaining_qty > 0 ORDER BY heat_number`, [m, w])).rows.map((r: any) => [r.h, Number(r.q)]);
    const receive = async (number: string, wh: number, quantity: string, unitPrice: string, heatNumber: string) => {
      const r = await caller.accounting.receiptCreate({ receiptNumber: number, warehouseId: wh, receiptDate: today,
        items: [{ materialId: T.sheet, quantity, unit: "kg", unitPrice, totalPrice: String(Number(quantity) * Number(unitPrice)), heatNumber }] });
      await caller.storage.processReceipt({ receiptId: r.id, warehouseId: wh, items: [] });
    };
    const draft = (items: any[], over: any = {}) => caller.warehouse.transferCreate({ fromWarehouseId: T.main, toWarehouseId: T.site, transferDate: today, items, ...over });
    const status = async (id: number) => (await caller.warehouse.transferById({ id })).status;

    it("магацини: нова шифра еднаш; главните не се деактивираат", async () => {
      pool = (await import("./queries/connection")).getPool();
      T.main = (await caller.warehouse.warehouseList()).find((w: any) => w.code === "GL-MAT").id;
      T.site = (await caller.warehouse.warehouseCreate({ code: "ГР-1", name: "Градилиште 1", type: "construction_site" })).id;
      await expect(caller.warehouse.warehouseCreate({ code: "гр-1", name: "Друго", type: "other" })).rejects.toThrow(/веќе постои/);
      await expect(caller.warehouse.warehouseUpdate({ id: T.main, isActive: "inactive" })).rejects.toThrow(/не се деактивира/);
      await expect(caller.warehouse.warehouseUpdate({ id: T.main, code: "X" })).rejects.toThrow(/не се менува/);
      await caller.warehouse.warehouseUpdate({ id: T.site, address: "Велес" });
      const o = await caller.warehouse.warehouseOverview();
      expect(o.find((w: any) => w.id === T.main)).toMatchObject({ system: true, main: true, active: true });
      expect(o.find((w: any) => w.id === T.site)).toMatchObject({ system: false, active: true, address: "Велес", materials: 0 });
    });

    it("нацрт: број по ред, проверки, измена — без да се мести залихата", async () => {
      T.sheet = (await caller.storage.materialCreate({ name: "Лим за пренос", code: "TR-1", type: "steel_sheet", unit: "kg" })).id;
      T.pipe = (await caller.storage.materialCreate({ name: "Цевка за пренос", code: "TR-2", type: "pipe", unit: "m" })).id;
      await receive("ПР-701/2026", T.main, "60", "50", "Ш-1");
      await receive("ПР-702/2026", T.main, "40", "75", "Ш-2"); // просек (60×50 + 40×75) / 100 = 60
      await receive("ПР-703/2026", T.site, "10", "100", "Ш-3");
      const one = [{ materialId: T.sheet, quantity: "30" }];
      await expect(draft(one, { toWarehouseId: T.main })).rejects.toThrow(/различни/);
      await expect(draft(one, { toWarehouseId: 999999 })).rejects.toThrow(/не постои/);
      await expect(draft(one, { transferDate: "" })).rejects.toThrow(/датум/);
      await expect(draft([])).rejects.toThrow(/нема ставки/);
      await expect(draft([{ materialId: T.sheet, quantity: "0" }])).rejects.toThrow(/поголема од 0/);
      await expect(draft([{ materialId: 999999, quantity: "1" }])).rejects.toThrow(/не постои/);
      const suggested = await caller.settings.nextDocNumber({ kind: "transfer" });
      const t = await draft(one);
      T.t1 = t.id;
      expect(t.transferNumber).toBe(suggested);
      expect(t.transferNumber).toMatch(/^ТР-\d{3}\/\d{4}$/);
      expect((await caller.search.globalSearch({ q: t.transferNumber })).find((h: any) => h.type === "Пренос")).toMatchObject({ title: t.transferNumber, href: `/sklad?transfer=${t.id}` });
      await expect(draft(one, { transferNumber: t.transferNumber })).rejects.toThrow(/веќе постои/);
      expect(await caller.settings.nextDocNumber({ kind: "transfer" })).not.toBe(suggested);
      await caller.warehouse.transferUpdate({ id: t.id, fromWarehouseId: T.main, toWarehouseId: T.site, transferDate: today, notes: "со комбе", items: [{ materialId: T.sheet, quantity: "70" }] });
      const full = await caller.warehouse.transferById({ id: t.id });
      expect(full).toMatchObject({ transferNumber: t.transferNumber, status: "draft", transferDate: today, notes: "со комбе", toName: "Градилиште 1", itemCount: 1 });
      expect(full.items[0]).toMatchObject({ materialName: "Лим за пренос", quantity: 70, unit: "kg", unitCost: null });
      expect([await qty(T.sheet, T.main), await qty(T.sheet, T.site)]).toEqual([100, 10]);
    });

    it("потврда: залихата, атестите и цената одат со робата; двоен клик поминува еднаш", async () => {
      const before = await value(T.sheet);
      const both = await Promise.allSettled([caller.warehouse.transferConfirm({ id: T.t1 }), caller.warehouse.transferConfirm({ id: T.t1 })]);
      expect(both.filter((r) => r.status === "fulfilled")).toHaveLength(1);
      expect([await qty(T.sheet, T.main), await qty(T.sheet, T.site), await total(T.sheet)]).toEqual([30, 80, 110]);
      expect([await avg(T.sheet, T.main), await avg(T.sheet, T.site)]).toEqual([60, 65]); // (10×100 + 70×60) / 80
      expect(await value(T.sheet)).toBe(before); // преносот не ја менува вредноста на залихата
      expect(await lots(T.sheet, T.main)).toEqual([["Ш-2", 30]]);
      expect(await lots(T.sheet, T.site)).toEqual([["Ш-1", 60], ["Ш-2", 10], ["Ш-3", 10]]);
      expect((await caller.warehouse.transferById({ id: T.t1 })).items[0].unitCost).toBe(60);
      await expect(caller.warehouse.transferUpdate({ id: T.t1, fromWarehouseId: T.main, toWarehouseId: T.site, transferDate: today, items: [{ materialId: T.sheet, quantity: "1" }] })).rejects.toThrow(/потврден/);
      // во списокот на материјали се гледа каде е залихата
      const m = (await caller.storage.materialList()).find((x: any) => x.id === T.sheet);
      expect(m.stockPlaces.map((p: any) => [p.name, p.quantity])).toEqual([["Главен Магацин - Материјали", 30], ["Градилиште 1", 80]]);
      // издавањето од главниот кажува каде е остатокот
      await expect(caller.storage.issueMaterial({ materialId: T.sheet, warehouseId: T.main, quantity: "50", sourceDocType: "work_order", sourceDocId: ids.wo }))
        .rejects.toThrow(/има 30, потребно 50.*„Градилиште 1“: 80.*пренос/);
    });

    it("недостиг: ги кажува сите материјали и ништо не се мести; два преноси на истата роба — само едниот", async () => {
      const t = await draft([{ materialId: T.sheet, quantity: "20" }, { materialId: T.sheet, quantity: "20" }, { materialId: T.pipe, quantity: "5" }]);
      await expect(caller.warehouse.transferConfirm({ id: t.id })).rejects.toThrow(/„Лим за пренос“ \(има 30, потребно 40\).*„Цевка за пренос“ \(има 0, потребно 5\)/);
      expect([await qty(T.sheet, T.main), await status(t.id)]).toEqual([30, "draft"]);
      expect(await caller.warehouse.transferCancel({ id: t.id, reason: "погрешен внес" })).toMatchObject({ reversed: false });
      expect(await caller.warehouse.transferById({ id: t.id })).toMatchObject({ status: "cancelled", reversed: false, notes: "Откажан: погрешен внес" });
      await expect(caller.warehouse.transferConfirm({ id: t.id })).rejects.toThrow(/откажан/);

      const a = await draft([{ materialId: T.sheet, quantity: "20" }]), b = await draft([{ materialId: T.sheet, quantity: "20" }]);
      const r = await Promise.allSettled([caller.warehouse.transferConfirm({ id: a.id }), caller.warehouse.transferConfirm({ id: b.id })]);
      expect(r.filter((x) => x.status === "fulfilled")).toHaveLength(1);
      expect([await qty(T.sheet, T.main), await qty(T.sheet, T.site)]).toEqual([10, 100]);
      for (const x of [a, b]) await caller.warehouse.transferCancel({ id: x.id }); // едниот е нацрт, другиот се сторнира
      expect([await qty(T.sheet, T.main), await qty(T.sheet, T.site)]).toEqual([30, 80]);

      // двоен клик кога има залиха и за двапати: пак се мести само еднаш (и при сторно)
      const c = await draft([{ materialId: T.sheet, quantity: "5" }]);
      const twice = (f: () => Promise<any>) => Promise.allSettled([f(), f()]).then((x) => x.filter((y) => y.status === "fulfilled").length);
      expect(await twice(() => caller.warehouse.transferConfirm({ id: c.id }))).toBe(1);
      expect([await qty(T.sheet, T.main), await qty(T.sheet, T.site)]).toEqual([25, 85]);
      expect(await twice(() => caller.warehouse.transferCancel({ id: c.id }))).toBe(1);
      expect([await qty(T.sheet, T.main), await qty(T.sheet, T.site)]).toEqual([30, 80]);
    });

    it("сторно: робата, атестите и цената се враќаат; ако е потрошена — не се сторнира", async () => {
      await caller.storage.transactionCreate({ materialId: T.sheet, warehouseId: T.site, type: "issue", quantity: "20" });
      await expect(caller.warehouse.transferCancel({ id: T.t1 })).rejects.toThrow(/не може да се сторнира.*„Градилиште 1“.*има 60, потребно 70/);
      expect([await qty(T.sheet, T.site), await status(T.t1)]).toEqual([60, "confirmed"]);
      await caller.storage.transactionCreate({ materialId: T.sheet, warehouseId: T.site, type: "return", quantity: "20" });
      expect(await caller.warehouse.transferCancel({ id: T.t1 })).toMatchObject({ reversed: true });
      expect([await qty(T.sheet, T.main), await qty(T.sheet, T.site), await total(T.sheet)]).toEqual([100, 10, 110]);
      expect([await avg(T.sheet, T.main), await avg(T.sheet, T.site)]).toEqual([60, 100]); // просеците како пред преносот
      await expect(caller.warehouse.transferCancel({ id: T.t1 })).rejects.toThrow(/веќе откажан/);
      expect((await caller.warehouse.transferList({ status: "cancelled" })).find((x: any) => x.id === T.t1)).toMatchObject({ reversed: true, notes: "со комбе" });
      const moves = (await pool.query(`SELECT source_doc_type AS d, type AS t, quantity AS q FROM inventory_transactions WHERE source_doc_id = $1 AND source_doc_type LIKE 'transfer%' ORDER BY id`, [T.t1])).rows;
      expect(moves.map((m: any) => [m.d, m.t, Number(m.q)])).toEqual([["transfer", "transfer_out", 70], ["transfer", "transfer_in", 70], ["transfer_reversal", "transfer_out", 70], ["transfer_reversal", "transfer_in", 70]]);
    });

    it("рачно движење по магацин; магацин со роба не се деактивира, празен да", async () => {
      // корекцијата важи за избраниот магацин; без избор — главниот
      await caller.storage.transactionCreate({ materialId: T.sheet, warehouseId: T.site, type: "adjustment", quantity: "8" });
      await caller.storage.transactionCreate({ materialId: T.sheet, type: "adjustment", quantity: "90" });
      expect([await qty(T.sheet, T.main), await qty(T.sheet, T.site), await total(T.sheet)]).toEqual([90, 8, 98]);
      await expect(caller.warehouse.warehouseUpdate({ id: T.site, isActive: "inactive" })).rejects.toThrow(/има залиха/);
      const back = await draft([{ materialId: T.sheet, quantity: "8" }], { fromWarehouseId: T.site, toWarehouseId: T.main });
      await caller.warehouse.transferConfirm({ id: back.id });
      const open = await draft([{ materialId: T.sheet, quantity: "1" }]);
      await expect(caller.warehouse.warehouseUpdate({ id: T.site, isActive: "inactive" })).rejects.toThrow(/пренос во нацрт/);
      await caller.warehouse.transferCancel({ id: open.id });
      await caller.warehouse.warehouseUpdate({ id: T.site, isActive: "inactive" });
      await expect(draft([{ materialId: T.sheet, quantity: "1" }])).rejects.toThrow(/неактивен/);
      await expect(caller.warehouse.transferCancel({ id: back.id })).rejects.toThrow(/неактивен/); // сторното би вратило роба во затворен магацин
      await caller.warehouse.warehouseUpdate({ id: T.site, isActive: "active" });
    });

    it("залиха само на картичката е во главниот магацин: се пренесува, се прима и не се губи; резервираното се гледа", async () => {
      await pool.query(`UPDATE materials SET current_stock = 12, avg_cost = 8 WHERE id = $1`, [T.pipe]);
      const wo = await caller.production.workOrderCreate({ woNumber: "РН-901/2026", description: "Резервација за пренос" });
      await caller.production.woMaterialCreate({ workOrderId: wo.id, materialId: T.pipe, quantity: "9" });
      const stockOf = async (wh: number) => (await caller.warehouse.transferSourceStock({ warehouseId: wh })).find((x: any) => x.materialId === T.pipe);
      expect(await stockOf(T.main)).toMatchObject({ name: "Цевка за пренос", quantity: 12, reserved: 9 });
      expect(await stockOf(T.site)).toBeUndefined();
      const t = await draft([{ materialId: T.pipe, quantity: "5" }]);
      await caller.warehouse.transferConfirm({ id: t.id });
      expect([await qty(T.pipe, T.main), await qty(T.pipe, T.site), await total(T.pipe), await avg(T.pipe, T.site)]).toEqual([7, 5, 12, 8]);
      // приемница на материјал воден само на картичката: старата залиха останува
      const card = (await caller.storage.materialCreate({ name: "Само картичка", code: "TR-3", type: "other", unit: "pcs" })).id;
      await pool.query(`UPDATE materials SET current_stock = 100, avg_cost = 10 WHERE id = $1`, [card]);
      const r = await caller.accounting.receiptCreate({ receiptNumber: "ПР-704/2026", warehouseId: T.main, receiptDate: today, items: [{ materialId: card, quantity: "10", unit: "pcs", unitPrice: "10", totalPrice: "100" }] });
      await caller.storage.processReceipt({ receiptId: r.id, warehouseId: T.main, items: [] });
      expect([await total(card), await qty(card, T.main)]).toEqual([110, 110]);
    });

    it("оператор прави пренос; само за читање — не", async () => {
      const { appRouter } = await import("./router");
      const as = (role: string): any => appRouter.createCaller({ req: new Request("http://test"), resHeaders: new Headers(), actor: { id: null, name: role, role } } as any);
      const input = { fromWarehouseId: T.main, toWarehouseId: T.site, transferDate: today, items: [{ materialId: T.sheet, quantity: "1" }] };
      const gate = process.env.DISABLE_USER_GATE;
      delete process.env.DISABLE_USER_GATE;
      try {
        await expect(as("viewer").warehouse.transferCreate(input)).rejects.toThrow(/Немаш дозвола/);
        expect((await as("operator").warehouse.transferCreate(input)).transferNumber).toMatch(/^ТР-/);
        expect(Array.isArray(await as("viewer").warehouse.transferList())).toBe(true);
      } finally { process.env.DISABLE_USER_GATE = gate; }
    });
  });

  describe("потенцијални продажби, контакт лица и задачи", () => {
    let pool: any;
    const one = async (sql: string, p: any[] = []) => (await pool.query(sql, p)).rows[0];
    const card = async (id: number): Promise<any> => (await caller.crm.oppList({ id }))[0];
    const quoteStatus = async (id: number) => (await one(`SELECT status FROM quotations WHERE id = $1`, [id])).status;
    // датум во Скопје (како серверот), не UTC — инаку тестот паѓа меѓу полноќ локално и полноќ UTC
    const skDay = (n: number) => new Intl.DateTimeFormat("en-CA", { timeZone: "Europe/Skopje" }).format(new Date(Date.now() + n * 86400000));
    const S = { firm: 0, ana: 0 };
    beforeAll(async () => { pool = (await import("./queries/connection")).getPool(); });

    it("клиент: ознаки, продавач и еден ЕДБ за документите; контакт лицето е исто во листата и кај контактите", async () => {
      const firm = await caller.customers.customerCreate({ name: "Метал Про ДООЕЛ", company: "Метал Про", taxNumber: "4080012345678", city: "Битола", email: "info@metalpro.mk", phone: "047 111 222",
        contactPerson: "Ана Петрова", tags: ["VIP", "ограда", "VIP"], owner: "Марко", paymentDays: 30, creditLimit: 50000 });
      S.firm = firm.id;
      expect(await one(`SELECT edb, tax_number, contact_person, credit_limit::int AS cl FROM customers WHERE id = $1`, [firm.id])).toEqual({ edb: "4080012345678", tax_number: "4080012345678", contact_person: "Ана Петрова", cl: 50000 });
      const f: any = await caller.crm.firmById({ id: firm.id });
      expect(f).toMatchObject({ tags: ["VIP", "ограда"], owner: "Марко", taxNumber: "4080012345678", paymentDays: 30 });
      expect(f.overview.openDeals).toBe(0);
      // само пратените полиња се менуваат; празно ја брише вредноста
      await caller.customers.customerUpdate({ id: firm.id, taxNumber: "4080099999999", phone: "" });
      expect(await one(`SELECT edb, tax_number, phone, city FROM customers WHERE id = $1`, [firm.id])).toEqual({ edb: "4080099999999", tax_number: "4080099999999", phone: null, city: "Битола" });
      const ids_ = async (i: any) => (await caller.crm.firmList(i)).map((x: any) => x.id);
      expect(await ids_({ tag: "vip" })).toContain(firm.id);
      expect(await ids_({ tag: "VI" })).not.toContain(firm.id); // цела ознака, не дел од збор
      expect(await ids_({ search: "метал про" })).toContain(firm.id);
      expect(await ids_({ search: "петрова" })).toContain(firm.id); // и по контакт лице
      expect(await ids_({ inactive: true })).not.toContain(firm.id);
      expect((await caller.crm.firmTagsList()).find((x: any) => x.tag === "VIP")).toBeTruthy();
    });

    it("контакти: еден главен; новиот главен е и „контакт лице“ на клиентот; избришан не се враќа", async () => {
      const contacts = async (): Promise<any[]> => caller.crm.contactList({ customerId: S.firm });
      expect((await contacts()).map((c) => [c.name, c.isPrimary, c.email])).toEqual([["Ана Петрова", true, "info@metalpro.mk"]]);
      S.ana = (await contacts())[0].id;
      const c2 = await caller.crm.contactSave({ customerId: S.firm, name: "Иван Иванов", position: "Директор", email: "ivan@metalpro.mk", isPrimary: true });
      expect((await contacts()).map((c) => [c.name, c.isPrimary])).toEqual([["Иван Иванов", true], ["Ана Петрова", false]]);
      const person = async () => (await one(`SELECT contact_person AS p FROM customers WHERE id = $1`, [S.firm])).p;
      expect(await person()).toBe("Иван Иванов");
      await caller.crm.contactDelete({ id: c2.id });
      expect((await contacts()).map((c) => [c.name, c.isPrimary])).toEqual([["Ана Петрова", true]]);
      expect(await person()).toBe("Ана Петрова");
      // клиент без ниеден контакт: повторен старт (надградба на базата) не го враќа избришаниот
      const x = await caller.customers.customerCreate({ name: "Еден контакт", contactPerson: "Сам Самоски" });
      await caller.crm.contactDelete({ id: (await caller.crm.contactList({ customerId: x.id }))[0].id });
      const { getExtraSql } = await import("./init-db-v2");
      for (const s of getExtraSql().filter((s: string) => /INSERT INTO "?crm_contacts"?/.test(s))) await pool.query(s);
      expect(await caller.crm.contactList({ customerId: x.id })).toEqual([]);
      // клиент без документи се брише заедно со своите контакти
      await caller.crm.contactSave({ customerId: x.id, name: "Нов Контакт" });
      expect((await caller.customers.customerDelete({ id: x.id })).deactivated).toBe(false);
      expect((await one(`SELECT COUNT(*)::int AS n FROM crm_contacts WHERE customer_id = $1`, [x.id])).n).toBe(0);
    });

    it("картичка и понуда кажуваат исто: нацрт, испратена, одбиена, прифатена, нарачка", async () => {
      await expect(caller.crm.oppSave({ customerId: ids.cust, contactId: S.ana, title: "Погрешен контакт", value: 1, stage: "new" })).rejects.toThrow(/контакт/i);
      const deal = await caller.crm.oppSave({ customerId: S.firm, contactId: S.ana, title: "Ограда 120 m", value: 480000, stage: "new", probability: 10, owner: "Марко" });
      // задача не е контакт; повик е
      await caller.crm.activityUpsert({ opportunityId: deal.id, kind: "task", subject: "Побарај цртеж", dueDate: skDay(5) });
      expect(await card(deal.id)).toMatchObject({ stage: "new", nextTask: { subject: "Побарај цртеж", dueDate: skDay(5) } });
      await caller.crm.activityUpsert({ opportunityId: deal.id, kind: "call", subject: "Повик за мерки" });
      expect(await card(deal.id)).toMatchObject({ stage: "contacted", probability: 25, contact: "Ана Петрова", closedAt: null });
      // нацрт-понуда уште не е „Понуда пратена“
      const qt: any = await caller.crm.oppToQuotation({ opportunityId: deal.id });
      expect(Number((await one(`SELECT opportunity_id FROM quotations WHERE id = $1`, [qt.id])).opportunity_id)).toBe(deal.id);
      expect(await card(deal.id)).toMatchObject({ stage: "quoting", probability: 40, quoteStatus: "draft", quoteSentAt: null });
      // рачно означена „Испратена“ → датум на праќање и колона
      await caller.quotation.quotationUpdate({ id: qt.id, status: "sent" });
      expect(await card(deal.id)).toMatchObject({ stage: "quoted", probability: 60 });
      expect((await card(deal.id)).quoteSentAt).toBeInstanceOf(Date);
      // изгубена бара причина; понудата станува одбиена со истата причина
      await expect(caller.crm.dealMove({ id: deal.id, stage: "lost" })).rejects.toThrow(/зошто/);
      expect((await card(deal.id)).stage).toBe("quoted");
      expect(await caller.crm.dealMove({ id: deal.id, stage: "lost", lostReason: "price", lostNote: "10% поскапо" })).toMatchObject({ probability: 0, quote: { status: "rejected" } });
      expect(await one(`SELECT status, lost_reason, lost_note FROM quotations WHERE id = $1`, [qt.id])).toEqual({ status: "rejected", lost_reason: "price", lost_note: "10% поскапо" });
      expect((await card(deal.id)).closedAt).not.toBeNull();
      // вратена во „Понуда пратена“ → понудата пак чека одговор
      await caller.crm.dealMove({ id: deal.id, stage: "quoted" });
      expect(await quoteStatus(qt.id)).toBe("sent");
      expect(await card(deal.id)).toMatchObject({ stage: "quoted", closedAt: null, lostReason: null });
      // одбиена во Понуди → изгубена на таблата, па прифатена → добиена
      await caller.crm.quotationLost({ quotationId: qt.id, reason: "delivery" });
      expect(await card(deal.id)).toMatchObject({ stage: "lost", lostReason: "delivery" });
      await caller.quotation.quotationUpdate({ id: qt.id, status: "accepted" });
      expect(await card(deal.id)).toMatchObject({ stage: "won", probability: 100, lostReason: null });
      // нарачка → останува добиена додека нарачката не се откаже
      const conv: any = await caller.quotation.quotationConvert({ quotationId: qt.id });
      await expect(caller.crm.dealMove({ id: deal.id, stage: "lost", lostReason: "cancelled" })).rejects.toThrow(new RegExp(`нарачка ${conv.orderNumber}`));
      const tl: any = await caller.crm.oppTimeline({ id: deal.id });
      expect(tl.steps.map((s: any) => s.kind)).toEqual(["quote", "order"]);
      await caller.customers.orderUpdate({ id: conv.orderId, status: "cancelled" });
      await caller.crm.dealMove({ id: deal.id, stage: "lost", lostReason: "cancelled" });
      expect([await quoteStatus(qt.id), (await card(deal.id)).stage]).toEqual(["rejected", "lost"]);
      expect((await caller.crm.firmById({ id: S.firm })).overview.openDeals).toBe(0);
    });

    it("формуларот на картичката ги почитува истите правила; бришењето ги чува понудата и белешките", async () => {
      const deal = await caller.crm.oppSave({ customerId: S.firm, title: "Порта", value: 1000, currency: "EUR", stage: "new", probability: 10 });
      const qt: any = await caller.crm.oppToQuotation({ opportunityId: deal.id });
      const form = { id: deal.id, customerId: S.firm, title: "Порта 4 m", value: 1200, probability: 60 };
      await expect(caller.crm.oppSave({ ...form, stage: "lost" })).rejects.toThrow(/зошто/);
      expect((await card(deal.id)).title).toBe("Порта"); // одбиено → ништо не е запишано
      expect((await caller.crm.oppSave({ ...form, stage: "quoted" })).quote).toMatchObject({ status: "sent" });
      expect(await card(deal.id)).toMatchObject({ title: "Порта 4 m", stage: "quoted", quotationId: qt.id, currency: "EUR", nextTask: null });
      await caller.crm.activityUpsert({ opportunityId: deal.id, kind: "call", subject: "Разговор за порта" });
      await caller.crm.oppDelete({ id: deal.id });
      expect(await card(deal.id)).toBeUndefined();
      expect(await one(`SELECT opportunity_id FROM quotations WHERE id = $1`, [qt.id])).toEqual({ opportunity_id: null });
      expect(await one(`SELECT opportunity_id, customer_id FROM crm_activities WHERE subject = 'Разговор за порта'`)).toEqual({ opportunity_id: null, customer_id: S.firm });
    });

    it("износите во странска валута се собираат во денари", async () => {
      const c = await caller.customers.customerCreate({ name: "Девизен ДОО" });
      const day = skDay(0);
      await pool.query(`DELETE FROM exchange_rates WHERE currency = 'EUR' AND rate_date = $1`, [day]);
      await pool.query(`INSERT INTO exchange_rates (rate_date, currency, rate) VALUES ($1, 'EUR', 61.5)`, [day]);
      await caller.crm.oppSave({ customerId: c.id, title: "Во евра", value: 1000, currency: "EUR", stage: "contacted" });
      await caller.crm.oppSave({ customerId: c.id, title: "Во денари", value: 500, stage: "contacted" });
      expect((await caller.crm.firmList({ search: "Девизен" }))[0]).toMatchObject({ openDeals: 2, openValue: 62000 });
      expect((await caller.crm.firmById({ id: c.id })).overview.openDealsValue).toBe(62000);
      expect((await caller.crm.oppList({ customerId: c.id })).map((o: any) => o.valueMkd).sort((a: number, b: number) => a - b)).toEqual([500, 61500]);
      const year = { from: `${day.slice(0, 4)}-01-01`, to: `${day.slice(0, 4)}-12-31` };
      const rep: any = await caller.crm.crmReport(year);
      expect(rep.pipeline.map((r: any) => r.stage)).toEqual(["new", "contacted", "quoting", "quoted"]);
      expect(rep.pipeline.find((r: any) => r.stage === "contacted").value).toBe((await caller.crm.crmStats(year)).pipeline.find((r: any) => r.stage === "contacted").value);
      expect(rep.quoteToOrder.quotes).toBeGreaterThan(0);
      expect(rep.activitiesBySalesperson.length).toBeGreaterThan(0);
    });

    it("„Мои задачи“: доцнат, денес, наскоро; ничија задача ја гледа секој, туѓа — не", async () => {
      const { appRouter } = await import("./router");
      const as = (name: string, id: number | null = 7): any => appRouter.createCaller({ req: new Request("http://test"), resHeaders: new Headers(), actor: { id, name, role: "manager" } } as any);
      const add = (subject: string, due: number, assignee: string | null) => caller.crm.activityUpsert({ contactId: S.ana, kind: "task", subject, dueDate: skDay(due), assignee });
      await add("Доцни задача", -2, "Марко"); await add("Денешна задача", 0, "Марко"); await add("Наскоро", 3, "Марко"); await add("Туѓа задача", 0, "Елена"); await add("Ничија задача", 0, null);
      const names = (b: any[]) => b.map((t) => t.subject);
      const mine: any = await as("Марко").crm.myTasksList();
      expect(mine.who).toBe("Марко");
      expect(names(mine.overdue)).toContain("Доцни задача");
      expect(names(mine.today)).toEqual(expect.arrayContaining(["Денешна задача", "Ничија задача"]));
      expect(names(mine.today)).not.toContain("Туѓа задача");
      expect(names(mine.upcoming)).toContain("Наскоро");
      expect(names((await as("Марко").crm.myTasksList({ all: true })).today)).toContain("Туѓа задача");
      // нова задача без избран извршител е моја; клиентот се зема од контактот
      const t = await as("Марко").crm.activityUpsert({ contactId: S.ana, kind: "task", subject: "Моја нова", dueDate: skDay(1) });
      expect(await one(`SELECT assignee, customer_id FROM crm_activities WHERE id = $1`, [t.id])).toEqual({ assignee: "Марко", customer_id: S.firm });
      expect((await caller.crm.contactById({ id: S.ana })).activities.length).toBeGreaterThanOrEqual(6);
      expect((await caller.crm.activityFeedList({ customerId: S.firm })).length).toBeGreaterThanOrEqual(6);
    });

    it("задача: измена, завршување, враќање и бришење; погрешно внесен вид се поправа", async () => {
      const row = async (id: number) => one(`SELECT kind, subject, due_date::text AS due, assignee, done_at IS NOT NULL AS done FROM crm_activities WHERE id = $1`, [id]);
      const who = { customerId: S.firm, contactId: S.ana };
      const { id } = await caller.crm.activityUpsert({ ...who, kind: "task", subject: "Прати мостра", dueDate: skDay(1), assignee: "Елена" });
      await caller.crm.activityUpsert({ id, ...who, kind: "task", subject: "Прати мостра и цена", dueDate: skDay(4), assignee: "Марко" });
      expect(await row(id)).toEqual({ kind: "task", subject: "Прати мостра и цена", due: skDay(4), assignee: "Марко", done: false });
      await caller.crm.activityDone({ id, done: true });
      await caller.crm.activityUpsert({ id, ...who, kind: "task", subject: "Пратена мостра", dueDate: skDay(4), assignee: "Марко", done: true });
      expect(await row(id)).toMatchObject({ subject: "Пратена мостра", done: true });
      await caller.crm.activityDone({ id, done: false });
      expect((await row(id)).done).toBe(false);
      await caller.crm.activityUpsert({ id, ...who, kind: "call", subject: "Разговор за мостра" });
      expect(await row(id)).toMatchObject({ kind: "call", due: null, done: true });
      await caller.crm.activityDelete({ id });
      expect(await row(id)).toBeUndefined();
    });

    it("страница на клиентот: документи, услови и посебни цени, луѓе за избор", async () => {
      const docs: any = await caller.crm.firmDocsList({ id: S.firm });
      expect(docs.quotes.length).toBeGreaterThan(0);
      expect(docs.quotes[0]).toHaveProperty("sentAt");
      expect(await caller.crm.customerTerms({ customerId: S.firm })).toMatchObject({ paymentDays: 30 });
      expect(await caller.crm.crmPeopleList()).toEqual(expect.arrayContaining(["Марко", "Елена"]));
      expect(await caller.mail.mailStatus()).toHaveProperty("configured");
    });

    it("понуда по е-пошта: датум, статус и запис кај клиентот; потсетник по 3 дена што сам се затвора", async () => {
      const nodemailer = (await import("nodemailer")).default;
      const mail = await import("./mail-router");
      const { runCrmReminders, sendDailyTasks } = await import("./crm-reminders");
      const firm = await caller.customers.customerCreate({ name: "Градба Плус ДОО", company: "Градба Плус", owner: "Елена" });
      const sara = await caller.crm.contactSave({ customerId: firm.id, name: "Сара Николова", email: "sara@gradba.mk" });
      const deal = await caller.crm.oppSave({ customerId: firm.id, contactId: sara.id, title: "Скали", value: 210000, stage: "new", owner: "Елена" });
      const qt: any = await caller.crm.oppToQuotation({ opportunityId: deal.id });
      const msg = { to: ["Sara@Gradba.mk"], cc: ["sef@gradba.mk"], subject: "Понуда П-1", body: "Почитувани,", filename: "Ponuda-P-1.pdf", pdfBase64: Buffer.from("%PDF-1.4 test".repeat(20)).toString("base64"), docType: "quotation", docId: qt.id };

      // без поставена е-пошта → јасна порака, а понудата останува нацрт
      const prevHost = process.env.SMTP_HOST; delete process.env.SMTP_HOST;
      await expect(caller.mail.sendDocument(msg)).rejects.toThrow(/Не е поставена е-пошта за праќање/);
      expect(await quoteStatus(qt.id)).toBe("draft");

      // лажен транспорт (ништо не излегува од тестот)
      const out: any[] = [];
      mail.__setTestMailTransport({ t: { sendMail: async (m: any) => { out.push(m); return nodemailer.createTransport({ jsonTransport: true }).sendMail(m); } }, from: "erp@test.mk" });
      try {
        expect(await caller.mail.sendDocument(msg)).toMatchObject({ success: true, status: "sent", logged: true });
        expect(await card(deal.id)).toMatchObject({ stage: "quoted", quoteStatus: "sent" });
        expect((await one(`SELECT sent_at FROM quotations WHERE id = $1`, [qt.id])).sent_at).not.toBeNull();
        expect((await caller.crm.firmEmailsList({ id: firm.id }))[0]).toMatchObject({ direction: "out", subject: "Понуда П-1", to: "Sara@Gradba.mk", cc: "sef@gradba.mk", contact: "Сара Николова" });
        const acts = (await pool.query(`SELECT * FROM crm_activities WHERE quotation_id = $1 AND kind = 'email'`, [qt.id])).rows;
        expect(acts.map((a: any) => [Number(a.contact_id), Number(a.opportunity_id)])).toEqual([[sara.id, deal.id]]);

        // испратена пред 4 дена → една задача за продавачот; повторување не создава друга
        const sentAgo = async (n: number) => pool.query(`UPDATE quotations SET sent_at = now() - $2::int * interval '1 day' WHERE id = $1`, [qt.id, n]);
        const task = async () => (await pool.query(`SELECT subject, assignee, done_at FROM crm_activities WHERE quotation_id = $1 AND auto_key LIKE 'quote_followup:%' ORDER BY id DESC LIMIT 1`, [qt.id])).rows[0];
        const note = async () => (await caller.crm.notificationList({ limit: 200 })).items.find((x: any) => x.kind === "quote_followup" && x.link === `/ponudi?open=${qt.id}` && !x.read);
        await sentAgo(1); await runCrmReminders();
        expect(await task()).toBeUndefined();
        await sentAgo(4);
        expect((await runCrmReminders()).tasksCreated).toBeGreaterThanOrEqual(1);
        expect(await task()).toMatchObject({ assignee: "Елена", done_at: null });
        expect((await task()).subject).toMatch(/^Јави се за понудата .* — Градба Плус \(испратена \d\d\.\d\d\.\d{4}, нема одговор\)$/);
        expect(await note()).toBeTruthy();
        expect(await runCrmReminders()).toMatchObject({ tasksCreated: 0, notificationsCreated: 0 });

        // утринска порака: само со вклучена поставка и внесена адреса
        expect(await sendDailyTasks()).toBe(0);
        await caller.crm.crmRemindersSet({ enabled: true, quoteFollowupDays: 5, digest: true, emails: { "Елена": "elena@firma.mk" } });
        expect(await caller.crm.crmRemindersGet()).toMatchObject({ effectiveDays: 5, digest: true, mailReady: true });
        expect(await sendDailyTasks()).toBe(1);
        expect(out.at(-1)).toMatchObject({ to: "elena@firma.mk" });
        expect(out.at(-1).text).toMatch(/Здраво Елена,[\s\S]*Јави се за понудата/);
        await caller.crm.crmRemindersSet({ enabled: true, quoteFollowupDays: 3, digest: false, emails: {} });

        // истата понуда пратена повторно → старата задача се затвора, броењето почнува одново
        await caller.mail.sendDocument(msg);
        expect((await task()).done_at).not.toBeNull();
        expect(await note()).toBeUndefined();
        await sentAgo(3);
        await runCrmReminders();
        expect((await task()).done_at).toBeNull();
        // клиентот прифати → задачата и известувањето исчезнуваат сами
        await caller.quotation.quotationUpdate({ id: qt.id, status: "accepted" });
        expect((await task()).done_at).not.toBeNull();
        expect(await note()).toBeUndefined();
        expect((await card(deal.id)).stage).toBe("won");
      } finally {
        mail.__setTestMailTransport(null);
        if (prevHost !== undefined) process.env.SMTP_HOST = prevHost;
      }
    });

    it("поминат рок за одлука: задача што се затвора со нов рок; секој ги чита само своите известувања", async () => {
      const { runCrmReminders } = await import("./crm-reminders");
      const { appRouter } = await import("./router");
      const as = (name: string, role: string): any => appRouter.createCaller({ req: new Request("http://test"), resHeaders: new Headers(), actor: { id: 9, name, role } } as any);
      const deal = { customerId: S.firm, title: "Настрешница", value: 90000, stage: "contacted", owner: "Марко" };
      const { id } = await caller.crm.oppSave({ ...deal, expectedClose: skDay(-3) });
      await runCrmReminders();
      const open = async () => (await pool.query(`SELECT subject FROM crm_activities WHERE opportunity_id = $1 AND kind = 'task' AND done_at IS NULL`, [id])).rows;
      expect((await open()).map((r: any) => r.subject)).toEqual([expect.stringMatching(/^Провери „Настрешница“ — рокот за одлука беше \d\d\.\d\d\.\d{4}/)]);
      const mine = async (name: string, role = "manager") => (await as(name, role).crm.notificationList({ limit: 200 })).items.filter((n: any) => !n.read);
      expect((await mine("Марко")).some((n: any) => n.link === `/crm?deal=${id}`)).toBe(true);
      expect((await mine("Марко")).filter((n: any) => n.kind === "tasks_overdue" && n.recipient === "Марко").length).toBe(1); // едно дневно, не по задача
      expect((await mine("Елена")).some((n: any) => n.link === `/crm?deal=${id}`)).toBe(false);
      expect(await mine("Оператор", "operator")).toEqual([]);
      await as("Елена", "manager").crm.notificationReadAll();
      expect((await mine("Марко")).some((n: any) => n.link === `/crm?deal=${id}`)).toBe(true);
      expect(await caller.crm.crmRemindersRunNow()).toMatchObject({ tasksCreated: 0, notificationsCreated: 0 });
      await caller.crm.oppSave({ ...deal, id, expectedClose: skDay(14) });
      expect(await open()).toEqual([]);
      expect((await mine("Марко")).some((n: any) => n.link === `/crm?deal=${id}`)).toBe(false);
    });

    it("барање од порталот: задача и известување за продавачот на клиентот, што се затвораат штом ќе му се одговори", async () => {
      const crm = await import("./crm-router");
      const { id } = await crm.portalRfq(S.firm, { title: "Капаци", message: "50 парчиња", contact: "Сања, 070 555 010", files: [] });
      const state = async () => one(`SELECT (SELECT COUNT(*)::int FROM crm_activities WHERE opportunity_id = $1 AND kind = 'task' AND done_at IS NULL) AS tasks,
        (SELECT COUNT(*)::int FROM crm_notifications WHERE dedupe_key = 'portal_request:' || $1 AND recipient = 'Марко' AND read_at IS NULL) AS unread`, [String(id)]);
      expect(await card(id)).toMatchObject({ stage: "new", source: "portal", owner: "Марко", probability: 10, contact: "Сања, 070 555 010", nextTask: { subject: "Одговори на барање за понуда: Капаци", dueDate: skDay(1) } });
      expect(await state()).toEqual({ tasks: 1, unread: 1 });
      // формуларот го нема стариот запис за контакт, па не го праќа → мора да остане
      await caller.crm.oppSave({ id, customerId: S.firm, title: "Капаци 2 mm", value: 0, stage: "new", owner: "Марко", source: "portal", products: "капак 2 mm, поцинкувано", notes: "купувачот бара попуст" });
      expect(await one(`SELECT contact_name FROM crm_opportunities WHERE id = $1`, [id])).toEqual({ contact_name: "Сања, 070 555 010" });
      expect(await state()).toEqual({ tasks: 1, unread: 1 });
      await caller.crm.activityUpsert({ opportunityId: id, kind: "note", subject: "Само белешка" });
      expect((await card(id)).stage).toBe("new"); // белешка не е разговор
      await caller.crm.activityUpsert({ opportunityId: id, kind: "call", subject: "Договорено: прати понуда" });
      expect((await card(id)).stage).toBe("contacted");
      expect(await state()).toEqual({ tasks: 0, unread: 0 });
      // интерната белешка не смее на понудата што ја гледа купувачот
      const qt: any = await caller.crm.oppToQuotation({ opportunityId: id });
      expect((await one(`SELECT notes FROM quotations WHERE id = $1`, [qt.id])).notes).toBe("капак 2 mm, поцинкувано");
    });
  });

  describe("најди клиенти", () => {
    let pool: any, router: any, http: typeof import("./prospect-http"), daily: typeof import("./prospect-daily");
    const all = async (sql: string, p: any[] = []): Promise<any[]> => (await pool.query(sql, p)).rows;
    const skDay = (n: number) => new Intl.DateTimeFormat("en-CA", { timeZone: "Europe/Skopje" }).format(new Date(Date.now() + n * 86400000));
    const dot = (iso: string) => iso.split("-").reverse().join(".");
    const as = (role: string, name = "Ана", id: number | null = 7): any => router.createCaller({ req: new Request("http://test"), resHeaders: new Headers(), actor: { id, name, role } } as any);
    const by = async (name: string) => (await all(`SELECT * FROM prospects WHERE name = $1`, [name]))[0];
    const P = { glass: 0 };

    // Снимени одговори во истиот облик како вистинските извори. `down` = извор што не одговара.
    const src = { notices: [] as any[], plans: [] as any[], contracts: [] as any[], open: [] as any[], won: [] as any[], down: "" };
    const sent: { url: string; body: string; agent: string }[] = [];
    const answer = async (url: string, init?: RequestInit) => {
      sent.push({ url, body: String(init?.body ?? ""), agent: new Headers(init?.headers).get("user-agent") ?? "" });
      if (src.down && url.includes(src.down)) return new Response("", { status: 403 });
      const json = (x: unknown) => new Response(JSON.stringify(x), { status: 200 });
      if (url.includes("api.ted.europa.eu")) {
        const q: string = JSON.parse(String(init!.body)).query, c = /country IN \((\w+)\)/.exec(q)![1];
        return json({ notices: q.includes("form-type=competition") ? src.open.filter((r) => r["buyer-country"][0] === c) : src.won.filter((r) => r["winner-country"].includes(c)) });
      }
      if (url.includes("Dossie/")) return json({ ContactDetails: { ContractingInstitutionCity: "Пробиштип", ContractingInstitutionAddress: "Јаким Стојковски 1", ContactPerson: "Марија Маркова", ContactPhone: "032 480 000", ContactEmail: "Nabavki@probistip.test" }, ContractSubject: { EstimatedValue: 900000 } });
      if (url.includes("GetPublicPlans")) return json({ data: src.plans });
      if (url.includes("GetContractsGridData")) return json({ data: src.contracts });
      if (url.includes("GetGridData")) return json({ data: src.notices });
      return new Response("", { status: 404 });
    };
    const notice = (id: string, buyer: string, subject: string, o: any = {}) => ({ Id: id, ProcessNumber: "01234/2026", ContractingInstitutionName: buyer, Subject: subject, EntityProcedureType: "Open", AnnouncementDate: dot(skDay(-3)), FinalDay: dot(skDay(12)), ...o });
    const contract = (id: string, buyer: string, winner: string, subject: string, o: any = {}) => ({ Id: `x${id}`, EntityId: id, ContractingInstitutionName: buyer, Subject: subject, ContractDate: dot(skDay(-20)), VendorName: winner, VendorMB: "7654321", ContractPrice: 1250000, DatePublished: dot(skDay(-15)), IsTerminated: false, ...o });
    const place = (id: string, name: string, kind: string, town: string, at: [number, number], o: any = {}) => ({ id, confidence: 0.9, names: { primary: name }, addresses: [{ locality: town, country: "MK", freeform: "ул. Проба 1" }], taxonomy: { primary: kind, hierarchy: [] }, bbox: { xmin: at[0], ymin: at[1] }, ...o });

    beforeAll(async () => {
      pool = (await import("./queries/connection")).getPool(); router = (await import("./router")).appRouter;
      http = await import("./prospect-http"); daily = await import("./prospect-daily");
      http.setProspectFetch(answer);
      P.glass = (await caller.customers.customerCreate({ name: "Друштво за производство и трговија СТАКЛЕНА КУЌА ДООЕЛ Скопје", company: "Стаклена Куќа", taxNumber: "4080055566677", phone: "02 3111 222", city: "Скопје" })).id;
      const { mergeFirms, toFirm } = await import("@contracts/prospects"), { saveDirectory } = await import("./prospect-directory"), { kvPut } = await import("./prospect-db");
      const bitola: [number, number] = [21.336, 41.03], skopje: [number, number] = [21.432, 41.997], rows = [
        place("d1", "Proba Gradba", "contractor", "Bitola", bitola, { phones: ["+38947555666"], emails: ["info@probagradba.test"] }), place("d2", "Прозор Центар", "window_supplier", "Скопје", skopje, { phones: ["+38923222333"] }),
        place("d3", "Стаклена Куќа", "window_supplier", "Скопје", skopje, { phones: ["+38923111222"] }), place("d4", "Еко Ѕидање", "contractor", "Битола", bitola, { phones: ["+38947777888"] }), place("d5", "Без Телефон Градба", "contractor", "Битола", bitola)];
      await saveDirectory("MK", "2026-12-16.0", mergeFirms(rows.map((r) => toFirm(r as any, "MK")!).filter(Boolean)));
      await kvPut("prospects:directory", { countries: { MK: { rows: rows.length, release: "2026-12-16.0", loadedAt: new Date().toISOString() } } });
      await caller.prospects.searchSettingsSave({ enabled: true, words: ["ограда"], activities: ["gradezni", "prozorci"], towns: [], perDay: 2, countries: ["MK"], products: ["ogradi"], tedCountries: ["BGR", "DEU"], owner: "" });
      src.notices = [notice("n-1", "Општина Пробиштип", "Набавка и монтажа на ограда"), notice("n-2", "Општина Берово", "Ограда за парк", { FinalDay: dot(skDay(-1)) }), notice("n-3", "Општина Ресен", "Ограда", { EntityProcedureType: "QualificationSystem" })];
      src.plans = [{ AnnualPlanId: "pl-1", CiId: "ci-1", ContractingInstitutionName: "ООУ Проба - Битола", Subject: "Поправка на дворна ограда", Opjn: null, ExpectedStart: dot(skDay(40)), AnnouncementDate: dot(skDay(-10)), AnnualPlanCurrentVersion: 1 }];
      src.contracts = [contract("c-1", "Општина Конче", "Друштво за градежништво, трговија и услуги ПРОБА ГРАДБА ДОО Битола", "Изработка на метална ограда"), contract("c-2", "Општина Новаци", "Друштво за градежништво, трговија и услуги ПРОБА ГРАДБА ДОО Битола", "Ограда на гробишта", { ContractDate: dot(skDay(-30)) }),
        contract("c-3", "Општина Илинден", "Друштво за производство и трговија СТАКЛЕНА КУЌА ДООЕЛ Скопје", "Стаклена ограда", { VendorMB: "1112223" }), contract("c-4", "Општина Илинден", "РАСКИНАТ ДООЕЛ Велес", "Ограда", { IsTerminated: true, VendorMB: "9998887" })];
      src.open = [{ "publication-number": "123456-2026", "notice-title": { eng: ["Bulgaria – Fences – Ограда за парк"] }, "main-classification-proc": ["34928200"], "buyer-name": { bul: ["Община Проба"] }, "buyer-country": ["BGR"], "buyer-city": { bul: ["София"] }, "buyer-email": ["op@proba.test"], "organisation-tel-buyer": ["+359 2 123 4567"], "deadline-receipt-tender-date-lot": [`${skDay(20)}+02:00`], "publication-date": `${skDay(-2)}+01:00` }];
      src.won = [{ "publication-number": "223456-2026", "notice-title": { eng: ["Germany – Fences – Zaunbau"] }, "main-classification-proc": ["34928200"], "buyer-name": { deu: ["Stadt Probe"] }, "buyer-country": ["DEU"], "winner-name": { deu: ["Stahlbau Probe GmbH"] }, "winner-country": ["DEU"], "winner-city": { deu: ["Köln"] }, "winner-email": ["info@stahlbau-probe.test"], "tender-value": ["45000"], "tender-value-cur": ["EUR"], "publication-date": `${skDay(-5)}+01:00` }];
    });
    afterAll(() => http.setProspectFetch(null));

    it("именик: по дејност, место и име на двете писма; постојниот клиент е означен", async () => {
      const names = async (i: any) => (await caller.prospects.directoryFind(i)).rows.map((r: any) => r.name).sort();
      expect(await names({ activities: ["gradezni"], town: "Битола", contact: true })).toEqual(["Proba Gradba", "Еко Ѕидање"]);
      expect(await names({ activities: ["gradezni"], town: "Битола" })).toContain("Без Телефон Градба");
      expect(await names({ text: "проба" })).toEqual(["Proba Gradba"]);
      expect((await caller.prospects.directoryFind({ text: "staklena" })).rows[0].customer).toMatchObject({ id: P.glass });
    });

    it("„Барај сега“: сите извори, со контакт и причина; клиент што добил договор и истечен оглас не се предлагаат", async () => {
      const r = await daily.runSearch("Ана");
      expect(r).toMatchObject({ added: 7, updated: 0, problems: [] });
      expect((await all(`SELECT name, kind, status FROM prospects`)).map((x) => `${x.kind}: ${x.name} (${x.status})`).sort()).toEqual([
        "directory: Еко Ѕидање (new)", "directory: Прозор Центар (new)", "notice: Општина Пробиштип (new)", "notice: Община Проба (new)", "plan: ООУ Проба - Битола (new)", "won: Stahlbau Probe GmbH (new)", "won: ПРОБА ГРАДБА (new)"].sort());
      // прво Македонија (оглас, план, добитник, именик), па странство
      const order = (await caller.prospects.prospectList({ view: "suggest" })).rows.map((x: any) => `${x.country === "MK" ? "MK" : "странство"} ${x.kind}`);
      expect(order).toEqual(["MK notice", "MK plan", "MK won", "MK directory", "MK directory", "странство notice", "странство won"]);
      expect(await by("Општина Пробиштип")).toMatchObject({ reason: "„Набавка и монтажа на ограда“", contact_person: "Марија Маркова", phone: "032 480 000", email: "nabavki@probistip.test", contact_from_directory: false, city: "Пробиштип" });
      expect(Number((await by("Општина Пробиштип")).amount)).toBe(900000);
      // за добитникот изворот нема телефон: се зема од именикот и така е и означен
      expect(await by("ПРОБА ГРАДБА")).toMatchObject({ phone: "+389 47 555 666", contact_from_directory: true, reg_no: "7654321", reason: "„Изработка на метална ограда“ за Општина Конче и уште 1 договор" });
      // причината да се јавиш е прва во редот: оглас со најблизок рок
      expect((await caller.prospects.prospectList({ view: "suggest" })).rows[0].name).toBe("Општина Пробиштип");
      // во барањата оди само бараниот збор: ниту клиентите, ниту кој бара
      const out = sent.map((x) => decodeURIComponent(`${x.url} ${x.body}`)).join("\n");
      expect(out).not.toMatch(/Стаклена|4080055566677|Ана|serafimoski/i);
      expect(new Set(sent.map((x) => x.agent))).toEqual(new Set(["erp-leads/1.0"]));
    });

    it("повторно барање: ништо не се внесува двапати; извор што не одговорил не ги запира другите", async () => {
      expect(await daily.runSearch("Ана")).toMatchObject({ added: 0, updated: 0, problems: [] });
      src.down = "api.ted.europa.eu"; http.setProspectFetch(answer); // чисти одговори
      src.notices.push(notice("n-5", "Општина Пробиштип", "Ограда за градинка"), notice("n-6", "Општина Делчево", "Метална ограда"));
      const r = await daily.runSearch("Ана");
      expect(r.problems).toEqual(["TED (европски огласи) не одговори (403). Пробај пак за некоја минута."]);
      expect([r.added, r.updated]).toEqual([1, 1]); // нова установа + втор оглас од истата, во истиот ред
      expect((await all(`SELECT COUNT(*)::int AS n FROM prospects WHERE name = 'Општина Пробиштип'`))[0].n).toBe(1);
      expect((await caller.prospects.prospectById({ id: (await by("Општина Пробиштип")).id })).events).toHaveLength(2);
      expect((await caller.prospects.searchState()).run.problems).toHaveLength(1);
      src.down = "";
    });

    it("„Не е за нас“: фирмата не се нуди пак, а установа се нуди дури со нов оглас", async () => {
      const firm = (await by("ПРОБА ГРАДБА")).id, town = (await by("Општина Делчево")).id;
      await as("manager").prospects.prospectMove({ ids: [firm, town], status: "no" });
      http.setProspectFetch(answer); src.contracts.push(contract("c-9", "Општина Ресен", "Друштво за градежништво, трговија и услуги ПРОБА ГРАДБА ДОО Битола", "Нова ограда", { ContractDate: dot(skDay(-1)) }));
      await daily.runSearch("Ана");
      expect([(await by("ПРОБА ГРАДБА")).status, (await by("Општина Делчево")).status]).toEqual(["no", "no"]);
      http.setProspectFetch(answer); src.notices.push(notice("n-7", "Општина Делчево", "Ограда околу стадион"));
      await daily.runSearch("Ана");
      expect(await by("Општина Делчево")).toMatchObject({ status: "new", reason: "„Ограда околу стадион“" });
      // истечен предлог сам се тргнува
      await pool.query(`UPDATE prospects SET deadline = $2 WHERE id = $1`, [town, skDay(-1)]);
      await daily.runSearch("Ана");
      expect((await by("Општина Делчево")).status).toBe("expired");
    });

    it("предлог → список → јавување → клиент со картичка и задача; причината и разговорите одат со него, до фактура", async () => {
      const ana = as("manager"), id = (await by("Прозор Центар")).id;
      await ana.prospects.prospectMove({ ids: [id], status: "todo" });
      expect(await by("Прозор Центар")).toMatchObject({ status: "todo", owner: "Ана" });
      expect(await ana.prospects.dueStats()).toEqual({ all: 1, mine: 1 });
      expect(await as("manager", "Марко", 8).prospects.dueStats()).toEqual({ all: 1, mine: 0 });
      // известување само за тој чија е фирмата, и само еднаш дневно
      await daily.notifyDue(skDay(0)); await daily.notifyDue(skDay(0));
      expect((await all(`SELECT recipient, title FROM crm_notifications WHERE kind = 'prospects_due'`)).map((x) => [x.recipient, x.title])).toEqual([["Ана", "Можни клиенти за јавување денес: 1"]]);
      await ana.prospects.prospectCall({ id, outcome: "interested", note: "Сакаат цена за профили", nextDate: skDay(3) });
      await ana.prospects.prospectCall({ id, outcome: "no_answer", nextDate: skDay(5) });
      const p = await ana.prospects.prospectById({ id });
      expect(p).toMatchObject({ status: "contacted", nextDate: skDay(5), calls: 2 }); // кој веќе разговарал не се враќа на „За јавување“
      expect(p.events.filter((e: any) => e.kind === "call").map((e: any) => e.text)).toEqual(["Не одговара", "Заинтересирани се. Сакаат цена за профили"]);
      await ana.prospects.prospectNote({ id, text: "Праша за RAL 7016" });
      expect((await ana.prospects.sourceReport()).find((x: any) => x.kind === "directory")).toMatchObject({ found: 2, worked: 1, clients: 0, invoiced: 0 });

      const c = await ana.prospects.prospectConvert({ id, customer: { name: "Прозор Центар ДООЕЛ Скопје", company: "Прозор Центар", phone: p.phone, city: "Скопје", contactPerson: "Петар Петров" },
        deal: { title: "Профили", value: 120000, currency: "MKD" }, nextStep: { subject: "Прати понуда", dueDate: skDay(2) } });
      expect(c.created).toBe(true);
      expect((await all(`SELECT stage, source, owner, value::int AS v, contact_name FROM crm_opportunities WHERE id = $1`, [c.opportunityId]))[0]).toEqual({ stage: "contacted", source: "search", owner: "Ана", v: 120000, contact_name: null });
      expect((await all(`SELECT kind, subject, notes FROM crm_activities WHERE customer_id = $1 ORDER BY kind, id`, [c.customerId])).map((x) => [x.kind, x.subject, x.notes])).toEqual([
        ["call", "Јавување", "Заинтересирани се. Сакаат цена за профили"], ["call", "Јавување", "Не одговара"], ["note", "Белешка", "Праша за RAL 7016"], ["task", "Прати понуда", null]]);
      expect((await all(`SELECT notes, owner FROM customers WHERE id = $1`, [c.customerId]))[0]).toMatchObject({ owner: "Ана", notes: expect.stringContaining("Најден преку „Најди клиенти“. Фирма по дејност:") });
      expect(await by("Прозор Центар")).toMatchObject({ status: "client", customer_id: c.customerId, next_date: null });
      // истата фирма од именикот сега е „Ваш клиент“ и не се внесува пак
      expect(await ana.prospects.prospectKeep({ directoryIds: ["d2"] })).toMatchObject({ added: 0, updated: 0, customers: [{ id: c.customerId }] });
      const number = await caller.accounting.nextInvoiceNumber();
      await caller.accounting.invoiceCreate({ invoiceNumber: number, customerId: c.customerId, issueDate: skDay(0), status: "issued", subtotal: "50000", vatRate: "18", vatAmount: "9000", totalAmount: "59000" });
      expect((await ana.prospects.sourceReport()).find((x: any) => x.kind === "directory")).toMatchObject({ clients: 1, invoiced: 50000 });
    });

    it("иста фирма не се внесува двапати: рачно, од именикот, со поврзување и кај „Нов клиент“", async () => {
      const ana = as("manager");
      const dup = await ana.prospects.prospectSave({ name: "Staklena Kuka", city: "Скопје" });
      expect(dup).toMatchObject({ id: null, duplicate: { customer: { id: P.glass } } });
      expect((await ana.prospects.prospectSave({ name: "Eko Zidanje", city: "Bitola" })).duplicate.listed.status).toBe("new");
      const forced = await ana.prospects.prospectSave({ name: "Стаклена Куќа", city: "Охрид", force: true });
      expect(forced.id).toBeGreaterThan(0);
      await expect(ana.prospects.prospectConvert({ id: forced.id, customer: { name: "Стаклена Куќа ДООЕЛ", taxNumber: "4080055566677" } })).rejects.toThrow(/Веќе го имате клиентот „Стаклена Куќа“/);
      const link = await ana.prospects.prospectConvert({ id: forced.id, customerId: P.glass });
      expect(link).toEqual({ customerId: P.glass, opportunityId: null, created: false });
      // формуларот за клиент: по даночен број, по телефон и по име; самиот клиент не се смета за дупликат
      const check = async (i: any) => (await caller.prospects.firmCheck(i)).customer?.id ?? null;
      expect(await check({ name: "Сосема друго име", taxNo: "MK4080055566677" })).toBe(P.glass);
      expect(await check({ name: "Сосема друго име", phone: "+389 2 311 1222" })).toBe(P.glass);
      expect(await check({ name: "СТАКЛЕНА КУКА дооел", city: "Скопје" })).toBe(P.glass);
      expect(await check({ name: "Стаклена Куќа", taxNo: "4080055566677", phone: "02 3111 222", city: "Скопје", customerId: P.glass })).toBeNull();
    });

    it("увоз: прво само проверка; потоа новите се внесуваат по денови, без викенд и празник, а вториот увоз ништо не додава", async () => {
      const ana = as("manager"), rows = [{ name: "Табела Еден ДООЕЛ", city: "Велес", phone: "043 111 222" }, { name: "Стаклена Куќа", city: "Скопје" }, { name: "Tabela Eden", city: "Veles" }, { name: "Еко Ѕидање", city: "Битола", notes: "Познаник" }, { name: "ВДЛ Проба", city: "Скопје", country: "Белгија" }, { name: "Проба Истанбул", city: "Истанбул", country: "Турција" }];
      const n = async () => (await all(`SELECT COUNT(*)::int AS n FROM prospects`))[0].n, before = await n(), input = { file: "proba.xlsx", rows, calls: { from: "2030-01-04", perDay: 1 } };
      const dry = await ana.prospects.prospectImport({ ...input, dryRun: true });
      expect(dry.counts).toEqual({ new: 3, customer: 1, listed: 1, repeat: 1, moved: 1 });
      expect(await n()).toBe(before);
      expect((await ana.prospects.prospectImport({ ...input, dryRun: false })).counts).toEqual(dry.counts);
      expect(await n()).toBe(before + 3);
      const got = await all(`SELECT name, country, status, to_char(next_date, 'YYYY-MM-DD') AS d FROM prospects WHERE name IN ('Табела Еден', 'Еко Ѕидање', 'ВДЛ Проба', 'Проба Истанбул') ORDER BY next_date`);
      // 04.01.2030 е петок, 07.01.2030 е понеделник и Божиќ
      expect(got.map((x) => [x.name, x.country, x.status, x.d])).toEqual([["Табела Еден", "MK", "todo", "2030-01-04"], ["Еко Ѕидање", "MK", "todo", "2030-01-08"], ["ВДЛ Проба", "MK", "todo", "2030-01-09"], ["Проба Истанбул", "TR", "todo", "2030-01-10"]]);
      expect((await ana.prospects.prospectImport({ ...input, dryRun: false })).counts).toEqual({ new: 0, customer: 1, listed: 5, repeat: 0, moved: 0 });
      expect((await ana.prospects.prospectList({ view: "list", text: "tabela" })).rows.map((r: any) => r.name)).toEqual(["Табела Еден"]);
    });

    it("улоги: „само за читање“ гледа и пребарува, но не менува; брише само администратор", async () => {
      const gate = process.env.DISABLE_USER_GATE; delete process.env.DISABLE_USER_GATE;
      try {
        const v = as("viewer"), id = (await by("Табела Еден")).id;
        expect((await v.prospects.prospectList({ view: "list" })).total).toBeGreaterThan(0);
        expect((await v.prospects.noticeFind({ word: "ограда" })).length).toBeGreaterThan(0);
        for (const call of [() => v.prospects.prospectMove({ ids: [id], status: "no" }), () => v.prospects.prospectKeep({ directoryIds: ["d4"] }), () => v.prospects.searchRun(), () => v.prospects.prospectImport({ file: "x", dryRun: true, rows: [{ name: "Х" }] }), () => as("manager").prospects.prospectDelete({ id })])
          await expect(call()).rejects.toThrow(/Немаш дозвола|администратор/);
        await as("admin").prospects.prospectDelete({ id });
        expect(await by("Табела Еден")).toBeUndefined();
      } finally { process.env.DISABLE_USER_GATE = gate; }
    });

    it("именикот не се вчитал: старите фирми остануваат, а пораката е јасна", async () => {
      src.down = "amazonaws.com";
      await caller.prospects.directoryLoad({ country: "MK" });
      let d: any; for (let i = 0; i < 40; i++) { d = (await caller.prospects.searchState()).directory; if (!d.running && d.error) break; await new Promise((r) => setTimeout(r, 25)); }
      expect(d.error).toMatchObject({ country: "MK", message: "Именикот на фирми не одговори (403). Пробај пак за некоја минута." });
      expect(d.countries.MK.rows).toBe(5);
      expect((await caller.prospects.directoryFind({ text: "проба" })).total).toBe(1);
      src.down = "";
    });
  });
});
