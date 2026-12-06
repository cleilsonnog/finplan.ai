// Client for the Evolution API v2 instance that runs the WhatsApp bot (VPS).

const API_URL = process.env.EVOLUTION_API_URL || "http://localhost:8080";
const API_KEY = process.env.EVOLUTION_API_KEY || "";
const INSTANCE = process.env.EVOLUTION_INSTANCE || "finplanai";

async function call(path: string, body: unknown) {
  return fetch(`${API_URL}${path}/${INSTANCE}`, {
    method: "POST",
    headers: { "Content-Type": "application/json", apikey: API_KEY },
    body: JSON.stringify(body),
  });
}

/** Sends a text message. Failures are logged, never thrown: a reply must not break the flow. */
export async function sendWhatsApp(phone: string, text: string): Promise<boolean> {
  try {
    const res = await call("/message/sendText", { number: phone, text });
    if (!res.ok) {
      console.error(`[evolution] sendText to ${phone} failed: ${res.status} ${await res.text()}`);
    }
    return res.ok;
  } catch (err) {
    console.error(`[evolution] sendText to ${phone} failed:`, err);
    return false;
  }
}

/** Downloads (decrypted) media of a received message, e.g. a voice note. */
export async function getMediaBase64(messageId: string): Promise<string | null> {
  try {
    const res = await call("/chat/getBase64FromMediaMessage", {
      message: { key: { id: messageId } },
      convertToMp4: false,
    });
    if (!res.ok) {
      console.error(`[evolution] getBase64FromMediaMessage ${messageId} failed: ${res.status}`);
      return null;
    }
    const data: { base64?: string } = await res.json();
    return data.base64 || null;
  } catch (err) {
    console.error(`[evolution] getBase64FromMediaMessage ${messageId} failed:`, err);
    return null;
  }
}
