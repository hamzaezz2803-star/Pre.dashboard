import { targetPool } from './db.js';
import { conditionPerimetrePersonnel } from './perimetre.js';

/**
 * État « Présence journalière & mensuelle » (module serveur uniquement).
 *
 * Source : les pointages bruts `att_transaction` (copie synchronisée de CVAccess),
 * regroupés par employé et par jour calendaire.
 *
 * - Nombre d'enregistrements : nombre de pointages du jour.
 * - Le temps le plus tôt / le plus tard : premier et dernier pointage du jour.
 * - Temps de pointage : toutes les heures de pointage du jour, dans l'ordre.
 * - Nom du point de présence : lieu (att_place), sinon terminal, sinon zone.
 * - Jours travaillés / mois : jours du mois ayant au moins un pointage, sauf un jour qui ne
 *   contient que la sortie d'un poste de nuit commencé la veille.
 * - Heures travaillées / mois : somme des intervalles qui commencent par une entrée
 *   (voir ETATS_ENTREE) et se terminent au pointage suivant, même le lendemain (poste de
 *   nuit), dans la limite de HEURES_MAX_POSTE. L'intervalle compte le jour de l'entrée.
 *
 * Toutes les valeurs reçues sont passées en paramètres ($1, $2...) : aucune concaténation.
 */

/**
 * États CVAccess (convention ZKTeco, identique à /api/presence/timeline) qui ouvrent une
 * période de présence : 0 entrée, 3 reprise après pause, 4 entrée heures sup.
 * (1 sortie, 2 départ en pause, 5 sortie heures sup. la ferment).
 * Constante interne (jamais issue d'une saisie), insérée telle quelle dans le SQL.
 */
const ETATS_ENTREE = "('0', '3', '4')";
/** Durée maximale d'un intervalle entrée → pointage suivant (au-delà : sortie oubliée). */
const HEURES_MAX_POSTE = 16;

export const TAILLE_PAGE_DEFAUT = 25;
export const TAILLE_PAGE_MAX = 100;
/** Plafond d'employés renvoyés en une fois pour l'export (limite de taille des réponses). */
export const EXPORT_EMPLOYES_MAX = 3000;

/**
 * Construit la partie commune (CTE) de la requête et ses paramètres.
 *
 * @param {object} f
 * @param {string} f.mois - Mois au format YYYY-MM (déjà validé)
 * @param {string[]|null} f.perimetre - Départements autorisés (null = tous)
 * @param {string[]|null} f.departements - Noms de départements retenus (null = pas de filtre)
 * @param {string} f.q - Recherche libre (matricule, nom, prénom)
 */
