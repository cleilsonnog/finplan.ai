"use server";

import { db } from "@/app/_lib/prisma";
import { LINK_CODE_TTL_MINUTES } from "@/app/_constants/whatsapp";
import { auth } from "@clerk/nextjs/server";
import { revalidatePath } from "next/cache";
import { randomInt } from "node:crypto";

function newCode() {
  return {
    verificationCode: String(randomInt(100000, 1000000)),
    codeExpiresAt: new Date(Date.now() + LINK_CODE_TTL_MINUTES * 60_000),
  };
}

/**
 * Starts (or restarts) linking a number. The link stays unverified until the user
 * sends "vincular <code>" to the bot — see the Evolution webhook.
 */
export async function linkWhatsApp(phone: string) {
  const { userId } = await auth();
  if (!userId) throw new Error("Unauthorized");

  const normalized = phone.replace(/\D/g, "");
  if (normalized.length < 12 || normalized.length > 13) {
    throw new Error("Numero invalido. Use DDI + DDD + numero, ex: 5522999998888");
  }

  const existing = await db.whatsAppLink.findUnique({ where: { phone: normalized } });
  if (existing && existing.userId !== userId) {
    throw new Error("Este numero ja esta vinculado a outra conta.");
  }

  const pending = { phone: normalized, chatId: null, verifiedAt: null, ...newCode() };
  await db.whatsAppLink.upsert({
    where: { userId },
    create: { userId, ...pending },
    update: pending,
  });

  revalidatePath("/settings");
}

export async function regenerateWhatsAppCode() {
  const { userId } = await auth();
  if (!userId) throw new Error("Unauthorized");

  await db.whatsAppLink.update({
    where: { userId, verifiedAt: null },
    data: newCode(),
  });

  revalidatePath("/settings");
}

export async function unlinkWhatsApp() {
  const { userId } = await auth();
  if (!userId) throw new Error("Unauthorized");

  const link = await db.whatsAppLink.findUnique({ where: { userId } });
  if (link) {
    await db.$transaction([
      db.whatsAppSession.deleteMany({ where: { phone: link.phone } }),
      db.whatsAppLink.delete({ where: { userId } }),
    ]);
  }

  revalidatePath("/settings");
}
