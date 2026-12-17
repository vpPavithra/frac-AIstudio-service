// Saves the signed-in user's display name for the cost report (Dec 2026). The name is a label only: identity and
// access stay on x-user-id. Mounted in app.ts after requireOwner, so the id is already checked.
import type { NextFunction, Request, Response } from "express";
import type { UserRepository } from "../repositories/user.repository.ts";
import { describeError, logger } from "../utils/logger.ts";
import { ownerOf } from "./auth.ts";

/** Set by the uiproxy from the session token, percent-encoded so a name in any script fits in a header. */
export const USER_NAME_HEADER = "x-user-name";
const MAX_NAME_CHARS = 200;

/** The header's name, decoded and trimmed; "" when it is missing or not decodable. */
export function decodeUserName(header: string | undefined): string {
  try {
    return decodeURIComponent(header ?? "").replace(/\p{Cc}/gu, " ").trim().slice(0, MAX_NAME_CHARS);
  } catch {
    return "";
  }
}

/** Writes a name once per process and again only when it changes. A failed write is logged and never fails the request. */
export function rememberUser(users: UserRepository) {
  const saved = new Map<string, string>();
  return (req: Request, res: Response, next: NextFunction): void => {
    const name = decodeUserName(req.header(USER_NAME_HEADER));
    const id = ownerOf(res);
    if (name && saved.get(id) !== name) {
      saved.set(id, name);
      users.remember(id, name).catch((err: unknown) => {
        saved.delete(id);
        logger.warn("User name not saved", { error: describeError(err) });
      });
    }
    next();
  };
}
