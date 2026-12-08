import { downloadBlob, libelleDepartements, loadLogoPng } from "./export-utils";

export interface PresenceJour {
  date: string; // YYYY-MM-DD
  nb: number;
  premier: string | null; // HH:MM
  dernier: string | null; // HH:MM
  heures: string[];
  points: string | null;
  minutes: number;
}

export interface PresenceEmploye {
  emp_id: string;
  prenom: string;
  nom: string;
  departement: string;
  jours_travailles: number;
  minutes_mois: number;
  jours: PresenceJour[];
}

/** En-têtes de l'état, dans l'ordre du modèle client « Pointage journalier & mensuel ». */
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
  "Nom du point de présence",
  "Nombre de jours travaillés/mois",
  "Nombre des heures travaillées/mois",
] as const;

const TITRE = "Présence journalière & mensuelle";
const MOIS_FR = [
  "janvier", "février", "mars", "avril", "mai", "juin",
  "juillet", "août", "septembre", "octobre", "novembre", "décembre",
];

/** "2026-11" → "novembre 2026" */
export function libelleMois(mois: string): string {
  const [a, m] = mois.split("-").map(Number);
  return a && m ? `${MOIS_FR[m - 1]} ${a}` : mois;
}

/** "2026-11-02" → "02/11/2026" */
export function dateFr(iso: string): string {
  const [a, m, j] = iso.split("-");
  return `${j}/${m}/${a}`;
}

/** 4377 → "72:57" */
export function formatMinutes(min: number): string {
  const total = Math.max(0, Math.round(min || 0));
  return `${Math.floor(total / 60)}:${String(total % 60).padStart(2, "0")}`;
}

function nomFichier(mois: string, departement: string | undefined, ext: string): string {
  const suffixe = departement
    ? `_${departement
        .normalize("NFD")
        .replace(/[̀-ͯ]/g, "")
        .replace(/[^A-Za-z0-9-]+/g, "_")
        .replace(/^_+|_+$/g, "")
        .slice(0, 60)}`
    : "";
  return `Presence_journaliere_mensuelle_${mois}${suffixe}.${ext}`;
}

function libelleExport(
  employes: PresenceEmploye[],
  perimetre: string[] | null | undefined,
  departement: string | undefined,
  max: number,
): string {
  if (departement) return `${departement} (sous-départements inclus)`;
  return libelleDepartements(employes.map((e) => e.departement), perimetre, max);
}

// Couleurs du modèle client
const VERT_TITRE = "FFB4E5A2";
const BLEU_ENTETE = "FF8ED0F0";
const NOIR = "FF000000";
const BORDURE = { style: "thin" as const, color: { argb: NOIR } };
const BORDURES = { top: BORDURE, bottom: BORDURE, left: BORDURE, right: BORDURE };

/**
 * Excel reproduisant le modèle client : ligne 1 titre vert fusionné A:L, ligne 2 en-têtes bleus,
 * puis une ligne par employé et par jour. Les colonnes employé et les totaux mensuels sont
 * fusionnés verticalement sur les jours de l'employé. Les heures sont une vraie durée Excel ([h]:mm).
 */
export async function exportPresenceExcel(
  employes: PresenceEmploye[],
  mois: string,
  perimetre?: string[] | null,
  departement?: string,
): Promise<void> {
  const ExcelJS = (await import("exceljs")).default;
  const wb = new ExcelJS.Workbook();
  wb.creator = "OCP Phosboucraâ";

  const ws = wb.addWorksheet("Daily Attendance Details", {
    views: [{ state: "frozen", ySplit: 2, showGridLines: true }],
    pageSetup: { orientation: "landscape", fitToPage: true, fitToWidth: 1, fitToHeight: 0 },
  });

  ws.columns = [
    { key: "id", width: 15 },
    { key: "prenom", width: 18 },
    { key: "nom", width: 20 },
    { key: "dept", width: 24 },
    { key: "date", width: 19 },
    { key: "nb", width: 15 },
    { key: "tot", width: 16 },
    { key: "tard", width: 16 },
    { key: "temps", width: 30 },
    { key: "point", width: 24 },
    { key: "jours", width: 18 },
    { key: "heures", width: 18 },
  ];

  // Ligne 1 : titre
  ws.mergeCells(1, 1, 1, 12);
  const titre = ws.getCell(1, 1);
  titre.value = `${TITRE}  (${libelleMois(mois)}  ·  ${libelleExport(employes, perimetre, departement, 80)})`;
  titre.font = { name: "Calibri", size: 11, bold: true };
  titre.alignment = { vertical: "middle", horizontal: "center" };
  titre.fill = { type: "pattern", pattern: "solid", fgColor: { argb: VERT_TITRE } };
  titre.border = BORDURES;
  ws.getRow(1).height = 26;

  // Ligne 2 : en-têtes
  const entete = ws.getRow(2);
  entete.values = [...COLONNES_PRESENCE];
  entete.height = 32;
  entete.eachCell((cell) => {
    cell.font = { name: "Calibri", size: 10, bold: true };
    cell.fill = { type: "pattern", pattern: "solid", fgColor: { argb: BLEU_ENTETE } };
    cell.alignment = { vertical: "middle", horizontal: "center", wrapText: true };
    cell.border = BORDURES;
  });

  let ligne = 3;
  for (const e of employes) {
    const debut = ligne;
    for (const j of e.jours) {
      const row = ws.getRow(ligne);
      row.values = [
        e.emp_id,
        e.prenom,
        e.nom,
        e.departement,
        dateFr(j.date),
        j.nb,
        j.premier ?? "",
        j.dernier ?? "",
        j.heures.join("; "),
        j.points ?? "",
        e.jours_travailles,
        Math.round(e.minutes_mois) / 1440,
      ];
      row.eachCell({ includeEmpty: true }, (cell, col) => {
        cell.font = { name: "Calibri", size: 10 };
        cell.border = BORDURES;
        cell.alignment = {
          vertical: "middle",
          horizontal: col === 2 || col === 3 || col === 4 || col === 10 ? "left" : "center",
          wrapText: col === 9 || col === 10,
        };
      });
      row.getCell(12).numFmt = "[h]:mm";
      ligne++;
    }
    // Fusion verticale des colonnes propres à l'employé et des totaux du mois
    if (ligne - 1 > debut) {
      for (const col of [1, 2, 3, 4, 11, 12]) ws.mergeCells(debut, col, ligne - 1, col);
    }
  }

  const buffer = await wb.xlsx.writeBuffer();
  const blob = new Blob([buffer], {
    type: "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet",
  });
  downloadBlob(blob, nomFichier(mois, departement, "xlsx"));
}

