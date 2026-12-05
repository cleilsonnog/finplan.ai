"use client";

import {
  linkWhatsApp,
  regenerateWhatsAppCode,
  unlinkWhatsApp,
} from "@/app/_actions/whatsapp-link";
import { Button } from "@/app/_components/ui/button";
import { Input } from "@/app/_components/ui/input";
import {
  LINK_COMMAND,
  WHATSAPP_BOT_DISPLAY,
  botChatUrl,
} from "@/app/_constants/whatsapp";
import { ExternalLink, MessageSquare, RefreshCw, Trash2 } from "lucide-react";
import { useRouter } from "next/navigation";
import { useState } from "react";
import { toast } from "sonner";

interface WhatsAppLinkCardProps {
  link: {
    phone: string;
    verified: boolean;
    code: string | null;
    codeExpired: boolean;
  } | null;
}

export default function WhatsAppLinkCard({ link }: WhatsAppLinkCardProps) {
  const router = useRouter();
  const [phone, setPhone] = useState("");
  const [loading, setLoading] = useState(false);

  async function run(action: () => Promise<void>, success: string | null, fallbackError: string) {
    setLoading(true);
    try {
      await action();
      if (success) toast.success(success);
    } catch (err) {
      toast.error(err instanceof Error ? err.message : fallbackError);
    } finally {
      setLoading(false);
    }
  }

  function handleLink() {
    if (!phone.trim()) {
      toast.error("Informe o numero do WhatsApp.");
      return;
    }
    run(async () => {
      await linkWhatsApp(phone);
      setPhone("");
    }, null, "Erro ao vincular WhatsApp.");
  }

  const unlinkButton = (label: string) => (
    <Button
      variant="destructive"
      size="sm"
      onClick={() => run(unlinkWhatsApp, "WhatsApp desvinculado.", "Erro ao desvincular.")}
      disabled={loading}
    >
      <Trash2 className="mr-1 h-4 w-4" />
      {label}
    </Button>
  );

  const command = link?.code ? `${LINK_COMMAND} ${link.code}` : "";

  return (
    <div className="rounded-lg border p-6 space-y-4">
      <div className="flex items-center gap-2">
        <MessageSquare className="h-5 w-5 text-green-500" />
        <h2 className="text-lg font-semibold">WhatsApp</h2>
      </div>
      <p className="text-sm text-muted-foreground">
        Vincule seu numero para cadastrar transacoes, gerenciar sua lista de
        compras e enviar comandos por voz pelo WhatsApp do FinPlan ({WHATSAPP_BOT_DISPLAY}).
      </p>

      {!link && (
        <div className="flex gap-2">
          <Input
            placeholder="5522999998888"
            inputMode="numeric"
            value={phone}
            onChange={(e) => setPhone(e.target.value)}
            disabled={loading}
          />
          <Button onClick={handleLink} disabled={loading}>
            Vincular
          </Button>
        </div>
      )}

      {link && !link.verified && (
        <div className="space-y-3 rounded-md bg-muted p-3">
          <p className="text-sm">
            Para confirmar que o numero <span className="font-mono font-semibold">+{link.phone}</span>{" "}
            e seu, envie pelo WhatsApp dele esta mensagem para o FinPlan:
          </p>
          {link.code && !link.codeExpired ? (
            <>
              <p className="text-center font-mono text-xl font-bold tracking-wider">{command}</p>
              <div className="flex flex-wrap gap-2">
                <Button asChild size="sm">
                  <a href={botChatUrl(command)} target="_blank" rel="noopener noreferrer">
                    <ExternalLink className="mr-1 h-4 w-4" />
                    Abrir WhatsApp
                  </a>
                </Button>
                <Button size="sm" variant="outline" onClick={() => router.refresh()} disabled={loading}>
                  Ja enviei
                </Button>
              </div>
            </>
          ) : (
            <p className="text-sm text-muted-foreground">O codigo expirou.</p>
          )}
          <div className="flex flex-wrap gap-2">
            <Button
              size="sm"
              variant="ghost"
              onClick={() => run(regenerateWhatsAppCode, "Novo codigo gerado.", "Erro ao gerar codigo.")}
              disabled={loading}
            >
              <RefreshCw className="mr-1 h-4 w-4" />
              Gerar novo codigo
            </Button>
            {unlinkButton("Cancelar")}
          </div>
        </div>
      )}

      {link?.verified && (
        <div className="flex items-center justify-between rounded-md bg-muted p-3">
          <div>
            <p className="text-sm text-muted-foreground">Numero vinculado</p>
            <p className="font-mono font-semibold">+{link.phone}</p>
          </div>
          {unlinkButton("Desvincular")}
        </div>
      )}

      <div className="rounded-md bg-muted/50 p-3 text-xs text-muted-foreground space-y-1">
        <p>
          <strong>Transacoes:</strong>
        </p>
        <p>gastei 50 alimentacao pix</p>
        <p>recebi 3000 salario transferencia</p>
        <p>investi 500 educacao pix</p>
        <p className="mt-2">
          <strong>Lista de compras:</strong>
        </p>
        <p>comprar arroz, feijao, leite</p>
        <p>comprei arroz, feijao</p>
        <p>lista - ver itens pendentes</p>
        <p className="mt-2">
          <strong>Voz e outros:</strong>
        </p>
        <p>Envie audio com qualquer comando</p>
        <p>ajuda - ver todos os comandos</p>
      </div>
    </div>
  );
}
