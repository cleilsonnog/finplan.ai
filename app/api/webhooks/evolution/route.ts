import { db } from "@/app/_lib/prisma";
import {
  TransactionCategory,
  TransactionPaymentMethod,
  TransactionType,
} from "@prisma/client";
import { type Prisma } from "@prisma/client";
import { NextResponse } from "next/server";
import { rateLimit } from "@/app/_lib/rate-limit";
import OpenAI from "openai";
import { installmentDates } from "@/app/_utils/credit-card-bill";
import { loadBillCalendar } from "@/app/_lib/bill-calendar";
import { LINK_COMMAND } from "@/app/_constants/whatsapp";
import { getMediaBase64, sendWhatsApp } from "@/app/_lib/evolution";
import { createHash, timingSafeEqual } from "node:crypto";
import { LEGAL } from "@/app/_lib/legal";
import { SITE_URL } from "@/app/_lib/site";

const VALID_TYPES = new Set(Object.values(TransactionType));
const VALID_CATEGORIES = new Set(Object.values(TransactionCategory));
const VALID_PAYMENT_METHODS = new Set(Object.values(TransactionPaymentMethod));


// Maps pt-BR words to enums
const TYPE_MAP: Record<string, TransactionType> = {
  gastei: "EXPENSE",
  gasto: "EXPENSE",
  despesa: "EXPENSE",
  paguei: "EXPENSE",
  comprei: "EXPENSE",
  recebi: "DEPOSIT",
  receita: "DEPOSIT",
  salario: "DEPOSIT",
  "salário": "DEPOSIT",
  ganhei: "DEPOSIT",
  investi: "INVESTMENT",
  investimento: "INVESTMENT",
  apliquei: "INVESTMENT",
};

const CATEGORY_MAP: Record<string, TransactionCategory> = {
  moradia: "HOUSING",
  casa: "HOUSING",
  aluguel: "HOUSING",
  transporte: "TRANSPORTATION",
  "alimentação": "FOOD",
  alimentacao: "FOOD",
  comida: "FOOD",
  mercado: "FOOD",
  restaurante: "FOOD",
  lanche: "FOOD",
  entretenimento: "ENTERTAINMENT",
  lazer: "ENTERTAINMENT",
  "diversão": "ENTERTAINMENT",
  diversao: "ENTERTAINMENT",
  "saúde": "HEALTH",
  saude: "HEALTH",
  farmacia: "HEALTH",
  "farmácia": "HEALTH",
  utilidade: "UTILITY",
  utilidades: "UTILITY",
  conta: "UTILITY",
  "salário": "SALARY",
  salario: "SALARY",
  "educação": "EDUCATION",
  educacao: "EDUCATION",
  curso: "EDUCATION",
  escola: "EDUCATION",
  faculdade: "EDUCATION",
  outro: "OTHER",
  outros: "OTHER",
};

const PAYMENT_MAP: Record<string, TransactionPaymentMethod> = {
  "crédito": "CREDIT_CARD",
  credito: "CREDIT_CARD",
  "cartão": "CREDIT_CARD",
  cartao: "CREDIT_CARD",
  "débito": "DEBIT_CARD",
  debito: "DEBIT_CARD",
  "transferência": "BANK_TRANSFER",
  transferencia: "BANK_TRANSFER",
  ted: "BANK_TRANSFER",
  boleto: "BANK_SLIP",
  dinheiro: "CASH",
  pix: "PIX",
  outro: "OTHER",
};

const CATEGORY_LABELS: Record<string, string> = {
  HOUSING: "Moradia",
  TRANSPORTATION: "Transporte",
  FOOD: "Alimentacao",
  ENTERTAINMENT: "Entretenimento",
  HEALTH: "Saude",
  UTILITY: "Utilidades",
  SALARY: "Salario",
  EDUCATION: "Educacao",
  OTHER: "Outros",
};

const PAYMENT_LABELS: Record<string, string> = {
  CREDIT_CARD: "Cartao de Credito",
  DEBIT_CARD: "Cartao de Debito",
  BANK_TRANSFER: "Transferencia",
  BANK_SLIP: "Boleto",
  CASH: "Dinheiro",
  PIX: "Pix",
  OTHER: "Outros",
};

const TYPE_LABELS: Record<string, string> = {
  EXPENSE: "Despesa",
  DEPOSIT: "Deposito",
  INVESTMENT: "Investimento",
};

// "06/11/2026" — due date of the bill a credit card purchase falls into
function formatDueDate(date: Date) {
  return date.toLocaleDateString("pt-BR");
}

function normalizeText(text: string): string {
  return text
    .toLowerCase()
    .normalize("NFD")
    .replace(/[\u0300-\u036f]/g, "")
    .trim();
}

