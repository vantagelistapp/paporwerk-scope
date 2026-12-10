"use server";
import { revalidatePath } from "next/cache";
import { requireCtx } from "@/server/auth/session";
import { toResult, type ActionResult } from "@/server/action";
import { saveNotificationPreferences } from "@/server/services/push";
import type { NotificationPrefs } from "@/lib/notifications/categories";

/** Saves one toggle: category × channel. */
export async function setNotificationPrefAction(category: string, channel: "inApp" | "push", value: boolean): Promise<ActionResult<NotificationPrefs>> {
  return toResult(async () => {
    const prefs = await saveNotificationPreferences(await requireCtx(), { [category]: { [channel]: value } } as never);
    revalidatePath("/app/more/notifications");
    return prefs;
  });
}
