import { downloadBlob, libelleDepartements, loadLogoPng } from "./export-utils";

/** Une ligne de l'état : un employé pour un jour. */
export interface PresenceLigne {
  emp_id: string;
  prenom: string;
  nom: string;
  departement: string;
  date: string; // YYYY-MM-DD
  nb: number;
  premier: string | null; // YYYY-MM-DD HH:MI
  dernier: string | null; // YYYY-MM-DD HH:MI
  minutes: number; // durée des postes commençant ce jour
  jours_mois: number;
  minutes_mois: number;
}

/** En-têtes, dans l'ordre exact du modèle client. */
export const COLONNES_PRESENCE = [
  "ID du Personnel",
  "Prénom",
  "Nom de famille",
  "Nom du département",
  "Date d'enregistrement",
  "Nombre d'enregistrement",
  "Le temps le plus tôt",
  "Le temps le plus tard",
  "Temps de pointage",
  "Nombre de jours travaillés/mois",
  "Nombre des heures travaillées/mois",
] as const;

/** Valeur affichée quand une heure n'existe pas (comme dans le modèle client). */
export const VIDE = "—";

const TITRE = "Présence journalière & mensuelle";
const MOIS_FR = [
  "janvier", "février", "mars", "avril", "mai", "juin",
  "juillet", "août", "septembre", "octobre", "novembre", "décembre",
];

/** "2026-11-30" → "30 novembre 2026" */
export function dateLongue(iso: string): string {
  const [a, m, j] = iso.split("-").map(Number);
  return `${j} ${MOIS_FR[m - 1]} ${a}`;
}

/** "2026-11-30" → "30/11/2026" */
export function dateCourte(iso: string): string {
  const [a, m, j] = iso.split("-");
  return `${j}/${m}/${a}`;
}

/** "2026-11-30 08:31" → "30/11/2026 08:31", ou « — » */
export function dateHeure(valeur: string | null): string {
  if (!valeur) return VIDE;
  return `${dateCourte(valeur.slice(0, 10))} ${valeur.slice(11, 16)}`;
}

/** 469 → "7 h 49" */
export function duree(minutes: number): string {
  const total = Math.max(0, Math.round(minutes || 0));
  return `${Math.floor(total / 60)} h ${String(total % 60).padStart(2, "0")}`;
}

/** "2026-11-30 08:31" → Date Excel (composantes conservées, sans décalage de fuseau). */
function dateExcel(valeur: string): Date {
  const [a, m, j] = valeur.slice(0, 10).split("-").map(Number);
  const [h, mi] = valeur.slice(11, 16).split(":").map(Number);
  return new Date(Date.UTC(a, m - 1, j, h, mi));
}

function libellePeriode(debut: string, fin: string): string {
  return debut === fin ? dateLongue(debut) : `du ${dateLongue(debut)} au ${dateLongue(fin)}`;
}

function nomFichier(debut: string, fin: string, departement: string | undefined, ext: string): string {
  const suffixe = departement
    ? `_${departement
        .normalize("NFD")
        .replace(/[̀-ͯ]/g, "")
        .replace(/[^A-Za-z0-9-]+/g, "_")
        .replace(/^_+|_+$/g, "")
        .slice(0, 60)}`
    : "";
  const periode = debut === fin ? debut : `${debut}_${fin}`;
  return `Pointage_journalier_mensuel_${periode}${suffixe}.${ext}`;
}

const BLEU_ENTETE = "FF9BC2E6";
const BORD = { style: "thin" as const, color: { argb: "FF000000" } };
const BORDURES = { top: BORD, bottom: BORD, left: BORD, right: BORD };

/**
 * Excel identique au modèle client « Pointage journalier & mensuel » : ligne 1 d'en-têtes
 * bleus, puis une ligne par employé et par jour. Les heures le plus tôt / le plus tard sont
 * de vraies dates Excel (jj/mm/aaaa hh:mm), triables et filtrables.
 */
