import type { AddressInfo } from "node:net";
import express from "express";
import { expect, test } from "vitest";
import { listen } from "../src/web/listen.js";

test("resolves once the server accepts requests and rejects when the port is taken", async () => {
    const server = await listen(express().get("/", (_request, response) => { response.send("ready"); }), 0);
    try {
        const { port } = server.address() as AddressInfo;
        expect(await (await fetch(`http://127.0.0.1:${port}/`)).text()).toBe("ready");
        await expect(listen(express(), port)).rejects.toMatchObject({ code: "EADDRINUSE" });
    } finally {
        await new Promise<void>(resolve => server.close(() => resolve()));
    }
});