async function handleShoppingList(
  command: string,
  rawArgs: string,
  userId: string,
  phone: string,
): Promise<boolean> {
  const normalized = normalizeText(command);

  if (normalized === "comprar" || normalized === "adicionar") {
    const items = rawArgs
      .split(/[,\n]+/)
      .map((s) => s.trim())
      .filter((s) => s.length > 0 && s.length <= 100);

    if (items.length === 0) {
      await sendWhatsApp(phone, "Informe os itens. Ex: *comprar arroz, feijao, leite*");
      return true;
    }

    await db.shoppingListItem.createMany({
      data: items.map((name) => ({
        userId,
        name: name.charAt(0).toUpperCase() + name.slice(1),
      })),
    });

    const listItems = items
      .map((i) => `  • ${i.charAt(0).toUpperCase() + i.slice(1)}`)
      .join("\n");
    await sendWhatsApp(phone, `*Adicionados a lista:*\n${listItems}`);
    return true;
  }

  if (normalized === "comprei" || normalized === "remover") {
    const toRemove = rawArgs
      .split(/[,\n]+/)
      .map((s) => normalizeText(s))
      .filter((s) => s.length > 0);

    if (toRemove.length === 0) {
      await sendWhatsApp(phone, "Informe os itens. Ex: *comprei arroz, feijao*");
      return true;
    }

    const allItems = await db.shoppingListItem.findMany({
      where: { userId },
    });

    const toDelete: string[] = [];
    const removedNames: string[] = [];
    for (const keyword of toRemove) {
      const match = allItems.find(
        (item) => !toDelete.includes(item.id) && normalizeText(item.name) === keyword,
      );
      if (match) {
        toDelete.push(match.id);
        removedNames.push(match.name);
      }
    }

    if (toDelete.length > 0) {
      await db.shoppingListItem.deleteMany({
        where: { id: { in: toDelete } },
      });
    }

    const remaining = allItems.filter((i) => !toDelete.includes(i.id));

    let msg = "";
    if (removedNames.length > 0) {
      msg += `*Removidos da lista:*\n${removedNames.map((n) => `  • ${n}`).join("\n")}`;
    }
    if (toRemove.length > removedNames.length) {
      const notFound = toRemove.filter(
        (k) => !removedNames.some((n) => normalizeText(n) === k),
      );
      msg += `\n\nNao encontrei: ${notFound.join(", ")}`;
    }
    if (remaining.length > 0) {
      msg += `\n\n*Ainda falta:*\n${remaining.map((i) => `  • ${i.name}`).join("\n")}`;
    } else if (removedNames.length > 0) {
      msg += "\n\nLista vazia!";
    }

    await sendWhatsApp(phone, msg.trim());
    return true;
  }

  if (
    normalized === "lista" ||
    normalized === "supermercado" ||
    normalized === "compras"
  ) {
    const items = await db.shoppingListItem.findMany({
      where: { userId },
      orderBy: { createdAt: "asc" },
    });

    if (items.length === 0) {
      await sendWhatsApp(phone, "Sua lista de compras esta vazia.");
    } else {
      const list = items
        .map((i, idx) => `  ${idx + 1}. ${i.name}`)
        .join("\n");
      await sendWhatsApp(phone, `*Lista de compras (${items.length}):*\n${list}`);
    }
    return true;
  }

  return false;
}


interface ParsedTransaction {
  type: TransactionType;
  amount: number;
  category: TransactionCategory;
  paymentMethod: TransactionPaymentMethod;
  customCategoryId?: string;
  description?: string;
  name: string;
}

interface CustomCat {
  id: string;
  name: string;
}

function parseMessage(text: string, customCategories: CustomCat[]): Partial<ParsedTransaction> | null {
  const normalized = normalizeText(text);
  const words = normalized.split(/\s+/);

  let type: TransactionType | undefined;
  let amount: number | undefined;
  let category: TransactionCategory | undefined;
  let paymentMethod: TransactionPaymentMethod | undefined;
  let customCategoryId: string | undefined;

  // Check custom categories first (supports multi-word names)
  for (const cat of customCategories) {
    const catNormalized = normalizeText(cat.name);
    if (normalized.includes(catNormalized)) {
      customCategoryId = cat.id;
      category = "OTHER";
      break;
    }
  }

  const usedWords = new Set<number>();

  for (let i = 0; i < words.length; i++) {
    const word = words[i];

    if (!type && TYPE_MAP[word]) {
      type = TYPE_MAP[word];
      usedWords.add(i);
    }

    if (!amount) {
      // Match numbers like 50, 50.00, 50,00, 1500, 1.500,00
      const cleaned = word.replace(/\./g, "").replace(",", ".");
      const num = parseFloat(cleaned);
      if (!isNaN(num) && num > 0) {
        amount = num;
        usedWords.add(i);
      }
    }

    if (!category && !customCategoryId && CATEGORY_MAP[word]) {
      category = CATEGORY_MAP[word];
      usedWords.add(i);
    }

    if (!paymentMethod && PAYMENT_MAP[word]) {
      paymentMethod = PAYMENT_MAP[word];
      usedWords.add(i);
    }
  }

  // Mark custom category words as used
  if (customCategoryId) {
    const matchedCat = customCategories.find((c) => c.id === customCategoryId);
    if (matchedCat) {
      const catWords = normalizeText(matchedCat.name).split(/\s+/);
      for (let i = 0; i < words.length; i++) {
        if (catWords.includes(words[i])) usedWords.add(i);
      }
    }
  }

  // Only treat as transaction if a type keyword was found (gastei, recebi, investi, etc.)
  if (!type) return null;

  // Remaining words become the description
  const description = words
    .filter((_, i) => !usedWords.has(i))
    .join(" ")
    .trim();

  return {
    type: type || "EXPENSE",
    amount,
    category,
    paymentMethod,
    customCategoryId,
    description: description || undefined,
  };
}

