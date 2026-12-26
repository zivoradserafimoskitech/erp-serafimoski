// „Најди клиенти“ — чиста логика (без база и без мрежа), заедничка за серверот и екраните. Покриена со тест.
//  • споредба на имиња без разлика на писмото: „Челик“, „Čelik“, „Celik“ и „Chelik“ се исто
//  • дејности и градови за именикот на фирми
//  • зборови што се бараат во огласите и договорите

// ═════════════ Имиња и текст ═════════════

const CYR: Record<string, string> = {
  а: "a", б: "b", в: "v", г: "g", д: "d", ѓ: "g", е: "e", ж: "z", з: "z", ѕ: "z", и: "i", ј: "i", к: "k", л: "l", љ: "l", м: "m", н: "n", њ: "n", о: "o", п: "p",
  р: "r", с: "s", т: "t", ќ: "k", у: "u", ф: "f", х: "h", ц: "c", ч: "c", џ: "z", ш: "s", ђ: "z", ћ: "c", й: "i", ъ: "a", ь: "", щ: "st", ю: "iu", я: "ia", ы: "i", э: "e", ѐ: "e", ѝ: "i",
};
const DIGRAPHS: [RegExp, string][] = [
  [/dzh|dž|dz|đ/g, "z"], [/sh/g, "s"], [/zh/g, "z"], [/ch/g, "c"], [/gj/g, "g"], [/kj/g, "k"], [/lj/g, "l"], [/nj/g, "n"], [/ts/g, "c"],
  [/w/g, "v"], [/q/g, "k"], [/x/g, "ks"], [/[jy]/g, "i"],
];

/** Текст за споредба: латиница без акценти, мали букви, без двојни букви. Исто излегува од кирилица и од латиница. */
export function searchKey(s: string | null | undefined): string {
  let t = (s ?? "").toLowerCase().normalize("NFC").replace(/[\u0400-\u04FF]/g, (c) => CYR[c] ?? c);
  t = t.normalize("NFD").replace(/[\u0300-\u036f]/g, "");
  for (const [re, r] of DIGRAPHS) t = t.replace(re, r);
  return t.replace(/[^a-z0-9α-ω]+/g, " ").replace(/([a-z])\1+/g, "$1").trim();
}

/** Правна форма, општи зборови и опис на дејноста: не се дел од името по кое се препознава фирмата. */
const LEGAL = new Set(("doo dooel ad itd jtd jp jzu jou jkp ltd limited llc gmbh srl shpk eood ood co company kompani kompanija "
  + "drustvo drustva trgovsko trgovec poedinec tp td tdtu tdt dptu dptup dptut dtu dtpu dtptu dtut dgtu dgpu dgrtu dgptu dgut dg dpu dpt dpg dgip dgpt dgi tdu tdpu adg pdtu dppu dipg dpgu dpgtu za i na so od vo "
  + "proizvodstvo trgovia uslugi usluzno proizvodno uvoz izvoz eksport import export inport promet gradeznistvo gradezni gradezno inzenering inzinering engineering ugostitelstvo turizam transport proektirane konsalting "
  + "makedonia macedonia makedonski severna republika rm rsm mk").split(" ").map((w) => searchKey(w)));

/** Исти зборови напишани на два начина: „Група“, „Group“ и „Груп“. */
const SAME_WORD: Record<string, string> = { group: "grup", grupa: "grup", groupa: "grup", trade: "treid", trejd: "treid", build: "bild", solution: "solusn", solutions: "solusn", engineering: "inzenering", design: "dizain", project: "proekt" };

/** Името по кое се препознава фирмата: без правна форма, опис на дејноста и градот на крајот. */
export function nameKey(s: string | null | undefined): string {
  const all = searchKey(shortName(s ?? "")).split(" ").filter(Boolean).map((w) => SAME_WORD[w] ?? w);
  const own = all.filter((w) => !LEGAL.has(w) && !CITY_WORDS.has(w));
  return (own.length ? own : all).join(" ").slice(0, 200);
}

