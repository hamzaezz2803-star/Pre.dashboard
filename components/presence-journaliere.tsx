"use client";

import { useCallback, useEffect, useMemo, useState } from "react";
import {
  AlertTriangle,
  CalendarDays,
  ChevronLeft,
  ChevronRight,
  FileSpreadsheet,
  FileText,
  RotateCcw,
  Search,
  UserCheck,
  UserX,
  Users,
} from "lucide-react";
import { Button } from "@/components/ui/button";
import { Card } from "@/components/ui/card";
import { cn } from "@/lib/utils";
import { usePerimetre, perimetreExport } from "@/components/perimetre-context";
import {
  COLONNES_PRESENCE,
  VIDE,
  dateHeure,
  dateLongue,
  duree,
  exportPresenceExcel,
  exportPresencePdf,
  type PresenceLigne,
} from "@/lib/export-presence-journaliere";

interface DepartementOption {
  id?: string;
  name: string;
  label?: string;
}

interface Reponse {
  date: string;
  page: number;
  tronque?: boolean;
  stats: { employes: number; presences: number; absences: number };
  lignes: PresenceLigne[];
}

type Statut = "all" | "present" | "absent";

const TAILLE_PAGE = 50;

function decalerJour(iso: string, delta: number): string {
  const [a, m, j] = iso.split("-").map(Number);
  return new Date(Date.UTC(a, m - 1, j + delta)).toISOString().slice(0, 10);
}

function aujourdhui(): string {
  const d = new Date();
  return new Date(Date.UTC(d.getFullYear(), d.getMonth(), d.getDate())).toISOString().slice(0, 10);
}

function construireParams(jour: string, departement: string, q: string, statut: Statut) {
  const p = new URLSearchParams();
  if (jour) p.set("date", jour);
  if (departement !== "all") p.set("departement", departement);
  if (q) p.set("q", q);
  if (statut !== "all") p.set("statut", statut);
  return p;
}