function isAuthorized(secret: string | null): boolean {
  const expected = process.env.EVOLUTION_WEBHOOK_SECRET;
  if (!expected) {
    console.error("[evolution] EVOLUTION_WEBHOOK_SECRET is not set — rejecting webhook");
    return false;
  }
  if (!secret) return false;
  const a = Buffer.from(secret);
  const b = Buffer.from(expected);
  return a.length === b.length && timingSafeEqual(a, b);
}

// "oi", "olá, vim pelo FinPlan.ai…" (the landing button text), "bom dia"… from a linked user
const GREETING_REGEX = /^(oi+|ola|opa|e ?ai|eae|salve|bom dia|boa tarde|boa noite|hey|hello|hi)\b/;
const GREETING_REPLY =
  "Ola! 👋 Estou pronto. Mande seus gastos, ex: *gastei 50 alimentacao pix*, ou um audio.\n\nDigite *ajuda* para ver todos os comandos.";

const WELCOME_INTERVAL_MS = 24 * 60 * 60 * 1000;

const WELCOME_MESSAGE =
  `Olá! Eu sou o assistente do *FinPlan.ai* 👋\n\n` +
  `Aqui você registra gastos, receitas e a lista de compras mandando texto ou áudio, e recebe lembretes de contas e faturas.\n\n` +
  `*Para começar:*\n` +
  `1. Crie sua conta grátis em ${SITE_URL}\n` +
  `2. Em *Configurações*, vincule seu WhatsApp\n\n` +
  `Quer falar com uma pessoa? Chame no ${LEGAL.whatsapp}.`;

/** Number to answer a chat without a link: the phone when known, else the LID jid itself */
function replyTarget(chatId: string) {
  return chatId.endsWith("@s.whatsapp.net") ? chatId.split("@")[0] : chatId;
}

// At most one welcome per chat per day: the conditional upsert claims the slot atomically,
// so duplicate webhooks and chatty contacts (or other bots) don't get it twice.
async function sendWelcome(chatId: string) {
  const chatHash = createHash("sha256").update(chatId).digest("hex");
  const before = new Date(Date.now() - WELCOME_INTERVAL_MS);
  const claimed = await db.$executeRaw`
    INSERT INTO "WhatsAppWelcome" ("chatHash", "sentAt") VALUES (${chatHash}, now())
    ON CONFLICT ("chatHash") DO UPDATE SET "sentAt" = now()
    WHERE "WhatsAppWelcome"."sentAt" < ${before}`;
  if (claimed > 0) {
    await sendWhatsApp(replyTarget(chatId), WELCOME_MESSAGE);
  }
}

const LINK_CODE_REGEX = new RegExp(`^${LINK_COMMAND}\\s+(\\d{6})$`);

function parseLinkCode(text: string): string | null {
  return normalizeText(text).match(LINK_CODE_REGEX)?.[1] ?? null;
}

// "vincular <code>" from the settings page: proves the sender owns the number and
// records the chat their messages arrive from (WhatsApp may show a LID, not the phone).
async function verifyLink(chatId: string, code: string) {
  const chatPhone = chatId.endsWith("@s.whatsapp.net") ? chatId.split("@")[0] : null;
  const link = await db.whatsAppLink.findUnique({ where: { verificationCode: code } });

  if (!link || !link.codeExpiresAt || link.codeExpiresAt < new Date()) {
    // A duplicate webhook of a message that already verified this chat: stay silent
    const alreadyLinked = await db.whatsAppLink.findUnique({ where: { chatId }, select: { id: true } });
    // LID chats can't be answered without a linked phone
    if (!alreadyLinked && chatPhone) {
      await sendWhatsApp(chatPhone, "Codigo invalido ou expirado. Gere um novo em Configuracoes no app.");
    }
    return;
  }

  if (chatPhone && chatPhone !== link.phone) {
    await sendWhatsApp(chatPhone, `Envie o codigo pelo WhatsApp do numero +${link.phone}, que voce informou no app.`);
    return;
  }

  // A chat can belong to a single user: drop it from any previous link
  await db.$transaction([
    db.whatsAppLink.updateMany({
      where: { chatId, NOT: { id: link.id } },
      data: { chatId: null, verifiedAt: null },
    }),
    db.whatsAppLink.update({
      where: { id: link.id },
      data: { chatId, verifiedAt: new Date(), verificationCode: null, codeExpiresAt: null },
    }),
  ]);
  await sendWhatsApp(
    link.phone,
    "*Finplan.ai*: numero vinculado! Agora e so mandar seus gastos, ex: *gastei 50 alimentacao pix*. Digite *ajuda* para ver os comandos.",
  );
}

