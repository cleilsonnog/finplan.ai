// The bot's own WhatsApp number (Evolution API instance). Users send commands to it, and the
// public "Falar no WhatsApp" buttons open it too: people without a linked number get a welcome
// message pointing to sign-up and to the human contact (LEGAL.whatsapp).
export const WHATSAPP_BOT_NUMBER = "5522998603292";
export const WHATSAPP_BOT_DISPLAY = "+55 (22) 99860-3292";

/** Message a user sends to the bot to prove they own the number being linked */
export const LINK_COMMAND = "vincular";
export const LINK_CODE_TTL_MINUTES = 15;

/** Prefilled text of the public contact buttons (landing, subscription) */
export const CONTACT_MESSAGE = "Olá, vim pelo FinPlan.ai e gostaria de mais informações!";

export function botChatUrl(text?: string) {
  const base = `https://wa.me/${WHATSAPP_BOT_NUMBER}`;
  return text ? `${base}?text=${encodeURIComponent(text)}` : base;
}
