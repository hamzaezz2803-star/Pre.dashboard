/**
 * Limitation simple du nombre de requêtes (fenêtre fixe, en mémoire du processus).
 *
 * Suffisant pour une instance unique (déploiement actuel avec PM2 en mode fork).
 * En cas de plusieurs instances, remplacer par un stockage partagé (Redis, base).
 */
const globalForRate = globalThis;
if (!globalForRate.__rateLimitBuckets) {
  globalForRate.__rateLimitBuckets = new Map();
}
const buckets = globalForRate.__rateLimitBuckets;

/**
 * Enregistre une requête pour chaque clé et indique si l'une d'elles dépasse la limite.
 *
 * @param {string[]} cles - Ex. ["presence:user:12", "presence:ip:10.0.0.4"]
 * @param {number} limite - Nombre de requêtes autorisées par fenêtre
 * @param {number} fenetreMs - Durée de la fenêtre en millisecondes
 * @returns {{ ok: boolean, retryAfter: number }} retryAfter en secondes
 */
export function verifierLimite(cles, limite, fenetreMs) {
  const maintenant = Date.now();

  // Nettoyage occasionnel des fenêtres expirées (évite la croissance de la Map)
  if (buckets.size > 5000) {
    for (const [k, b] of buckets) {
      if (b.fin <= maintenant) buckets.delete(k);
    }
  }

  let retryAfter = 0;
  for (const cle of cles) {
    let b = buckets.get(cle);
    if (!b || b.fin <= maintenant) {
      b = { compte: 0, fin: maintenant + fenetreMs };
      buckets.set(cle, b);
    }
    b.compte += 1;
    if (b.compte > limite) {
      retryAfter = Math.max(retryAfter, Math.ceil((b.fin - maintenant) / 1000));
    }
  }
  return { ok: retryAfter === 0, retryAfter };
}

/** Adresse IP du client (première valeur de x-forwarded-for derrière le proxy). */
export function ipClient(request) {
  const xff = request.headers.get('x-forwarded-for');
  if (xff) return xff.split(',')[0].trim().slice(0, 64);
  return (request.headers.get('x-real-ip') || 'inconnue').slice(0, 64);
}
