import type { RequestHandler } from "express";
import { isBetaTester } from "../game/players/betaTesters.js";
import { loadSession } from "./auth.js";

export const requireBetaTester: RequestHandler = async (request, response, next) => {
    try {
        response.setHeader("Cache-Control", "no-store");
        const user = await loadSession(request.headers.cookie);
        if (!user) {
            response.redirect("/");
            return;
        }
        if (!await isBetaTester(user.id)) {
            response.status(403).send("Beta tester access required");
            return;
        }
        next();
    } catch (error) {
        next(error);
    }
};
