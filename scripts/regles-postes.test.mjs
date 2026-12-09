// Tests des règles de calcul des heures (document client « Rapport de pointage »).
// Lancer : npm run test:postes
import { test } from "node:test";
import assert from "node:assert/strict";
import {
  calculerLigne,
  decouperPostes,
  heuresComptees,
  retirerDoublons,
  versMs,
} from "../lib/regles-postes.js";

// 2026-12-07 est un lundi
// Pointages de test : chaînes "YYYY-MM-DD HH:MI:SS" sans état
const pts = (...d) => d.map((dt) => ({ ms: versMs(dt) }));
const lst = (...d) => d.map((dt) => ({ dt }));
const poste = (debut, fin) => ({ debut: versMs(debut), fin: fin ? versMs(fin) : null });
const h = (heures, minutes = 0) => heures * 60 + minutes;

test("P1, P2, P3 à l'heure : 8h", () => {
  assert.equal(heuresComptees(poste("2026-12-08 06:00:00", "2026-12-08 14:00:00")), h(8));
  assert.equal(heuresComptees(poste("2026-12-08 14:00:00", "2026-12-08 22:00:00")), h(8));
  assert.equal(heuresComptees(poste("2026-12-08 22:00:00", "2026-12-09 06:00:00")), h(8));
});

test("P3 reconnu avec une entrée à 21h30", () => {
  assert.equal(heuresComptees(poste("2026-12-08 21:30:00", "2026-12-09 06:02:00")), h(8));
});

test("Horaire Normal : lundi 8h10, mardi à vendredi 7h40, samedi 2h40", () => {
  assert.equal(heuresComptees(poste("2026-12-07 08:00:00", "2026-12-07 16:10:00")), h(8, 10));
  assert.equal(heuresComptees(poste("2026-12-09 07:55:00", "2026-12-09 15:40:00")), h(7, 40));
  assert.equal(heuresComptees(poste("2026-12-12 08:10:00", "2026-12-12 10:50:00")), h(2, 40));
});

test("Journée de 12h : 8h", () => {
  assert.equal(heuresComptees(poste("2026-12-08 06:30:00", "2026-12-08 18:05:00")), h(8));
});

test("Présence incomplète (un seul pointage) : 8h forfaitaires", () => {
  assert.equal(heuresComptees(poste("2026-12-08 06:00:00", null)), h(8));
});

test("Sortie anticipée : durée réellement pointée", () => {
  assert.equal(heuresComptees(poste("2026-12-08 06:00:00", "2026-12-08 10:00:00")), h(4));
  assert.equal(heuresComptees(poste("2026-12-09 08:00:00", "2026-12-09 12:00:00")), h(4));
});

test("Sortie tardive : heures standard, sans heures supplémentaires", () => {
  assert.equal(heuresComptees(poste("2026-12-08 14:00:00", "2026-12-08 23:30:00")), h(8));
  assert.equal(heuresComptees(poste("2026-12-07 08:00:00", "2026-12-07 18:00:00")), h(8, 10));
});

test("Doubles badgeages : un seul pointage", () => {
  const p = retirerDoublons(pts("2026-12-08 06:00:00", "2026-12-08 06:02:00", "2026-12-08 14:00:00"));
  assert.equal(p.length, 2);
});

test("Postes : deux journées séparées ne sont jamais fusionnées", () => {
  const p = decouperPostes(pts("2026-12-08 05:43:00", "2026-12-08 21:46:00"));
  assert.equal(p.length, 2);
});

test("Ligne du jour J : poste de nuit, sortie le lendemain matin", () => {
  const ligne = calculerLigne(
    lst("2026-12-05 22:00:00", "2026-12-06 06:00:00", "2026-12-06 21:45:00", "2026-12-07 06:05:00"),
    "2026-12-06",
  );
  assert.equal(ligne.nb, 2); // 06:00 (fin du P3 de la veille) et 21:45
  assert.equal(ligne.premier, "2026-12-06 21:45");
  assert.equal(ligne.dernier, "2026-12-07 06:05");
  assert.equal(ligne.minutes, h(8, 20)); // durée réelle (colonne I)
  assert.equal(ligne.jours_mois, 2); // 5 et 6 décembre
  assert.equal(ligne.minutes_mois, h(16)); // 2 × P3 (colonne K)
});

test("Cumul du 1er au jour J, il repart à zéro le 1er du mois", () => {
  const pointages = [
    "2026-11-30 06:00:00", "2026-11-30 14:00:00", // novembre : non compté
    "2026-12-01 06:00:00", "2026-12-01 14:00:00",
    "2026-12-02 06:00:00", "2026-12-02 14:00:00",
    "2026-12-03 06:00:00", "2026-12-03 14:00:00", // après J : non compté
  ];
  const ligne = calculerLigne(lst(...pointages), "2026-12-02");
  assert.equal(ligne.jours_mois, 2);
  assert.equal(ligne.minutes_mois, h(16));
  assert.equal(calculerLigne(lst(...pointages), "2026-12-01").jours_mois, 1);
});

test("Jour sans pointage : 0, « — » et 0 h 00", () => {
  const ligne = calculerLigne(lst("2026-12-01 06:00:00", "2026-12-01 14:00:00"), "2026-12-02");
  assert.deepEqual(
    { nb: ligne.nb, premier: ligne.premier, dernier: ligne.dernier, minutes: ligne.minutes },
    { nb: 0, premier: null, dernier: null, minutes: 0 },
  );
  assert.equal(ligne.jours_mois, 1);
});

test("P3 commencé le soir du jour J sans sortie encore : incomplet, 8h", () => {
  const ligne = calculerLigne(lst("2026-12-06 22:00:00"), "2026-12-06");
  assert.equal(ligne.dernier, null);
  assert.equal(ligne.minutes, 0);
  assert.equal(ligne.minutes_mois, h(8));
});

test("Longue journée : une sortie 15h après l'entrée ferme le poste, sans créer de poste de nuit", () => {
  const pointages = [
    { dt: "2026-11-09 07:33:00", etat: "0" },
    { dt: "2026-11-09 22:33:00", etat: "1" },
    { dt: "2026-11-10 07:53:00", etat: "0" },
    { dt: "2026-11-10 18:55:00", etat: "1" },
  ];
  const j9 = calculerLigne(pointages, "2026-11-09");
  assert.equal(j9.dernier, "2026-11-09 22:33");
  const j10 = calculerLigne(pointages, "2026-11-10");
  assert.equal(j10.premier, "2026-11-10 07:53");
  assert.equal(j10.dernier, "2026-11-10 18:55");
  assert.equal(j10.jours_mois, 2);
});

test("Sans état de sortie, une entrée 16h03 plus tard ouvre un nouveau poste", () => {
  const p = decouperPostes([
    { ms: versMs("2026-12-08 05:43:00"), etat: "1" },
    { ms: versMs("2026-12-08 21:46:00"), etat: "1" },
  ]);
  assert.equal(p.length, 2);
});