export const POST = async (request: Request) => {
  // The instance's webhook is configured to send this shared secret as a header
  if (!isAuthorized(request.headers.get("x-webhook-secret"))) {
    return NextResponse.json({ error: "Unauthorized" }, { status: 401 });
  }

  const clientIp = request.headers.get("x-forwarded-for") || "unknown";
  if (!rateLimit(`evolution:${clientIp}`, { maxRequests: 30, windowMs: 60_000 })) {
    return NextResponse.json({ error: "Too many requests" }, { status: 429 });
  }

  let body;
  try {
    body = await request.json();
  } catch {
    return NextResponse.json({ error: "Invalid JSON" }, { status: 400 });
  }

  // Evolution API sends different event types
  const event = body.event;

  // Only process incoming messages
  if (event !== "messages.upsert") {
    return NextResponse.json({ received: true });
  }

  const message = body.data;
  // The bot has a number of its own: anything sent from it (fromMe) is one of our replies.
  if (!message || message.key?.fromMe) {
    return NextResponse.json({ received: true });
  }

  // Only direct chats carry commands — skip groups, status broadcasts and newsletters
  const chatId: string = message.key?.remoteJid || "";
  if (!chatId.endsWith("@s.whatsapp.net") && !chatId.endsWith("@lid")) {
    return NextResponse.json({ received: true });
  }

  const typedText: string =
    message.message?.conversation || message.message?.extendedTextMessage?.text || "";
  const linkCode = parseLinkCode(typedText);
  if (linkCode) {
    await verifyLink(chatId, linkCode);
    return NextResponse.json({ received: true });
  }

  // Find the linked user before any processing (audio transcription costs money).
  // Anyone else (e.g. a visitor from the landing page) gets the welcome message instead.
  const link = await db.whatsAppLink.findUnique({ where: { chatId } });
  if (!link) {
    await sendWelcome(chatId);
    return NextResponse.json({ received: true });
  }
  const phone = link.phone;

  // Skip media messages (photos, documents, video, stickers) — but allow audio
  const msg = message.message || {};
  if (
    msg.imageMessage ||
    msg.documentMessage ||
    msg.videoMessage ||
    msg.stickerMessage ||
    msg.contactMessage ||
    msg.locationMessage
  ) {
    return NextResponse.json({ received: true });
  }

  // Handle audio messages — transcribe with Whisper
  let rawText =
    msg.conversation ||
    msg.extendedTextMessage?.text ||
    "";

  if (msg.audioMessage && !rawText) {
    try {
      const base64 = await getMediaBase64(message.key.id);
      if (base64) {
        const openai = new OpenAI({ apiKey: process.env.OPENAI_API_KEY });
        const file = new File([Buffer.from(base64, "base64")], "audio.ogg", { type: "audio/ogg" });
        const transcription = await openai.audio.transcriptions.create({
          model: "whisper-1",
          file,
          language: "pt",
        });
        rawText = transcription.text?.trim() || "";
      }
    } catch (err) {
      console.error("Audio transcription error:", err);
    }

    if (!rawText) {
      await sendWhatsApp(
        phone,
        "Nao consegui entender o audio. Tente novamente ou digite o comando.",
      );
      return NextResponse.json({ received: true });
    }
  }

  // Whisper (and some people) end commands with punctuation: "Lista." must still match "lista"
  const text = rawText.trim().replace(/[.!?…]+$/u, "");
  const fromAudio = !!msg.audioMessage;

  if (!text) {
    return NextResponse.json({ received: true });
  }

  const userId = link.userId;
  const normalizedText = normalizeText(text);
  const messageId = message.key?.id || "";

  // Fetch user's custom categories
  const customCategories = await db.customCategory.findMany({
    where: { userId },
    select: { id: true, name: true },
  });

  // Dedup: prevent processing the same message twice (Evolution sends duplicate webhooks)
  const existingSession = await db.whatsAppSession.findUnique({ where: { phone } });

  if (existingSession) {
    if (existingSession.step === `lock:${messageId}` || existingSession.step === `done:${messageId}`) {
      // Same message already processed — skip
      return NextResponse.json({ received: true });
    }
    if (existingSession.step.startsWith("lock:") || existingSession.step.startsWith("done:")) {
      // Stale lock from previous message — delete and continue
      await db.whatsAppSession.delete({ where: { phone } }).catch(() => {});
    } else {
      // Active multi-step session — check if this messageId was already processed
      const pendingData = existingSession.pendingData as Record<string, unknown>;
      if (pendingData._msgId === messageId) {
        return NextResponse.json({ received: true });
      }
    }
  }

  // For new messages (no active session), acquire a processing lock
  // Check if session still exists (it may have been deleted above when abandoning old flow)
  const currentSession = await db.whatsAppSession.findUnique({ where: { phone } });
  if (!currentSession) {
    try {
      await db.whatsAppSession.create({
        data: { phone, step: `lock:${messageId}`, pendingData: {} },
      });
    } catch {
      // Another request already acquired the lock — skip duplicate
      return NextResponse.json({ received: true });
    }
  }

  // Check for cancel command
  if (normalizedText === "cancelar" || normalizedText === "cancel") {
    const activeSession = await db.whatsAppSession.findUnique({ where: { phone } });
    if (activeSession && !activeSession.step.startsWith("lock:") && !activeSession.step.startsWith("done:")) {
      await db.whatsAppSession.delete({ where: { phone } }).catch(() => {});
      await sendWhatsApp(phone, "Operacao cancelada.");
    } else {
      await db.whatsAppSession.delete({ where: { phone } }).catch(() => {});
      await sendWhatsApp(phone, "Nenhuma operacao em andamento.");
    }
    return NextResponse.json({ received: true });
  }

  // Check for help command
  if (normalizedText === "ajuda" || normalizedText === "help") {
    const customCatNames = customCategories.map((c) => c.name.toLowerCase()).join(", ");
    await sendWhatsApp(
      phone,
      `*Finplan.ai - Comandos*\n\n` +
        `*Cadastrar transacao:*\n` +
        `gastei 50 alimentacao pix\n` +
        `recebi 3000 salario transferencia\n` +
        `investi 500 educacao pix\n\n` +
        `*Tipos:* gastei, recebi, investi\n` +
        `*Categorias:* moradia, transporte, alimentacao, entretenimento, saude, utilidades, salario, educacao, outros` +
        (customCatNames ? `\n*Suas categorias:* ${customCatNames}` : "") +
        `\n*Pagamento:* pix, credito, debito, dinheiro, transferencia, boleto\n\n` +
        `Se pagar com *credito*, vou perguntar qual cartao e quantas parcelas.\n\n` +
        `*Lista de compras:*\n` +
        `comprar arroz, feijao, leite\n` +
        `comprei arroz, feijao\n` +
        `lista (ver itens pendentes)\n\n` +
        `*Audio:* envie mensagem de voz para qualquer comando!`,
    );
    return NextResponse.json({ received: true });
  }

  // Check for shopping list commands
  const firstWord = normalizedText.split(/\s+/)[0];
  if (["comprar", "adicionar", "comprei", "remover", "lista", "supermercado", "compras"].includes(firstWord)) {
    const args = text.slice(text.indexOf(" ") + 1).trim();
    const handled = await handleShoppingList(firstWord, firstWord === args ? "" : args, userId, phone);
    if (handled) {
      await markDone(phone, messageId);
      return NextResponse.json({ received: true });
    }
  }

  // Check if there's an active session (waiting for card selection or installments)
  if (existingSession && !existingSession.step.startsWith("lock:") && !existingSession.step.startsWith("done:")) {
    // Expire sessions older than 10 minutes
    const sessionAge = Date.now() - new Date(existingSession.updatedAt).getTime();
    const SESSION_TIMEOUT_MS = 10 * 60 * 1000;
    if (sessionAge > SESSION_TIMEOUT_MS) {
      await db.whatsAppSession.delete({ where: { phone } }).catch(() => {});
      // Fall through to parse as new transaction below
    } else {
      // If the message looks like a NEW transaction, abandon the old session and process fresh
      const maybeNewTransaction = parseMessage(text, customCategories);
      if (maybeNewTransaction && maybeNewTransaction.type) {
        await db.whatsAppSession.delete({ where: { phone } }).catch(() => {});
        // Fall through to parse as new transaction below
      } else {
        return handleSession(existingSession, normalizedText, phone, userId, messageId, customCategories);
      }
    }
  }

  // Parse new transaction
  const parsed = parseMessage(text, customCategories);

  if (!parsed) {
    await db.whatsAppSession.delete({ where: { phone } }).catch(() => {});
    await sendWhatsApp(
      phone,
      GREETING_REGEX.test(normalizedText)
        ? GREETING_REPLY
        : `Nao entendi${fromAudio ? ` o audio ("${text}")` : ""}. Tente assim:\n*gastei 50 alimentacao pix*\n\nDigite *ajuda* para ver os comandos.`,
    );
    return NextResponse.json({ received: true });
  }

  if (!parsed.amount) {
    // Has a type keyword but no amount — likely a malformed attempt, give feedback
    await sendWhatsApp(
      phone,
      `Nao entendi. Tente assim:\n*gastei 50 alimentacao pix*\n\nDigite *ajuda* para ver os comandos.`,
    );
    return NextResponse.json({ received: true });
  }

  if (!parsed.category) {
    let categoryPrompt = `Qual a categoria?\n\n1. Moradia\n2. Transporte\n3. Alimentacao\n4. Entretenimento\n5. Saude\n6. Utilidades\n7. Salario\n8. Educacao\n9. Outros`;
    const customCatIds: string[] = [];
    const customCatNames: string[] = [];
    if (customCategories.length > 0) {
      customCategories.forEach((c, i) => {
        categoryPrompt += `\n${10 + i}. ${c.name}`;
        customCatIds.push(c.id);
        customCatNames.push(c.name);
      });
    }
    categoryPrompt += `\n\nResponda com o numero ou nome.`;
    await sendWhatsApp(phone, categoryPrompt);
    const pendingData: Prisma.JsonObject = {
      type: parsed.type ?? "EXPENSE",
      amount: parsed.amount!,
      _msgId: messageId,
      customCatIds,
      customCatNames,
    };
    if (parsed.paymentMethod) pendingData.paymentMethod = parsed.paymentMethod;
    if (parsed.description) pendingData.description = parsed.description;
    await db.whatsAppSession.upsert({
      where: { phone },
      create: { phone, step: "CATEGORY", pendingData },
      update: { step: "CATEGORY", pendingData },
    });
    return NextResponse.json({ received: true });
  }

  if (!parsed.paymentMethod) {
    await sendWhatsApp(
      phone,
      `Qual o metodo de pagamento?\n\n1. Pix\n2. Credito\n3. Debito\n4. Dinheiro\n5. Transferencia\n6. Boleto\n7. Outros\n\nResponda com o numero ou nome.`,
    );
    const pendingData: Prisma.JsonObject = {
      type: parsed.type ?? "EXPENSE",
      amount: parsed.amount!,
      category: parsed.category!,
      _msgId: messageId,
    };
    if (parsed.customCategoryId) pendingData.customCategoryId = parsed.customCategoryId;
    if (parsed.description) pendingData.description = parsed.description;
    await db.whatsAppSession.upsert({
      where: { phone },
      create: { phone, step: "PAYMENT_METHOD", pendingData },
      update: { step: "PAYMENT_METHOD", pendingData },
    });
    return NextResponse.json({ received: true });
  }

  // If credit card, ask which card
  if (parsed.paymentMethod === "CREDIT_CARD") {
    const cards = await db.creditCard.findMany({ where: { userId } });
    if (cards.length === 0) {
      await sendWhatsApp(
        phone,
        "Voce nao tem cartoes de credito cadastrados. Cadastre um cartao no app primeiro.",
      );
      return NextResponse.json({ received: true });
    }

    const cardList = cards
      .map((c, i) => `${i + 1}. ${c.name} (${c.brand} ****${c.lastFourDigits})`)
      .join("\n");

    await sendWhatsApp(
      phone,
      `Qual cartao de credito?\n\n${cardList}\n\nResponda com o numero.`,
    );

    const cardPendingData: Prisma.JsonObject = {
      type: parsed.type ?? "EXPENSE",
      amount: parsed.amount!,
      category: parsed.category!,
      paymentMethod: parsed.paymentMethod!,
      cardIds: cards.map((c) => c.id),
      cardNames: cards.map((c) => `${c.name} (****${c.lastFourDigits})`),
      _msgId: messageId,
    };
    if (parsed.customCategoryId) cardPendingData.customCategoryId = parsed.customCategoryId;
    if (parsed.description) cardPendingData.description = parsed.description;
    await db.whatsAppSession.upsert({
      where: { phone },
      create: { phone, step: "SELECT_CARD", pendingData: cardPendingData },
      update: { step: "SELECT_CARD", pendingData: cardPendingData },
    });
    return NextResponse.json({ received: true });
  }

  // Create transaction directly
  await createTransaction(userId, {
    type: parsed.type,
    amount: parsed.amount,
    category: parsed.category,
    paymentMethod: parsed.paymentMethod,
    customCategoryId: parsed.customCategoryId,
    description: parsed.description,
  }, phone);

  // Mark message as processed (keep lock so duplicate webhook is rejected)
  await db.whatsAppSession.upsert({
    where: { phone },
    create: { phone, step: `done:${messageId}`, pendingData: {} },
    update: { step: `done:${messageId}`, pendingData: {} },
  }).catch(() => {});

  return NextResponse.json({ received: true });
}

