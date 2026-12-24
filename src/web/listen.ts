import type { Express } from "express";
import type { Server } from "node:http";

export function listen(app: Express, port: number): Promise<Server> {
    return new Promise((resolve, reject) => {
        const server = app.listen(port, error => {
            if (error) reject(error);
            else resolve(server);
        });
    });
}
