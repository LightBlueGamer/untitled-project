import { Router, type RequestHandler } from "express";
import { isDeveloper, loadSession } from "../web/auth.js";
import { getPool } from "../core/database.js";
import Player from "../classes/Player.js";
import { notDeletedPlayer } from "../game/players/deletedPlayers.js";
import lobbiesRouter from "./lobbies.js";
import houseLearnsRouter from "./houseLearns.js";
import plinkoRouter from "./casino/plinko.js";
import billsRouter from "./casino/bills.js";
import blackjackRouter from "./casino/blackjack.js";
import { deletionBlockers, dealProblem } from "../game/players/accountDeletion.js";
import { getCashbackStatus } from "../game/casino/cashback.js";
import painiataroRouter from "./casino/painiataro.js";

const casinoRouter = Router();

const requireSession: RequestHandler = async (request, response, next) => {
    try {
        const user = await loadSession(request.headers.cookie);
        if (!user) {
            response.status(401).json({ error: "Login required" });
            return;
        }
        response.locals.userId = user.id;
        response.locals.username = user.username;
        response.locals.isDeveloper = isDeveloper(user);
        response.setHeader("Cache-Control", "no-store");
        next();
    } catch (error) {
        next(error);
    }
};

const requireOpenAccount: RequestHandler = async (request, response, next) => {
    try {
        if (["GET", "HEAD", "OPTIONS"].includes(request.method)) {
            next();
            return;
        }
        const problem = await dealProblem(getPool(), response.locals.userId);
        if (problem && (await deletionBlockers(response.locals.userId)).clear) {
            response.status(409).json({ error: problem });
            return;
        }
        next();
    } catch (error) {
        next(error);
    }
};

casinoRouter.use(requireSession);
casinoRouter.use(requireOpenAccount);
casinoRouter.use("/lobbies", lobbiesRouter);
casinoRouter.use("/house-learns", houseLearnsRouter);

casinoRouter.get("/stats", async (request, response) => {
    const sort = request.query.sort === "wagered" ? "wagered" : "net";
    const pool = getPool();

    const [house, leaders, biggest] = await Promise.all([
        pool.query<{ wagered: string; paid: string; rounds: string }>(
            `SELECT COALESCE(SUM(bet), 0) AS wagered,
                    COALESCE(SUM(payout), 0) AS paid,
                    COUNT(*) AS rounds
             FROM casino_bets`,
        ),
        pool.query(
            `SELECT b.user_id AS id,
                    COALESCE(p.data->>'name', b.user_id) AS name,
                    SUM(b.bet) AS wagered,
                    SUM(b.payout) - SUM(b.bet) AS net,
                    COUNT(*) AS rounds
             FROM casino_bets b
             LEFT JOIN players p ON p.id = b.user_id
             WHERE ${notDeletedPlayer("b.user_id")}
             GROUP BY b.user_id, p.data->>'name'
             ORDER BY ${sort === "wagered" ? "wagered" : "net"} DESC
             LIMIT 10`,
        ),
        pool.query(
            `SELECT * FROM (
                 SELECT DISTINCT ON (b.user_id)
                        COALESCE(p.data->>'name', b.user_id) AS name,
                        b.game, b.bet, b.payout, b.created_at
                 FROM casino_bets b
                 LEFT JOIN players p ON p.id = b.user_id
                 WHERE b.payout > b.bet AND ${notDeletedPlayer("b.user_id")}
                 ORDER BY b.user_id, b.payout - b.bet DESC, b.payout::numeric / b.bet DESC
             ) best
             ORDER BY payout - bet DESC, payout::numeric / bet DESC
             LIMIT 10`,
        ),
    ]);

    const wagered = Number(house.rows[0].wagered);
    const paid = Number(house.rows[0].paid);
    response.json({
        sort,
        house: {
            wagered,
            paidOut: paid,
            net: wagered - paid,
            rounds: Number(house.rows[0].rounds),
        },
        leaders: leaders.rows.map((row) => ({
            name: row.name,
            wagered: Number(row.wagered),
            net: Number(row.net),
            rounds: Number(row.rounds),
        })),
        biggestWins: biggest.rows.map((row) => ({
            name: row.name,
            game: row.game,
            bet: Number(row.bet),
            payout: Number(row.payout),
            multiplier: Number(row.payout) / Number(row.bet),
            createdAt: row.created_at,
        })),
    });
});

casinoRouter.get("/balance", async (_request, response) => {
    const player = await Player.findById(response.locals.userId);
    if (!player) {
        response.status(404).json({ error: "Player not found" });
        return;
    }

    response.json({
        balance: player.balance,
        casinoCashbackRate: player.casinoCashbackRate,
        cashback: await getCashbackStatus(player.id, player.casinoCashbackRate),
    });
});

casinoRouter.use(plinkoRouter);
casinoRouter.use(billsRouter);
casinoRouter.use(blackjackRouter);
casinoRouter.use(painiataroRouter);

export default casinoRouter;