export function PresenceJournaliere() {
  const perimetre = perimetreExport(usePerimetre());

  // Date vide au premier chargement : le serveur choisit le dernier jour pointé
  const [jour, setJour] = useState("");
  const [departement, setDepartement] = useState("all");
  const [departements, setDepartements] = useState<DepartementOption[]>([]);
  const [statut, setStatut] = useState<Statut>("all");
  const [saisie, setSaisie] = useState("");
  const [recherche, setRecherche] = useState("");
  const [page, setPage] = useState(1);

  const [donnees, setDonnees] = useState<Reponse | null>(null);
  const [erreur, setErreur] = useState<string | null>(null);
  const [export_, setExport] = useState<null | "excel" | "pdf">(null);
  const [avertissement, setAvertissement] = useState<string | null>(null);
  const [rechargement, setRechargement] = useState(0);
  // Clé de la dernière requête terminée : « loading » tant qu'elle diffère de la requête demandée
  const [cleChargee, setCleChargee] = useState<string | null>(null);

  // Recherche différée : évite une requête par touche
  useEffect(() => {
    const t = setTimeout(() => {
      setRecherche(saisie.trim());
      setPage(1);
    }, 350);
    return () => clearTimeout(t);
  }, [saisie]);

  const requete = useMemo(() => {
    const p = construireParams(jour, departement, recherche, statut);
    p.set("page", String(page));
    p.set("taille", String(TAILLE_PAGE));
    return p.toString();
  }, [jour, departement, recherche, statut, page]);
  const cle = `${requete}#${rechargement}`;
  const loading = cleChargee !== cle;

  useEffect(() => {
    const ctrl = new AbortController();
    fetch(`/api/presence-journaliere?${requete}`, { signal: ctrl.signal })
      .then(async (res) => {
        const data = await res.json().catch(() => null);
        if (!res.ok) {
          setErreur(data?.error || "Impossible de charger le rapport de pointage.");
          setDonnees(null);
        } else {
          setErreur(null);
          setDonnees(data as Reponse);
        }
        setCleChargee(cle);
      })
      .catch((e: Error) => {
        if (e.name === "AbortError") return;
        setErreur("Connexion au serveur impossible.");
        setCleChargee(cle);
      });
    // Une nouvelle requête annule la précédente : jamais de résultat obsolète affiché
    return () => ctrl.abort();
  }, [requete, cle]);

  const charger = useCallback(() => setRechargement((n) => n + 1), []);

  // Départements du filtre (limités au périmètre côté serveur)
  useEffect(() => {
    fetch("/api/presence/departements")
      .then((res) => (res.ok ? res.json() : []))
      .then((data) => {
        if (Array.isArray(data)) setDepartements(data);
      })
      .catch(() => {});
  }, []);

  // Jour choisi par l'utilisateur, sinon celui retenu par le serveur
  const jourAffiche = jour || donnees?.date || "";
  const stats = donnees?.stats;
  const lignes = donnees?.lignes ?? [];
  const totalPages = Math.max(1, Math.ceil((stats?.employes || 0) / TAILLE_PAGE));
  const departementExport = departement !== "all" ? departement : undefined;

  const choisirJour = (valeur: string) => {
    if (!/^\d{4}-\d{2}-\d{2}$/.test(valeur)) return;
    setJour(valeur);
    setPage(1);
  };

  const exporter = async (format: "excel" | "pdf") => {
    if (!jourAffiche || export_) return;
    setExport(format);
    setAvertissement(null);
    try {
      const p = construireParams(jourAffiche, departement, recherche, statut);
      p.set("export", "1");
      const res = await fetch(`/api/presence-journaliere?${p}`);
      const data = (await res.json().catch(() => null)) as (Reponse & { error?: string }) | null;
      if (!res.ok || !data) {
        setAvertissement(data?.error || "L'export a échoué.");
        return;
      }
      if (data.tronque) {
        setAvertissement(
          `Export limité aux ${data.lignes.length} premiers employés sur ${data.stats.employes}. Filtrez par département pour tout exporter.`,
        );
      }
      if (format === "excel") {
        await exportPresenceExcel(data.lignes, data.date, departementExport);
      } else {
        await exportPresencePdf(data.lignes, data.date, perimetre, departementExport);
      }
    } catch {
      setAvertissement("L'export a échoué.");
    } finally {
      setExport(null);
    }
  };

  const champ =
    "h-9 rounded-md border border-border bg-surface px-3 text-sm text-foreground focus:border-primary focus:outline-none focus:ring-1 focus:ring-primary";

  return (
    <div className="mx-auto w-full max-w-[1700px] space-y-5 px-3 py-5 sm:px-6 lg:px-8">
      {/* En-tête */}
      <div className="flex flex-col gap-4 border-b border-border pb-5 sm:flex-row sm:items-center sm:justify-between">
        <div className="flex items-center gap-3">
          <div className="flex size-11 items-center justify-center rounded-lg bg-primary/10 text-primary ring-1 ring-primary/20">
            <CalendarDays className="size-6" aria-hidden />
          </div>
          <div>
            <h1 className="text-xl font-bold tracking-tight text-foreground sm:text-2xl">Rapport de pointage</h1>
            <p className="mt-0.5 text-xs text-muted-foreground sm:text-sm">
              Une ligne par collaborateur : la journée choisie, et le cumul du 1er du mois jusqu&apos;à ce jour.
            </p>
          </div>
        </div>

        <div className="flex flex-wrap items-center gap-2 self-start sm:self-auto">
          <Button
            variant="outline"
            onClick={() => exporter("excel")}
            disabled={!!export_ || loading || lignes.length === 0}
            className="h-9 text-xs font-semibold border-emerald-600/30 text-emerald-700 hover:bg-emerald-500/10 dark:text-emerald-400"
          >
            <FileSpreadsheet className="size-4 text-emerald-600" aria-hidden />
            {export_ === "excel" ? "Génération..." : "Export Excel"}
          </Button>
          <Button
            variant="outline"
            onClick={() => exporter("pdf")}
            disabled={!!export_ || loading || lignes.length === 0}
            className="h-9 text-xs font-semibold border-rose-600/30 text-rose-700 hover:bg-rose-500/10 dark:text-rose-400"
          >
            <FileText className="size-4 text-rose-600" aria-hidden />
            {export_ === "pdf" ? "Génération..." : "Export PDF"}
          </Button>
        </div>
      </div>

      {/* Filtres */}
      <Card className="bg-surface p-4 shadow-xs">
        <div className="flex flex-wrap items-start gap-4">
          <div className="flex flex-col gap-1.5">
            <label htmlFor="pj-jour" className="text-xs font-semibold text-foreground">
              Date du rapport
            </label>
            <div className="flex items-center gap-1">
              <Button
                variant="outline"
                className="h-9 w-9 px-0"
                onClick={() => jourAffiche && choisirJour(decalerJour(jourAffiche, -1))}
                disabled={!jourAffiche || loading}
                aria-label="Jour précédent"
              >
                <ChevronLeft className="size-4" />
              </Button>
              <input
                id="pj-jour"
                type="date"
                value={jourAffiche}
                onChange={(e) => choisirJour(e.target.value)}
                className={cn(champ, "font-mono")}
              />
              <Button
                variant="outline"
                className="h-9 w-9 px-0"
                onClick={() => jourAffiche && choisirJour(decalerJour(jourAffiche, 1))}
                disabled={!jourAffiche || loading}
                aria-label="Jour suivant"
              >
                <ChevronRight className="size-4" />
              </Button>
            </div>
            <div className="flex gap-1.5 text-[11px]">
              <button
                type="button"
                onClick={() => choisirJour(aujourdhui())}
                className="rounded bg-muted px-2 py-0.5 text-muted-foreground transition-colors hover:bg-primary/10 hover:text-primary"
              >
                Aujourd&apos;hui
              </button>
              <button
                type="button"
                onClick={() => choisirJour(decalerJour(aujourdhui(), -1))}
                className="rounded bg-muted px-2 py-0.5 text-muted-foreground transition-colors hover:bg-primary/10 hover:text-primary"
              >
                Hier
              </button>
            </div>
          </div>

          <div className="flex flex-col gap-1.5">
            <label htmlFor="pj-dept" className="text-xs font-semibold text-foreground">
              Département
            </label>
            <select
              id="pj-dept"
              value={departement}
              onChange={(e) => {
                setDepartement(e.target.value);
                setPage(1);
              }}
              className={cn(champ, "max-w-64")}
            >
              <option value="all">Tous les départements</option>
              {departements.map((d) => (
                <option key={d.id || d.name} value={d.name}>
                  {d.label || d.name}
                </option>
              ))}
            </select>
          </div>

          <div className="flex flex-col gap-1.5">
            <label htmlFor="pj-statut" className="text-xs font-semibold text-foreground">
              Afficher
            </label>
            <select
              id="pj-statut"
              value={statut}
              onChange={(e) => {
                setStatut(e.target.value as Statut);
                setPage(1);
              }}
              className={champ}
            >
              <option value="all">Tous les employés</option>
              <option value="present">Avec pointage ce jour</option>
              <option value="absent">Sans pointage ce jour</option>
            </select>
          </div>

          <div className="flex min-w-56 flex-1 flex-col gap-1.5 sm:max-w-72">
            <label htmlFor="pj-q" className="text-xs font-semibold text-foreground">
              Recherche
            </label>
            <div className="relative">
              <Search className="pointer-events-none absolute left-2.5 top-2.5 size-4 text-muted-foreground" aria-hidden />
              <input
                id="pj-q"
                type="search"
                value={saisie}
                maxLength={100}
                onChange={(e) => setSaisie(e.target.value)}
                placeholder="ID, prénom ou nom"
                className={cn(champ, "w-full pl-8")}
              />
            </div>
          </div>

          <Button variant="outline" onClick={charger} disabled={loading} className="h-9 text-xs sm:mt-[22px]">
            <RotateCcw className={cn("size-3.5", loading && "animate-spin motion-reduce:animate-none")} aria-hidden />
            Actualiser
          </Button>
        </div>
      </Card>

      {/* Indicateurs du jour */}
      <div className="grid grid-cols-1 gap-3 sm:grid-cols-3">
        <Indicateur icon={Users} libelle="Employés" valeur={stats?.employes} loading={loading} />
        <Indicateur icon={UserCheck} libelle="Avec pointage ce jour" valeur={stats?.presences} loading={loading} />
        <Indicateur icon={UserX} libelle="Sans pointage ce jour" valeur={stats?.absences} loading={loading} alerte />
      </div>

      {avertissement && (
        <div role="status" className="flex items-center gap-2 rounded-md border border-warning/30 bg-warning-soft px-3 py-2 text-xs text-warning">
          <AlertTriangle className="size-4 shrink-0" aria-hidden />
          {avertissement}
        </div>
      )}

      {/* Tableau au format du modèle client */}
      <Card className="overflow-hidden bg-surface shadow-xs">
        <div className="flex flex-wrap items-center justify-between gap-2 border-b border-border bg-muted/30 px-4 py-3">
          <div className="text-sm font-bold text-foreground">
            {jourAffiche ? `Rapport du ${dateLongue(jourAffiche)}` : "Chargement..."}
            {jourAffiche && (
              <span className="ml-2 font-normal text-muted-foreground">
                (cumul mensuel du 1er au {dateLongue(jourAffiche)})
              </span>
            )}
          </div>
          {stats && stats.employes > 0 && (
            <span className="text-xs text-muted-foreground">
              Employés {(page - 1) * TAILLE_PAGE + 1} à {Math.min(page * TAILLE_PAGE, stats.employes)} sur{" "}
              {stats.employes}
            </span>
          )}
        </div>

        <div className={cn("max-h-[70vh] w-full overflow-auto", loading && donnees && "opacity-60")}>
          <table className="w-full min-w-[1400px] border-collapse text-left text-xs">
            <thead className="sticky top-0 z-10">
              <tr>
                {COLONNES_PRESENCE.map((c, i) => (
                  <th
                    key={c}
                    scope="col"
                    className={cn(
                      "border px-2.5 py-2 align-bottom text-[11px] font-semibold leading-tight text-slate-900 dark:text-sky-50",
                      // Colonnes J et K (mensuel) teintées en vert, comme dans le document client
                      i >= 9
                        ? "border-emerald-300 bg-emerald-200 dark:border-emerald-800 dark:bg-emerald-900"
                        : "border-sky-300 bg-sky-200 dark:border-sky-800 dark:bg-sky-900",
                    )}
                  >
                    {c}
                  </th>
                ))}
              </tr>
            </thead>
            <tbody>
              {erreur ? (
                <tr>
                  <td colSpan={11} className="py-14 text-center text-sm text-danger">
                    {erreur}
                  </td>
                </tr>
              ) : loading && !donnees ? (
                Array.from({ length: 8 }).map((_, i) => (
                  <tr key={i}>
                    {Array.from({ length: 11 }).map((__, k) => (
                      <td key={k} className="border border-border px-2.5 py-2">
                        <div className="h-3 animate-pulse rounded bg-muted motion-reduce:animate-none" />
                      </td>
                    ))}
                  </tr>
                ))
              ) : lignes.length === 0 ? (
                <tr>
                  <td colSpan={11} className="py-14 text-center text-sm text-muted-foreground">
                    Aucun employé ne correspond à ces critères.
                  </td>
                </tr>
              ) : (
                lignes.map((l) => {
                  const sans = l.nb === 0;
                  return (
                    <tr key={l.emp_id} className={cn("hover:bg-primary/5", sans && "text-muted-foreground")}>
                      <Td className="font-mono font-semibold text-primary">{l.emp_id}</Td>
                      <Td>{l.prenom}</Td>
                      <Td>{l.nom}</Td>
                      <Td className="whitespace-nowrap">{l.departement}</Td>
                      <Td className="whitespace-nowrap">{dateLongue(l.date)}</Td>
                      <Td className={cn("tabular-nums", sans && "font-semibold text-danger")}>{l.nb}</Td>
                      <Td className="whitespace-nowrap font-mono tabular-nums">{dateHeure(l.premier)}</Td>
                      <Td className="whitespace-nowrap font-mono tabular-nums">{dateHeure(l.dernier)}</Td>
                      <Td className={cn("whitespace-nowrap tabular-nums", l.minutes > 0 && "font-semibold text-foreground")}>
                        {duree(l.minutes)}
                      </Td>
                      <Td className="bg-emerald-500/5 tabular-nums">{l.jours_mois}</Td>
                      <Td className="whitespace-nowrap bg-emerald-500/5 font-semibold tabular-nums text-foreground">
                        {duree(l.minutes_mois)}
                      </Td>
                    </tr>
                  );
                })
              )}
            </tbody>
          </table>
        </div>

        {stats && stats.employes > TAILLE_PAGE && (
          <div className="flex flex-wrap items-center justify-between gap-2 border-t border-border bg-muted/20 px-4 py-3 text-xs text-muted-foreground">
            <span>
              Page {page} sur {totalPages}
            </span>
            <div className="flex items-center gap-1.5">
              <Button
                variant="outline"
                onClick={() => setPage((p) => Math.max(1, p - 1))}
                disabled={page === 1 || loading}
                className="h-8 px-2 text-xs"
              >
                <ChevronLeft className="size-3.5" aria-hidden />
                Précédent
              </Button>
              <Button
                variant="outline"
                onClick={() => setPage((p) => Math.min(totalPages, p + 1))}
                disabled={page === totalPages || loading}
                className="h-8 px-2 text-xs"
              >
                Suivant
                <ChevronRight className="size-3.5" aria-hidden />
              </Button>
            </div>
          </div>
        )}
      </Card>

      <ul className="list-disc space-y-1 pl-5 text-[11px] leading-relaxed text-muted-foreground">
        <li>
          Colonnes E à I : le jour choisi uniquement. « Le temps le plus tard » est la fin du poste commencé ce jour,
          le lendemain matin pour un poste de nuit. « {VIDE} » : pas de pointage correspondant.
        </li>
        <li>
          Colonnes J et K : du 1er du mois au jour choisi. P1, P2, P3 et journée de 12h : 8h. Horaire Normal :
          8h10 le lundi, 7h40 du mardi au vendredi, 2h40 le samedi. Un seul pointage : 8h forfaitaires. Sortie
          anticipée : durée réelle. Pas d&apos;heures supplémentaires.
        </li>
        <li>K n&apos;est donc pas la somme des colonnes I. Deux badgeages à moins de 5 minutes comptent pour un seul.</li>
      </ul>
    </div>
  );
}

function Td({ children, className }: { children: React.ReactNode; className?: string }) {
  return <td className={cn("border border-border px-2.5 py-1.5 align-bottom", className)}>{children}</td>;
}

function Indicateur({
  icon: Icon,
  libelle,
  valeur,
  loading,
  alerte,
}: {
  icon: typeof Users;
  libelle: string;
  valeur: number | undefined;
  loading: boolean;
  alerte?: boolean;
}) {
  return (
    <Card className="flex items-center gap-3 bg-surface p-4 shadow-xs">
      <div
        className={cn(
          "flex size-10 shrink-0 items-center justify-center rounded-md",
          alerte ? "bg-danger-soft text-danger" : "bg-primary/10 text-primary",
        )}
      >
        <Icon className="size-5" aria-hidden />
      </div>
      <div className="min-w-0">
        <div className="truncate text-xs text-muted-foreground">{libelle}</div>
        {loading && valeur === undefined ? (
          <div className="mt-1 h-6 w-16 animate-pulse rounded bg-muted motion-reduce:animate-none" />
        ) : (
          <div className="text-xl font-bold tabular-nums text-foreground">{(valeur ?? 0).toLocaleString("fr-FR")}</div>
        )}
      </div>
    </Card>
  );
}
