import "server-only";

/**
 * Alert evaluation, defined in `shared/alerts.mjs`: the worker image does not
 * ship `src/`, and a second copy of these conditions would let an alert fire on
 * a different lot set than the catalog shows.
 */
export { evaluateAlerts, searchParams } from "../../shared/alerts.mjs";

export type AlertRun = {
  created: number;
  sent: number;
  failed: number;
  skipped: number;
  errors: string[];
};
