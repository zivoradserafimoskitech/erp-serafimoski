# Deploy Guide — ERP Серафимоски Тек

## Архитектура (препорачано)

Еден Node сервис што служи **и** API **и** статичкиот frontend (`dist/public`):

```
erp.vashdomain.mk  →  Railway / Render  (Node 20 + PostgreSQL)
```

Алтернатива (разделен frontend) е можна, но не е потребна — `api/railway.ts` веќе ја служи SPA.

## Барања

- Node.js 20+
- **PostgreSQL** (не MySQL)
- Environment: најмалку `DATABASE_URL`

## 1. PostgreSQL

Креирај база, на пр.:

```text
DATABASE_URL=postgres://USER:PASSWORD@HOST:5432/serafimoski
```

На облак провајдери SSL е обично вклучен. За локално:

```text
DATABASE_SSL=false
```

Шемата се усогласува **автоматски при старт** (`CREATE TABLE IF NOT EXISTS` / `ADD COLUMN IF NOT EXISTS`). Не треба рачен `drizzle-kit push` за стандарден deploy.

## 2. Railway

1. New Project → Deploy from GitHub → одбери го овој репозиториум.
2. Add Plugin / Database → **PostgreSQL** (не MySQL).
3. Variables на веб-сервисот:

| Променлива | Вредност |
|------------|----------|
| `DATABASE_URL` | `${{Postgres.DATABASE_URL}}` (или копија од Postgres) |
| `APP_PASSWORD` | силна лозинка (или создај админ преку setup UI по прв deploy) |
| `CERT_ENCRYPTION_KEY` | `openssl rand -hex 32` |
| `NODE_ENV` | `production` |
| `PORT` | го поставува Railway |
| `CREDIT_LIMIT_STRICT` | `false` (default) или `true` за блок на понуди над кредитен лимит |
| `UJP_ENV` | `test` (default) или `production` |
| `UJP_API_KEY` | клуч од УЈП (задолжително за продукциско испраќање) |
| `SKIP_AUTO_MIGRATE` | само ако мораш да го исклучиш boot migrate (`true`) — **не** на продукција |

### Автоматски миграции

При секој `npm start` / boot, `api/railway.ts` ја повикува `runMigrations()` → `getInitSql()` (вклучува `getExtraSql()` од `init-db-v2.ts`):

- `invoices.salesperson`, `orders`/`quotations.salesperson`
- `order_items.delivered_qty` / `reserved_qty`
- `sales_returns` (+ `credit_note_id`), `sales_return_items`

Сите се `IF NOT EXISTS` / `ADD COLUMN IF NOT EXISTS` — идемпотентни. Рачен `/api/init-db?key=...` е резерва.

4. Build / Start (ако не се детектираат од `package.json` / `Procfile`):

```text
buildCommand: npm install && npm run build
startCommand: npm start
```

5. Custom Domain: `erp.vashdomain.mk` → CNAME според Railway.

## 3. Render

`render.yaml` е вклучен. Креирај Web Service од repo:

- Build: `npm install && npm run build`
- Start: `npm start`
- Додај **PostgreSQL** инстанца и поврзи `DATABASE_URL`.
- Истите Variables како погоре (`APP_PASSWORD`, `CERT_ENCRYPTION_KEY`, опционално `CREDIT_LIMIT_STRICT`, `UJP_*`).

Постоечки CORS цели во кодот: `*.up.railway.app`, `erp-serafimoski.onrender.com` (види `api/railway.ts`). Примерен custom domain во водичот: `erp.vashdomain.mk`.

## 4. Cloudflare Pages + посебен API (опционално)

Ако сакаш статички frontend на Pages:

1. Build: `npm run build` — artifact `dist/public`
2. `VITE_API_URL=https://api.vashdomain.mk/api/trpc` при build
3. API на Railway како погоре, само CORS/домейн

За повеќето инсталации **не е потребно** — монолитниот сервер е поедноставен.

## 5. Автентикација на продукција