const trimQuotes = (s: string) => s.replace(/^[\s„“”"'’\-–,.]+|[\s„“”"'’\-–,.]+$/g, "").trim();

const FORM = "ДООЕЛ|ДОО|АД|ТП|ЈТД|КД|ЕООД|ООД|EOOD|OOD|ЕАД|d\\.?o\\.?o\\.?(?:\\s?e\\.?l\\.?)?|a\\.?d\\.?|ltd\\.?|llc|gmbh|sh\\.?p\\.?k\\.?";
/** Правната форма и сè по неа (обично градот). */
const FORM_TAIL = new RegExp(`(?:^|[\\s,–-]+)(?:${FORM})(?=[\\s,.–-]|$).*$`, "i");
const TRADE_WORDS = /(^|[\s,–-])(увоз|извоз|експорт|импорт|инпорт|eksport|export|import|uvoz|izvoz)([\s–/и-]+(увоз|извоз|експорт|импорт|инпорт|eksport|export|import|uvoz|izvoz))*(?=[\s,.–-]|$)/gi;
/** По ова се познава полниот судски назив („Друштво за …“), а не името од излогот. */
const COURT_NAME = /(^|\s)(друштво(то)?|подружница|претпријатие|поединец|занаетчија|трговија на мало)(?=[\s,]|$)/i;
const FORM_WORD = /^(ДООЕЛ|ДОО|АД|ТП|ЈТД|КД|ДРУШТВО|Д[ГПТУ]{2,5}|ТД[ГПТУ]{0,4}|АДГ|УВОЗ.*|ИЗВОЗ.*|ЕКСПОРТ.*|ИМПОРТ.*)$/;

/**
 * Кус назив од полниот судски: „Друштво за градежништво, трговија и услуги ХИДРО ТУИЗ увоз-извоз ДОО Скопје“ → „ХИДРО ТУИЗ“.
 * Ако нема што да се скрати, името останува исто.
 */
export function shortName(full: string): string {
  const whole = full.replace(/\s+/g, " ").trim(); let s = whole;
  if (COURT_NAME.test(s)) {
    const words = s.replace(/,(?=\S)/g, ", ").split(" "), bare = words.map((w) => w.replace(/[„“”",.;()]/g, ""));
    const letters = (w: string) => w.replace(/[^\p{L}]/gu, ""), caps = (w: string) => letters(w).length >= 2 && w === w.toUpperCase() && !FORM_WORD.test(w);
    // името во судскиот назив е со големи букви, меѓу описот на дејноста и правната форма или сопственикот
    const from = s === s.toUpperCase() ? -1 : bare.findIndex((w, i) => caps(w) || (/^\d+$/.test(w) && caps(bare[i + 1] ?? "")));
    if (from >= 0) {
      let to = from; while (to < bare.length && !FORM_WORD.test(bare[to]) && (caps(bare[to]) || /^(\d+|[–&+-]|\p{Lu})$/u.test(bare[to]))) to++;
      s = words.slice(from, to).join(" ");
    } else {
      let cut = 0; for (let i = 0; i < bare.length; i++) if (!bare[i] || LEGAL.has(searchKey(bare[i])) || (bare[i] === bare[i].toLowerCase() && bare[i].length > 3)) cut = i + 1; else break;
      if (cut < words.length) s = words.slice(cut).join(" ");
    }
  }
  s = trimQuotes(s.replace(TRADE_WORDS, " ").replace(/\s+/g, " ").replace(FORM_TAIL, ""));
  return s.length >= 2 ? s : whole;
}

/** Последните 8 цифри: „+389 70 123 456“, „070/123-456“ и „0038970123456“ се ист број. */
export function phoneKey(p: string | null | undefined): string | null {
  const d = (p ?? "").replace(/\D/g, "");
  return d.length >= 7 && !/^0+$/.test(d) ? d.slice(-8) : null;
}
/** Домашен број во читлив облик; странските остануваат како што се. */
export function fmtPhone(p: string | null | undefined): string | null {
  const s = (p ?? "").trim(); if (!phoneKey(s)) return null;
  const d = s.replace(/[^\d+]/g, "").replace(/^00/, "+"); const m = /^\+389(\d{8})$/.exec(d); if (!m) return s.slice(0, 60);
  const n = m[1]; return n[0] === "2" ? `+389 2 ${n.slice(1, 5)} ${n.slice(5)}` : `+389 ${n.slice(0, 2)} ${n.slice(2, 5)} ${n.slice(5)}`;
}

const SHARED_HOSTS = /(^|\.)(facebook|fb|instagram|google|goo|linktr|youtube|youtu|twitter|x|tiktok|linkedin|viber|wa|whatsapp|booking|tripadvisor|airbnb|yellowpages|zlatnakniga|wixsite|wordpress|blogspot|weebly|business|webnode|pazar3|reklama5|olx|maps)\.[a-z.]+$/;
const FREE_MAIL = /^(gmail|googlemail|yahoo|ymail|hotmail|outlook|live|msn|icloud|me|aol|mail|gmx|web|abv|t|t-home|t-online|on\.net|ukim|proton|protonmail|yandex)\./;
/** Домен на сопствена страница; профил на општа мрежа не кажува која е фирмата. */
export function siteDomain(url: string | null | undefined): string | null {
  const m = /^(?:https?:\/\/)?(?:www\.)?([a-z0-9.-]+\.[a-z]{2,})(?:[/:?#]|$)/i.exec((url ?? "").trim());
  const h = m?.[1].toLowerCase() ?? null;
  return h && !SHARED_HOSTS.test(h) ? h : null;
}
export function mailDomain(email: string | null | undefined): string | null {
  const h = /@([a-z0-9.-]+\.[a-z]{2,})$/i.exec((email ?? "").trim())?.[1].toLowerCase() ?? null;
  return h && !FREE_MAIL.test(h) ? h.replace(/^mail\./, "") : null;
}
export const cleanEmail = (e: string | null | undefined): string | null => {
  const s = (e ?? "").trim().toLowerCase(); return /^[^@\s]+@[^@\s]+\.[a-z]{2,}$/.test(s) && s.length <= 320 ? s : null;
};
/** Адреса на страница што смее да се отвори; без протокол се додава https. */
export function cleanUrl(u: string | null | undefined): string | null {
  const s = (u ?? "").trim(); if (!s || s.length > 400) return null;
  const x = /^https?:\/\//i.test(s) ? s : /^[a-z0-9.-]+\.[a-z]{2,}(\/|$)/i.test(s) ? `https://${s}` : null;
  return x && !/[\s<>"]/.test(x) ? x : null;
}

// ═════════════ Места ═════════════

/** Градови во Македонија со околина: селата и местата без име се ставаат кај најблискиот град. */
export const MK_TOWNS: [name: string, lat: number, lon: number, ...alias: string[]][] = [
  ["Скопје", 41.997, 21.432, "Skoplje", "Shkup", "Üsküp"], ["Битола", 41.03, 21.336], ["Куманово", 42.134, 21.718, "Kumanova"], ["Прилеп", 41.346, 21.554], ["Тетово", 42.008, 20.971, "Tetova"],
  ["Велес", 41.716, 21.776], ["Штип", 41.741, 22.195], ["Охрид", 41.114, 20.802, "Ohër"], ["Гостивар", 41.795, 20.909], ["Струмица", 41.438, 22.643], ["Кавадарци", 41.434, 22.012],
  ["Кочани", 41.916, 22.411], ["Кичево", 41.513, 20.96, "Kërçova"], ["Струга", 41.178, 20.676, "Strugë"], ["Гевгелија", 41.142, 22.502], ["Радовиш", 41.637, 22.465], ["Неготино", 41.484, 22.09],
  ["Дебар", 41.523, 20.527, "Dibër"], ["Крива Паланка", 42.203, 22.335], ["Свети Николе", 41.865, 21.941], ["Делчево", 41.967, 22.774], ["Виница", 41.884, 22.509], ["Ресен", 41.089, 21.013],
  ["Пробиштип", 42, 22.18], ["Берово", 41.705, 22.855], ["Кратово", 42.078, 22.181], ["Крушево", 41.369, 21.249], ["Македонски Брод", 41.51, 21.216, "Severnomakedonski Brod"], ["Валандово", 41.318, 22.561],
  ["Богданци", 41.203, 22.576], ["Демир Хисар", 41.227, 21.192], ["Демир Капија", 41.408, 22.244], ["Македонска Каменица", 42.022, 22.59, "Severnomakedonska Kamenica"], ["Пехчево", 41.762, 22.887], ["Дојран", 41.184, 22.723, "Стар Дојран", "Нов Дојран"],
];
const TOWN_BY_KEY = new Map<string, string>(MK_TOWNS.flatMap(([n, , , ...alias]) => [n, ...alias].map((x) => [searchKey(x), n] as [string, string])));
const CITY_WORDS = new Set([...TOWN_BY_KEY.keys()].filter((k) => !k.includes(" ")));

/** Град од слободен текст: „Скопје - Центар“, „Skopje“, „Opština Kavadarci“ → „Скопје“, „Кавадарци“. */
export function townOf(text: string | null | undefined): string | null {
  const k = searchKey(text); if (!k) return null;
  const direct = TOWN_BY_KEY.get(k); if (direct) return direct;
  const words = k.split(" ");
  for (let n = 2; n > 0; n--) for (let i = 0; i + n <= words.length; i++) { const t = TOWN_BY_KEY.get(words.slice(i, i + n).join(" ")); if (t) return t; }
  return null;
}
export function nearestTown(lat: number, lon: number): string {
  let best = MK_TOWNS[0][0], d = Infinity;
  for (const [n, la, lo] of MK_TOWNS) { const x = (la - lat) ** 2 + ((lo - lon) * 0.745) ** 2; if (x < d) { d = x; best = n; } }
  return best;
}
/** Местото од судскиот назив, зад правната форма: „… ДОО Скопје“ → „Скопје“, „… ДООЕЛ с.Прелубиште Јегуновце“ → „Прелубиште Јегуновце“. */
export function townFromLegalName(s: string): string | null {
  const tail = new RegExp(`(?:^|[\\s,–-])(?:${FORM})[\\s,.–-]+(.{3,60})$`, "i").exec(s.replace(TRADE_WORDS, " ").replace(/\s+/g, " "))?.[1];
  if (!tail) return null;
  const rest = trimQuotes(tail.replace(/(^|\s)(с\.|село\s|нас\.|населба\s)/gi, " "));
  return townOf(rest) ?? (rest.length >= 3 && rest.length <= 40 ? rest : null);
}

/** Држави за именикот: рамка [запад, југ, исток, север]. */
export const DIRECTORY_COUNTRIES: Record<string, { label: string; box: [number, number, number, number] }> = {
  MK: { label: "Македонија", box: [20.45, 40.85, 23.04, 42.38] },
  XK: { label: "Косово", box: [20.0, 41.84, 21.81, 43.28] },
  AL: { label: "Албанија", box: [19.25, 39.63, 21.07, 42.67] },
  RS: { label: "Србија", box: [18.8, 42.22, 23.02, 46.2] },
  BG: { label: "Бугарија", box: [22.34, 41.23, 28.62, 44.23] },
  GR: { label: "Грција", box: [19.3, 34.7, 29.7, 41.76] },
  ME: { label: "Црна Гора", box: [18.4, 41.8, 20.4, 43.6] },
  BA: { label: "Босна и Херцеговина", box: [15.7, 42.5, 19.7, 45.3] },
  HR: { label: "Хрватска", box: [13.4, 42.3, 19.5, 46.6] },
  SI: { label: "Словенија", box: [13.3, 45.4, 16.7, 46.9] },
};
export const DIRECTORY_CODES = Object.keys(DIRECTORY_COUNTRIES);

/** Држави за европските огласи: ознака на изворот → наша ознака и име. */
export const TED_COUNTRIES: Record<string, { code: string; label: string }> = {
  BGR: { code: "BG", label: "Бугарија" }, GRC: { code: "GR", label: "Грција" }, HRV: { code: "HR", label: "Хрватска" }, SVN: { code: "SI", label: "Словенија" }, AUT: { code: "AT", label: "Австрија" },
  DEU: { code: "DE", label: "Германија" }, CHE: { code: "CH", label: "Швајцарија" }, ITA: { code: "IT", label: "Италија" }, ROU: { code: "RO", label: "Романија" }, HUN: { code: "HU", label: "Унгарија" },
  CZE: { code: "CZ", label: "Чешка" }, SVK: { code: "SK", label: "Словачка" }, POL: { code: "PL", label: "Полска" }, FRA: { code: "FR", label: "Франција" }, BEL: { code: "BE", label: "Белгија" }, NLD: { code: "NL", label: "Холандија" },
};
export const TED_CODES = Object.keys(TED_COUNTRIES);
const COUNTRY_LABEL = new Map<string, string>([...Object.entries(DIRECTORY_COUNTRIES).map(([k, v]) => [k, v.label] as [string, string]), ...Object.values(TED_COUNTRIES).map((c) => [c.code, c.label] as [string, string])]);
/** Сите држави што ги знаеме, Македонија прва. */
export const COUNTRY_CODES = [...COUNTRY_LABEL.keys()];
const namesOf = (lang: string) => { try { return new Intl.DisplayNames([lang], { type: "region", fallback: "none" }); } catch { return null; } };
const nameOf = (names: Intl.DisplayNames | null, code: string) => { try { return names?.of(code) ?? null; } catch { return null; } };
let world: Map<string, string> | null = null;
/** Сите други држави, по име на македонски и на англиски. Имињата ги дава самиот систем. */
function worldCodes(): Map<string, string> {
  if (world) return world;
  world = new Map([["sad", "US"], ["usa", "US"], ["amerika", "US"], ["turkei", "TR"], ["velika britania", "GB"], ["anglia", "GB"]]);
  for (const names of [namesOf("mk"), namesOf("en")]) for (let i = 0; i < 676; i++) {
    const code = String.fromCharCode(65 + Math.floor(i / 26), 65 + (i % 26)), k = searchKey(nameOf(names, code));
    if (k && !world.has(k)) world.set(k, code);
  }
  return world;
}
export const countryLabel = (code: string | null | undefined) => (code ? COUNTRY_LABEL.get(code) ?? nameOf(namesOf("mk"), code) ?? code : "");
export const countryCodeOf = (label: string | null | undefined): string | null => {
  const k = searchKey(label); if (!k) return null;
  for (const [code, l] of COUNTRY_LABEL) if (searchKey(l) === k || code.toLowerCase() === k) return code;
  return /makedon|macedon/.test(k) ? "MK" : worldCodes().get(k) ?? null;
};

// ═════════════ Дејности ═════════════

type Activity = {
  /** во листа */ label: string;
  /** една фирма: „Градежна фирма“ */ one: string;
  /** што може да им треба од нас */ why: string;
  /** се чита и за другите држави (за Македонија се чита сè) */ abroad?: boolean;
  kinds: string;
  /** се препознава и по името, кога изворот не ја кажува дејноста */ names?: RegExp;
};
/** Редоследот важи: по име се зема првата дејност што одговара. */
export const ACTIVITIES = {
  metal: { label: "Метал, браварија и машини", one: "Метална работилница или машини", why: "услужно сечење, свиткување и заварување", abroad: true,
    kinds: "metal_fabricator machine_shop metal_supplier powder_coating_service metal_plating_service fence_and_gate_sales_service industrial_equipment_manufacturer automation_service patio_covers welding_service scaffolding_service iron_and_steel_store ironworkers",
    names: /\b(bravar|metal(?!urg)|celi[ck]|zavar|limar|kovac(nic|ki\b|ka\b|\b)|ograd|inoks|cnc|tornar|masin(?!sko p)|livnic|lernic|stel(?!a)|hekur)/ },
  prozorci: { label: "Прозорци, врати и алуминиум", one: "Прозорци, врати и алуминиум", why: "профили, лимови, врати и огради", abroad: true,
    kinds: "windows_installation glass_and_mirror_sales_service garage_door_service glass_manufacturer door_store windows_supplier window_supplier awning_supplier shutter_service",
    names: /\b(alumini|alu ?(plast|sistem|term|dizain)|pvc|stolari|rolet|tend[ai]|staklo|stakleni|prozor|dograma|dritar|dier)/ },
  klima: { label: "Климатизација, вода и струја", one: "Климатизација, вода или струја", why: "канали, носачи и лимени делови", abroad: true,
    kinds: "hvac_service electrician plumbing solar_installation energy_company fireplace_service commercial_refrigeration water_heater_installation_repair b2b_water_treatment_service fire_protection_service elevator_service b2b_energy_and_utility_service electric_utility_provider water_utility_provider",
    names: /\b(klima|ventila|gre[in]?ne\b|ladiln|frigo|solar|fotovolt|elektro(?!n)|elektri[kc]|vodovod|termo|toplifikac|lift(ov\w*)?\b|protivpozar)/ },
  reklami: { label: "Реклами и печат", one: "Реклами и печат", why: "носачи, рамки и сечени букви од лим", abroad: true,
    kinds: "advertising_agency sign_making printing_service marketing_agency b2b_advertising_and_marketing_service graphic_designer t_shirt_printing_service screen_printing_service print_media outdoor_advertising trade_show_and_exhibition_company",
    names: /\b(reklam|bilbord|pecat|print|grafik|advertis|signage)/ },
  proektanti: { label: "Архитекти и проектанти", one: "Архитектонско или проектантско биро", why: "изведувач за метални конструкции, скали и огради", abroad: true,
    kinds: "architectural_designer architect engineering_service structural_engineer land_surveying product_design civil_engineer",
    names: /\b(arhitekt|architect|arkitekt|proekt|proiekt|studio .*arh|inzenering|engineering|nazor)/ },
  gradezni: { label: "Градежни фирми", one: "Градежна фирма", why: "огради, скали, конструкции и настрешници", abroad: true,
    kinds: "building_or_construction_service contractor home_developer building_contractor masonry_concrete paving_contractor excavation_service roofing tiling painting handyman landscaping damage_restoration countertop_installation well_drilling civil_engineering_contractor demolition_service drywall_services flooring_contractors real_estate_developer",
    names: /\b(gradez|gradba|gradb|grazevin|gradievin|beton|construct|konstrukc|ndertim|stroitel|pokriv|asfalt|niskograd|visokograd|fasad)/ },
  fabriki: { label: "Фабрики и производство", one: "Фабрика или производител", why: "платформи, заштитни огради, делови и поправки во погонот", abroad: true,
    kinds: "manufacturer industrial_company commercial_industrial textile_manufacturer plastic_manufacturer plastics_company auto_manufacturer appliance_manufacturer chemical_plant pharmaceutical_company b2b_mining mining bottled_water_company tobacco_company mattress_manufacturing apparel_manufacturer clothing_company furniture_manufacturer biotechnology_company paper_mill sawmill b2b_oil_and_gas recycling_center jewelry_and_watches_manufacturer cosmetic_manufacturer",
    names: /\b(fabrik|industri|kombinat|proizvodst|proizvodite|rudnik|manufactur|plast)/ },
  mebel: { label: "Мебел и ентериер", one: "Мебел и ентериер", why: "метални рамки, ноги, полици и декоративни делови", abroad: true,
    kinds: "furniture_store interior_design carpenter furniture_assembly kitchen_and_bath_store mattress_store home_goods_store lighting_store carpet_store cabinet_sales_service appliance_store hardware_home_and_garden_store home_staging",
    names: /\b(mebel|kuini|enterier|interier|furniture|stolar|namestai|mobili)/ },
  gradmat: { label: "Градежни материјали и алати", one: "Градежни материјали и алати", why: "огради, профили и лимови за препродажба", abroad: true,
    kinds: "building_supply_store hardware_store tool_store home_improvement_store lumber_store granite_supplier electronic_equipment_supplier fastener_supplier pipe_supplier paint_store tile_store roofing_supply_store wholesaler distribution_service b2b_supplier_distributor",
    names: /\b(zelezari|gradezni materiali|stovariste|alati)/ },
  transport: { label: "Транспорт и магацини", one: "Транспорт или магацин", why: "рампи, регали, надградби и настрешници", abroad: true,
    kinds: "freight_and_cargo_service storage_facility shipping_center mover freight_forwarding_agency railroad_freight automotive_storage_facility truck_dealer trailer_dealer commercial_vehicle_dealer self_storage_facility truck_rental_service trailer_rental_service",
    names: /\b(spedic|logist|transport|kargo|cargo|magacin|skladi)/ },
  zemjodelstvo: { label: "Земјоделство, храна и вино", one: "Земјоделство, храна или вино", why: "огради, силоси, садови и опрема", abroad: true,
    kinds: "farm agriculture agricultural_service agricultural_cooperative winery dairy_farm fish_farm poultry_farm urban_farm livestock_breeder brewery distillery meat_wholesaler food_beverage_distributor wholesale_grocer restaurant_wholesale nursery_and_gardening_store grain_elevator honey_farm_shop",
    names: /\b(vinari|vizba|agro|zemiodel|mlekar|mlin\b|zivinar|farma\b|oranzeri|zadruga)/ },
  vozila: { label: "Возила и бензински пумпи", one: "Возила или бензинска пумпа", why: "настрешници, рампи, полици и делови",
    kinds: "automotive_repair auto_company auto_body_shop auto_dealer used_auto_dealer truck_repair gas_station truck_gas_station fueling_station car_wash auto_customization auto_parts_store tire_dealer_and_repair tire_shop automotive_service auto_detailing motorcycle_dealer motorcycle_repair towing_service recreational_vehicle_dealer boat_dealer car_rental_service auto_restoration_service auto_glass_service emissions_inspection oil_change_station" },
  nedviznosti: { label: "Недвижности и управување со згради", one: "Недвижности или управување со згради", why: "огради, скали, врати и поправки на згради",
    kinds: "real_estate_service property_management condominium real_estate_agent commercial_real_estate real_estate_investment housing_or_property_service housing_authority coworking_space" },
  hoteli: { label: "Хотели и ресторани", one: "Хотел или ресторан", why: "настрешници, огради и опрема за тераса",
    kinds: "hotel motel resort ski_resort beach_resort lodging lodge hostel campground bed_and_breakfast service_apartment inn cabin cottage rv_park holiday_rental_home event_venue wedding_planning party_and_event_planning caterer amusement_park water_park" },
  javni: { label: "Јавни установи, училишта и цркви", one: "Јавна установа", why: "огради, рампи, игралишта и опрема",
    kinds: "school elementary_school high_school middle_school preschool private_school public_school college_university campus_building vocational_and_technical_school day_care_preschool library hospital retirement_home government_office town_hall government_department police_station fire_station courthouse military_base military_site jail_or_prison public_utility garbage_collection_service community_center community_and_government cultural_center museum art_museum history_museum stadium_arena soccer_stadium football_stadium basketball_stadium playground swimming_pool soccer_field tennis_court basketball_court gym sport_or_fitness_facility sports_and_recreation bus_station train_station airport post_office christian_place_of_worship muslim_place_of_worship zoo",
    names: /\b(opstina |opsta bolnic|zdravstven dom|osnovno ucilist|sredno ucilist|gradinka)/ },
  trgovija: { label: "Продавници и трговски центри", one: "Продавница или трговски центар", why: "полици, рамки и излози", kinds: "shopping shopping_mall grocery_store convenience_store warehouse_club_store department_store superstore discount_store" },
  ostanato: { label: "Друго", one: "Фирма", why: "", kinds: "" },
} satisfies Record<string, Activity>;
export type ActivityKey = keyof typeof ACTIVITIES;
export const ACTIVITY_KEYS = Object.keys(ACTIVITIES) as ActivityKey[];
export const activity = (k: string | null | undefined): Activity | null => (k && k in ACTIVITIES ? ACTIVITIES[k as ActivityKey] : null);

const KIND_TO = new Map<string, ActivityKey>(ACTIVITY_KEYS.flatMap((a) => ACTIVITIES[a].kinds.split(" ").filter(Boolean).map((k) => [k, a] as [string, ActivityKey])));
/** Не се фирми: природа, споменици, села… */
const NOT_FIRMS = /^(geographic_entities|historic_site|monument|castle|fort|palace|lighthouse|memorial_site|sculpture_statue|park|national_park|hiking_trail|mountain_bike_trail|public_plaza|public_fountain|public_restroom|river|mountain|lake|beach|bridge|nature_reserve|forest|waterfall|cave|canal|pier|quay|marina|hot_springs|atm|parking)$/;
/** Дејноста е општа, па прво одлучува името („професионална услуга“, „фирма“, без дејност). */
const VAGUE = /^(professional_service|corporate_or_business_office|b2b_service|shopping|home_service|real_estate_service|commercial_industrial|industrial_company|industrial_equipment_manufacturer|manufacturer|rental_service|technical_service|b2b_science_and_technology_service|social_or_community_service|auto_company|energy_company|information_technology_company|home_improvement_store|fashion_and_apparel_store|electronics_store|home_goods_store|community_and_government|hardware_store|arts_and_entertainment|education|environmental_or_ecological_service|metal_supplier|travel_and_transportation|party_and_event_planning|key_and_locksmith|outpatient_care_facility)$/;
/** Градежна фирма со „метал“ или „PVC“ во името е попрво браварија или прозорци. */
const NAME_WINS_IN: ReadonlySet<ActivityKey> = new Set(["gradezni", "gradmat", "proektanti", "klima"]);
const NAME_WINS: ActivityKey[] = ["metal", "prozorci"];
/** Комори, здруженија и сојузи: во нивното име стои дејноста на членовите, а не нивната. */
const ASSOCIATION = / (komora|zdruzeni\w*|soiuz\w*|sindikat\w*|federaci\w*|fondaci\w*|asociaci\w*|association|chamber|oda ekonomike) /;
const byName = (k: string, keys: ActivityKey[]) => keys.find((a) => (ACTIVITIES[a] as Activity).names?.test(k)) ?? null;

/** Дејност на записот од именикот; null = не е фирма. `path` е целата дејност, од општа кон точна. */
export function activityOf(kind: string | null | undefined, name: string, path: string[] = []): ActivityKey | null {
  if ((kind && NOT_FIRMS.test(kind)) || path[0] === "geographic_entities" || /^(с|s|село|selo)[.\s]\s*\p{L}+$/iu.test(name.trim())) return null;
  const k = ` ${searchKey(name)} `;
  if (ASSOCIATION.test(k)) return "ostanato";
  const named = !kind || VAGUE.test(kind) ? byName(k, ACTIVITY_KEYS) : null; if (named) return named;
  if (kind && /^(social_or_community_service|non_governmental_association|sport_league|political_organization|religious_organization)$/.test(kind)) return "ostanato";
  const at = kind && KIND_TO.has(kind) ? kind : [...path].reverse().find((p) => KIND_TO.has(p));
  const a = at ? KIND_TO.get(at)! : null;
  if (a) return (NAME_WINS_IN.has(a) && byName(k, NAME_WINS)) || a;
  switch (path[0]) {
    case "food_and_drink": case "lodging": return "hoteli";
    case "shopping": return "trgovija";
    default: return "ostanato";
  }
}

// ═════════════ Именик: ред од отворените податоци → наш ред ═════════════

export type PlaceRow = {
  id: string; confidence?: number | null; websites?: string[] | null; emails?: string[] | null; socials?: string[] | null; phones?: string[] | null; operating_status?: string | null;
  names?: { primary?: string | null } | null; addresses?: { freeform?: string | null; locality?: string | null; country?: string | null }[] | null;
  taxonomy?: { primary?: string | null; hierarchy?: string[] | null } | null; bbox?: { xmin?: number | null; ymin?: number | null } | null;
};
export type DirectoryFirm = {
  id: string; country: string; name: string; nameKey: string; search: string; activity: ActivityKey; city: string | null; area: string | null; address: string | null;
  phone: string | null; email: string | null; website: string | null; social: string | null; score: number;
};

/** Колку е корисен записот: со телефон и е-пошта се горе; без ниту еден контакт на дното. */
export const firmScore = (f: { phone: string | null; email: string | null; website: string | null; social?: string | null }, confidence: number) =>
  Math.round(((f.phone ? 3 : 0) + (f.email ? 2 : 0) + (f.website ? 1 : 0) + (f.social ? 0.3 : 0) + Math.max(0, Math.min(1, confidence)) * 2) * 100) / 100;

/** Един запис од именикот; null = не е фирма, затворена е или нема име. */
export function toFirm(r: PlaceRow, country: string): DirectoryFirm | null {
  const name = (r.names?.primary ?? "").replace(/\s+/g, " ").trim().slice(0, 200);
  if (name.length < 2 || !searchKey(name) || r.operating_status === "permanently_closed") return null;
  const act = activityOf(r.taxonomy?.primary, name, r.taxonomy?.hierarchy ?? []);
  if (!act) return null;
  if (country !== "MK" && !(ACTIVITIES[act] as Activity).abroad) return null;
  const a = r.addresses?.[0], conf = r.confidence ?? 0.5;
  const phone = fmtPhone(r.phones?.[0]), email = cleanEmail(r.emails?.[0]);
  const site = cleanUrl(r.websites?.[0]), website = site && siteDomain(site) ? site : null;
  const social = cleanUrl(r.socials?.[0]) ?? (site && !website ? site : null);
  if (conf < 0.3 && !phone && !email && !website) return null;
  const street = a?.freeform?.replace(/\s+/g, " ").trim().slice(0, 300) ?? "";
  const local = (a?.locality ?? "").replace(/\s+/g, " ").trim().slice(0, 120) || null;
  const town = country === "MK" ? TOWN_BY_KEY.get(searchKey(local)) ?? null : null;
  const lat = r.bbox?.ymin, lon = r.bbox?.xmin;
  const area = country !== "MK" ? local : town ?? (typeof lat === "number" && typeof lon === "number" ? nearestTown(lat, lon) : townOf(local));
  const f = { phone, email, website, social: social?.slice(0, 300) ?? null };
  return {
    id: r.id, country, name, nameKey: nameKey(name), activity: act, city: town ?? local ?? area, area, address: street.length > 3 ? street : null, // „MK“ не е адреса
    search: searchKey(`${name} ${local ?? ""} ${area ?? ""}`).slice(0, 500), ...f, score: firmScore(f, conf),
  };
}

/** Иста фирма внесена повеќепати (ист назив во ист град, или ист телефон и ист прв збор) → еден запис со сите контакти. */
export function mergeFirms(list: DirectoryFirm[]): DirectoryFirm[] {
  const out: DirectoryFirm[] = [], seen = new Map<string, DirectoryFirm>();
  for (const f of [...list].sort((a, b) => b.score - a.score || a.id.localeCompare(b.id))) {
    const first = f.nameKey.split(" ")[0], ph = phoneKey(f.phone);
    const keys = [f.nameKey.length > 3 ? `n:${f.country}:${f.area}:${f.nameKey}` : null, ph ? `p:${f.country}:${ph}:${first}` : null].filter((k): k is string => !!k);
    const same = keys.map((k) => seen.get(k)).find(Boolean);
    if (same) { same.phone ??= f.phone; same.email ??= f.email; same.website ??= f.website; same.social ??= f.social; same.address ??= f.address; } else out.push(f);
    for (const k of keys) if (!seen.has(k)) seen.set(k, same ?? f);
  }
  return out;
}

// ═════════════ Зборови во огласите ═════════════

/** Основа на зборот без завршеток: „ограда“, „огради“ → „ograd“. */
export function stem(word: string): string {
  const k = searchKey(word).replace(/ /g, "");
  const s = k.length >= 5 ? k.replace(/[aeiou]{1,2}$/, "") : k;
  if (/^celi[kc]/.test(s)) return "celi"; // челик, челична, челичен
  return s.length >= 6 ? s.replace(/(ec|sk)$/, "") : s; // прозорец → прозорци, браварски → браварија
}
const ADJECTIVE = /(n|sk|v)[aoi]$|en$/; // урбана, браварски, кровови, челичен (врз searchKey)
/** Придавка до именка: меѓу нив смеат други придавки („браварски, столарски и други работи“) и најмногу два други збора; обратно само „опрема урбана“ и „конструкција од челик“. */
const near = (words: string[], a: number, b: number) =>
  a < b ? words.slice(a + 1, b).filter((w) => !ADJECTIVE.test(w) && w !== "i" && w !== "ili").length <= 2 : a - b === 1 || (a - b === 2 && words[b + 1] === "od");
/**
 * Дали текстот ги содржи сите барани зборови, секој од почеток на збор („доградба“ не е „ограда“).
 * Придавката мора да е кај својата именка: „опрема за одржување на урбани зелени површини“ не е „урбана опрема“.
 */
export function wordHit(text: string, phrase: string): boolean {
  const words = searchKey(text).split(" "), asked = phrase.split(/[\s,;/]+/).map((w) => ({ key: searchKey(w), stem: stem(w) })).filter((w) => w.stem.length >= 2);
  const at = asked.map(({ stem: s }) => {
    const alt = /[^aeiou]n$/.test(s) ? `${s.slice(0, -1)}en` : null; // метална → метален
    return words.flatMap((w, i) => (w.startsWith(s) || (alt && w.startsWith(alt)) ? [i] : []));
  });
  if (!at.length || at.some((l) => !l.length)) return false;
  return asked.every((w, i) => i === asked.length - 1 || !ADJECTIVE.test(w.key) || at[i].some((x) => at[i + 1].some((y) => near(words, x, y))));
}

/** Зборови од нашата работа со точен правопис; латиницата „celicna“ сама не кажува дали е ц или ч. */
const KNOWN = ("ограда огради оградување настрешница настрешници надстрешница челик челична челични конструкција конструкции браварски браварија лимарски лимарија лим лимови метал метална метални врата врати прозорец прозорци порта порти капија капии "
  + "скали скала гелендер ракофат ракофати решетка решетки рампа рампи контејнер контејнери клупа клупи урбана опрема тенда тенди кровна кров кровови подконструкција подконструкции фасада фасади алуминиумска алуминиумски цевки цевка резервоар резервоари "
  + "шахт шахти канти корпи столб столбови носач носачи табла табли сообраќајна сигнализација гаража гаражни железна железни жица жичена мрежа мрежи игралиште игралишта детски спортска сала павилјон чекална чекалници постројка автобуска силос платформа "
  + "заварување завариа поцинкувана поцинкуван нерѓосувачки инокс полици регали стелажи мебел монтажен монтажни објект хала хали мост мостови одржување реконструкција санација изградба изработка поставување машина машини делови резервни").split(" ");
const KNOWN_BY_STEM = new Map<string, string>(); for (const w of KNOWN) if (!KNOWN_BY_STEM.has(stem(w))) KNOWN_BY_STEM.set(stem(w), w);
/** Зборови што ги има во стотици набавки („реконструкција“): се праќаат само ако нема поточен збор. */
const COMMON = /^(конструкц|работ|изработ|поставувањ|одржувањ|набавк|опрем|материјал|услуг|градб|изградб|објект|изведб|делов|монтаж|реконструкц|санац|потреб|детск|спорт)/;
const LAT: Record<string, string> = { a: "а", b: "б", v: "в", g: "г", d: "д", e: "е", z: "з", i: "и", j: "ј", k: "к", l: "л", m: "м", n: "н", o: "о", p: "п", r: "р", s: "с", t: "т", u: "у", f: "ф", h: "х", c: "ц" };
const LAT2: [RegExp, string][] = [[/dzh|dž/g, "џ"], [/zh|ž/g, "ж"], [/ch|č/g, "ч"], [/sh|š/g, "ш"], [/kj|ć/g, "ќ"], [/gj|đ/g, "ѓ"], [/lj/g, "љ"], [/nj/g, "њ"]];

/**
 * Што да се прати до македонскиот извор, кој бара точно парче текст: најдолгиот збор, на кирилица и без завршеток.
 * Одговорот потоа се проверува со wordHit за сите зборови.
 */
export function cyrillicNeedle(phrase: string): string | null {
  const opts = phrase.toLowerCase().split(/[\s,;/]+/).filter(Boolean).map((w) => {
    if (/[\u0400-\u04FF]/.test(w)) return cut(w);
    const known = KNOWN_BY_STEM.get(stem(w)); if (known) return cut(known);
    let t = w; for (const [re, r] of LAT2) t = t.replace(re, r);
    // „c“, „s“ и „z“ без квачка се двосмислени: се праќа најдолгото парче без нив
    const parts = t.split(/[cszqwxy]/).map((p) => p.replace(/[a-z]/g, (c) => LAT[c] ?? "")).sort((a, b) => b.length - a.length);
    return parts.length === 1 ? cut(parts[0]) : parts[0];
  }).filter((x) => x.length >= 3);
  const rank = (x: string) => (COMMON.test(x) ? 0 : 100) + x.length;
  return opts.sort((a, b) => rank(b) - rank(a))[0] ?? null;
  function cut(w: string) {
    if (/^чели[кч]/.test(w)) return "чели";
    return w.length >= 5 ? w.replace(/(ија|ии|[аеиоу])$/, "").replace(/([а-шѓјљњќџ]{4,})(ец|ск)$/, "$1") : w;
  }
}

/** Производи за европските огласи (таму се бара по шифра, не по збор). Шифрата важи и за сите поточни под неа. */
export const PRODUCT_GROUPS = {
  ogradi: { label: "Огради и гелендери", codes: ["34928200", "34928310", "45341000", "45342000"] },
  konstrukcii: { label: "Челични конструкции", codes: ["44210000", "45223110", "45223210", "45262400"] },
  bravarija: { label: "Браварија, порти и решетки", codes: ["44316500", "45262670", "45262680", "45421147", "45421148", "45421160"] },
  urbana: { label: "Клупи, настрешници и урбана опрема", codes: ["34928400", "39113600", "44112100"] },
  sadovi: { label: "Резервоари, контејнери и садови", codes: ["44610000"] },
} as const;
export type ProductGroup = keyof typeof PRODUCT_GROUPS;
export const PRODUCT_KEYS = Object.keys(PRODUCT_GROUPS) as ProductGroup[];
export const codesOf = (groups: readonly string[]) => [...new Set(groups.flatMap((g) => (g in PRODUCT_GROUPS ? PRODUCT_GROUPS[g as ProductGroup].codes : [])))];
/** Производот по шифрата од огласот. */
export const productOfCode = (code: string | null | undefined): string | null =>
  Object.values(PRODUCT_GROUPS).find((g) => g.codes.some((c) => (code ?? "").startsWith(c.replace(/0+$/, ""))))?.label ?? null;

// ═════════════ Што е најдено ═════════════

export const FIND_KINDS = ["notice", "plan", "won", "bought", "directory"] as const;
export type FindKind = (typeof FIND_KINDS)[number];
export const FIND_LABEL: Record<FindKind, { label: string; many: string }> = {
  notice: { label: "Бара понуди", many: "Отворени огласи" },
  plan: { label: "Ќе купува", many: "Планирани набавки" },
  won: { label: "Доби договор", many: "Добиле договор" },
  bought: { label: "Веќе купувал", many: "Веќе купувале" },
  directory: { label: "Фирма по дејност", many: "Фирми по дејност" },
};

/** Една причина да ѝ се јавиш на фирма: оглас, план, договор или дејност. `ref` е единствен, па исто нешто не се најдува двапати. */
export type Find = {
  ref: string; kind: FindKind; name: string; legalName?: string | null; type: "firm" | "institution"; activity?: string | null; country: string; city?: string | null; address?: string | null;
  contactPerson?: string | null; phone?: string | null; email?: string | null; website?: string | null; taxNo?: string | null; regNo?: string | null;
  reason: string; url?: string | null; amount?: number | null; currency?: string | null; date?: string | null; deadline?: string | null;
};

export const PROSPECT_STATUSES = ["new", "todo", "contacted", "client", "no", "expired"] as const;
export type ProspectStatus = (typeof PROSPECT_STATUSES)[number];
export const PROSPECT_LABEL: Record<ProspectStatus, string> = {
  new: "Предлог", todo: "За јавување", contacted: "Во разговор", client: "Стана клиент", no: "Не е за нас", expired: "Истечен предлог",
};

/** Исход од јавување → статус на фирмата и по колку дена да се јави пак. */
export const CALL_OUTCOMES = {
  no_answer: { label: "Не одговара", status: "todo", days: 2 },
  later: { label: "Да се јави пак", status: "contacted", days: 14 },
  interested: { label: "Заинтересирани се", status: "contacted", days: 3 },
  not_now: { label: "Засега не им треба", status: "contacted", days: 90 },
  no: { label: "Не е за нас", status: "no", days: null },
} as const satisfies Record<string, { label: string; status: ProspectStatus; days: number | null }>;
export type CallOutcome = keyof typeof CALL_OUTCOMES;

const HOLIDAYS = new Set(["01-01", "01-07", "05-01", "05-24", "08-02", "09-08", "10-11", "10-23", "12-08"]);
/** Православен Велигден, важи до 2099. */
function easter(y: number): string {
  const c = (19 * (y % 19) + 15) % 30, e = (2 * (y % 4) + 4 * (y % 7) - c + 34) % 7, n = c + e + 114;
  return new Date(Date.UTC(y, Math.floor(n / 31) - 1, (n % 31) + 14)).toISOString().slice(0, 10);
}
/** Неработен ден во Македонија: викенд, државен празник (од недела се поместува во понеделник), Божиќ и вториот ден Велигден. Рамазан Бајрам е по месечината, па го нема тука. */
export function isDayOff(iso: string): boolean {
  const d = new Date(`${iso}T12:00:00Z`), w = d.getUTCDay(), before = new Date(d.getTime() - 86_400_000).toISOString().slice(0, 10);
  return w === 0 || w === 6 || HOLIDAYS.has(iso.slice(5)) || (w === 1 && (HOLIDAYS.has(before.slice(5)) || before === easter(d.getUTCFullYear())));
}

/** Секој ден по неколку: првите `perDay` на почетниот ден, следните на следниот работен ден (без сабота и недела). */
export function spreadDays(from: string, perDay: number, count: number): string[] {
  const d = new Date(`${from}T12:00:00Z`), out: string[] = [];
  const work = () => { while (isDayOff(d.toISOString().slice(0, 10))) d.setUTCDate(d.getUTCDate() + 1); };
  work();
  for (let i = 0; i < count; i++) { if (i && i % Math.max(1, perDay) === 0) { d.setUTCDate(d.getUTCDate() + 1); work(); } out.push(d.toISOString().slice(0, 10)); }
  return out;
}

/** Работен ден по толку денови од дадениот: „за два дена“ во петок е понеделник. */
export const workDayAfter = (from: string, days: number): string => { const d = new Date(`${from}T12:00:00Z`); d.setUTCDate(d.getUTCDate() + days); return spreadDays(d.toISOString().slice(0, 10), 1, 1)[0]; };

// ═════════════ Иста фирма ═════════════

export type Identity = {
  name?: string | null; legalName?: string | null; type?: string | null; country?: string | null; city?: string | null; taxNo?: string | null; regNo?: string | null; phone?: string | null; email?: string | null; website?: string | null;
};
const INSTITUTION = /^(opstina|grad (?=[a-z])|o?ou |sou |sugs |iou |izu |ip |ikp |ipkd |iu |nu |lu |iavn[ao] |ministerstvo|agencia|univerzitet|fakultet|narodna banka|vlada|direkcia|uprava|zavod|drzav[a-z]* |osnov[a-z]* (ucilist|sud)|sredno ucilist|gimnazia|opsta bolnica|klinicka|univerzitetska klinika|zdravstven dom|dom na kultura|centar za (socialn|razvo|ientar))/;
const HAS_FORM = /(^|[\s,.–-])(ДООЕЛ|ДОО|АД|ТП|DOOEL|DOO)([\s,.–-]|$)/i;
/** Општина, училиште, болница, јавно претпријатие… (по името, кога типот не е познат). */
export const isInstitution = (name: string | null | undefined) => !!name && !HAS_FORM.test(name) && INSTITUTION.test(`${searchKey(name)} `);

/** Она што важи само за таа фирма: даночен или матичен број, телефон, е-пошта, сопствена страница. */
function ownKeys(f: Identity, institution: boolean): string[] {
  const out: string[] = [], cc = f.country || "MK", digits = (v?: string | null) => (v ?? "").replace(/\D/g, "");
  const tax = digits(f.taxNo), reg = digits(f.regNo), ph = phoneKey(f.phone), mail = cleanEmail(f.email);
  if (tax.length >= 7) out.push(`t:${tax}`);
  if (reg.length >= 6) out.push(`r:${cc}:${reg}`);
  if (ph) out.push(`p:${ph}`);
  if (mail) out.push(`e:${mail}`);
  // општината и нејзините училишта знаат да делат иста страница
  if (!institution) for (const d of [siteDomain(f.website), mailDomain(f.email)]) if (d) out.push(`d:${d}`);
  return out;
}
const TOWN_WORDS = new Set([...TOWN_BY_KEY.keys()].flatMap((k) => k.split(" ")));
/** Зборови што го кажуваат видот на установата, а не која е. */
const KIND_WORD = /^(opstin.*|osnov.*|sredn.*|ucilist.*|detsk.*|gradink.*|iavn.*|komunaln.*|pretpriati.*|ustanov.*|zdravstven.*|uprav.*|sektor|dom|grad|centar|oou|sou|sugs|dou|doe?l|za|na|i)$/;
/**
 * Ист телефон или е-пошта кај установи не значи иста установа: набавките на општината и на нејзините училишта често ги води исто лице.
 * Иста е кога имаат заеднички збор во името („ООУ Гоце Делчев“ и „Основно училиште Гоце Делчев“), или се ист вид од исто место.
 */
function sameBody(a: string[], b: string[]): boolean {
  const own = (l: string[]) => new Set(l.flatMap((n) => searchKey(n).split(" ")).filter((w) => w.length >= 3 && !KIND_WORD.test(w) && !TOWN_WORDS.has(w)));
  const x = own(a), y = own(b); if (x.size && y.size) return [...x].some((w) => y.has(w));
  const kind = (l: string[]) => searchKey(l[0]).split(" ")[0], town = (l: string[]) => l.map(townOf).find(Boolean);
  return !!a[0] && !!b[0] && kind(a) === kind(b) && (!town(a) || !town(b) || town(a) === town(b));
}
/**
 * Збирка фирми во која се бара „дали веќе ја имаме“. Прво по она што е само нејзино (број, телефон, е-пошта, страница), па по назив:
 *  • установите по целиот назив („ООУ Гоце Делчев Штип“ не е „ООУ Гоце Делчев Скопје“)
 *  • фирма со име од еден збор само ако е од истото место („Фортуна“ ја има во многу градови); подолго име важи и ако местото е друго
 */
export class FirmIndex<T> {
  private own = new Map<string, { all: string[]; institution: boolean; value: T }[]>();
  private whole = new Map<string, T>();
  private names = new Map<string, { place: string; value: T }[]>();
  private static parts(f: Identity) {
    const cc = f.country || "MK", institution = f.type === "institution" || (f.type !== "firm" && [f.name, f.legalName].some(isInstitution));
    const all = [f.name, f.legalName].filter((n): n is string => !!n && !!searchKey(n));
    const place = searchKey(townOf(f.city) ?? f.city) || searchKey(all.map(townFromLegalName).find(Boolean));
    return { cc, all, institution, place, wholes: all.map((n) => `${cc}:${searchKey(n)}`), names: institution ? [] : [...new Set(all.map(nameKey))].filter((k) => k.length >= 2) };
  }
  add(f: Identity, value: T) {
    const p = FirmIndex.parts(f);
    for (const k of ownKeys(f, p.institution)) { const l = this.own.get(k), x = { all: p.all, institution: p.institution, value }; if (l) l.push(x); else this.own.set(k, [x]); }
    for (const k of p.wholes) if (!this.whole.has(k)) this.whole.set(k, value);
    for (const k of p.names) { const key = `${p.cc}:${k}`, l = this.names.get(key); if (l) l.push({ place: p.place, value }); else this.names.set(key, [{ place: p.place, value }]); }
  }
  find(f: Identity): T | null {
    const p = FirmIndex.parts(f);
    for (const k of ownKeys(f, p.institution)) {
      const sure = /^[tr]:/.test(k), hit = this.own.get(k)?.find((x) => sure || !(x.institution || p.institution) || sameBody(x.all, p.all)); // даночниот и матичниот број се само на една
      if (hit) return hit.value;
    }
    if (p.institution) { for (const k of p.wholes) { const v = this.whole.get(k); if (v) return v; } return null; }
    for (const k of p.names) {
      const l = this.names.get(`${p.cc}:${k}`); if (!l) continue;
      const same = l.find((x) => p.place && x.place === p.place); if (same) return same.value;
      const letters = k.replace(/ /g, "").length, clear = k.includes(" ") ? letters >= 7 : letters >= 5;
      const other = clear ? l.find((x) => !x.place || !p.place || k.includes(" ")) : null; if (other) return other.value;
    }
    return null;
  }
}

// ═════════════ Договори → купувачи и добитници ═════════════

export type Contract = {
  id: string; subject: string; buyer: string; winner: string; winnerRegNo: string | null; date: string; amount: number | null; currency: string; url: string;
  buyerCity?: string | null; country?: string;
};
export type ContractParty = {
  key: string; name: string; legalName: string; regNo: string | null; city: string | null; count: number; total: number; currency: string; lastDate: string; contracts: Contract[];
};
/** Договорите групирани по фирма: кој купува и кој добива, со број, збир и последен датум. Најновите се горе. */
export function groupContracts(list: Contract[], side: "buyer" | "winner"): ContractParty[] {
  const m = new Map<string, ContractParty>();
  for (const c of list) {
    const legal = (side === "buyer" ? c.buyer : c.winner).replace(/\s+/g, " ").trim(); if (!legal) continue;
    const reg = side === "winner" ? c.winnerRegNo : null, key = reg ? `r:${reg}` : `n:${nameKey(legal)}`;
    const p = m.get(key) ?? { key, name: side === "winner" ? shortName(legal) : legal, legalName: legal, regNo: reg, city: side === "winner" ? townFromLegalName(legal) : townOf(legal), count: 0, total: 0, currency: c.currency, lastDate: "", contracts: [] };
    p.count++; if (c.currency === p.currency) p.total += c.amount ?? 0; if (c.date > p.lastDate) p.lastDate = c.date; p.contracts.push(c); m.set(key, p);
  }
  for (const p of m.values()) p.contracts.sort((a, b) => b.date.localeCompare(a.date));
  return [...m.values()].sort((a, b) => b.lastDate.localeCompare(a.lastDate) || b.total - a.total);
}

const cap = (s: string) => (s ? s[0].toUpperCase() + s.slice(1) : s);
/** Предметот на набавката во една реченица: без празнини, без сè-големи-букви, скратен. */
export function tidySubject(s: string, max = 160): string {
  let t = s.replace(/\s+/g, " ").replace(/^[\s\-–.„“"]+|[\s\-–.,„“"]+$/g, "").trim();
  if (t.length > 12 && t === t.toUpperCase()) t = t.toLowerCase();
  if (t.length > max) t = `${t.slice(0, max).replace(/\s+\S*$/, "")}…`;
  return cap(t);
}

// ═════════════ Што да бара сама програмата ═════════════

export type ProspectSettings = {
  enabled: boolean; words: string[]; activities: ActivityKey[]; towns: string[]; perDay: number; countries: string[]; products: ProductGroup[]; tedCountries: string[]; owner: string;
};
export const DEFAULT_SETTINGS: ProspectSettings = {
  enabled: true,
  words: ["ограда", "настрешница", "браварски", "лимарски", "метална конструкција", "челична конструкција", "урбана опрема"],
  activities: ["gradezni", "prozorci", "fabriki", "klima", "reklami", "proektanti"],
  towns: [], perDay: 5, countries: ["MK"],
  products: ["ogradi", "konstrukcii", "bravarija"], tedCountries: ["BGR", "GRC", "HRV", "SVN", "AUT", "DEU"], owner: "",
};

/** Колку најмногу предлози се додаваат во едно барање, и по кој редослед ако се повеќе. */
export function pickFinds(finds: Find[], max: number): Find[] {
  const rank: Record<FindKind, number> = { notice: 0, plan: 1, won: 2, bought: 3, directory: 4 };
  const seen = new Set<string>();
  return [...finds].sort((a, b) => rank[a.kind] - rank[b.kind] || (a.deadline ?? "9999").localeCompare(b.deadline ?? "9999") || (b.date ?? "").localeCompare(a.date ?? ""))
    .filter((f) => !seen.has(f.ref) && !!seen.add(f.ref)).slice(0, max);
}
