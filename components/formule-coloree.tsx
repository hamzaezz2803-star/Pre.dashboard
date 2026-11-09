import { FONCTIONS_FORMULE } from "@/lib/compteurs/formule";
import { VARIABLES_COMPTEURS } from "@/lib/compteurs/variables";
import { cn } from "@/lib/utils";

const MOTS_CLES = new Set(["AND", "OR", "NOT", "TRUE", "FALSE"]);
const VARIABLES = new Map(VARIABLES_COMPTEURS.map((v) => [v.nom, v.libelle]));
const JETON = /(\s+)|([A-Za-z_][A-Za-z0-9_]*)|(\d+(?:\.\d+)?)|([\s\S])/g;

/**
 * Affiche une formule avec coloration syntaxique (variables, fonctions,
 * mots-clés, nombres). Rendu par React uniquement : aucun HTML injecté.
 * Le libellé d'une variable s'affiche au survol.
 */
export function FormuleColoree({ formule, className }: { formule: string; className?: string }) {
  const morceaux: React.ReactNode[] = [];
  let i = 0;

  for (const [texte, espace, ident, nombre] of formule.matchAll(JETON)) {
    if (espace) {
      morceaux.push(" ");
    } else if (ident) {
      const nom = ident.toUpperCase();
      if (Object.hasOwn(FONCTIONS_FORMULE, nom)) {
        morceaux.push(
          <span key={i} className="font-semibold text-foreground">
            {ident}
          </span>
        );
      } else if (MOTS_CLES.has(nom)) {
        morceaux.push(
          <span key={i} className="font-semibold text-indigo-700 dark:text-indigo-300">
            {ident}
          </span>
        );
      } else {
        morceaux.push(
          <span key={i} className="text-primary" title={VARIABLES.get(nom)}>
            {ident}
          </span>
        );
      }
    } else if (nombre) {
      morceaux.push(
        <span key={i} className="text-amber-700 dark:text-amber-300">
          {nombre}
        </span>
      );
    } else {
      morceaux.push(
        <span key={i} className="text-muted-foreground">
          {texte}
        </span>
      );
    }
    i++;
  }

  return <code className={cn("font-mono", className)}>{morceaux}</code>;
}