export async function exportPresenceExcel(
  lignes: PresenceLigne[],
  debut: string,
  fin: string,
  departement?: string,
): Promise<void> {
  const ExcelJS = (await import("exceljs")).default;
  const wb = new ExcelJS.Workbook();
  wb.creator = "OCP Phosboucraâ";

  const ws = wb.addWorksheet("Daily Attendance Details", {
    views: [{ state: "frozen", ySplit: 1, showGridLines: true }],
    pageSetup: { orientation: "landscape", fitToPage: true, fitToWidth: 1, fitToHeight: 0 },
  });

  ws.columns = [
    { width: 12 }, // ID
    { width: 16 }, // Prénom
    { width: 16 }, // Nom
    { width: 70 }, // Département
    { width: 17 }, // Date
    { width: 13 }, // Nombre
    { width: 16 }, // Plus tôt
    { width: 16 }, // Plus tard
    { width: 11 }, // Temps
    { width: 15 }, // Jours/mois
    { width: 17 }, // Heures/mois
  ];

  const entete = ws.getRow(1);
  entete.values = [...COLONNES_PRESENCE];
  entete.height = 30;
  entete.eachCell((cell) => {
    cell.font = { name: "Calibri", size: 10 };
    cell.fill = { type: "pattern", pattern: "solid", fgColor: { argb: BLEU_ENTETE } };
    cell.alignment = { vertical: "bottom", horizontal: "left", wrapText: true };
    cell.border = BORDURES;
  });

  lignes.forEach((l, i) => {
    const row = ws.getRow(i + 2);
    row.values = [
      l.emp_id,
      l.prenom,
      l.nom,
      l.departement,
      dateLongue(l.date),
      l.nb,
      l.premier ? dateExcel(l.premier) : VIDE,
      l.dernier ? dateExcel(l.dernier) : VIDE,
      duree(l.minutes),
      l.jours_mois,
      duree(l.minutes_mois),
    ];
    for (let c = 1; c <= 11; c++) {
      const cell = row.getCell(c);
      cell.font = { name: "Calibri", size: 10 };
      cell.alignment = { vertical: "bottom", horizontal: "left" };
      cell.border = BORDURES;
    }
    if (l.premier) row.getCell(7).numFmt = "dd/mm/yyyy hh:mm";
    if (l.dernier) row.getCell(8).numFmt = "dd/mm/yyyy hh:mm";
  });

  const buffer = await wb.xlsx.writeBuffer();
  const blob = new Blob([buffer], {
    type: "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet",
  });
  downloadBlob(blob, nomFichier(debut, fin, departement, "xlsx"));
}

/** PDF paysage A4 aux couleurs OCP, mêmes colonnes que l'Excel. */
export async function exportPresencePdf(
  lignes: PresenceLigne[],
  debut: string,
  fin: string,
  perimetre?: string[] | null,
  departement?: string,
): Promise<void> {
  const { jsPDF } = await import("jspdf");
  const autoTable = (await import("jspdf-autotable")).default;

  const doc = new jsPDF({ orientation: "landscape", unit: "pt", format: "a4" });
  const margin = 24;
  const vert: [number, number, number] = [15, 107, 79];

  const logo = await loadLogoPng();
  let textX = margin;
  if (logo) {
    const h = 32;
    const w = h * (logo.width / logo.height);
    doc.addImage(logo.dataUrl, "PNG", margin, 18, w, h);
    textX = margin + w + 12;
  }

  const presences = lignes.filter((l) => l.nb > 0).length;
  const libelleDept = departement
    ? `${departement} (sous-départements inclus)`
    : libelleDepartements(lignes.map((l) => l.departement.split(" > ").pop()), perimetre, 70);

  doc.setFont("helvetica", "bold");
  doc.setFontSize(15);
  doc.setTextColor(...vert);
  doc.text(`${TITRE} : ${libellePeriode(debut, fin)}`, textX, 32);
  doc.setFont("helvetica", "normal");
  doc.setFontSize(8.5);
  doc.setTextColor(71, 85, 105);
  doc.text(
    `${lignes.length} ligne(s)  ·  ${presences} présence(s)  ·  ${lignes.length - presences} sans pointage  ·  Départements : ${libelleDept}`,
    textX,
    45,
  );
  doc.text(
    `Édité le ${new Date().toLocaleDateString("fr-FR")} à ${new Date().toLocaleTimeString("fr-FR", { hour: "2-digit", minute: "2-digit" })}`,
    textX,
    56,
  );
  doc.setDrawColor(...vert);
  doc.setLineWidth(1);
  doc.line(margin, 62, doc.internal.pageSize.getWidth() - margin, 62);

  autoTable(doc, {
    startY: 70,
    margin: { left: margin, right: margin, bottom: 30 },
    head: [[...COLONNES_PRESENCE]],
    body: lignes.map((l) => [
      l.emp_id,
      l.prenom,
      l.nom,
      l.departement,
      dateLongue(l.date),
      l.nb,
      dateHeure(l.premier),
      dateHeure(l.dernier),
      duree(l.minutes),
      l.jours_mois,
      duree(l.minutes_mois),
    ]),
    theme: "grid",
    headStyles: { fillColor: vert, textColor: [255, 255, 255], fontStyle: "bold", fontSize: 6.8, valign: "middle" },
    styles: {
      font: "helvetica",
      fontSize: 6.8,
      cellPadding: 2.5,
      lineColor: [213, 221, 217],
      lineWidth: 0.5,
      valign: "middle",
      overflow: "linebreak",
    },
    columnStyles: {
      3: { cellWidth: 170 },
      5: { halign: "center" },
      9: { halign: "center" },
      10: { fontStyle: "bold" },
    },
    didParseCell: (data) => {
      // Jours sans pointage en gris
      if (data.section === "body" && lignes[data.row.index]?.nb === 0) {
        data.cell.styles.textColor = [148, 163, 184];
      }
    },
    didDrawPage: (data) => {
      doc.setFontSize(7.5);
      doc.setTextColor(148, 163, 184);
      doc.text(
        `OCP Phosboucraâ  |  ${TITRE}  |  Page ${data.pageNumber}`,
        margin,
        doc.internal.pageSize.getHeight() - 14,
      );
    },
  });

  doc.save(nomFichier(debut, fin, departement, "pdf"));
}
