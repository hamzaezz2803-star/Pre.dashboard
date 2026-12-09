import { NextResponse } from 'next/server';
import { departementNomAutorise, exigerRoleAvecPerimetre } from '@/lib/perimetre';
import { resoudreNomsDescendants } from '@/lib/departements';
import {
  calculerPresenceJournaliere,
  dernierJourDisponible,
  EXPORT_LIGNES_MAX,
  PERIODE_JOURS_MAX,
  TAILLE_PAGE_DEFAUT,
  TAILLE_PAGE_MAX,
} from '@/lib/presence-journaliere';
import { ipClient, verifierLimite } from '@/lib/rate-limit';

const ISO_DATE = /^\d{4}-\d{2}-\d{2}$/;
const STATUTS = new Set(['all', 'present', 'absent']);
const DEPARTEMENT_MAX = 200;
const RECHERCHE_MAX = 100;
const PAGE_MAX = 100000;

/** Date ISO réelle (refuse 2026-02-31) → millisecondes UTC, sinon null. */
function dateValide(texte) {
  if (!ISO_DATE.test(texte)) return null;
  const ms = Date.parse(`${texte}T00:00:00Z`);
  if (Number.isNaN(ms) || new Date(ms).toISOString().slice(0, 10) !== texte) return null;
  return ms;
}

/**
 * GET /api/presence-journaliere?debut=YYYY-MM-DD&fin=YYYY-MM-DD&departement=...&q=...
 *     &statut=all|present|absent&page=1&taille=50
 * GET ...&export=1   (toutes les lignes, plafonnées)
 *
 * État « Présence journalière & mensuelle » : une ligne par employé et par jour, avec les
 * totaux du mois. Réservé aux admin / super_admin, limité au périmètre de départements.
 */
export async function GET(request) {
  const auth = await exigerRoleAvecPerimetre('admin', 'super_admin');
  if (auth.error) {
    return NextResponse.json({ error: auth.error }, { status: auth.status });
  }

  // Endpoint coûteux : 60 requêtes / minute par compte et par IP
  const limite = verifierLimite(
    [`presence-jm:u:${auth.id}`, `presence-jm:ip:${ipClient(request)}`],
    60,
    60_000,
  );
  if (!limite.ok) {
    return NextResponse.json(
      { error: 'Trop de requêtes, réessayez dans quelques instants.' },
      { status: 429, headers: { 'Retry-After': String(limite.retryAfter) } },
    );
  }

  try {
    const { searchParams } = new URL(request.url);
    let debut = searchParams.get('debut')?.trim() || '';
    let fin = searchParams.get('fin')?.trim() || '';
    const departement = searchParams.get('departement')?.trim() || '';
    const q = searchParams.get('q')?.trim() || '';
    const statut = searchParams.get('statut')?.trim() || 'all';
    const exportTout = searchParams.get('export') === '1';
    const page = Number.parseInt(searchParams.get('page') || '1', 10);
    const taille = Number.parseInt(searchParams.get('taille') || String(TAILLE_PAGE_DEFAUT), 10);

    if (departement.length > DEPARTEMENT_MAX || q.length > RECHERCHE_MAX || !STATUTS.has(statut)) {
      return NextResponse.json({ error: 'Paramètres invalides.' }, { status: 400 });
    }
    if (!Number.isInteger(page) || page < 1 || page > PAGE_MAX) {
      return NextResponse.json({ error: 'Page invalide.' }, { status: 400 });
    }
    if (!Number.isInteger(taille) || taille < 1 || taille > TAILLE_PAGE_MAX) {
      return NextResponse.json({ error: 'Taille de page invalide.' }, { status: 400 });
    }

    // Sans période : le dernier jour ayant des pointages visibles (sinon aujourd'hui)
    if (!debut && !fin) {
      const jour = (await dernierJourDisponible(auth.perimetre)) || new Date().toISOString().slice(0, 10);
      debut = jour;
      fin = jour;
    }
    if (!fin) fin = debut;
    if (!debut) debut = fin;

    const msDebut = dateValide(debut);
    const msFin = dateValide(fin);
    if (msDebut === null || msFin === null) {
      return NextResponse.json({ error: 'Date invalide (YYYY-MM-DD attendu).' }, { status: 400 });
    }
    if (msFin < msDebut) {
      return NextResponse.json({ error: 'La date de fin précède la date de début.' }, { status: 400 });
    }
    if ((msFin - msDebut) / 86_400_000 + 1 > PERIODE_JOURS_MAX) {
      return NextResponse.json(
        { error: `Période limitée à ${PERIODE_JOURS_MAX} jours.` },
        { status: 400 },
      );
    }

    let departements = null;
    if (departement && departement !== 'all') {
      // Un département hors périmètre est refusé : jamais de données renvoyées
      if (!(await departementNomAutorise(auth.perimetre, departement))) {
        return NextResponse.json({ error: 'Accès refusé à ce département.' }, { status: 403 });
      }
      // Le département sélectionné inclut ses sous-départements
      const noms = await resoudreNomsDescendants(departement);
      departements = noms.length > 0 ? noms : [departement];
    }

    const resultat = await calculerPresenceJournaliere({
      debut,
      fin,
      perimetre: auth.perimetre,
      departements,
      q,
      statut,
      page: exportTout ? 1 : page,
      taille: exportTout ? EXPORT_LIGNES_MAX : taille,
    });

    return NextResponse.json(
      {
        debut,
        fin,
        page: exportTout ? 1 : page,
        taille: exportTout ? EXPORT_LIGNES_MAX : taille,
        tronque: exportTout && resultat.stats.lignes > EXPORT_LIGNES_MAX,
        ...resultat,
      },
      { headers: { 'Cache-Control': 'private, no-store' } },
    );
  } catch (err) {
    console.error('[API Présence journalière] Erreur :', err?.message);
    return NextResponse.json(
      { error: "Erreur lors de la génération de l'état de présence." },
      { status: 500 },
    );
  }
}
