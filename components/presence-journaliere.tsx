"use client";

import { useCallback, useEffect, useMemo, useState } from "react";
import {
  CalendarDays,
  ChevronLeft,
  ChevronRight,
  Clock3,
  FileSpreadsheet,
  FileText,
  Fingerprint,
  RotateCcw,
  Search,
  Users,
  AlertTriangle,
} from "lucide-react";
import { Button } from "@/components/ui/button";
import { Card } from "@/components/ui/card";
import { cn } from "@/lib/utils";
import { usePerimetre, perimetreExport } from "@/components/perimetre-context";
import {
  COLONNES_PRESENCE,
  dateFr,
  exportPresenceExcel,
  exportPresencePdf,
  formatMinutes,
  libelleMois,
  type PresenceEmploye,
} from "@/lib/export-presence-journaliere";

interface DepartementOption {
  id?: string;
  name: string;
  label?: string;
}

interface Stats {
  employes: number;
  jours_travailles: number;
  minutes: number;
  pointages: number;
}

interface Reponse {
  mois: string;
  page: number;
  taille: number;
  tronque?: boolean;
  stats: Stats;
  employes: PresenceEmploye[];
}

const TAILLE_PAGE = 25;
const JOURS_COURTS = ["dim.", "lun.", "mar.", "mer.", "jeu.", "ven.", "sam."];

function decalerMois(mois: string, delta: number): string {
  const [a, m] = mois.split("-").map(Number);
  const d = new Date(Date.UTC(a, m - 1 + delta, 1));
  return d.toISOString().slice(0, 7);
}

function jourSemaine(iso: string): string {
  const [a, m, j] = iso.split("-").map(Number);
  return JOURS_COURTS[new Date(Date.UTC(a, m - 1, j)).getUTCDay()];
}

function construireParams(mois: string, departement: string, q: string): URLSearchParams {
  const p = new URLSearchParams();
  if (mois) p.set("mois", mois);
  if (departement !== "all") p.set("departement", departement);
  if (q) p.set("q", q);
  return p;
}

