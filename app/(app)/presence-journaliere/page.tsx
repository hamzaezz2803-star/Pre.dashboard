import type { Metadata } from "next";
import { Suspense } from "react";
import { redirect } from "next/navigation";
import { lireSession } from "@/lib/auth";
import { PresenceJournaliere } from "@/components/presence-journaliere";

export const metadata: Metadata = {
  title: "Présence journalière & mensuelle | OCP Pointage",
  description: "Pointages quotidiens et totaux mensuels par collaborateur, export Excel et PDF.",
};

export const instant = false;

async function PresenceJournaliereContent() {
  const session = await lireSession();
  if (!session) {
    redirect("/login");
  }
  // Même contrôle de rôle que l'API (la sécurité réelle reste vérifiée côté API)
  if (session.role !== "admin" && session.role !== "super_admin") {
    redirect("/");
  }
  return <PresenceJournaliere />;
}

export default function PresenceJournalierePage() {
  return (
    <Suspense
      fallback={
        <div className="p-6 text-sm text-muted-foreground animate-pulse">
          Chargement de l&apos;état de présence...
        </div>
      }
    >
      <PresenceJournaliereContent />
    </Suspense>
  );
}