const CATEGORY_BY_NUMBER: Record<string, TransactionCategory> = {
  "1": "HOUSING",
  "2": "TRANSPORTATION",
  "3": "FOOD",
  "4": "ENTERTAINMENT",
  "5": "HEALTH",
  "6": "UTILITY",
  "7": "SALARY",
  "8": "EDUCATION",
  "9": "OTHER",
};

const PAYMENT_BY_NUMBER: Record<string, TransactionPaymentMethod> = {
  "1": "PIX",
  "2": "CREDIT_CARD",
  "3": "DEBIT_CARD",
  "4": "CASH",
  "5": "BANK_TRANSFER",
  "6": "BANK_SLIP",
  "7": "OTHER",
};

async function handleSession(
  session: { id: string; phone: string; pendingData: unknown; step: string },
  text: string,
  phone: string,
  userId: string,
  messageId: string,
  customCategories: CustomCat[],
) {
  // Atomic lock: only one concurrent request can claim this session step
  const claimed = await db.whatsAppSession.deleteMany({
    where: { phone, step: session.step },
  });
  if (claimed.count === 0) {
    // Another request already processed this step — skip
    return NextResponse.json({ received: true });
  }

  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  const data = session.pendingData as any;

  if (session.step === "CATEGORY") {
    let category: TransactionCategory | undefined =
      CATEGORY_BY_NUMBER[text] || CATEGORY_MAP[text];
    let customCategoryId: string | undefined;

    if (!category) {
      // Check custom categories by number (10+) or name
      const customCatIds = (data.customCatIds as string[]) || [];
      const customCatNames = (data.customCatNames as string[]) || [];
      const num = parseInt(text);
      if (!isNaN(num) && num >= 10 && num - 10 < customCatIds.length) {
        customCategoryId = customCatIds[num - 10];
        category = "OTHER";
      } else {
        // Try matching by name from session data or fetched categories
        const allCustom = customCatIds.length > 0
          ? customCatIds.map((id, i) => ({ id, name: customCatNames[i] }))
          : customCategories;
        const match = allCustom.find((c) => normalizeText(c.name) === text);
        if (match) {
          customCategoryId = match.id;
          category = "OTHER";
        }
      }
    }

    if (!category) {
      data._msgId = messageId;
      await db.whatsAppSession.create({ data: { phone, step: "CATEGORY", pendingData: data as Prisma.JsonObject } }).catch(() => {});
      await sendWhatsApp(phone, "Nao entendi. Responda com o numero ou o nome da categoria.");
      return NextResponse.json({ received: true });
    }
    data.category = category;
    if (customCategoryId) data.customCategoryId = customCategoryId;

    if (!data.paymentMethod) {
      data._msgId = messageId;
      await db.whatsAppSession.create({
        data: { phone, step: "PAYMENT_METHOD", pendingData: data as Prisma.JsonObject },
      });
      await sendWhatsApp(
        phone,
        `Qual o metodo de pagamento?\n\n1. Pix\n2. Credito\n3. Debito\n4. Dinheiro\n5. Transferencia\n6. Boleto\n7. Outros`,
      );
      return NextResponse.json({ received: true });
    }

    if (data.paymentMethod === "CREDIT_CARD") {
      return startCardSelection(phone, userId, data);
    }

    await createTransaction(userId, data, phone);
    await markDone(phone, messageId);
    return NextResponse.json({ received: true });
  }

  if (session.step === "PAYMENT_METHOD") {
    const method =
      PAYMENT_BY_NUMBER[text] || PAYMENT_MAP[text];
    if (!method) {
      data._msgId = messageId;
      await db.whatsAppSession.create({ data: { phone, step: "PAYMENT_METHOD", pendingData: data as Prisma.JsonObject } }).catch(() => {});
      await sendWhatsApp(phone, "Nao entendi. Responda com o numero (1-7) ou o nome do metodo.");
      return NextResponse.json({ received: true });
    }
    data.paymentMethod = method;

    if (method === "CREDIT_CARD") {
      return startCardSelection(phone, userId, data);
    }

    await createTransaction(userId, data, phone);
    await markDone(phone, messageId);
    return NextResponse.json({ received: true });
  }

  if (session.step === "SELECT_CARD") {
    const cardIds = data.cardIds as string[];
    const cardNames = data.cardNames as string[];
    const index = parseInt(text) - 1;

    if (isNaN(index) || index < 0 || index >= cardIds.length) {
      data._msgId = messageId;
      await db.whatsAppSession.create({ data: { phone, step: "SELECT_CARD", pendingData: data as Prisma.JsonObject } }).catch(() => {});
      await sendWhatsApp(
        phone,
        `Responda com o numero do cartao (1-${cardIds.length}).`,
      );
      return NextResponse.json({ received: true });
    }

    data.creditCardId = cardIds[index];
    data.creditCardName = cardNames[index];

    data._msgId = messageId;
    await db.whatsAppSession.create({
      data: {
        phone,
        step: "INSTALLMENTS",
        pendingData: data as Prisma.JsonObject,
      },
    });

    await sendWhatsApp(
      phone,
      `Cartao: *${cardNames[index]}*\n\nQuantas parcelas? (1-48)\nResponda *1* para pagamento a vista.`,
    );
    return NextResponse.json({ received: true });
  }

  if (session.step === "INSTALLMENTS") {
    const installments = parseInt(text);
    if (isNaN(installments) || installments < 1 || installments > 48) {
      data._msgId = messageId;
      await db.whatsAppSession.create({ data: { phone, step: "INSTALLMENTS", pendingData: data as Prisma.JsonObject } }).catch(() => {});
      await sendWhatsApp(phone, "Numero invalido. Informe entre 1 e 48 parcelas.");
      return NextResponse.json({ received: true });
    }

    data.installments = installments;
    await createTransaction(userId, data, phone);
    await markDone(phone, messageId);
    return NextResponse.json({ received: true });
  }

  // Unknown step, clean up
  await deleteSession(phone);
  await sendWhatsApp(phone, "Algo deu errado. Tente novamente.");
  return NextResponse.json({ received: true });
}

