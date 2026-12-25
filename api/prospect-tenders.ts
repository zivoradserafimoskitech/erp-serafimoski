// Македонски јавни набавки (e-nabavki.gov.mk): отворени огласи, планирани набавки, склучени договори и контакт од огласот.
// Страницата бара точно парче текст, па се праќа основата на зборот, а резултатот се проверува со wordHit.
import { cached, sourceJson } from "./prospect-http";
import { cleanEmail, cyrillicNeedle, phoneKey, tidySubject, townOf, wordHit, type Contract } from "@contracts/prospects";

export const TENDERS = "е-набавки";
const BASE = "https://e-nabavki.gov.mk/";
const page = (path: string) => `${BASE}PublicAccess/home.aspx#/${path}`;

type Grid<T> = { recordsFiltered?: number; data?: T[] };
/** Табела од страницата: исти полиња како што ги праќа и самиот прелистувач. */
async function grid<T>(path: string, model: Record<string, unknown>, cols: string[], order: [number, "asc" | "desc"], length: number): Promise<T[]> {
  const p = new URLSearchParams({ draw: "1", start: "0", length: String(length), "search[value]": "", "search[regex]": "false" });
  cols.forEach((c, i) => {
    p.set(`columns[${i}][data]`, c); p.set(`columns[${i}][name]`, ""); p.set(`columns[${i}][searchable]`, "true"); p.set(`columns[${i}][orderable]`, "true");
    p.set(`columns[${i}][search][value]`, ""); p.set(`columns[${i}][search][regex]`, "false");
  });
  p.set("order[0][column]", String(order[0])); p.set("order[0][dir]", order[1]); p.set("Discriminator", JSON.stringify(model));
  const r = await sourceJson<Grid<T>>(TENDERS, BASE + path, { method: "POST", headers: { "x-requested-with": "XMLHttpRequest", "content-type": "application/x-www-form-urlencoded; charset=UTF-8" }, body: p.toString() });
  return Array.isArray(r?.data) ? r.data : [];
}
const post = <T>(path: string, body: unknown) =>
  sourceJson<T>(TENDERS, BASE + path, { method: "POST", headers: { "x-requested-with": "XMLHttpRequest", "content-type": "application/json;charset=UTF-8" }, body: JSON.stringify(body) });

