import { targetPool } from './db.js';
import { conditionPerimetreDepartementId, conditionPerimetrePersonnel } from './perimetre.js';

/**
 * État « Présence journalière & mensuelle » (module serveur uniquement), au format du
 * modèle client : une ligne par employé et par jour de la période, y compris les jours
 * sans pointage.
 *
 * Colonnes calculées :
 * - Nombre d'enregistrement : pointages du jour calendaire.
 * - Le temps le plus tôt / le plus tard : premier et dernier pointage du jour calendaire
 *   (le plus tard n'est renseigné qu'à partir de 2 pointages).
 * - Temps de pointage : durée des postes qui commencent ce jour-là.
 * - Jours travaillés / mois : jours du mois où commence au moins un poste.
 * - Heures travaillées / mois : somme des « Temps de pointage » du mois.
 *
 * Poste : il commence au premier pointage non rattaché et regroupe tous les pointages
 * des HEURES_MAX_POSTE heures qui suivent ; sa durée va du premier au dernier de ces
 * pointages. Un poste de nuit (13:45 → 00:10) est donc compté le jour où il commence, et un
 * pointage isolé (sortie oubliée) vaut 0 h 00. Cette règle ne dépend pas des codes d'état
 * des terminaux. Les durées sont arrondies à la minute.
 *
 * Toutes les valeurs reçues sont passées en paramètres ($1, $2...) : aucune concaténation.
 */

/** Durée maximale d'un poste (au-delà, le pointage suivant ouvre un nouveau poste). */
export const HEURES_MAX_POSTE = 16;
export const TAILLE_PAGE_DEFAUT = 50;
export const TAILLE_PAGE_MAX = 200;
/** Plafond de lignes renvoyées en une fois pour l'export (limite de taille des réponses). */
export const EXPORT_LIGNES_MAX = 40000;
/** Période maximale (jours) : employés × jours reste raisonnable. */
export const PERIODE_JOURS_MAX = 31;

const MS_POSTE = HEURES_MAX_POSTE * 3_600_000;

/** "2026-11-30 13:41:05" → millisecondes, sans fuseau horaire (heure locale du terminal). */
function versMs(texte) {
  const a = Number(texte.slice(0, 4));
  const mo = Number(texte.slice(5, 7));
  const j = Number(texte.slice(8, 10));
  const h = Number(texte.slice(11, 13));
  const mi = Number(texte.slice(14, 16));
  const s = Number(texte.slice(17, 19)) || 0;
  return Date.UTC(a, mo - 1, j, h, mi, s);
}

/**
 * Construit la grille employés × jours (filtres, périmètre) et ses paramètres.
 *
 * @param {object} f
 * @param {string} f.debut - YYYY-MM-DD (validé)
 * @param {string} f.fin - YYYY-MM-DD (validé, >= debut)
 * @param {string[]|null} f.perimetre - Départements autorisés (null = tous)
 * @param {string[]|null} f.departements - Noms de départements retenus (null = tous)
 * @param {string} f.q - Recherche (matricule, prénom, nom)
 * @param {'all'|'present'|'absent'} f.statut
 */