async function startCardSelection(
  phone: string,
  userId: string,
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  data: any,
) {
  const cards = await db.creditCard.findMany({ where: { userId } });
  if (cards.length === 0) {
    await deleteSession(phone);
    await sendWhatsApp(
      phone,
      "Voce nao tem cartoes de credito cadastrados. Cadastre no app primeiro.",
    );
    return NextResponse.json({ received: true });
  }

  const cardList = cards
    .map((c, i) => `${i + 1}. ${c.name} (${c.brand} ****${c.lastFourDigits})`)
    .join("\n");

  const pendingData: Prisma.JsonObject = {
    ...data,
    cardIds: cards.map((c) => c.id),
    cardNames: cards.map((c) => `${c.name} (****${c.lastFourDigits})`),
  };

  await db.whatsAppSession.upsert({
    where: { phone },
    create: { phone, step: "SELECT_CARD", pendingData },
    update: { step: "SELECT_CARD", pendingData },
  });

  await sendWhatsApp(
    phone,
    `Qual cartao de credito?\n\n${cardList}\n\nResponda com o numero.`,
  );
  return NextResponse.json({ received: true });
}

async function deleteSession(phone: string) {
  await db.whatsAppSession.delete({ where: { phone } }).catch(() => {});
}

async function markDone(phone: string, messageId: string) {
  await db.whatsAppSession.upsert({
    where: { phone },
    create: { phone, step: `done:${messageId}`, pendingData: {} },
    update: { step: `done:${messageId}`, pendingData: {} },
  }).catch(() => {});
}

