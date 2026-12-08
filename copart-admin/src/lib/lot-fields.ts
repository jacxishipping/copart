/**
 * Client-safe filter catalog.
 *
 * The values themselves live in `shared/filters.mjs`, which the worker also
 * imports. Re-exporting instead of restating them is what stops the client
 * catalog and the server query builder from disagreeing about a filter name.
 *
 * This module must stay dependency-free (no "server-only").
 */
export {
  FACET_FIELDS,
  RANGE_FILTERS,
  isIsoDay,
} from "../../shared/filters.mjs";

export type FacetParam = keyof typeof import("../../shared/filters.mjs").FACET_FIELDS;
