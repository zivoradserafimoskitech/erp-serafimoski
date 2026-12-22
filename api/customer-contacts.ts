// Контакт лица на клиентот. Главниот контакт е и „контакт лице“ на клиентот (колоната се гледа во листите), па двете секогаш се исти.
import { getPool } from "./queries/connection";

const q = async (text: string, params: any[] = []) => (await getPool().query(text, params)).rows as any[];

/** Ако клиентот има контакти, точно еден е главен; името му се препишува на клиентот. */
export async function syncPrimaryContact(customerId: number) {
  await q(`UPDATE crm_contacts SET is_primary = (id = (SELECT id FROM crm_contacts WHERE customer_id = $1 ORDER BY is_primary DESC, id LIMIT 1)) WHERE customer_id = $1`, [customerId]);
  await q(`UPDATE customers SET contact_person = (SELECT name FROM crm_contacts WHERE customer_id = $1 AND is_primary LIMIT 1) WHERE id = $1`, [customerId]);
}

/** Нов клиент со „контакт лице“ → прв контакт (со е-поштата и телефонот на клиентот, исто како при надградбата на базата). */
export async function addFirstContact(customerId: number, c: { name?: string | null; email?: string | null; phone?: string | null }) {
  const name = c.name?.trim();
  if (!name) return;
  await q(`INSERT INTO crm_contacts (customer_id, name, email, phone, is_primary) SELECT $1, $2, $3, $4, true WHERE NOT EXISTS (SELECT 1 FROM crm_contacts WHERE customer_id = $1)`,
    [customerId, name.slice(0, 255), c.email || null, c.phone?.slice(0, 60) || null]);
  await syncPrimaryContact(customerId);
}
