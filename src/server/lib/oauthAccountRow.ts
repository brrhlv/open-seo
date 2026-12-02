import { and, eq } from "drizzle-orm";
import { db } from "@/db";
import { account } from "@/db/schema";

/**
 * Better Auth 1.7's `getAccessToken` selects a grant by its account row id
 * (`account.id`) and no longer takes `providerId`. Connections store Google's
 * own id (`account.accountId`), so translate it here. With no `accountId`,
 * fall back to the user's first grant for the provider, as 1.6 did.
 */
export async function findOAuthAccountRowId(input: {
  userId: string;
  providerId: string;
  accountId?: string | null;
}): Promise<string | null> {
  const rows = await db
    .select({ id: account.id })
    .from(account)
    .where(
      and(
        eq(account.userId, input.userId),
        eq(account.providerId, input.providerId),
        ...(input.accountId ? [eq(account.accountId, input.accountId)] : []),
      ),
    )
    .limit(1);
  return rows[0]?.id ?? null;
}