function construireBase({ mois, perimetre, departements, q }) {
  const params = [`${mois}-01`];
  // Un jour de marge de chaque côté : pour relier les postes de nuit à cheval sur le mois
  const condTx = [
    "t.att_datetime >= ($1::date - INTERVAL '1 day')",
    "t.att_datetime < ($1::date + INTERVAL '1 month' + INTERVAL '1 day')",
    't.pers_person_pin IS NOT NULL',
  ];

  // Cloisonnement obligatoire côté serveur : uniquement le personnel autorisé
  const condPerimetre = conditionPerimetrePersonnel(perimetre, params, 't.pers_person_pin');
  if (condPerimetre) condTx.push(condPerimetre);

  const condEmp = [];
  if (departements) {
    params.push(departements);
    condEmp.push(`e.departement = ANY($${params.length}::text[])`);
  }
  if (q) {
    params.push(`%${q}%`);
    const i = `$${params.length}`;
    condEmp.push(`(e.emp_id ILIKE ${i} OR e.prenom ILIKE ${i} OR e.nom ILIKE ${i}
      OR CONCAT(e.prenom, ' ', e.nom) ILIKE ${i} OR CONCAT(e.nom, ' ', e.prenom) ILIKE ${i})`);
  }

  const cte = `
    WITH tx AS (
      SELECT
        t.pers_person_pin::text AS pin,
        t.att_datetime AS dt,
        t.att_state AS etat,
        NULLIF(TRIM(COALESCE(NULLIF(TRIM(t.att_place), ''), NULLIF(TRIM(t.device_name), ''),
          NULLIF(TRIM(t.auth_area_name), ''))), '') AS point,
        t.pers_person_name AS tx_prenom,
        t.pers_person_last_name AS tx_nom,
        t.auth_dept_name AS tx_departement
      FROM att_transaction t
      WHERE ${condTx.join(' AND ')}
    ),
    seq AS (
      -- Pointage précédent / suivant de l'employé, tous jours confondus (postes de nuit)
      SELECT tx.*, tx.dt::date AS jour,
        LAG(tx.dt) OVER w AS dt_prec,
        LAG(tx.etat) OVER w AS etat_prec,
        LEAD(tx.dt) OVER w AS dt_suiv
      FROM tx
      WINDOW w AS (PARTITION BY tx.pin ORDER BY tx.dt)
    ),
    ord AS (
      SELECT seq.*,
        -- Intervalle travaillé : d'une entrée au pointage suivant (au plus ${HEURES_MAX_POSTE} h),
        -- compté le jour de l'entrée
        CASE WHEN etat IN ${ETATS_ENTREE} AND dt_suiv IS NOT NULL
               AND dt_suiv - dt <= INTERVAL '${HEURES_MAX_POSTE} hours'
             THEN EXTRACT(EPOCH FROM (dt_suiv - dt)) / 60 ELSE 0 END AS minutes_int,
        -- Sortie qui termine un poste commencé la veille (poste de nuit)
        (etat NOT IN ${ETATS_ENTREE} AND etat_prec IN ${ETATS_ENTREE}
          AND dt_prec::date < jour
          AND dt - dt_prec <= INTERVAL '${HEURES_MAX_POSTE} hours') AS fin_de_nuit
      FROM seq
    ),
    jours AS (
      SELECT
        pin,
        jour,
        COUNT(*)::int AS nb,
        MIN(dt) AS premier,
        MAX(dt) AS dernier,
        ARRAY_AGG(TO_CHAR(dt, 'HH24:MI') ORDER BY dt) AS heures,
        STRING_AGG(DISTINCT point, ', ') AS points,
        SUM(minutes_int) AS minutes,
        -- Jour travaillé sauf s'il ne contient que la sortie d'un poste de nuit de la veille
        BOOL_OR(NOT COALESCE(fin_de_nuit, false)) AS travaille,
        MAX(tx_prenom) AS tx_prenom,
        MAX(tx_nom) AS tx_nom,
        MAX(tx_departement) AS tx_departement
      FROM ord
      WHERE jour >= $1::date AND jour < ($1::date + INTERVAL '1 month')
      GROUP BY pin, jour
    ),
    personne AS (
      SELECT DISTINCT ON (pin::text) pin::text AS pin, name, last_name, auth_dept_id
      FROM pers_person
      WHERE pin IS NOT NULL
      ORDER BY pin::text, id
    ),
    emp AS (
      SELECT
        j.pin AS emp_id,
        COALESCE(NULLIF(TRIM(MAX(p.name)), ''), NULLIF(TRIM(MAX(j.tx_prenom)), ''), '') AS prenom,
        COALESCE(NULLIF(TRIM(MAX(p.last_name)), ''), NULLIF(TRIM(MAX(j.tx_nom)), ''), '') AS nom,
        COALESCE(MAX(d.name), MAX(j.tx_departement), 'Sans département') AS departement,
        COUNT(*) FILTER (WHERE j.travaille)::int AS jours_travailles,
        ROUND(SUM(j.minutes))::int AS minutes_mois,
        SUM(j.nb)::int AS nb_pointages
      FROM jours j
      LEFT JOIN personne p ON p.pin = j.pin
      LEFT JOIN auth_department d ON d.id = p.auth_dept_id
      GROUP BY j.pin
    ),
    emp_filtre AS (
      SELECT e.* FROM emp e
      ${condEmp.length ? `WHERE ${condEmp.join(' AND ')}` : ''}
    )`;

  return { cte, params };
}