- **Не** поставувај `DISABLE_USER_GATE=true` на продукција.
- Или `APP_PASSWORD`, или отвори ја апликацијата еднаш и создај администратор на setup екранот.
- Потоа: Подесувања → Корисници за улоги (admin / manager / accountant / operator / viewer).

## 5a. Продажба: е-пошта и потсетници

**Праќање е-пошта (SMTP) за понуди, фактури и утринската порака со задачите** — внеси го во *Подесувања → Фирма → Праќање е-пошта*, **или** постави env променливи на сервисот (Railway/Render → Variables):

| Променлива | Пример | Забелешка |
|---|---|---|
| `SMTP_HOST` | `smtp.vashdomain.mk` | задолжително за env варијантата |
| `SMTP_PORT` | `587` | 465 → автоматски TLS |
| `SMTP_USER` / `SMTP_PASS` | `erp@vashdomain.mk` / `…` | |
| `SMTP_FROM` | `Серафимоски Тек <erp@vashdomain.mk>` | стандардно = `SMTP_USER` |
| `SMTP_SECURE` | `false` | опционално |

Подесувањата во апликацијата имаат предност пред env. Без SMTP прозорецот „Прати по е-пошта“ покажува што треба да се внесе — ништо не паѓа.
Секоја понуда пратена од програмата се запишува во `crm_email_log` и во белешките на клиентот, понудата станува **Испратена** (со датум), а нејзината картичка во „Потенцијални продажби“ минува во „Понуда пратена“.

**Потсетници** — серверот на секои 30 мин. става задачи и известувања (ѕвонче горе десно): испратена понуда без одговор по N дена, картичка со поминат рок за одлука, задачи со поминат рок. Секој потсетник се става само еднаш, а се затвора сам кога понудата ќе се прифати, одбие или прати повторно.
- `CRM_QUOTE_FOLLOWUP_DAYS` (стандардно `3`; поставката во *Мои задачи → Потсетници* има предност)
- `CRM_REMINDERS_DISABLED=true` — ги исклучува (`DISABLE_REMINDERS=true` ги исклучува сите потсетници во програмата)
- `APP_URL` — по желба, за врските во утринската порака (пораката се вклучува во *Мои задачи → Потсетници*, со е-пошта за секој продавач)

**Најди клиенти** — секое утро по 6 часот (а по нов deploy околу 4 минути по стартот) серверот пребарува јавни извори и предлага можни клиенти. Не треба ниту клуч ниту сметка, само серверот да може да ги отвори:
- `e-nabavki.gov.mk` — огласи, годишни планови и склучени договори во Македонија
- `api.ted.europa.eu` — европски огласи и добитници
- `overturemaps-us-west-2.s3.us-west-2.amazonaws.com` — отворен именик на фирми (Overture Maps); се презема еднаш месечно по држава и се чува во `firm_directory`

Што да се бара (зборови, дејности, градови, држави, по колку дневно) се менува во програмата: *Најди клиенти → Што да бара*. `PROSPECT_SEARCH_DISABLED=true` го исклучува само автоматското барање. Резервната копија не го содржи именикот, зашто се презема пак.

Нема рачни чекори за базата — табелите/колоните се создаваат автоматски при старт.
**Дојдовна пошта (IMAP синхронизација)** засега не е вклучена; `crm_email_log.direction` (`out`/`in`) е подготвено за тоа.

## 6. По deploy — проверка

```bash
curl -s https://erp.vashdomain.mk/api/trpc/ping
# или health ако е изложен
```

1. Најава / setup админ  
2. Подесувања → податоци за фирма (ЕДБ, банка, ДДВ)  
3. Склад / клиенти — smoke test  

## 7. Бекап

Во апликацијата: Подесувања → Бекап (ако е вклучен scheduler). Дополнително: редовен dump на PostgreSQL од провајдерот.

## Застарено (не следи)

Претходни верзии од овој водич спомнуваа **MySQL** и разделен Cloudflare Pages + API. Тековниот код е **PostgreSQL** + монолитен Node сервер.
