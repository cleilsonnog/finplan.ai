-- AlterTable
ALTER TABLE "WhatsAppLink" ADD COLUMN "chatId" TEXT,
ADD COLUMN "verifiedAt" TIMESTAMP(3),
ADD COLUMN "verificationCode" TEXT,
ADD COLUMN "codeExpiresAt" TIMESTAMP(3);

-- CreateIndex
CREATE UNIQUE INDEX "WhatsAppLink_chatId_key" ON "WhatsAppLink"("chatId");

-- CreateIndex
CREATE UNIQUE INDEX "WhatsAppLink_verificationCode_key" ON "WhatsAppLink"("verificationCode");
