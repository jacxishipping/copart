import "server-only";

/**
 * The query rules live in `shared/filters.mjs` so the worker image — which does
 * not ship `src/` — can evaluate a saved search with the exact same code the
 * catalog uses. This module re-exports them and adds the server-only marker,
 * which keeps the rules from being bundled into a client component.
 */
export {
  SORTABLE,
  PAGE_MAX,
  FACET_FIELDS,
  RANGE_FILTERS,
  MAX_VALUES_PER_FACET,
  isValidLotNumber,
  isIsoDay,
  numRange,
  yearRange,
  dateRange,
  buildLotWhere,
  buildLotOrderBy,
} from "../../shared/filters.mjs";
