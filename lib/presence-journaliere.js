import { targetPool } from './db.js';
import { conditionPerimetreDepartementId, conditionPerimetrePersonnel } from './perimetre.js';
import { calculerLigne } from './regles-postes.js';

/**
 * Rapport de pointage (document client « Rapport de pointage ») : une ligne par employé
 * pour un jour J.
 * - Colonnes E à I : le jour J uniquement.
 * - Colonnes J et K : cumul du 1er du mois jusqu'au jour J inclus.
 * Les règles de calcul des postes et des heures sont dans regles-postes.js.
 *
 * Toutes les valeurs reçues sont passées en paramètres ($1, $2...) : aucune concaténation.
 */

export const TAILLE_PAGE_DEFAUT = 50;
export const TAILLE_PAGE_MAX = 200;
/** Plafond d'employés renvoyés en une fois pour l'export (limite de taille des réponses). */
export const EXPORT_EMPLOYES_MAX = 20000;

/**
 * Liste des employés du rapport (filtres et périmètre), avec le nombre brut de pointages du jour J.
 *
 * @param {object} f
 * @param {string} f.jour - YYYY-MM-DD (validé)
 * @param {string[]|null} f.perimetre - Départements autorisés (null = tous)
 * @param {string[]|null} f.departements - Noms de départements retenus (null = tous)
 * @param {string} f.q - Recherche (matricule, prénom, nom)
 * @param {'all'|'present'|'absent'} f.statut
 */
function construireRequete({ jour, perimetre, departements, q, statut }) {
  const params = [jour];
  const condPers = ['pin IS NOT NULL', "TRIM(pin::text) <> ''"];
  const condPerimetre = conditionPerimetreDepartementId(perimetre, params, 'auth_dept_id');
  if (condPerimetre) condPers.push(condPerimetre);

  // Employé en poste le jour J (dates d'embauche / de fin), ou ayant pointé ce jour-là
  const condEmp = [
    `(e.nb > 0 OR (COALESCE(e.debut_emploi, $1::date) <= $1::date
      AND (e.fin_emploi IS NULL OR e.fin_emploi >= $1::date)))`,
  ];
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
  if (statut === 'present') condEmp.push('e.nb > 0');
  if (statut === 'absent') condEmp.push('e.nb = 0');

  const cte = `
    WITH RECURSIVE remontee AS (
      -- Chemin complet du département : « OCP PLAGE > WHARF > ... »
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
      SELECT DISTINCT ON (dept_id) dept_id, chemin FROM remontee ORDER BY dept_id, niveau DESC
    ),
    personne AS (
      -- Chaque personne n'apparaît qu'une seule fois
      SELECT DISTINCT ON (pin::text)
        pin::text AS pin, name, last_name, auth_dept_id,
        COALESCE(employment_date_start::date, hire_date) AS debut_emploi,
        employment_date_end::date AS fin_emploi
      FROM pers_person
      WHERE ${condPers.join(' AND ')}
      ORDER BY pin::text, id
    ),
    pointes AS (
      SELECT t.pers_person_pin::text AS pin, COUNT(*)::int AS nb
      FROM att_transaction t
      WHERE t.att_datetime >= $1::date AND t.att_datetime < ($1::date + 1)
      GROUP BY 1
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
          p.fin_emploi,
          COALESCE(pt.nb, 0) AS nb
        FROM personne p
        LEFT JOIN auth_department d ON d.id = p.auth_dept_id
        LEFT JOIN chemins c ON c.dept_id = p.auth_dept_id
        LEFT JOIN pointes pt ON pt.pin = p.pin
      ) e
      WHERE ${condEmp.join(' AND ')}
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
 * Pointages des employés, du 1er du mois (moins 2 jours, pour les postes commencés avant)
 * au lendemain de J inclus (sortie d'un poste de nuit commencé le jour J).
 *
 * @returns {Promise<Map<string, {dt: string, etat: string}[]>>} pin → pointages triés
 */
async function chargerPointages(pins, jour) {
  const parEmploye = new Map();
  if (pins.length === 0) return parEmploye;

  const { rows } = await targetPool.query(
    `SELECT t.pers_person_pin::text AS pin,
            TO_CHAR(t.att_datetime, 'YYYY-MM-DD HH24:MI:SS') AS dt,
            t.att_state AS etat
     FROM att_transaction t
     WHERE t.pers_person_pin::text = ANY($1::text[])
       AND t.att_datetime >= (date_trunc('month', $2::date) - INTERVAL '2 days')
       AND t.att_datetime < ($2::date + 2)
     ORDER BY t.pers_person_pin::text, t.att_datetime`,
    [pins, jour],
  );
  for (const r of rows) {
    if (!parEmploye.has(r.pin)) parEmploye.set(r.pin, []);
    parEmploye.get(r.pin).push({ dt: r.dt, etat: r.etat });
  }
  return parEmploye;
}

/**
 * Calcule le rapport du jour J : statistiques + une ligne par employé (paginée).
 *
 * @param {object} f - Voir construireRequete, plus page (1-based) et taille (employés par page)
 */
export async function calculerPresenceJournaliere(f) {
  const { cte, params } = construireRequete(f);
  const n = params.length;

  const [statsRes, empRes] = await Promise.all([
    targetPool.query(
      `${cte}
       SELECT COUNT(*)::int AS employes,
              COUNT(*) FILTER (WHERE nb > 0)::int AS presences,
              COUNT(*) FILTER (WHERE nb = 0)::int AS absences
       FROM emp`,
      params,
    ),
    targetPool.query(
      `${cte}
       SELECT emp_id, prenom, nom, departement FROM emp
       ORDER BY departement, emp_id
       LIMIT $${n + 1} OFFSET $${n + 2}`,
      [...params, f.taille, (f.page - 1) * f.taille],
    ),
  ]);

  const pointages = await chargerPointages(empRes.rows.map((e) => e.emp_id), f.jour);

  const lignes = empRes.rows.map((e) => ({
    emp_id: e.emp_id,
    prenom: e.prenom,
    nom: e.nom,
    departement: e.departement,
    date: f.jour,
    ...calculerLigne(pointages.get(e.emp_id) || [], f.jour),
  }));

  const s = statsRes.rows[0] || {};
  return {
    stats: { employes: s.employes || 0, presences: s.presences || 0, absences: s.absences || 0 },
    lignes,
  };
}
