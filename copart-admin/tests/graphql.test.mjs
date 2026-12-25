import test from "node:test";
import assert from "node:assert/strict";
import { buildSchema, parse, validate, validateSchema } from "graphql";
import { typeDefs } from "../src/lib/graphql/type-defs.ts";
import { depthLimitRule, aliasLimitRule } from "../src/lib/graphql/depth-limit.ts";

test("GraphQL SDL builds and passes schema validation with zero errors", () => {
  const schema = buildSchema(typeDefs);
  const errors = validateSchema(schema);
  assert.deepEqual(errors, []);
});

test("depthLimitRule allows normal nested lot query and rejects depth > 6", () => {
  const schema = buildSchema(typeDefs);
  const okQuery = parse(`
    query {
      lot(lotNumber: "77057916") {
        lotNumber
        make
        estimate(shipping: 500) { totalOutTheDoor }
        similar(limit: 3) { lotNumber currentBid }
      }
    }
  `);
  assert.deepEqual(validate(schema, okQuery, [depthLimitRule(6)]), []);

  const tooDeep = parse(`
    query {
      lot(lotNumber: "77057916") {
        similar {
          similar {
            similar {
              similar {
                similar {
                  similar {
                    lotNumber
                  }
                }
              }
            }
          }
        }
      }
    }
  `);
  const errs = validate(schema, tooDeep, [depthLimitRule(6)]);
  assert.equal(errs.length, 1);
  assert.equal(errs[0].extensions?.code, "QUERY_TOO_DEEP");
});

test("aliasLimitRule rejects queries exceeding max aliases", () => {
  const schema = buildSchema(typeDefs);
  const many = Array.from({ length: 6 }, (_, i) => `a${i}: health { status }`).join("\n");
  const doc = parse(`query { ${many} }`);
  const errs = validate(schema, doc, [aliasLimitRule(5)]);
  assert.equal(errs.length, 1);
  assert.equal(errs[0].extensions?.code, "TOO_MANY_ALIASES");
});
