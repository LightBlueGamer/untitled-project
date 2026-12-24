import type { RequestHandler } from "express";

const HTTPS_ONLY_SECONDS = 30 * 24 * 60 * 60;

const contentSecurityPolicy = [
    "default-src 'self'",
    "img-src 'self' blob: https://cdn.discordapp.com",
    "style-src 'self' 'unsafe-inline'",
    "object-src 'none'",
    "base-uri 'none'",
    "form-action 'self'",
    "frame-ancestors 'self'",
].join("; ");

export const securityHeaders: RequestHandler = (_request, response, next) => {
    response.setHeader("Content-Security-Policy", contentSecurityPolicy);
    response.setHeader("X-Content-Type-Options", "nosniff");
    response.setHeader("X-Frame-Options", "SAMEORIGIN");
    response.setHeader("Referrer-Policy", "strict-origin-when-cross-origin");
    if (process.env.NODE_ENV === "production") {
        response.setHeader("Strict-Transport-Security", `max-age=${HTTPS_ONLY_SECONDS}`);
    }
    next();
};