function construireGrille({ debut, fin, perimetre, departements, q, statut }) {
  const params = [debut, fin];
  const condPers = ['pin IS NOT NULL', "TRIM(pin::text) <> ''"];
  const condPerimetre = conditionPerimetreDepartementId(perimetre, params, 'auth_dept_id');
  if (condPerimetre) condPers.push(condPerimetre);

  const condEmp = [];
  if (departements) {
    params.push(departements);
    condEmp.push(`e.dept_nom = ANY($${params.length}::text[])`);
  }
  if (q) {
    params.push(`%${q}%`);
    const i = `$${params.length}`;
    condEmp.push(`(e.emp_id ILIKE ${i} OR e.prenom ILIKE ${i} OR e.nom ILIKE ${i}
      OR CONCAT(e.prenom, ' ', e.nom) ILIKE ${i} OR CONCAT(e.nom, ' ', e.prenom) ILIKE ${i})`);
  }

  const cte = `
    WITH RECURSIVE remontee AS (
      SELECT d.id AS dept_id, d.parent_id AS pid, d.name::text AS chemin, 1 AS niveau
      FROM auth_department d
      UNION ALL
      SELECT r.dept_id, p.parent_id,
        CASE WHEN COALESCE(TRIM(p.name), '') = '' OR LOWER(TRIM(p.name)) = 'department name'
             THEN r.chemin ELSE p.name || ' > ' || r.chemin END,
        r.niveau + 1
      FROM remontee r
      JOIN auth_department p ON p.id = r.pid AND p.id <> r.dept_id
      WHERE r.niveau < 15
    ),
    chemins AS (
      SELECT DISTINCT ON (dept_id) dept_id, chemin
      FROM remontee
      ORDER BY dept_id, niveau DESC
    ),
    personne AS (
      SELECT DISTINCT ON (pin::text)
        pin::text AS pin, name, last_name, auth_dept_id,
        COALESCE(employment_date_start::date, hire_date) AS debut_emploi,
        employment_date_end::date AS fin_emploi
      FROM pers_person
      WHERE ${condPers.join(' AND ')}
      ORDER BY pin::text, id
    ),
    emp AS (
      SELECT * FROM (
        SELECT
          p.pin AS emp_id,
          COALESCE(TRIM(p.name), '') AS prenom,
          COALESCE(TRIM(p.last_name), '') AS nom,
          COALESCE(c.chemin, d.name, 'Sans département') AS departement,
          d.name AS dept_nom,
          p.debut_emploi,
          p.fin_emploi
        FROM personne p
        LEFT JOIN auth_department d ON d.id = p.auth_dept_id
        LEFT JOIN chemins c ON c.dept_id = p.auth_dept_id
      ) e
      ${condEmp.length ? `WHERE ${condEmp.join(' AND ')}` : ''}
    ),
    jours AS (
      SELECT generate_series($1::date, $2::date, INTERVAL '1 day')::date AS jour
    ),
    pointes AS (
      SELECT t.pers_person_pin::text AS pin, t.att_datetime::date AS jour, COUNT(*)::int AS nb
      FROM att_transaction t
      WHERE t.att_datetime >= $1::date AND t.att_datetime < ($2::date + 1)
      GROUP BY 1, 2
    ),
    grille AS (
      SELECT e.emp_id, e.prenom, e.nom, e.departement, j.jour, COALESCE(pt.nb, 0) AS nb
      FROM emp e
      CROSS JOIN jours j
      LEFT JOIN pointes pt ON pt.pin = e.emp_id AND pt.jour = j.jour
      -- Employé en poste ce jour-là (dates d'embauche / de fin), ou ayant pointé
      WHERE (COALESCE(pt.nb, 0) > 0 OR (
        COALESCE(e.debut_emploi, j.jour) <= j.jour
        AND (e.fin_emploi IS NULL OR e.fin_emploi >= j.jour)))
      ${statut === 'present' ? 'AND COALESCE(pt.nb, 0) > 0' : ''}
      ${statut === 'absent' ? 'AND COALESCE(pt.nb, 0) = 0' : ''}
    )`;

  return { cte, params };
}

/**
 * Dernier jour (YYYY-MM-DD) ayant au moins un pointage visible par l'utilisateur, ou null.
 *
 * @param {string[]|null} perimetre
 */
export async function dernierJourDisponible(perimetre) {
  const params = [];
  const cond = conditionPerimetrePersonnel(perimetre, params, 't.pers_person_pin');
  const { rows } = await targetPool.query(
    `SELECT TO_CHAR(MAX(t.att_datetime), 'YYYY-MM-DD') AS jour
     FROM att_transaction t ${cond ? `WHERE ${cond}` : ''}`,
    params,
  );
  return rows[0]?.jour || null;
}

/**
 * Calcule les postes de chaque employé et en déduit, par jour : la durée des postes qui y
 * commencent ; par mois : jours travaillés et minutes.
 *
 * @param {string[]} pins
 * @param {string} debut - YYYY-MM-DD
 * @param {string} fin - YYYY-MM-DD
 */
