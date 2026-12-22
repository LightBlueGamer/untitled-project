import type { Request, RequestHandler } from "express";
import { isIP } from "node:net";
import { getCache } from "../core/database.js";

export interface RateLimitRule {
    /** Bucket name; rules with the same name share one budget. */
    name: string;
    limit: number;
    windowSeconds: number;
    /** "user" counts per logged-in user (falling back to IP); "ip" always counts per client IP. */
    by: "user" | "ip";
    /** Which requests count: state-changing ones, reads, or all. */
    methods: "writes" | "reads" | "all";
}

const WRITE_METHODS = new Set(["POST", "PUT", "PATCH", "DELETE"]);

function isPrivateAddress(address: string): boolean {
    const ip = address.startsWith("::ffff:") ? address.slice(7) : address;
    if (isIP(ip) === 4) {
        const [a, b] = ip.split(".").map(Number);
        return a === 127 || a === 10 || (a === 172 && b >= 16 && b <= 31) || (a === 192 && b === 168);
    }
    const lower = ip.toLowerCase();
    return lower === "::1" || lower.startsWith("fc") || lower.startsWith("fd") || lower.startsWith("fe80:");
}

/**
 * The client's IP. Public traffic arrives through the Cloudflare Tunnel, which connects from a local
 * address and passes the real client IP in CF-Connecting-IP. That header is only trusted when the
 * connection itself is local or private, so a client reaching the port directly cannot spoof it.
 */
export function clientIp(request: Pick<Request, "get" | "socket">): string {
    const peer = request.socket.remoteAddress ?? "";
    const forwarded = request.get("cf-connecting-ip")?.trim();
    if (forwarded && isIP(forwarded) && isPrivateAddress(peer)) return forwarded;
    return peer || "unknown";
}

let lastFailureLog = 0;

/** Fixed-window rate limit kept in Redis. If Redis is unavailable the request is allowed. */
export function rateLimit(rule: RateLimitRule): RequestHandler {
    const windowMs = rule.windowSeconds * 1000;
    return async (request, response, next) => {
        const isWrite = WRITE_METHODS.has(request.method);
        if ((rule.methods === "writes" && !isWrite) || (rule.methods === "reads" && isWrite)) {
            next();
            return;
        }
        const userId: unknown = response.locals.sessionUserId;
        const subject = rule.by === "user" && typeof userId === "string" ? `user:${userId}` : `ip:${clientIp(request)}`;
        const now = Date.now();
        const window = Math.floor(now / windowMs);
        const key = `ratelimit:${rule.name}:${subject}:${window}`;
        let count: number;
        try {
            const [hits] = await getCache().multi().incr(key).expire(key, rule.windowSeconds + 1).exec();
            count = Number(hits);
        } catch (error) {
            if (now - lastFailureLog > 60_000) {
                lastFailureLog = now;
                console.error("Rate limiting is unavailable; allowing requests:", error);
            }
            next();
            return;
        }
        if (count > rule.limit) {
            response.setHeader("Retry-After", String(Math.max(1, Math.ceil(((window + 1) * windowMs - now) / 1000))));
            response.status(429).json({ error: "Too many requests. Please slow down and try again in a moment." });
            return;
        }
        next();
    };
}
