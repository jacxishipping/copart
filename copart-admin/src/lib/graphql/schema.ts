import "server-only";
import { createSchema } from "graphql-yoga";
import { typeDefs } from "./type-defs";
import { resolvers, type GraphQLContext } from "./resolvers";

export const graphqlSchema = createSchema<GraphQLContext>({
  typeDefs,
  resolvers: resolvers as never,
});
