import { z } from "zod";

export const RealmSchema = z.enum(["user"]);
export type Realm = z.infer<typeof RealmSchema>;

export const PrincipalSchema = z.object({
  realm: RealmSchema,
  id: z.string().min(1).max(128),
});
export type Principal = z.infer<typeof PrincipalSchema>;
