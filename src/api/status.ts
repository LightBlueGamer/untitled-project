import { Router } from "express";
import { publicStatusReport } from "../core/statusMonitor.js";

const router = Router();

router.get("/", async (_request, response) => {
    const report = await publicStatusReport();
    response.setHeader("Cache-Control", "public, max-age=30");
    response.json(report);
});

export default router;
