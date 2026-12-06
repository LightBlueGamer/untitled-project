import { globalLevelXp } from "../../core/levelCurve.js";

export const defaultLevelFormula = "default";
export const legacyDefaultLevelFormula = "floor(25 + 15 * level + 50 * 1.15 ^ (level - 1)) * ceil(level / 10)";
export const defaultMessageFormula = "baseXp";

export interface FormulaVariables {
    level: number;
    prestige: number;
    baseXp: number;
}

type Expression = (variables: FormulaVariables) => number;

export function parseGuildFormula(source: string, random: () => number = Math.random): Expression {
    if (source.length === 0 || source.length > 200) throw new Error("Formula must be 1 to 200 characters.");
    const tokens = source.match(/\d+(?:\.\d+)?|[A-Za-z]+|[(),+\-*/^]/g) ?? [];
    if (tokens.length > 100 || tokens.join("") !== source.replace(/\s+/g, "")) {
        throw new Error("Formula contains invalid characters or is too long.");
    }
    let position = 0;
    const checked = (value: number): number => {
        if (!Number.isFinite(value)) throw new Error("Formula produced a non-finite value.");
        return value;
    };
    const primary = (): Expression => {
        const token = tokens[position++];
        if (token === "(") {
            const result = expression();
            if (tokens[position++] !== ")") throw new Error("Missing closing parenthesis.");
            return result;
        }
        if (token === "floor" || token === "ceil") {
            if (tokens[position++] !== "(") throw new Error(`${token} requires parentheses.`);
            const argument = expression();
            if (tokens[position++] !== ")") throw new Error("Missing closing parenthesis.");
            return variables => Math[token](argument(variables));
        }
        if (token === "random") {
            if (tokens[position++] !== "(") throw new Error("random requires two arguments.");
            const lower = expression();
            if (tokens[position++] !== ",") throw new Error("random requires two arguments separated by a comma.");
            const upper = expression();
            if (tokens[position++] !== ")") throw new Error("Missing closing parenthesis.");
            return variables => {
                const min = lower(variables);
                const max = upper(variables);
                const range = max - min + 1;
                if (!Number.isSafeInteger(min) || !Number.isSafeInteger(max) ||
                    min > max || !Number.isSafeInteger(range)) {
                    throw new Error("random bounds must be ordered safe integers with a safe range.");
                }
                const roll = random();
                if (!Number.isFinite(roll) || roll < 0 || roll >= 1) throw new Error("Invalid random value.");
                return min + Math.floor(roll * range);
            };
        }
        if (token === "level" || token === "prestige" || token === "baseXp") {
            return variables => variables[token];
        }
        if (token && /^\d/.test(token)) {
            const number = Number(token);
            return () => checked(number);
        }
        throw new Error("Expected a number, variable, or parenthesized expression.");
    };
    const power = (): Expression => {
        const left = primary();
        if (tokens[position] !== "^") return left;
        position++;
        const right = unary();
        return variables => checked(left(variables) ** right(variables));
    };
    const unary = (): Expression => {
        const token = tokens[position];
        if (token === "+" || token === "-") {
            position++;
            const operand = unary();
            return variables => checked(token === "-" ? -operand(variables) : operand(variables));
        }
        return power();
    };
    const term = (): Expression => {
        let left = unary();
        while (tokens[position] === "*" || tokens[position] === "/") {
            const operator = tokens[position++];
            const previous = left;
            const right = unary();
            left = variables => checked(operator === "*" ? previous(variables) * right(variables) : previous(variables) / right(variables));
        }
        return left;
    };
    const expression = (): Expression => {
        let left = term();
        while (tokens[position] === "+" || tokens[position] === "-") {
            const operator = tokens[position++];
            const previous = left;
            const right = term();
            left = variables => checked(operator === "+" ? previous(variables) + right(variables) : previous(variables) - right(variables));
        }
        return left;
    };
    const result = expression();
    if (position !== tokens.length) throw new Error("Unexpected token in formula.");
    return result;
}

export function evaluateGuildFormula(formula: string, variables: FormulaVariables, kind: "level" | "message", random: () => number = Math.random): number {
    if (kind === "level" && /\bbaseXp\b/.test(formula)) {
        throw new Error("baseXp is only available in the message XP formula.");
    }
    if (kind === "level" && /\brandom\b/.test(formula)) {
        throw new Error("random is only available in the message XP formula.");
    }
    const value = kind === "level" && (formula === defaultLevelFormula || formula === legacyDefaultLevelFormula)
        ? globalLevelXp(variables.level)
        : Math.round(parseGuildFormula(formula, random)(variables));
    const max = kind === "message" ? 100_000 : Number.MAX_SAFE_INTEGER;
    const min = kind === "message" ? 0 : 1;
    if (!Number.isSafeInteger(value) || value < min || value > max) {
        throw new Error(`${kind === "message" ? "Message XP" : "Level XP"} must be between ${min} and ${max}.`);
    }
    return value;
}

export function validateGuildFormula(formula: string, kind: "level" | "message", allowLegacyRounding = false): void {
    if (!allowLegacyRounding && /\b(?:floor|ceil)\b/.test(formula)) {
        throw new Error("floor() and ceil() are no longer supported; results round to the nearest integer.");
    }
    for (const [level, prestige, baseXp] of [[1, 0, 15], [9, 0, 40], [20, 1, 15], [100, 4, 40]]) {
        for (const roll of [0, 1 - Number.EPSILON]) {
            evaluateGuildFormula(formula, { level, prestige, baseXp }, kind, () => roll);
        }
    }
}
