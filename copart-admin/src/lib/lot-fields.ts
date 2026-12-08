/**
 * Filter field names shared by the server query builder and the client catalog.
 *
 * This module must stay dependency-free (no "server-only"): the catalog UI
 * needs the same facet list to re-apply a saved search, and duplicating it
 * would let client and server drift apart.
 *
 * Field names come from this map, never from the query string.
 */
export const FACET_FIELDS = {
  make: "make",
  damage: "damage",
  state: "yardState",
  fuel: "fuel",
  drive: "drive",
  saleStatus: "saleStatus",
  titleState: "titleState",
  titleType: "titleType",
} as const;

export type FacetParam = keyof typeof FACET_FIELDS;