async function createTransaction(
  userId: string,
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  data: any,
  phone: string,
) {
  const type = data.type as TransactionType;
  const amount = data.amount as number;
  const category = data.category as TransactionCategory;
  const paymentMethod = data.paymentMethod as TransactionPaymentMethod;
  const creditCardId = data.creditCardId as string | undefined;
  const installments = (data.installments as number) || 1;
  const creditCardName = data.creditCardName as string | undefined;
  const customCategoryId = data.customCategoryId as string | undefined;
  const description = data.description as string | undefined;

  if (!VALID_TYPES.has(type) || !VALID_CATEGORIES.has(category) || !VALID_PAYMENT_METHODS.has(paymentMethod)) {
    await sendWhatsApp(phone, "Erro interno: dados inválidos. Tente novamente.");
    await markDone(phone, "invalid-enum");
    return;
  }
  if (typeof amount !== "number" || amount <= 0) {
    await sendWhatsApp(phone, "Erro interno: valor inválido. Tente novamente.");
    await markDone(phone, "invalid-amount");
    return;
  }

  // Resolve custom category name for display
  let categoryLabel = CATEGORY_LABELS[category] || "Outros";
  if (customCategoryId) {
    const customCat = await db.customCategory.findUnique({
      where: { id: customCategoryId },
      select: { name: true },
    });
    if (customCat) categoryLabel = customCat.name;
  }

  // Use description if provided, capitalize first letter
  const displayName = description
    ? description.charAt(0).toUpperCase() + description.slice(1)
    : `${TYPE_LABELS[type]} - ${categoryLabel}`;
  const name = `${displayName} (WhatsApp)`;

  // Dedup: skip if same transaction was created in the last 60 seconds
  const recent = await db.transaction.findFirst({
    where: {
      userId,
      name,
      amount,
      category,
      createdAt: { gte: new Date(Date.now() - 60000) },
    },
  });
  if (recent) {
    return;
  }

  try {
    // Purchases are stored on the real date; the bill is derived from the card's closing day
    const now = new Date();
    const card = paymentMethod === "CREDIT_CARD" && creditCardId
      ? await db.creditCard.findUnique({
          where: { id: creditCardId },
          select: { id: true, closingDay: true, dueDay: true },
        })
      : null;
    const calendar = card ? await loadBillCalendar(card) : null;
    const billLine = calendar
      ? `Fatura: vence ${formatDueDate(calendar.dueDate(calendar.billIndexOf(now)))}`
      : null;

    if (paymentMethod === "CREDIT_CARD" && installments > 1 && creditCardId) {
      const installmentAmount = Math.round((amount / installments) * 100) / 100;
      const dates = calendar ? calendar.installmentDates(now, installments) : installmentDates(now, installments, 31);

      await db.transaction.createMany({
        data: dates.map((date, i) => ({
          name,
          type,
          amount: installmentAmount,
          category,
          paymentMethod,
          date,
          userId,
          creditCardId,
          customCategoryId: customCategoryId || null,
          installments,
          installmentNumber: i + 1,
          source: "WHATSAPP",
        })),
      });

      const installmentAmount2 = (amount / installments).toFixed(2);
      await sendWhatsApp(
        phone,
        `*Transacao registrada!*\n\n` +
          `${TYPE_LABELS[type]}: *R$ ${amount.toFixed(2)}*\n` +
          `Categoria: ${categoryLabel}\n` +
          `Cartao: ${creditCardName}\n` +
          `Parcelado: *${installments}x de R$ ${installmentAmount2}*\n` +
          `Data: ${now.toLocaleDateString("pt-BR")}` +
          (billLine ? `\n1a parcela - ${billLine}` : ""),
      );
    } else {
      await db.transaction.create({
        data: {
          name,
          type,
          amount,
          category,
          paymentMethod,
          date: now,
          userId,
          creditCardId: creditCardId || null,
          customCategoryId: customCategoryId || null,
          installments: 1,
          installmentNumber: 1,
          source: "WHATSAPP",
        },
      });

      await sendWhatsApp(
        phone,
        `*Transacao registrada!*\n\n` +
          `${TYPE_LABELS[type]}: *R$ ${amount.toFixed(2)}*\n` +
          `Categoria: ${categoryLabel}\n` +
          `Pagamento: ${PAYMENT_LABELS[paymentMethod]}` +
          (creditCardName ? `\nCartao: ${creditCardName}` : "") +
          `\nData: ${now.toLocaleDateString("pt-BR")}` +
          (billLine ? `\n${billLine}` : ""),
      );
    }
  } catch (err) {
    console.error("WhatsApp transaction creation failed:", err);
    await sendWhatsApp(phone, "Erro ao registrar transacao. Tente novamente.");
  }
}