/** PDF paysage A4 aux couleurs OCP, même structure que l'Excel. */
export async function exportPresencePdf(
  employes: PresenceEmploye[],
  mois: string,
  perimetre?: string[] | null,
  departement?: string,
): Promise<void> {
  const { jsPDF } = await import("jspdf");
  const autoTable = (await import("jspdf-autotable")).default;

  const doc = new jsPDF({ orientation: "landscape", unit: "pt", format: "a4" });
  const margin = 28;
  const vert: [number, number, number] = [15, 107, 79];

  const logo = await loadLogoPng();
  let textX = margin;
  if (logo) {
    const h = 34;
    const w = h * (logo.width / logo.height);
    doc.addImage(logo.dataUrl, "PNG", margin, 20, w, h);
    textX = margin + w + 12;
  }

  const totalMinutes = employes.reduce((s, e) => s + e.minutes_mois, 0);
  const totalJours = employes.reduce((s, e) => s + e.jours_travailles, 0);

  doc.setFont("helvetica", "bold");
  doc.setFontSize(16);
  doc.setTextColor(...vert);
  doc.text(`${TITRE} : ${libelleMois(mois)}`, textX, 36);
  doc.setFont("helvetica", "normal");
  doc.setFontSize(9);
  doc.setTextColor(71, 85, 105);
  doc.text(
    `${employes.length} employé(s)  ·  ${totalJours} jour(s) travaillé(s)  ·  ${formatMinutes(totalMinutes)} h  ·  Départements : ${libelleExport(employes, perimetre, departement, 70)}`,
    textX,
    50,
  );
  doc.text(
    `Édité le ${new Date().toLocaleDateString("fr-FR")} à ${new Date().toLocaleTimeString("fr-FR", { hour: "2-digit", minute: "2-digit" })}`,
    textX,
    61,
  );
  doc.setDrawColor(...vert);
  doc.setLineWidth(1);
  doc.line(margin, 68, doc.internal.pageSize.getWidth() - margin, 68);

  type Cellule = string | number | { content: string | number; rowSpan: number };
  const body: Cellule[][] = [];
  for (const e of employes) {
    const n = e.jours.length;
    e.jours.forEach((j, i) => {
      const lignePdf: Cellule[] = [];
      if (i === 0) {
        lignePdf.push(
          { content: e.emp_id, rowSpan: n },
          { content: e.prenom, rowSpan: n },
          { content: e.nom, rowSpan: n },
          { content: e.departement, rowSpan: n },
        );
      }
      lignePdf.push(dateFr(j.date), j.nb, j.premier ?? "", j.dernier ?? "", j.heures.join("  "), j.points ?? "");
      if (i === 0) {
        lignePdf.push(
          { content: e.jours_travailles, rowSpan: n },
          { content: formatMinutes(e.minutes_mois), rowSpan: n },
        );
      }
      body.push(lignePdf);
    });
  }

  autoTable(doc, {
    startY: 76,
    margin: { left: margin, right: margin, bottom: 32 },
    head: [[...COLONNES_PRESENCE]],
    body,
    theme: "grid",
    headStyles: {
      fillColor: vert,
      textColor: [255, 255, 255],
      fontStyle: "bold",
      fontSize: 7,
      halign: "center",
      valign: "middle",
    },
    styles: {
      font: "helvetica",
      fontSize: 7.2,
      cellPadding: 3,
      lineColor: [213, 221, 217],
      lineWidth: 0.5,
      valign: "middle",
      halign: "center",
      overflow: "linebreak",
    },
    columnStyles: {
      1: { halign: "left" },
      2: { halign: "left" },
      3: { halign: "left" },
      8: { cellWidth: 110 },
      9: { halign: "left" },
      11: { fontStyle: "bold" },
    },
    didDrawPage: (data) => {
      doc.setFontSize(8);
      doc.setTextColor(148, 163, 184);
      doc.text(
        `OCP Phosboucraâ  |  ${TITRE}  |  Page ${data.pageNumber}`,
        margin,
        doc.internal.pageSize.getHeight() - 16,
      );
    },
  });

  doc.save(nomFichier(mois, departement, "pdf"));
}