async function chargerPostes(pins, debut, fin) {
  const parEmploye = new Map();
  if (pins.length === 0) return parEmploye;

  // Mois complets couverts par la période (totaux mensuels), avec 2 jours de marge avant
  // (postes commencés avant le 1er) et 1 jour après (postes de nuit du dernier jour).
  const { rows } = await targetPool.query(
    `SELECT t.pers_person_pin::text AS pin,
            TO_CHAR(t.att_datetime, 'YYYY-MM-DD HH24:MI:SS') AS dt
     FROM att_transaction t
     WHERE t.pers_person_pin::text = ANY($1::text[])
       AND t.att_datetime >= (date_trunc('month', $2::date) - INTERVAL '2 days')
       AND t.att_datetime < (date_trunc('month', $3::date) + INTERVAL '1 month' + INTERVAL '1 day')
     ORDER BY t.pers_person_pin::text, t.att_datetime`,
    [pins, debut, fin],
  );

  // Regroupement par employé (déjà trié)
  const pointages = new Map();
  for (const r of rows) {
    let liste = pointages.get(r.pin);
    if (!liste) pointages.set(r.pin, (liste = []));
    liste.push(r.dt);
  }

  for (const [pin, liste] of pointages) {
    const minutesParJour = new Map(); // YYYY-MM-DD → minutes des postes commençant ce jour
    const parJour = new Map(); // YYYY-MM-DD → { nb, premier, dernier } (jour calendaire)
    const ms = liste.map(versMs);

    for (let i = 0; i < liste.length; i++) {
      const jour = liste[i].slice(0, 10);
      const c = parJour.get(jour);
      if (!c) parJour.set(jour, { nb: 1, premier: liste[i], dernier: liste[i] });
      else {
        c.nb += 1;
        c.dernier = liste[i];
      }
    }

    let i = 0;
    while (i < ms.length) {
      let j = i;
      while (j + 1 < ms.length && ms[j + 1] - ms[i] <= MS_POSTE) j++;
      const jour = liste[i].slice(0, 10);
      const minutes = Math.round((ms[j] - ms[i]) / 60_000);
      minutesParJour.set(jour, (minutesParJour.get(jour) || 0) + minutes);
      i = j + 1;
    }

    // Totaux par mois (YYYY-MM), à partir des jours où commence un poste
    const parMois = new Map();
    for (const [jour, minutes] of minutesParJour) {
      const mois = jour.slice(0, 7);
      const m = parMois.get(mois) || { jours: 0, minutes: 0 };
      m.jours += 1;
      m.minutes += minutes;
      parMois.set(mois, m);
    }

    parEmploye.set(pin, { parJour, minutesParJour, parMois });
  }
  return parEmploye;
}

/**
 * Calcule l'état pour une période : statistiques + lignes (paginées) employé × jour.
 *
 * @param {object} f - Voir construireGrille, plus page (1-based) et taille (lignes par page)
 */
export async function calculerPresenceJournaliere(f) {
  const { cte, params } = construireGrille(f);

  const statsSql = `${cte}
    SELECT
      COUNT(*)::int AS lignes,
      COUNT(DISTINCT emp_id)::int AS employes,
      COUNT(*) FILTER (WHERE nb > 0)::int AS presences,
      COUNT(*) FILTER (WHERE nb = 0)::int AS absences,
      COALESCE(SUM(nb), 0)::int AS pointages
    FROM grille`;

  const n = params.length;
  const lignesSql = `${cte}
    SELECT emp_id, prenom, nom, departement, TO_CHAR(jour, 'YYYY-MM-DD') AS date, nb
    FROM grille
    ORDER BY jour, departement, emp_id
    LIMIT $${n + 1} OFFSET $${n + 2}`;

  const [statsRes, lignesRes] = await Promise.all([
    targetPool.query(statsSql, params),
    targetPool.query(lignesSql, [...params, f.taille, (f.page - 1) * f.taille]),
  ]);

  const pins = [...new Set(lignesRes.rows.map((r) => r.emp_id))];
  const postes = await chargerPostes(pins, f.debut, f.fin);

  const lignes = lignesRes.rows.map((r) => {
    const p = postes.get(r.emp_id);
    const jour = p?.parJour.get(r.date);
    const mois = p?.parMois.get(r.date.slice(0, 7));
    const nb = jour?.nb ?? r.nb;
    return {
      emp_id: r.emp_id,
      prenom: r.prenom,
      nom: r.nom,
      departement: r.departement,
      date: r.date,
      nb,
      // "YYYY-MM-DD HH:MI" (sans les secondes)
      premier: jour ? jour.premier.slice(0, 16) : null,
      dernier: jour && jour.nb >= 2 ? jour.dernier.slice(0, 16) : null,
      minutes: p?.minutesParJour.get(r.date) ?? 0,
      jours_mois: mois?.jours ?? 0,
      minutes_mois: mois?.minutes ?? 0,
    };
  });

  const s = statsRes.rows[0] || {};
  return {
    stats: {
      lignes: s.lignes || 0,
      employes: s.employes || 0,
      presences: s.presences || 0,
      absences: s.absences || 0,
      pointages: s.pointages || 0,
    },
    lignes,
  };
}
