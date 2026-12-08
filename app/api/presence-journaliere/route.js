import { NextResponse } from 'next/server';
import { departementNomAutorise, exigerRoleAvecPerimetre } from '@/lib/perimetre';
import { resoudreNomsDescendants } from '@/lib/departements';
import {
  calculerPresenceJournaliere,
  dernierMoisDisponible,
  EXPORT_EMPLOYES_MAX,
  TAILLE_PAGE_DEFAUT,
  TAILLE_PAGE_MAX,
} from '@/lib/presence-journaliere';
import { ipClient, verifierLimite } from '@/lib/rate-limit';

const MOIS = /^(\d{4})-(0[1-9]|1[0-2])$/;
const DEPARTEMENT_MAX = 200;
const RECHERCHE_MAX = 100;
const PAGE_MAX = 10000;

/**
 * GET /api/presence-journaliere?mois=YYYY-MM&departement=...&q=...&page=1&taille=25
 * GET /api/presence-journaliere?mois=YYYY-MM&export=1   (tous les employés, plafonnés)
 *
 * État « Présence journalière & mensuelle » : une ligne par employé et par jour pointé,
 * avec les totaux mensuels de l'employé. Réservé aux admin / super_admin, limité au
 * périmètre de départements de l'utilisateur.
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
    let mois = searchParams.get('mois')?.trim() || '';
    const departement = searchParams.get('departement')?.trim() || '';
    const q = searchParams.get('q')?.trim() || '';
    const exportTout = searchParams.get('export') === '1';
    const page = Number.parseInt(searchParams.get('page') || '1', 10);
    const taille = Number.parseInt(searchParams.get('taille') || String(TAILLE_PAGE_DEFAUT), 10);

    if (mois && !MOIS.test(mois)) {
      return NextResponse.json({ error: 'Mois invalide (YYYY-MM attendu).' }, { status: 400 });
    }
    if (departement.length > DEPARTEMENT_MAX || q.length > RECHERCHE_MAX) {
      return NextResponse.json({ error: 'Paramètres invalides.' }, { status: 400 });
    }
    if (!Number.isInteger(page) || page < 1 || page > PAGE_MAX) {
      return NextResponse.json({ error: 'Page invalide.' }, { status: 400 });
    }
    if (!Number.isInteger(taille) || taille < 1 || taille > TAILLE_PAGE_MAX) {
      return NextResponse.json({ error: 'Taille de page invalide.' }, { status: 400 });
    }

    // Sans mois demandé : le mois du dernier pointage visible (sinon le mois courant)
    if (!mois) {
      mois = (await dernierMoisDisponible(auth.perimetre)) || new Date().toISOString().slice(0, 7);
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
      mois,
      perimetre: auth.perimetre,
      departements,
      q,
      page: exportTout ? 1 : page,
      taille: exportTout ? EXPORT_EMPLOYES_MAX : taille,
    });

    return NextResponse.json(
      {
        mois,
        page: exportTout ? 1 : page,
        taille: exportTout ? EXPORT_EMPLOYES_MAX : taille,
        tronque: exportTout && resultat.stats.employes > EXPORT_EMPLOYES_MAX,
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