/**
 * Mois (YYYY-MM) du pointage le plus récent visible par l'utilisateur, ou null.
 *
 * @param {string[]|null} perimetre
 */
export async function dernierMoisDisponible(perimetre) {
  const params = [];
  const cond = conditionPerimetrePersonnel(perimetre, params, 't.pers_person_pin');
  const { rows } = await targetPool.query(
    `SELECT TO_CHAR(MAX(t.att_datetime), 'YYYY-MM') AS mois
     FROM att_transaction t ${cond ? `WHERE ${cond}` : ''}`,
    params,
  );
  return rows[0]?.mois || null;
}

/**
 * Calcule l'état pour un mois donné : statistiques globales + employés paginés avec leurs jours.
 *
 * @param {object} f - Voir construireBase, plus :
 * @param {number} f.page - Page (1-based)
 * @param {number} f.taille - Nombre d'employés par page
 */
export async function calculerPresenceJournaliere(f) {
  const { cte, params } = construireBase(f);

  const statsSql = `${cte}
    SELECT
      COUNT(*)::int AS employes,
      COALESCE(SUM(jours_travailles), 0)::int AS jours_travailles,
      COALESCE(SUM(minutes_mois), 0)::bigint AS minutes,
      COALESCE(SUM(nb_pointages), 0)::int AS pointages
    FROM emp_filtre`;

  const pIdx = params.length;
  const detailSql = `${cte},
    page_emp AS (
      SELECT * FROM emp_filtre
      ORDER BY departement, nom, prenom, emp_id
      LIMIT $${pIdx + 1} OFFSET $${pIdx + 2}
    )
    SELECT
      e.emp_id, e.prenom, e.nom, e.departement,
      e.jours_travailles, e.minutes_mois,
      TO_CHAR(j.jour, 'YYYY-MM-DD') AS date,
      j.nb,
      TO_CHAR(j.premier, 'HH24:MI') AS premier,
      TO_CHAR(j.dernier, 'HH24:MI') AS dernier,
      j.heures,
      j.points,
      ROUND(j.minutes)::int AS minutes_jour
    FROM page_emp e
    JOIN jours j ON j.pin = e.emp_id
    ORDER BY e.departement, e.nom, e.prenom, e.emp_id, j.jour`;

  const offset = (f.page - 1) * f.taille;
  const [statsRes, detailRes] = await Promise.all([
    targetPool.query(statsSql, params),
    targetPool.query(detailSql, [...params, f.taille, offset]),
  ]);

  // Regroupement des lignes journalières par employé (ordre SQL conservé)
  const employes = [];
  const index = new Map();
  for (const r of detailRes.rows) {
    let e = index.get(r.emp_id);
    if (!e) {
      e = {
        emp_id: r.emp_id,
        prenom: r.prenom,
        nom: r.nom,
        departement: r.departement,
        jours_travailles: r.jours_travailles,
        minutes_mois: r.minutes_mois,
        jours: [],
      };
      index.set(r.emp_id, e);
      employes.push(e);
    }
    e.jours.push({
      date: r.date,
      nb: r.nb,
      premier: r.premier,
      dernier: r.dernier,
      heures: r.heures || [],
      points: r.points || null,
      minutes: r.minutes_jour,
    });
  }

  const s = statsRes.rows[0] || {};
  return {
    stats: {
      employes: s.employes || 0,
      jours_travailles: s.jours_travailles || 0,
      minutes: Number(s.minutes || 0),
      pointages: s.pointages || 0,
    },
    employes,
  };
}
