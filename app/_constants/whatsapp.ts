// The bot's own WhatsApp number (Evolution API instance). Users send commands to it.
// The support/contact number shown on the landing page is a different one (LEGAL.whatsapp).
export const WHATSAPP_BOT_NUMBER = "5522998063292";
export const WHATSAPP_BOT_DISPLAY = "+55 (22) 99806-3292";

/** Message a user sends to the bot to prove they own the number being linked */
export const LINK_COMMAND = "vincular";
export const LINK_CODE_TTL_MINUTES = 15;

export function botChatUrl(text?: string) {
  const base = `https://wa.me/${WHATSAPP_BOT_NUMBER}`;
  return text ? `${base}?text=${encodeURIComponent(text)}` : base;
}
