/**
 * Règles de calcul des heures (document client « Rapport de pointage », section 3).
 * Fonctions pures, sans base de données : faciles à tester (scripts/regles-postes.test.mjs).
 *
 * Les heures de pointage sont traitées comme des heures « locales » du terminal :
 * "2026-12-06 22:05:00" est converti en millisecondes avec Date.UTC, sans fuseau horaire.
 */

const MINUTE = 60_000;
const HEURE = 60 * MINUTE;

/** Deux badgeages à moins de 5 minutes d'intervalle comptent pour un seul pointage. */
export const DOUBLON_MINUTES = 5;
/** Un poste regroupe les pointages des 14 heures qui suivent son premier pointage. */
export const DUREE_MAX_POSTE_HEURES = 14;
/** Une sortie (état « 1 » du terminal) ferme encore le poste jusqu'à 16 heures après son début. */
export const DUREE_MAX_SORTIE_HEURES = 16;
/** Code d'état CVAccess d'une sortie. */
const ETAT_SORTIE = "1";
/** Heures forfaitaires d'une présence incomplète (un seul pointage). */
export const FORFAIT_INCOMPLET = 8 * 60;

/** "2026-12-06 22:05:00" → millisecondes (heure locale du terminal, sans fuseau). */
export function versMs(texte) {
  return Date.UTC(
    Number(texte.slice(0, 4)),
    Number(texte.slice(5, 7)) - 1,
    Number(texte.slice(8, 10)),
    Number(texte.slice(11, 13)),
    Number(texte.slice(14, 16)),
    Number(texte.slice(17, 19)) || 0,
  );
}

/** Millisecondes → "2026-12-06 22:05" */
export function versTexte(ms) {
  return new Date(ms).toISOString().slice(0, 16).replace("T", " ");
}

/** Millisecondes → "2026-12-06" */
export function jourDe(ms) {
  return new Date(ms).toISOString().slice(0, 10);
}

/**
 * Retire les doubles badgeages : un pointage à moins de 5 min du précédent est ignoré.
 *
 * @param {{ ms: number, etat?: string }[]} pointages - triés
 */
export function retirerDoublons(pointages) {
  const resultat = [];
  for (const p of pointages) {
    const dernier = resultat[resultat.length - 1];
    if (dernier === undefined || p.ms - dernier.ms >= DOUBLON_MINUTES * MINUTE) {
      resultat.push(p);
    }
  }
  return resultat;
}

/**
 * Regroupe des pointages triés en postes. Un poste commence au premier pointage libre et
 * contient les pointages des 14 heures suivantes ; une sortie l'est encore jusqu'à 16 heures
 * (longue journée terminée tard), car une sortie ne commence jamais un poste.
 *
 * @param {{ ms: number, etat?: string }[]} pointages - triés, sans doublons
 * @returns {{ debut: number, fin: number|null }[]} fin = null si un seul pointage
 */
export function decouperPostes(pointages) {
  const postes = [];
  let i = 0;
  while (i < pointages.length) {
    let j = i;
    while (j + 1 < pointages.length) {
      const suivant = pointages[j + 1];
      const ecart = suivant.ms - pointages[i].ms;
      const dansLePoste =
        ecart <= DUREE_MAX_POSTE_HEURES * HEURE ||
        (suivant.etat === ETAT_SORTIE && ecart <= DUREE_MAX_SORTIE_HEURES * HEURE);
      if (!dansLePoste) break;
      j++;
    }
    postes.push({ debut: pointages[i].ms, fin: j > i ? pointages[j].ms : null });
    i = j + 1;
  }
  return postes;
}

/**
 * Reconnaît l'horaire d'un poste à partir de son heure d'entrée.
 *
 * @returns {{ nom: string, minutes: number, finPrevue: number } | null}
 *   minutes = heures standard du poste ; finPrevue = heure à partir de laquelle la sortie
 *   n'est pas une sortie anticipée. null si l'horaire n'est pas reconnu.
 */
