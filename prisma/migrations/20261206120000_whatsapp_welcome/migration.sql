-- CreateTable
CREATE TABLE "WhatsAppWelcome" (
    "chatHash" TEXT NOT NULL,
    "sentAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "WhatsAppWelcome_pkey" PRIMARY KEY ("chatHash")
);
