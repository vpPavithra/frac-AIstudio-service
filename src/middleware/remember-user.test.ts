import type { Request, Response } from "express";
import { jest } from "@jest/globals";
import type { UserRepository } from "../repositories/user.repository.ts";
import { decodeUserName, rememberUser } from "./remember-user.ts";

describe("decodeUserName", () => {
  it("reads names in any script and drops what is not a name", () => {
    expect(decodeUserName(encodeURIComponent(" आशा कुमारी "))).toBe("आशा कुमारी");
    expect(decodeUserName("Asha%0AKumari")).toBe("Asha Kumari");
    expect(decodeUserName("%E0%A4%A")).toBe("");
    expect(decodeUserName(undefined)).toBe("");
  });
});

describe("rememberUser", () => {
  const call = (handler: ReturnType<typeof rememberUser>, name?: string) => {
    const next = jest.fn();
    handler({ header: () => name } as unknown as Request, { locals: { ownerId: "u1" } } as unknown as Response, next);
    expect(next).toHaveBeenCalledWith();
  };

  it("writes a name once, again when it changes, and never without one", () => {
    const remember = jest.fn(async () => undefined);
    const handler = rememberUser({ remember } as unknown as UserRepository);
    call(handler);
    call(handler, "Asha");
    call(handler, "Asha");
    call(handler, "Asha%20Kumari");
    expect(remember.mock.calls).toEqual([["u1", "Asha"], ["u1", "Asha Kumari"]]);
  });

  it("tries again after a failed write", async () => {
    const remember = jest.fn(async () => { throw new Error("down"); });
    const handler = rememberUser({ remember } as unknown as UserRepository);
    call(handler, "Asha");
    await new Promise((resolve) => setImmediate(resolve));
    call(handler, "Asha");
    expect(remember).toHaveBeenCalledTimes(2);
  });
});