export function reconnaitreHoraire(debutMs) {
  const d = new Date(debutMs);
  const minuteDuJour = d.getUTCHours() * 60 + d.getUTCMinutes();
  const jourSemaine = d.getUTCDay(); // 0 dimanche … 6 samedi
  const minuit = debutMs - minuteDuJour * MINUTE;
  const a = (h, m = 0) => minuit + (h * 60 + m) * MINUTE; // heure du jour d'entrée
  const entre = (h1, m1, h2, m2) => minuteDuJour >= h1 * 60 + m1 && minuteDuJour <= h2 * 60 + m2;

  // Horaire Normal : entrée 07h50–08h30, du lundi au samedi
  if (entre(7, 50, 8, 30)) {
    if (jourSemaine === 1) return { nom: "Normal", minutes: 8 * 60 + 10, finPrevue: a(16, 0) };
    if (jourSemaine >= 2 && jourSemaine <= 5) return { nom: "Normal", minutes: 7 * 60 + 40, finPrevue: a(15, 30) };
    if (jourSemaine === 6) return { nom: "Normal", minutes: 2 * 60 + 40, finPrevue: a(10, 25) };
    return null; // dimanche : pas d'horaire Normal
  }
  // P1 (06h → 14h) ou journée de 12h (06h/07h → 18h) : 8h, sortie attendue vers 14h (±1h)
  if (entre(5, 0, 7, 49)) return { nom: "P1", minutes: 8 * 60, finPrevue: a(13, 0) };
  // P2 (14h → 22h), entrée à ±1h
  if (entre(13, 0, 15, 0)) return { nom: "P2", minutes: 8 * 60, finPrevue: a(21, 0) };
  // P3 (22h → 06h le lendemain), entrée à ±1h
  if (entre(21, 0, 23, 0)) return { nom: "P3", minutes: 8 * 60, finPrevue: a(24 + 5, 0) };
  return null;
}

/**
 * Heures comptées pour un poste (colonne K), en minutes :
 * - un seul pointage → 8h forfaitaires ;
 * - sortie à l'heure ou tardive → heures standard du poste (pas d'heures sup.) ;
 * - sortie anticipée → durée réellement pointée ;
 * - horaire non reconnu → durée réellement pointée, au plus 8h.
 */
export function heuresComptees(poste) {
  if (poste.fin === null) return FORFAIT_INCOMPLET;
  const reel = Math.round((poste.fin - poste.debut) / MINUTE);
  const horaire = reconnaitreHoraire(poste.debut);
  if (!horaire) return Math.min(reel, 8 * 60);
  if (poste.fin >= horaire.finPrevue) return horaire.minutes;
  return Math.min(reel, horaire.minutes);
}

/** Durée réellement pointée d'un poste (colonne I), en minutes : 0 si un seul pointage. */
export function dureeReelle(poste) {
  return poste.fin === null ? 0 : Math.round((poste.fin - poste.debut) / MINUTE);
}

/**
 * Calcule la ligne d'un employé pour le jour J.
 *
 * @param {{ dt: string, etat?: string }[]} pointages - dt "YYYY-MM-DD HH:MI:SS", triés,
 *   couvrant au moins du (1er du mois - 2 jours) au (J + 1 jour)
 * @param {string} jourJ - "YYYY-MM-DD"
 */
export function calculerLigne(pointages, jourJ) {
  const tous = retirerDoublons(pointages.map((p) => ({ ms: versMs(p.dt), etat: p.etat })));
  const postes = decouperPostes(tous);
  const premierDuMois = `${jourJ.slice(0, 7)}-01`;

  // Journalier (colonnes F à I)
  const nb = tous.filter((p) => jourDe(p.ms) === jourJ).length;
  const postesJ = postes.filter((p) => jourDe(p.debut) === jourJ);
  const premier = postesJ.length > 0 ? postesJ[0].debut : null;
  const dernierPoste = postesJ[postesJ.length - 1];
  const dernier = dernierPoste && dernierPoste.fin !== null ? dernierPoste.fin : null;
  const minutes = postesJ.reduce((s, p) => s + dureeReelle(p), 0);

  // Mensuel du 1er au jour J (colonnes J et K)
  const postesMois = postes.filter((p) => {
    const jour = jourDe(p.debut);
    return jour >= premierDuMois && jour <= jourJ;
  });
  const joursTravailles = new Set(postesMois.map((p) => jourDe(p.debut))).size;
  const minutesMois = postesMois.reduce((s, p) => s + heuresComptees(p), 0);

  return {
    nb,
    premier: premier === null ? null : versTexte(premier),
    dernier: dernier === null ? null : versTexte(dernier),
    minutes,
    jours_mois: joursTravailles,
    minutes_mois: minutesMois,
  };
}
