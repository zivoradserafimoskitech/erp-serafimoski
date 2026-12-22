import { trpc } from "@/providers/trpc";
import { canRun, canSeeMenu } from "@contracts/roles";

/**
 * Што смее најавениот: копче што неговата улога не може да го изврши не се прикажува.
 * Правилата се истите што ги спроведува серверот (contracts/roles).
 */
export function useRole() {
  const { data: me } = trpc.appUsers.appUsersMe.useQuery();
  const role = me?.role;
  return {
    /** false додека не се вчита кој е најавен; дотогаш can и sees се false. */
    ready: !!me,
    /** Запишување, пр. can("crm.oppSave"). */
    can: (path: string) => !!role && canRun(role, path, "mutation"),
    /** Дали страницата е во менито на улогата. */
    sees: (path: string) => !!role && canSeeMenu(role, path),
  };
}