const skopje = new Intl.DateTimeFormat("en-CA", { timeZone: "Europe/Skopje", year: "numeric", month: "2-digit", day: "2-digit" });
/** „/Date(ms)/“, „2026-12-24T…“ или „24.12.2026“ → ГГГГ-ММ-ДД. */
export function isoDay(v: unknown): string | null {
  const s = String(v ?? "").trim();
  const ms = /^\/Date\((-?\d+)/.exec(s); if (ms) return skopje.format(new Date(Number(ms[1])));
  const mk = /^(\d{1,2})\.(\d{1,2})\.(\d{4})/.exec(s); if (mk) return `${mk[3]}-${mk[2].padStart(2, "0")}-${mk[1].padStart(2, "0")}`;
  return /^\d{4}-\d{2}-\d{2}/.test(s) ? s.slice(0, 10) : null;
}
const mkDay = (iso: string) => iso.split("-").reverse().join(".");
const text = (v: unknown, max = 300) => String(v ?? "").replace(/\s+/g, " ").trim().slice(0, max) || null;
const need = (word: string) => { const n = cyrillicNeedle(word); if (!n) throw new Error("Напиши подолг збор (барем 3 букви)"); return n; };

export type Notice = { id: string; number: string; buyer: string; city: string | null; subject: string; procedure: string | null; published: string | null; deadline: string; url: string };
const NOTICE_COLS = ["ProcessNumber", "ContractingInstitutionName", "Subject", "GoodsWorksServices", "EntityProcedureType", "AnnouncementDate", "FinalDay"];
const noticeModel = (o: Record<string, unknown>) => ({
  ContractingInstitution: "", EauctionOnly: false, TypeOfPublicContract: "", Status: "", OngoingComplitedStatus: "", TypeOfProcedure: 0, ProcessNumber: "", IsSmallPublicProcurement: false, EprocurementOnly: false,
  PrivatePartnershipOnly: false, ContractingInstitutionName: "", Subject: "", PeriodFrom: "", PeriodTo: "", SmallOnly: false, BigOnly: false, LotSubject: "", OfferType: "", ...o,
});
type NoticeRow = { Id: string; ProcessNumber: string; ContractingInstitutionName: string; Subject: string; EntityProcedureType: string; AnnouncementDate: string; FinalDay: string | null };

/** Огласи за кои рокот за понуди уште не поминал, од најитниот. */
export async function searchNotices(word: string, today: string): Promise<Notice[]> {
  const needle = need(word);
  // најдалечниот рок прв: сите отворени се на почетокот од листата
  const rows = await cached(`notices:${needle}:${today}`, 30, () => grid<NoticeRow>("Services/Notices.asmx/GetGridData", noticeModel({ Subject: needle }), NOTICE_COLS, [6, "desc"], 150));
  return rows.flatMap((r) => {
    const deadline = isoDay(r.FinalDay);
    // квалификациските системи стојат отворени со години и не се барање за понуда
    if (!deadline || deadline < today || /Qualification/i.test(r.EntityProcedureType ?? "") || !wordHit(r.Subject, word)) return [];
    const buyer = text(r.ContractingInstitutionName, 255) ?? "";
    return [{ id: r.Id, number: r.ProcessNumber, buyer, city: townOf(buyer), subject: tidySubject(r.Subject), procedure: text(r.EntityProcedureType, 60), published: isoDay(r.AnnouncementDate), deadline, url: page(`dossie/${r.Id}`) }];
  }).sort((a, b) => a.deadline.localeCompare(b.deadline));
}

export type Plan = { id: string; buyerId: string; buyer: string; city: string | null; subject: string; category: string | null; expected: string | null; published: string | null; url: string };
const PLAN_COLS = ["Year", "ContractingInstitutionName", "Subject", "Opjn", "ProcurementType", "ProcedureType", "ExpectedStart", "AnnouncementDate", "EntityOtherDetailsViewModel"];
type PlanRow = { AnnualPlanId: string; CiId: string; ContractingInstitutionName: string; Subject: string; Opjn: string | null; ExpectedStart: string; AnnouncementDate: string; AnnualPlanCurrentVersion: number };

/** Набавки од годишните планови што допрва треба да почнат (од овој месец натаму). */
export async function searchPlans(word: string, today: string): Promise<Plan[]> {
  const needle = need(word), [y, m] = today.split("-");
  const model = { Subject: needle, TypeOfProcedure: "", ProcurementType: "", Year: "", Opjn: "", PeriodFrom: "", PeriodTo: "", PeriodExpectedStartFrom: `${m}.${y}`, PeriodExpectedStartTo: "" };
  const rows = await cached(`plans:${needle}:${y}-${m}`, 120, () => grid<PlanRow>("AnnualProcurementPlans/GetPublicPlansForAnnouncementGridData", model, PLAN_COLS, [6, "asc"], 150));
  const seen = new Set<string>();
  return rows.flatMap((r) => {
    const expected = isoDay(r.ExpectedStart); if (!expected || expected.slice(0, 7) < `${y}-${m}` || !wordHit(r.Subject, word)) return [];
    const buyer = text(r.ContractingInstitutionName, 255) ?? "", subject = tidySubject(r.Subject), id = `${r.AnnualPlanId}:${subject.toLowerCase().slice(0, 80)}`;
    if (seen.has(id)) return []; seen.add(id);
    let category: string | null = null; try { category = text(JSON.parse(r.Opjn ?? "")?.Description, 160); } catch { /* без шифра */ }
    return [{ id, buyerId: r.CiId, buyer, city: townOf(buyer), subject, category, expected, published: isoDay(r.AnnouncementDate), url: page(`dossie-annual-plan/${r.AnnualPlanId}/${r.AnnualPlanCurrentVersion}`) }];
  });
}

const CONTRACT_COLS = ["DecisionNumber", "ContractingInstitutionName", "Subject", "TypeOfContract", "TypeOfProcedure", "ContractDate", "PersonInCharge", "ServiceCategoryName", "EstimatedPrice", "ContractPrice", "DatePublished", "BeneficialOwners", "Documents"];
type ContractRow = { Id: string; EntityId: string; ContractingInstitutionName: string; Subject: string; ContractDate: string; VendorName: string | null; VendorMB: string | null; ContractPrice: number | string | null; DatePublished: string; IsTerminated: boolean | number };

/** Склучени договори од тој ден: кој купил, кој добил и за колку (со ДДВ). */
export async function searchContracts(word: string, from: string): Promise<Contract[]> {
  const needle = need(word);
  const model = {
    ContractingInstitutionName: "", VendorMB: "", ProcessNumber: "", PeriodFrom: "", PeriodTo: "", DateContractFrom: mkDay(from), DateContractTo: "", Subject: needle, ProcureInChargePerson: "", TypeOfPublicContracts: "",
    TypeOfProcedure: "", TypeOfQuartalEvidenceContract: "", SpecialServicesCategory: "", OfferType: "", IsTerminated: "", BeneficialOwnerFullName: "", BeneficialOwnerStage: "", ShowQuartalEvidenceContracts: "0",
  };
  const rows = await cached(`contracts:${needle}:${from}`, 120, () => grid<ContractRow>("Services/Contracts.asmx/GetContractsGridData", model, CONTRACT_COLS, [10, "desc"], 300));
  return rows.flatMap((r) => {
    const date = isoDay(r.ContractDate) ?? isoDay(r.DatePublished);
    if (!date || r.IsTerminated || !wordHit(r.Subject, word)) return [];
    const amount = Number(r.ContractPrice), regNo = String(r.VendorMB ?? "").replace(/\D/g, "");
    return [{
      id: String(r.EntityId || r.Id), subject: tidySubject(r.Subject), buyer: text(r.ContractingInstitutionName, 255) ?? "", winner: text(r.VendorName, 400) ?? "", winnerRegNo: regNo.length >= 6 ? regNo : null,
      date, amount: Number.isFinite(amount) && amount > 0 ? amount : null, currency: "MKD", url: page(`dossie-acpp/${r.EntityId}`), country: "MK",
    }];
  });
}

export type BuyerContact = { person: string | null; phone: string | null; email: string | null; city: string | null; address: string | null; website: string | null; estimate: number | null };
type ContactRow = {
  ContactDetails?: { ContractingInstitutionAddress?: string; ContractingInstitutionCity?: string; ContactPerson?: string; ContactPhone?: string; ContactEmail?: string; WebPage?: string } | null; WebPage?: string;
  ContractSubject?: { EstimatedValue?: number | string } | null;
};
const contactOf = (r: ContactRow | null): BuyerContact => {
  const c = r?.ContactDetails ?? {}, est = Number(r?.ContractSubject?.EstimatedValue);
  return {
    person: text(c.ContactPerson, 255), phone: phoneKey(c.ContactPhone) || /\d{6}/.test(String(c.ContactPhone ?? "").replace(/\D/g, "")) ? text(c.ContactPhone, 60) : null, email: cleanEmail(c.ContactEmail), city: text(c.ContractingInstitutionCity, 120), address: text(c.ContractingInstitutionAddress, 300),
    website: text(c.WebPage ?? r?.WebPage, 400), estimate: Number.isFinite(est) && est > 0 ? est : null,
  };
};
/** Лице за контакт од отворен оглас. */
export const noticeContact = (id: string) => cached(`contact:n:${id}`, 24 * 60, async () => contactOf(await post<ContactRow>("Dossie/GetDossieForEntity", { entityId: id })));
/** Лице за контакт од склучен договор (на институцијата; за добитникот податок нема). */
export const contractContact = (entityId: string) => cached(`contact:c:${entityId}`, 24 * 60, async () => contactOf(await post<ContactRow>("Dossie/GetNotificationForAcppDetails", { entityId })));
/** Плановите немаат контакт: се зема од последниот оглас на истата институција. */
export const buyerContact = (buyerId: string) => cached(`contact:b:${buyerId}`, 24 * 60, async (): Promise<BuyerContact | null> => {
  const rows = await grid<NoticeRow>("Services/Notices.asmx/GetGridData", noticeModel({ ContractingInstitutionName: JSON.stringify({ Id: buyerId }) }), NOTICE_COLS, [5, "desc"], 1);
  return rows[0] ? { ...contactOf(await post<ContactRow>("Dossie/GetDossieForEntity", { entityId: rows[0].Id })), estimate: null } : null;
});