export function PresenceJournaliere() {
  const perimetre = perimetreExport(usePerimetre());

  // Mois vide au premier chargement : le serveur choisit le mois du dernier pointage
  const [mois, setMois] = useState("");
  const [departement, setDepartement] = useState("all");
  const [departements, setDepartements] = useState<DepartementOption[]>([]);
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
    const p = construireParams(mois, departement, recherche);
    p.set("page", String(page));
    p.set("taille", String(TAILLE_PAGE));
    return p.toString();
  }, [mois, departement, recherche, page]);
  const cle = `${requete}#${rechargement}`;
  const loading = cleChargee !== cle;

  useEffect(() => {
    const ctrl = new AbortController();
    fetch(`/api/presence-journaliere?${requete}`, { signal: ctrl.signal })
      .then(async (res) => {
        const data = await res.json().catch(() => null);
        if (!res.ok) {
          setErreur(data?.error || "Impossible de charger l'état de présence.");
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

  // Mois choisi par l'utilisateur, sinon celui retenu par le serveur au premier chargement
  const moisAffiche = mois || donnees?.mois || "";
  const stats = donnees?.stats;
  const employes = useMemo(() => donnees?.employes ?? [], [donnees]);
  const totalPages = Math.max(1, Math.ceil((stats?.employes || 0) / TAILLE_PAGE));
  const departementExport = departement !== "all" ? departement : undefined;

  const changerMois = (valeur: string) => {
    if (!/^\d{4}-\d{2}$/.test(valeur)) return;
    setMois(valeur);
    setPage(1);
  };

  const exporter = async (format: "excel" | "pdf") => {
    if (!moisAffiche || export_) return;
    setExport(format);
    setAvertissement(null);
    try {
      const p = construireParams(moisAffiche, departement, recherche);
      p.set("export", "1");
      const res = await fetch(`/api/presence-journaliere?${p}`);
      const data = (await res.json().catch(() => null)) as (Reponse & { error?: string }) | null;
      if (!res.ok || !data) {
        setAvertissement(data?.error || "L'export a échoué.");
        return;
      }
      if (data.tronque) {
        setAvertissement(
          `Export limité aux ${data.employes.length} premiers employés sur ${data.stats.employes}. Filtrez par département pour tout exporter.`,
        );
      }
      if (format === "excel") {
        await exportPresenceExcel(data.employes, data.mois, perimetre, departementExport);
      } else {
        await exportPresencePdf(data.employes, data.mois, perimetre, departementExport);
      }
    } catch {
      setAvertissement("L'export a échoué.");
    } finally {
      setExport(null);
    }
  };

  const vide = !loading && !erreur && employes.length === 0;

  return (
    <div className="w-full space-y-5 px-3 py-5 sm:px-6 lg:px-8 max-w-[1600px] mx-auto">
      {/* En-tête */}
      <div className="flex flex-col gap-4 border-b border-border pb-5 sm:flex-row sm:items-center sm:justify-between">
        <div className="flex items-center gap-3">
          <div className="flex size-11 items-center justify-center rounded-lg bg-primary/10 text-primary ring-1 ring-primary/20">
            <CalendarDays className="size-6" aria-hidden />
          </div>
          <div>
            <h1 className="text-xl font-bold tracking-tight text-foreground sm:text-2xl">
              Présence journalière &amp; mensuelle
            </h1>
            <p className="mt-0.5 text-xs text-muted-foreground sm:text-sm">
              Pointages de chaque jour et totaux du mois par collaborateur, issus des terminaux CVAccess.
            </p>
          </div>
        </div>

        <div className="flex flex-wrap items-center gap-2 self-start sm:self-auto">
          <Button
            variant="outline"
            onClick={() => exporter("excel")}
            disabled={!!export_ || loading || employes.length === 0}
            className="h-9 text-xs font-semibold border-emerald-600/30 text-emerald-700 hover:bg-emerald-500/10 dark:text-emerald-400"
            title="Exporter au format du modèle Excel « Pointage journalier & mensuel »"
          >
            <FileSpreadsheet className="size-4 text-emerald-600" aria-hidden />
            {export_ === "excel" ? "Génération..." : "Export Excel"}
          </Button>
          <Button
            variant="outline"
            onClick={() => exporter("pdf")}
            disabled={!!export_ || loading || employes.length === 0}
            className="h-9 text-xs font-semibold border-rose-600/30 text-rose-700 hover:bg-rose-500/10 dark:text-rose-400"
          >
            <FileText className="size-4 text-rose-600" aria-hidden />
            {export_ === "pdf" ? "Génération..." : "Export PDF"}
          </Button>
        </div>
      </div>

      {/* Filtres */}
      <Card className="bg-surface p-4 shadow-xs">
        <div className="flex flex-wrap items-end gap-4">
          <div className="flex flex-col gap-1.5">
            <label htmlFor="pj-mois" className="text-xs font-semibold text-foreground">
              Mois
            </label>
            <div className="flex items-center gap-1">
              <Button
                variant="outline"
                className="h-9 w-9 px-0"
                onClick={() => moisAffiche && changerMois(decalerMois(moisAffiche, -1))}
                disabled={!moisAffiche}
                aria-label="Mois précédent"
              >
                <ChevronLeft className="size-4" />
              </Button>
              <input
                id="pj-mois"
                type="month"
                value={moisAffiche}
                onChange={(e) => changerMois(e.target.value)}
                className="h-9 rounded-md border border-border bg-surface px-3 text-sm text-foreground focus:border-primary focus:outline-none focus:ring-1 focus:ring-primary"
              />
              <Button
                variant="outline"
                className="h-9 w-9 px-0"
                onClick={() => moisAffiche && changerMois(decalerMois(moisAffiche, 1))}
                disabled={!moisAffiche}
                aria-label="Mois suivant"
              >
                <ChevronRight className="size-4" />
              </Button>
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
              className="h-9 max-w-64 rounded-md border border-border bg-surface px-3 text-sm text-foreground focus:border-primary focus:outline-none focus:ring-1 focus:ring-primary"
            >
              <option value="all">Tous les départements</option>
              {departements.map((d) => (
                <option key={d.id || d.name} value={d.name}>
                  {d.label || d.name}
                </option>
              ))}
            </select>
          </div>

          <div className="flex min-w-56 flex-1 flex-col gap-1.5 sm:max-w-80">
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
                className="h-9 w-full rounded-md border border-border bg-surface pl-8 pr-3 text-sm text-foreground placeholder:text-muted-foreground focus:border-primary focus:outline-none focus:ring-1 focus:ring-primary"
              />
            </div>
          </div>

          <Button variant="outline" onClick={charger} disabled={loading} className="h-9 text-xs">
            <RotateCcw className={cn("size-3.5", loading && "animate-spin")} aria-hidden />
            Actualiser
          </Button>
        </div>
      </Card>

      {/* Indicateurs du mois */}
      <div className="grid grid-cols-2 gap-3 lg:grid-cols-4">
        <Indicateur icon={Users} libelle="Employés ayant pointé" valeur={stats?.employes} loading={loading} />
        <Indicateur icon={CalendarDays} libelle="Jours travaillés (total)" valeur={stats?.jours_travailles} loading={loading} />
        <Indicateur
          icon={Clock3}
          libelle="Heures travaillées (total)"
          valeur={stats ? `${formatMinutes(stats.minutes)} h` : undefined}
          loading={loading}
        />
        <Indicateur icon={Fingerprint} libelle="Pointages enregistrés" valeur={stats?.pointages} loading={loading} />
      </div>

      {avertissement && (
        <div role="status" className="flex items-center gap-2 rounded-md border border-warning/30 bg-warning-soft px-3 py-2 text-xs text-warning">
          <AlertTriangle className="size-4 shrink-0" aria-hidden />
          {avertissement}
        </div>
      )}

      {/* Tableau */}
      <Card className="overflow-hidden bg-surface shadow-xs">
        <div className="flex flex-wrap items-center justify-between gap-2 border-b border-border bg-muted/30 px-4 py-3">
          <div className="text-sm font-bold text-foreground">
            {moisAffiche ? `Mois de ${libelleMois(moisAffiche)}` : "Chargement..."}
          </div>
          {stats && stats.employes > 0 && (
            <span className="text-xs text-muted-foreground">
              Employés {(page - 1) * TAILLE_PAGE + 1} à {Math.min(page * TAILLE_PAGE, stats.employes)} sur{" "}
              {stats.employes}
            </span>
          )}
        </div>

        <div className={cn("w-full overflow-x-auto transition-opacity", loading && donnees && "opacity-60")}>
          <table className="w-full min-w-[1280px] border-collapse text-left text-xs">
            <thead className="sticky top-0 z-10">
              <tr className="bg-primary text-primary-foreground">
                {COLONNES_PRESENCE.map((c, i) => (
                  <th
                    key={c}
                    scope="col"
                    className={cn(
                      "border-r border-white/15 px-3 py-2.5 align-middle text-[11px] font-semibold leading-tight last:border-r-0",
                      i >= 4 && i !== 9 ? "text-center" : "text-left",
                      i >= 10 && "bg-primary-hover",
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
                  <td colSpan={12} className="py-14 text-center text-sm text-danger">
                    {erreur}
                  </td>
                </tr>
              ) : loading && !donnees ? (
                Array.from({ length: 6 }).map((_, i) => (
                  <tr key={i} className="border-b border-border">
                    {Array.from({ length: 12 }).map((__, k) => (
                      <td key={k} className="px-3 py-3">
                        <div className="h-3 animate-pulse rounded bg-muted motion-reduce:animate-none" />
                      </td>
                    ))}
                  </tr>
                ))
              ) : vide ? (
                <tr>
                  <td colSpan={12} className="py-14 text-center text-sm text-muted-foreground">
                    Aucun pointage pour {moisAffiche ? libelleMois(moisAffiche) : "ce mois"}
                    {recherche || departement !== "all" ? " avec ces filtres" : ""}.
                  </td>
                </tr>
              ) : (
                employes.map((e, idx) => (
                  <LignesEmploye key={e.emp_id} employe={e} pair={idx % 2 === 0} />
                ))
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

      <p className="text-[11px] leading-relaxed text-muted-foreground">
        Heures travaillées : somme des périodes allant d&apos;une entrée (ou d&apos;une reprise après pause) au
        pointage suivant, y compris pour un poste de nuit terminé le lendemain. Un jour qui ne contient que la
        sortie d&apos;un poste de nuit n&apos;est pas compté comme un jour travaillé supplémentaire.
      </p>
    </div>
  );
}

function Indicateur({
  icon: Icon,
  libelle,
  valeur,
  loading,
}: {
  icon: typeof Users;
  libelle: string;
  valeur: number | string | undefined;
  loading: boolean;
}) {
  return (
    <Card className="flex items-center gap-3 bg-surface p-4 shadow-xs">
      <div className="flex size-10 shrink-0 items-center justify-center rounded-md bg-primary/10 text-primary">
        <Icon className="size-5" aria-hidden />
      </div>
      <div className="min-w-0">
        <div className="truncate text-xs text-muted-foreground">{libelle}</div>
        {loading && valeur === undefined ? (
          <div className="mt-1 h-6 w-16 animate-pulse rounded bg-muted motion-reduce:animate-none" />
        ) : (
          <div className="text-xl font-bold tabular-nums text-foreground">{valeur ?? 0}</div>
        )}
      </div>
    </Card>
  );
}

/** Lignes d'un employé : colonnes employé et totaux du mois fusionnés sur ses jours. */
function LignesEmploye({ employe: e, pair }: { employe: PresenceEmploye; pair: boolean }) {
  const n = e.jours.length;
  const fond = pair ? "bg-surface" : "bg-muted/25";
  const fusion = "border-r border-border align-top px-3 py-2.5";

  return (
    <>
      {e.jours.map((j, i) => (
        <tr
          key={j.date}
          className={cn(fond, i === n - 1 ? "border-b-2 border-border" : "border-b border-border/60")}
        >
          {i === 0 && (
            <>
              <td rowSpan={n} className={cn(fusion, "font-mono font-semibold text-primary")}>
                {e.emp_id}
              </td>
              <td rowSpan={n} className={cn(fusion, "font-medium text-foreground")}>
                {e.prenom || "-"}
              </td>
              <td rowSpan={n} className={cn(fusion, "font-medium text-foreground")}>
                {e.nom || "-"}
              </td>
              <td rowSpan={n} className={cn(fusion, "text-muted-foreground")}>
                {e.departement}
              </td>
            </>
          )}
          <td className="whitespace-nowrap px-3 py-2 text-center tabular-nums text-foreground">
            <span className="mr-1.5 text-muted-foreground">{jourSemaine(j.date)}</span>
            {dateFr(j.date)}
          </td>
          <td className="px-3 py-2 text-center tabular-nums">{j.nb}</td>
          <td className="px-3 py-2 text-center font-mono tabular-nums text-foreground">{j.premier ?? "-"}</td>
          <td className="px-3 py-2 text-center font-mono tabular-nums text-foreground">{j.dernier ?? "-"}</td>
          <td className="px-3 py-2">
            <div className="flex flex-wrap justify-center gap-1">
              {j.heures.map((h, k) => (
                <span
                  key={k}
                  className="rounded border border-border bg-muted/60 px-1.5 py-0.5 font-mono text-[11px] tabular-nums text-foreground"
                >
                  {h}
                </span>
              ))}
            </div>
          </td>
          <td className="border-r border-border px-3 py-2 text-muted-foreground">{j.points || "-"}</td>
          {i === 0 && (
            <>
              <td rowSpan={n} className="border-r border-border bg-primary/5 px-3 py-2.5 text-center align-middle">
                <span className="text-base font-bold tabular-nums text-foreground">{e.jours_travailles}</span>
                <span className="ml-1 text-muted-foreground">j</span>
              </td>
              <td rowSpan={n} className="bg-primary/5 px-3 py-2.5 text-center align-middle">
                <span className="text-base font-bold tabular-nums text-primary">{formatMinutes(e.minutes_mois)}</span>
                <span className="ml-1 text-muted-foreground">h</span>
              </td>
            </>
          )}
        </tr>
      ))}
    </>
  );
}
