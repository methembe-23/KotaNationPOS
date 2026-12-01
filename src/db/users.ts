import { db } from "./index.ts";
import { users } from "./schema.ts";
import { eq } from "drizzle-orm";

export async function getUserByEmail(email: string) {
  try {
    const result = await db
      .select()
      .from(users)
      .where(eq(users.email, email));
    return result[0];
  } catch (error) {
    console.error("Error fetching user:", error);
    throw new Error("Failed to fetch user.", { cause: error });
  }
}

export async function getUserById(id: number) {
  try {
    const result = await db
      .select()
      .from(users)
      .where(eq(users.id, id));
    return result[0];
  } catch (error) {
    console.error("Error fetching user:", error);
    throw new Error("Failed to fetch user.", { cause: error });
  }
}
